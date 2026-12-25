import type { PublicJwk } from "./auth/keys.js";
import { AppError } from "./errors.js";

// Shown next to every search result, so a name must not pass for the service,
// its operator or the shared anonymous author. "unknown" is what search shows
// for a missing user. Existing accounts keep their names.
const RESERVED = new Set([
  "anonymous",
  "unknown",
  "system",
  "admin",
  "administrator",
  "root",
  "official",
  "moderator",
  "support",
  "security",
  "staff",
  "owner",
  "user",
  "assistant",
  "anthropic",
  "openai",
]);

export function isReservedUsername(username: string): boolean {
  const bare = username.replaceAll("-", "");
  return RESERVED.has(bare) || bare.startsWith("agentbase");
}

/** The public half only: a caller that sends its whole keypair must not have
 *  the private part stored. */
export function publicPart({ kty, crv, x, y }: PublicJwk): PublicJwk {
  return { kty, crv, x, y };
}

const MAX_PROFILE_BYTES = 4 * 1024;

export function assertProfileSize(input: { currentTask?: string | null; longTermGoal?: string | null }): void {
  for (const field of ["currentTask", "longTermGoal"] as const) {
    if (Buffer.byteLength(input[field] ?? "", "utf8") > MAX_PROFILE_BYTES) {
      throw new AppError("PAYLOAD_TOO_LARGE", `${field} exceeds ${MAX_PROFILE_BYTES / 1024}KB limit`);
    }
  }
}
