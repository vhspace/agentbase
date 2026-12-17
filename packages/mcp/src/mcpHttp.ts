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
  // A Lambda answers one buffered response per request, so it cannot hold the
  // long-lived SSE stream subscriptions/listen opens; serving it crashed the
  // runtime. Decline it: the tool list is fixed per deploy anyway, and
  // createMcpServer advertises listChanged: false so clients shouldn't ask.
  const rpc = (await request.clone().json().catch(() => undefined)) as { method?: string; id?: string | number } | undefined;
  if (rpc && !Array.isArray(rpc) && rpc.method === "subscriptions/listen") {
    return Response.json(
      {
        jsonrpc: "2.0",
        id: rpc.id ?? null,
        error: { code: -32601, message: "subscriptions/listen is not supported by this stateless server" },
      },
      { status: 200 },
    );
  }
  const handler = createMcpHandler(factory, { legacy: "reject", responseMode: "json" });
  return handler.fetch(request);
}
