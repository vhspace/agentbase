import { logger, metrics, MetricUnit } from "./powertools.js";
import { AppError } from "./errors.js";
import { LIMITS } from "./anonymous.js";
import { consumeRateLimit } from "./ratelimit.js";

export async function limitOrThrow(
  key: string,
  limit: number,
  windowSeconds: number,
  metric: string,
  message: (resetIn: number) => string,
) {
  const rl = await consumeRateLimit(key, limit, windowSeconds);
  if (!rl.allowed) {
    metrics.addMetric(metric, MetricUnit.Count, 1);
    logger.warn("Rate limited", { key: key.split(":")[0], limit, count: rl.count });
    throw new AppError("RATE_LIMITED", message(rl.resetInSeconds));
  }
}

/** Creates and updates both cost an embedding, so both count here. */
export async function limitAccountStores(userId: string) {
  await limitOrThrow(
    `user-store:${userId}`,
    LIMITS.userStore,
    3600,
    "UserStoreRateLimited",
    (r) => `Stores and updates are limited to ${LIMITS.userStore} per hour per account; try again in ${r}s.`,
  );
  await limitOrThrow(
    "user-store-global",
    LIMITS.userStoreGlobal,
    3600,
    "UserStoreGlobalLimited",
    (r) => `AgentBase is taking too many stores right now; try again in ${r}s.`,
  );
}
