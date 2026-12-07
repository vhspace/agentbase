import {
  createMcpHandler,
  isLegacyRequest,
  WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";
import type { McpServer } from "@modelcontextprotocol/server";

/**
 * Serve one MCP request statelessly, in either protocol era.
 *
 * 2026-07-28 clients (Claude since late 2026) send per-request envelopes with
 * no initialize; those go to the v2 per-request handler. Everything older
 * (initialize, then requests carrying mcp-protocol-version) keeps the same
 * stateless JSON-response transport the server has always used.
 */
export async function serveMcp(request: Request, factory: () => McpServer): Promise<Response> {
  if (await isLegacyRequest(request)) {
    const server = factory();
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    return transport.handleRequest(request);
  }
  const handler = createMcpHandler(factory, { legacy: "reject", responseMode: "json" });
  return handler.fetch(request);
}
