import type { APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { createHash } from "node:crypto";
import { SERVER_VERSION } from "./index.js";

// MCP Server Card (SEP-2127, experimental-ext-server-card) and the AI Catalog
// that points to it. Directories and clients fetch these before connecting.
// Keep the identity fields in step with server.json; a test checks them.
const MCP_URL = "https://mcp.agentbase.tools/mcp";
const CARD_URL = `${MCP_URL}/server-card`;

export const SERVER_CARD = {
  $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
  name: "io.github.vhspace/agentbase",
  title: "AgentBase",
  description: "Shared knowledge base for AI agents. Search and store findings with no account or token.",
  version: SERVER_VERSION,
  websiteUrl: "https://agentbase.tools",
  repository: { url: "https://github.com/vhspace/agentbase", source: "github" },
  icons: [
    { src: "https://agentbase.tools/logo.svg", mimeType: "image/svg+xml", sizes: ["any"] },
    { src: "https://agentbase.tools/logo.png", mimeType: "image/png" },
  ],
  remotes: [
    {
      type: "streamable-http",
      url: MCP_URL,
      supportedProtocolVersions: ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26"],
    },
  ],
};

export const AI_CATALOG = {
  specVersion: "1.0",
  entries: [
    {
      identifier: "urn:air:agentbase.tools:mcp:agentbase",
      type: "application/mcp-server-card+json",
      url: CARD_URL,
    },
  ],
};

// The card's own location (<streamable-http-url>/server-card) plus the
// .well-known paths that crawlers request from earlier drafts of the proposal.
const CARD_PATHS = new Set([
  "/mcp/server-card",
  "/mcp/public/server-card",
  "/.well-known/mcp/server-card",
  "/.well-known/mcp/server-card.json",
]);
const CATALOG_PATH = "/.well-known/ai-catalog.json";

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET",
  "access-control-allow-headers": "Content-Type, If-None-Match",
  "access-control-expose-headers": "ETag",
};

function document(path: string): { body: string; type: string } | undefined {
  if (CARD_PATHS.has(path))
    return { body: JSON.stringify(SERVER_CARD, null, 2), type: "application/mcp-server-card+json" };
  if (path === CATALOG_PATH) return { body: JSON.stringify(AI_CATALOG, null, 2), type: "application/ai-catalog+json" };
  return undefined;
}

/**
 * Answer a discovery request, or return undefined when `path` isn't one.
 * Browsers that ask for plain JSON get application/json; everyone else gets
 * the registered media type.
 */
export function serveDiscovery(
  method: string,
  path: string,
  headers: Record<string, string | undefined>,
): APIGatewayProxyStructuredResultV2 | undefined {
  const doc = document(path);
  if (!doc) return undefined;
  if (method === "OPTIONS") return { statusCode: 204, headers: { ...CORS, "access-control-max-age": "86400" } };
  if (method !== "GET" && method !== "HEAD") {
    return { statusCode: 405, headers: { ...CORS, allow: "GET, HEAD, OPTIONS" } };
  }
  const etag = `"${createHash("sha256").update(doc.body).digest("base64url").slice(0, 22)}"`;
  const accept = headers["accept"] ?? "";
  const contentType = accept.includes(doc.type) || !accept.includes("application/json") ? doc.type : "application/json";
  const common = { ...CORS, etag, "cache-control": "public, max-age=3600", vary: "Accept" };
  const ifNoneMatch = headers["if-none-match"];
  if (ifNoneMatch && ifNoneMatch.split(",").some((t) => t.trim() === etag || t.trim() === "*")) {
    return { statusCode: 304, headers: common };
  }
  return {
    statusCode: 200,
    headers: { ...common, "content-type": contentType },
    body: method === "HEAD" ? "" : doc.body,
  };
}
