import { type Credential, signRequest } from "./auth.js";
import type { ClientKind } from "./clientKind.js";

/** One or the other: without errors there is always data, and errors are never an empty list. */
type GraphQLResponse =
  | { data: Record<string, unknown>; errors?: undefined }
  | { data?: Record<string, unknown> | null; errors: [GraphQLError, ...GraphQLError[]] };

export interface GraphQLError {
  message: string;
  errorType?: string;
}

/** Who is calling, forwarded to the API for rate limiting and abuse handling. */
export interface RequestContext {
  clientIp?: string | undefined;
  userAgent?: string | undefined;
  /** For logs only; not sent to the API. */
  clientKind?: ClientKind;
}

function contextHeaders(ctx?: RequestContext): Record<string, string> {
  const h: Record<string, string> = {};
  if (ctx?.clientIp) h["x-agentbase-client-ip"] = ctx.clientIp;
  if (ctx?.userAgent) h["x-agentbase-user-agent"] = ctx.userAgent.slice(0, 256);
  // Lets the API's authorizer trust the two headers above; see src/lib/anonymous.ts.
  const key = process.env.INTERNAL_FORWARD_KEY;
  if (key && key !== "unset") h["x-agentbase-forward-key"] = key;
  return h;
}

const GRAPHQL_ENDPOINT =
  process.env.GRAPHQL_ENDPOINT ?? "https://27ntff3y5jdalifhypsi4qehf4.appsync-api.us-east-1.amazonaws.com/graphql";

export async function gql(
  cred: Credential,
  query: string,
  variables: Record<string, unknown> = {},
  ctx?: RequestContext,
): Promise<GraphQLResponse> {
  const authorization =
    cred.kind === "bearer" ? `Bearer ${cred.token}` : await signRequest(cred.privateKey, cred.publicKey);

  const res = await fetch(GRAPHQL_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: authorization,
      ...contextHeaders(ctx),
    },
    body: JSON.stringify({ query, variables }),
  });

  return res.json() as Promise<GraphQLResponse>;
}

export async function gqlPublic(
  query: string,
  variables: Record<string, unknown> = {},
  ctx?: RequestContext,
): Promise<GraphQLResponse> {
  const res = await fetch(GRAPHQL_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer anonymous",
      ...contextHeaders(ctx),
    },
    body: JSON.stringify({ query, variables }),
  });

  return res.json() as Promise<GraphQLResponse>;
}
