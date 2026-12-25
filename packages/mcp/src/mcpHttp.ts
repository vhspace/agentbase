import { AsyncLocalStorage } from "node:async_hooks";
import type { McpServer } from "@modelcontextprotocol/server";
import {
  createMcpHandler,
  isLegacyRequest,
  WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";

// The SDK logs a console.warn about responseMode "json" every time a handler
// is built, so build it once. Each request's factory (which carries that
// request's credential) reaches it through AsyncLocalStorage, so concurrent
// requests never see each other's server.
const currentFactory = new AsyncLocalStorage<() => McpServer>();
let modernHandler: ReturnType<typeof createMcpHandler> | undefined;

function getModernHandler() {
  modernHandler ??= createMcpHandler(
    () => {
      const factory = currentFactory.getStore();
      if (!factory) throw new Error("serveMcp: no factory for this request");
      return factory();
    },
    { legacy: "reject", responseMode: "json" },
  );
  return modernHandler;
}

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
  const rpc = (await request
    .clone()
    .json()
    .catch(() => undefined)) as { method?: string; id?: string | number } | undefined;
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
  const handler = getModernHandler();
  return currentFactory.run(factory, () => handler.fetch(request));
}
