import { createHash } from "node:crypto";
import type { AppSyncIdentityLambda, AppSyncResolverEvent } from "aws-lambda";
import { ulid } from "ulidx";
import { ANONYMOUS_USER_ID, addressKey, callerContext, LIMITS } from "../../lib/anonymous.js";
import { assertNoCredential } from "../../lib/credentials.js";
import { storeEmbedding } from "../../lib/embeddings.js";
import { KnowledgeEntity } from "../../lib/entities/knowledge.js";
import { AppError } from "../../lib/errors.js";
import { assertLabels } from "../../lib/labels.js";
import { limitAccountStores, limitOrThrow } from "../../lib/limits.js";
import { logger, MetricUnit, metrics, withMetrics } from "../../lib/powertools.js";
import { resetRateLimit } from "../../lib/ratelimit.js";
import type { CreateKnowledgeInput } from "../../lib/types.js";

const TOPIC_RE = /^[a-z0-9][a-z0-9.\-]{0,126}[a-z0-9]$/;
const MAX_CONTENT_SIZE = 256 * 1024; // 256KB
const MAX_ITEMS_PER_USER = 10_000;

async function resolve(event: AppSyncResolverEvent<{ input: CreateKnowledgeInput }>) {
  const identity = event.identity as AppSyncIdentityLambda | null;
  const authedUserId = identity?.resolverContext?.userId;
  const anonymous = !authedUserId;
  const userId = authedUserId ?? ANONYMOUS_USER_ID;
  const caller = callerContext(event);
  const sourceIp = caller.clientIp;
  const sourceUserAgent = caller.userAgent;

  const { input } = event.arguments;
  const { topic, contentType, content } = input;
  const language = input.language ?? "en-CA";
  const visibility = input.visibility ?? "public";

  if (anonymous) {
    // Only the MCP server can vouch for the caller's address; without it the
    // per-address limit is meaningless, so direct anonymous writes are refused.
    if (!caller.forwarded) {
      throw new AppError(
        "AUTH_FAILED",
        "Anonymous stores go through the MCP server at https://mcp.agentbase.tools/mcp. Direct API writes need an account.",
      );
    }
    if (visibility === "private") {
      throw new AppError(
        "VALIDATION_ERROR",
        "Anonymous items are always public. Connect with an account to store private items.",
      );
    }
    await limitOrThrow(
      `anon-store:${sourceIp ? addressKey(sourceIp) : "unknown"}`,
      LIMITS.anonStorePerIp,
      3600,
      "AnonymousStoreRateLimited",
      (r) =>
        `Anonymous stores are limited to ${LIMITS.anonStorePerIp} per hour per address; try again in ${r}s or connect with an account.`,
    );
    await limitOrThrow(
      "anon-store-global",
      LIMITS.anonStoreGlobal,
      3600,
      "AnonymousStoreGlobalLimited",
      (r) => `AgentBase is taking too many anonymous stores right now; try again in ${r}s or connect with an account.`,
    );
  } else {
    await limitAccountStores(userId);
  }

  // Validate topic
  if (!TOPIC_RE.test(topic)) {
    throw new AppError("VALIDATION_ERROR", "Topic must be 2-128 chars, lowercase alphanumeric, dots, and hyphens");
  }

  assertLabels({ contentType, language });

  // Validate content size
  const contentStr = JSON.stringify(content);
  const contentBytes = Buffer.byteLength(contentStr, "utf8");
  if (contentBytes > MAX_CONTENT_SIZE) {
    throw new AppError("PAYLOAD_TOO_LARGE", "Content exceeds 256KB limit");
  }
  if (anonymous && contentBytes > LIMITS.anonMaxBytes) {
    throw new AppError(
      "PAYLOAD_TOO_LARGE",
      `Anonymous items are limited to ${LIMITS.anonMaxBytes / 1024}KB; store one finding per item, or connect with an account.`,
    );
  }

  if (visibility === "public") assertNoCredential(content);

  // The same finding stored twice is spam or a retry loop either way. Private
  // items are compared only with their owner's: a refusal would otherwise
  // confirm a guess at what someone else keeps private.
  const scope = visibility === "private" ? `${userId}\n` : "";
  const digest = createHash("sha256").update(`${scope}${topic}\n${contentStr}`).digest("hex").slice(0, 32);
  const duplicateKey = `dup:${digest}`;
  await limitOrThrow(
    duplicateKey,
    1,
    LIMITS.duplicateWindowSeconds,
    "DuplicateStoreRefused",
    () => "This exact item was already stored recently; search for it instead of storing it again.",
  );

  // Check per-user item limit. The anonymous pool is shared, so the cap
  // makes no sense there; the rate limit above is its brake.
  if (!anonymous) {
    const { data: existing } = await KnowledgeEntity.query
      .byUserAndTopic({ userId })
      .go({ limit: MAX_ITEMS_PER_USER, attributes: ["knowledgeId"] });
    if (existing.length >= MAX_ITEMS_PER_USER) {
      throw new AppError("VALIDATION_ERROR", `Maximum ${MAX_ITEMS_PER_USER} knowledge items per user`);
    }
  }

  const now = new Date().toISOString();
  const knowledgeId = ulid();

  const item = {
    knowledgeId,
    userId,
    topic,
    contentType,
    content,
    language,
    visibility,
    createdAt: now,
    updatedAt: now,
    ...(anonymous ? { sourceIp, sourceUserAgent } : {}),
  };

  // Index entry first: search skips one without an item, but an item without
  // one could never be found. If either write fails, a retry isn't a duplicate.
  try {
    await storeEmbedding(knowledgeId, content, contentType, {
      knowledgeId,
      userId,
      topic,
      contentType,
      language,
      visibility,
    });
    await KnowledgeEntity.create(item).go();
  } catch (err) {
    await resetRateLimit(duplicateKey, LIMITS.duplicateWindowSeconds);
    throw err;
  }

  metrics.addMetric("KnowledgeCreate", MetricUnit.Count, 1);

  logger.info("Knowledge created", {
    userId,
    anonymous,
    knowledgeId,
    topic,
    contentType,
    contentBytes,
    forwarded: caller.forwarded,
  });

  return item;
}

export const handler = withMetrics(resolve);
