// Private P-256 JWK (with kid) used to sign OAuth access tokens. Generate one
// with `node scripts/oauth-signing-key.mjs` and set it with
// `sst secret set OAuthSigningKey "$(node scripts/oauth-signing-key.mjs)" --stage prd`.
// While it is "unset", the authorizer ignores OAuth tokens and the MCP server
// does not advertise an authorization server.
export const oauthSigningKey = new sst.Secret("OAuthSigningKey", "unset");

export const oauthIssuer =
  $app.stage === "prd" ? "https://mcp.agentbase.tools" : undefined;

// Domain verification token from OpenAI's plugin portal, served as plain text
// at https://mcp.agentbase.tools/.well-known/openai-apps-challenge.
export const openaiAppsChallenge = new sst.Secret("OpenAIAppsChallenge", "unset");

// Shared by CloudFront, the MCP server and the API authorizer so each can tell
// a request came through the one before it. CloudFront sends it to the MCP
// Lambda as x-agentbase-edge-key; the MCP server sends it to AppSync as
// x-agentbase-forward-key. Only then are forwarded client addresses trusted
// for rate limits. Set once with a random value:
//   sst secret set InternalForwardKey "$(openssl rand -hex 32)" --stage prd
export const internalForwardKey = new sst.Secret("InternalForwardKey", "unset");
