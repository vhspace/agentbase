import type { AppSyncIdentityLambda, AppSyncResolverEvent } from "aws-lambda";

// Knowledge stored without a credential is owned by this shared pseudo-user.
// It is searchable like anything else but can never be edited or deleted by
// the agent that stored it, because nothing identifies that agent later.
export const ANONYMOUS_USER_ID = "anonymous";
export const ANONYMOUS_USERNAME = "anonymous";

// The MCP server forwards the caller's address and user agent on these
// headers. They count only when the authorizer saw FORWARD_KEY_HEADER carry
// the shared InternalForwardKey secret (resolverContext.forwarded === "1");
// anyone calling GraphQL directly can set them to anything.
export const CLIENT_IP_HEADER = "x-agentbase-client-ip";
export const CLIENT_UA_HEADER = "x-agentbase-user-agent";
export const FORWARD_KEY_HEADER = "x-agentbase-forward-key";

// Flood limits. Fixed one-hour windows unless noted.
export const LIMITS = {
  /** Anonymous stores per client address. */
  anonStorePerIp: 60,
  /** Anonymous stores across everyone: bounds cost if addresses rotate. */
  anonStoreGlobal: 1000,
  /** Stores and updates per account. */
  userStore: 300,
  /** Stores and updates across all accounts: bounds cost if accounts multiply. */
  userStoreGlobal: 3000,
  /** Largest anonymous item, bytes of JSON. Accounts get 256KB. */
  anonMaxBytes: 32 * 1024,
  /** Identical topic+content is refused for this many seconds. */
  duplicateWindowSeconds: 24 * 3600,
  /** Searches per client address (forwarded) or per account. */
  searchPerCaller: 600,
  /** Searches whose caller can't be identified (direct anonymous GraphQL). */
  searchUnattributedGlobal: 3000,
  /** Account registrations per client address. */
  registerPerIp: 10,
  /** Account registrations across everyone. */
  registerGlobal: 300,
  /** OAuth client registrations, and accounts created on the connect page,
   *  across everyone. That Lambda has no caller address it can trust. */
  oauthRegisterGlobal: 60,
  oauthConnectGlobal: 60,
} as const;

export interface CallerContext {
  /** True when the request came through the MCP server with the forward key. */
  forwarded: boolean;
  /** Client address, only when forwarded. */
  clientIp?: string | undefined;
  /** Client user agent, only when forwarded. */
  userAgent?: string | undefined;
}

/** Who is calling, trusting forwarded headers only when the authorizer vouched for them. */
export function callerContext(event: AppSyncResolverEvent<unknown>): CallerContext {
  const identity = event.identity as AppSyncIdentityLambda | null;
  const forwarded = identity?.resolverContext?.forwarded === "1";
  if (!forwarded) return { forwarded: false };
  const headers = event.request?.headers ?? {};
  return {
    forwarded: true,
    clientIp: headers[CLIENT_IP_HEADER]?.split(",")[0]?.trim() || undefined,
    userAgent: headers[CLIENT_UA_HEADER] || undefined,
  };
}

/**
 * What a per-address limit counts by. An IPv6 customer gets at least a /64 and
 * can send from any address in it, so those count as one.
 */
export function addressKey(ip: string): string {
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)?.[1];
  if (mapped) return mapped;
  if (!ip.includes(":")) return ip;
  const [head, tail] = ip.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups =
    tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return groups
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, ""))
    .join(":");
}

// Kept for older imports.
export const ANONYMOUS_STORE_LIMIT_PER_HOUR = LIMITS.anonStorePerIp;
