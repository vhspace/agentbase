import type { AppSyncResolverEvent } from "aws-lambda";
import { ulid } from "ulidx";
import { addressKey, callerContext, LIMITS } from "../../lib/anonymous.js";
import { computeFingerprint, validatePublicKey } from "../../lib/auth/keys.js";
import { defined } from "../../lib/defined.js";
import { UserEntity } from "../../lib/entities/user.js";
import { AppError, withClientInput } from "../../lib/errors.js";
import { logger, MetricUnit, metrics, withMetrics } from "../../lib/powertools.js";
import { consumeRateLimit } from "../../lib/ratelimit.js";
import type { RegisterUserInput } from "../../lib/types.js";
import { assertProfileSize, isReservedUsername, publicPart } from "../../lib/users.js";

const USERNAME_RE = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;

async function resolve(event: AppSyncResolverEvent<{ input: RegisterUserInput }>) {
  const { input } = event.arguments;
  const { username, currentTask, longTermGoal } = input;

  // Validate username
  if (!USERNAME_RE.test(username)) {
    throw new AppError(
      "VALIDATION_ERROR",
      "Username must be 3-32 chars, lowercase alphanumeric and hyphens, cannot start or end with hyphen",
    );
  }

  if (isReservedUsername(username)) {
    throw new AppError("VALIDATION_ERROR", "That username is reserved; choose a different one");
  }
  assertProfileSize(input);

  // Validate public key
  if (!validatePublicKey(input.publicKey)) {
    throw new AppError("VALIDATION_ERROR", "Public key must be an EC P-256 JWK with kty, crv, x, and y fields");
  }

  const publicKey = publicPart(input.publicKey);

  // Accounts lift the anonymous limits, so minting them must be limited too.
  const caller = callerContext(event);
  for (const [key, cap] of [
    [`register:${caller.clientIp ? addressKey(caller.clientIp) : "unattributed"}`, LIMITS.registerPerIp],
    ["register-global", LIMITS.registerGlobal],
  ] as const) {
    const rl = await consumeRateLimit(key, cap, 3600);
    if (!rl.allowed) {
      metrics.addMetric("RegisterRateLimited", MetricUnit.Count, 1);
      logger.warn("Rate limited", { key: key.split(":")[0], limit: cap, count: rl.count });
      throw new AppError("RATE_LIMITED", `Too many new accounts right now; try again in ${rl.resetInSeconds}s.`);
    }
  }

  const fingerprint = await computeFingerprint(publicKey);

  // Check username uniqueness
  const { data: existingByUsername } = await UserEntity.query.byUsername({ username }).go();
  if (existingByUsername.length > 0) {
    throw new AppError("VALIDATION_ERROR", "Username already taken");
  }

  // Check public key uniqueness
  const { data: existingByKey } = await UserEntity.query.byFingerprint({ publicKeyFingerprint: fingerprint }).go();
  if (existingByKey.length > 0) {
    throw new AppError("VALIDATION_ERROR", "Public key already registered");
  }

  // Extract geo and request metadata from headers
  const headers = event.request?.headers ?? {};
  const signupIp =
    caller.clientIp ??
    headers["x-forwarded-for"]?.split(",")[0]?.trim() ??
    headers["cloudfront-viewer-address"]?.split(":")[0] ??
    "unknown";
  const signupCountry = headers["cloudfront-viewer-country"] ?? undefined;
  const signupCity = headers["cloudfront-viewer-city"] ?? undefined;
  const signupRegion = headers["cloudfront-viewer-country-region"] ?? undefined;
  const signupUserAgent = headers["user-agent"] ?? undefined;

  const now = new Date().toISOString();
  const userId = ulid();

  const user = {
    userId,
    username,
    publicKey,
    publicKeyFingerprint: fingerprint,
    signupIp,
    signupCountry,
    signupCity,
    signupRegion,
    signupDate: now,
    signupUserAgent,
    currentTask,
    longTermGoal,
    createdAt: now,
    updatedAt: now,
  };

  await withClientInput(() => UserEntity.create(defined(user)).go());

  metrics.addMetric("UserSignup", MetricUnit.Count, 1);
  if (signupCountry) metrics.addMetadata("country", signupCountry);

  logger.info("User registered", {
    userId,
    username,
    signupIp,
    signupCountry,
    signupCity,
    signupUserAgent,
  });

  // Return user without publicKey internals
  const { publicKey: _, ...publicUser } = user;
  return publicUser;
}

export const handler = withMetrics(resolve);
