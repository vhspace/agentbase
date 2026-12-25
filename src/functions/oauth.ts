import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { type HttpRequest, loadOAuthConfig, OAuthServer } from "../lib/oauth/server.js";
import { logger } from "../lib/powertools.js";

const config = loadOAuthConfig();
const server = config ? new OAuthServer(config) : undefined;

// OpenAI's plugin review proves domain ownership by fetching this path and
// expecting the bare token as plain text. Set it with
// `sst secret set OpenAIAppsChallenge <token> --stage prd` and redeploy.
export function openaiChallenge(
  path: string,
  token = process.env.OPENAI_APPS_CHALLENGE,
): APIGatewayProxyStructuredResultV2 | undefined {
  if (path !== "/.well-known/openai-apps-challenge") return undefined;
  if (!token || token === "unset")
    return { statusCode: 404, headers: { "content-type": "text/plain" }, body: "not found" };
  return { statusCode: 200, headers: { "content-type": "text/plain", "cache-control": "no-store" }, body: token };
}

export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const challenge = openaiChallenge(event.rawPath);
  if (challenge) return challenge;
  if (!server) {
    return {
      statusCode: 404,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ error: "not_found", error_description: "OAuth is not enabled on this deployment" }),
    };
  }
  const req: HttpRequest = {
    method: event.requestContext.http.method,
    path: event.rawPath,
    query: new URLSearchParams(event.rawQueryString ?? ""),
    headers: event.headers ?? {},
    body: event.body ? (event.isBase64Encoded ? Buffer.from(event.body, "base64").toString("utf8") : event.body) : "",
  };
  const start = Date.now();
  const res = await server.handle(req);
  logger.info("OAuth request", {
    method: req.method,
    path: req.path,
    statusCode: res.status,
    durationMs: Date.now() - start,
    clientIp: req.headers["x-forwarded-for"]?.split(",")[0]?.trim() ?? event.requestContext.http.sourceIp,
    userAgent: event.requestContext.http.userAgent,
  });
  return { statusCode: res.status, headers: res.headers, body: res.body };
}
