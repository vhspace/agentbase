import type { AppSyncIdentityLambda, AppSyncResolverEvent } from "aws-lambda";
import { ANONYMOUS_USER_ID, ANONYMOUS_USERNAME, addressKey, callerContext, LIMITS } from "../../lib/anonymous.js";
import { queryVectors } from "../../lib/embeddings.js";
import { KnowledgeEntity } from "../../lib/entities/knowledge.js";
import { UserEntity } from "../../lib/entities/user.js";
import { AppError } from "../../lib/errors.js";
import { logger, MetricUnit, metrics, withMetrics } from "../../lib/powertools.js";
import { consumeRateLimit } from "../../lib/ratelimit.js";
import type { SearchResult } from "../../lib/types.js";

const MAX_QUERY_SIZE = 10 * 1024; // 10KB

/** The start of an item's content, title first. DynamoDB returns map keys in
 *  its own order, usually summary before title, so a plain cut lost the title. */
export function snippetOf(content: unknown): string {
  let ordered = content;
  if (content && typeof content === "object" && !Array.isArray(content) && "title" in content) {
    const { title, ...rest } = content as Record<string, unknown>;
    ordered = { title, ...rest };
  }
  return JSON.stringify(ordered).slice(0, 500);
}

interface SearchArgs {
  query: string;
  topic?: string;
  limit?: number;
}

async function resolve(event: AppSyncResolverEvent<SearchArgs>): Promise<SearchResult[]> {
  const identity = event.identity as AppSyncIdentityLambda | null;
  const userId = identity?.resolverContext?.userId as string | undefined;

  const { query, topic, limit: rawLimit } = event.arguments;
  const limit = Math.min(Math.max(rawLimit ?? 10, 1), 100);

  if (!query || query.trim().length === 0) {
    throw new AppError("VALIDATION_ERROR", "Query cannot be empty");
  }
  if (Buffer.byteLength(query, "utf8") > MAX_QUERY_SIZE) {
    throw new AppError("PAYLOAD_TOO_LARGE", "Query exceeds 10KB limit");
  }

  // Every search costs an embedding call. Limit per account, else per
  // forwarded client address, else one shared bucket for direct anonymous calls.
  const caller = callerContext(event);
  const [key, cap] = userId
    ? [`search:user:${userId}`, LIMITS.searchPerCaller]
    : caller.clientIp
      ? [`search:ip:${addressKey(caller.clientIp)}`, LIMITS.searchPerCaller]
      : ["search:unattributed", LIMITS.searchUnattributedGlobal];
  const rl = await consumeRateLimit(key, cap, 3600);
  if (!rl.allowed) {
    metrics.addMetric("SearchRateLimited", MetricUnit.Count, 1);
    logger.warn("Rate limited", { key: key.split(":").slice(0, 2).join(":"), limit: cap, count: rl.count });
    throw new AppError("RATE_LIMITED", `Searches are limited to ${cap} per hour; try again in ${rl.resetInSeconds}s.`);
  }

  // Build filters
  const filters: Record<string, string> = {};
  if (topic) filters.topic = topic;

  // Query vectors
  const vectorResults = await queryVectors(query, filters, limit);

  if (vectorResults.length === 0) return [];

  // Hydrate from DynamoDB
  const knowledgeIds = vectorResults.map((r) => r.key);
  const scoreMap = new Map(vectorResults.map((r) => [r.key, r.score]));

  // Batch get knowledge items
  const knowledgeItems = await Promise.all(knowledgeIds.map((id) => KnowledgeEntity.get({ knowledgeId: id }).go()));

  // Collect unique userIds for username lookup
  const userIds = new Set<string>();
  for (const { data } of knowledgeItems) {
    if (data) userIds.add(data.userId);
  }

  // Batch get users
  const userMap = new Map<string, string>([[ANONYMOUS_USER_ID, ANONYMOUS_USERNAME]]);
  userIds.delete(ANONYMOUS_USER_ID);
  await Promise.all(
    [...userIds].map(async (uid) => {
      const { data: user } = await UserEntity.get({ userId: uid }).go();
      if (user) userMap.set(uid, user.username);
    }),
  );

  // Build results
  const results: SearchResult[] = [];
  for (const { data: item } of knowledgeItems) {
    // The table decides what is public; the index can lag behind it.
    if (item?.visibility !== "public") continue;
    results.push({
      knowledgeId: item.knowledgeId,
      userId: item.userId,
      username: userMap.get(item.userId) ?? "unknown",
      topic: item.topic,
      contentType: item.contentType,
      language: item.language,
      score: scoreMap.get(item.knowledgeId) ?? 0,
      snippet: snippetOf(item.content),
    });
  }

  // Sort by score descending
  results.sort((a, b) => b.score - a.score);

  metrics.addMetric("KnowledgeSearch", MetricUnit.Count, 1);
  metrics.addMetric("SearchResultCount", MetricUnit.Count, results.length);

  logger.info("Search completed", {
    userId: userId ?? "anonymous",
    query: query.slice(0, 100),
    topic,
    resultCount: results.length,
  });

  return results;
}

export const handler = withMetrics(resolve);
