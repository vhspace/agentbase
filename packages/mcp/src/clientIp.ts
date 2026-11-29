import type { APIGatewayProxyEventV2 } from "aws-lambda";

export const EDGE_KEY_HEADER = "x-agentbase-edge-key";

export const VIEWER_IP_HEADER = "x-agentbase-viewer-ip";

/**
 * The caller's address, in a form a client can't forge.
 *
 * A CloudFront Function writes the viewer's address into VIEWER_IP_HEADER on
 * every request, replacing whatever the client sent, and CloudFront adds
 * EDGE_KEY_HEADER (a secret origin header clients never see). Only with both
 * is the viewer header trusted. X-Forwarded-For is never used: the client
 * writes its leading hops and the Lambda URL drops CloudFront's appended one.
 * Without the edge key the request hit the Lambda URL directly, so the
 * connection's source address is the caller.
 */
export function clientIpFrom(
  event: APIGatewayProxyEventV2,
  edgeKey = process.env.INTERNAL_FORWARD_KEY,
): { clientIp: string; viaEdge: boolean } {
  const sourceIp = event.requestContext.http.sourceIp;
  const sent = event.headers?.[EDGE_KEY_HEADER];
  const viaEdge = !!edgeKey && edgeKey !== "unset" && sent === edgeKey;
  if (!viaEdge) return { clientIp: sourceIp, viaEdge: false };
  const viewer = event.headers?.[VIEWER_IP_HEADER]?.trim();
  return { clientIp: viewer || sourceIp, viaEdge: true };
}
