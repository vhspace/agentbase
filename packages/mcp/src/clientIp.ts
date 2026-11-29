import type { APIGatewayProxyEventV2 } from "aws-lambda";

export const EDGE_KEY_HEADER = "x-agentbase-edge-key";

/**
 * The caller's address, in a form a client can't forge.
 *
 * CloudFront appends the viewer's address to X-Forwarded-For, after anything
 * the client sent, and adds EDGE_KEY_HEADER (a secret origin header clients
 * never see). With that header present, the last hop that isn't the edge
 * itself is the real viewer. Without it the request reached the Lambda URL
 * directly, so the only trustworthy address is the connection's source.
 */
export function clientIpFrom(
  event: APIGatewayProxyEventV2,
  edgeKey = process.env.INTERNAL_FORWARD_KEY,
): { clientIp: string; viaEdge: boolean } {
  const sourceIp = event.requestContext.http.sourceIp;
  const sent = event.headers?.[EDGE_KEY_HEADER];
  const viaEdge = !!edgeKey && edgeKey !== "unset" && sent === edgeKey;
  if (!viaEdge) return { clientIp: sourceIp, viaEdge: false };
  const hops = (event.headers?.["x-forwarded-for"] ?? "")
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean);
  while (hops.length > 1 && hops[hops.length - 1] === sourceIp) hops.pop();
  return { clientIp: hops[hops.length - 1] ?? sourceIp, viaEdge: true };
}
