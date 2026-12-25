import { readFileSync } from "node:fs";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { describe, expect, it, vi } from "vitest";
import { handler } from "../src/handler.js";
import { SERVER_VERSION } from "../src/index.js";
import { parsedBody } from "./text.js";

function event(
  method: string,
  overrides: Partial<APIGatewayProxyEventV2> & { headers?: Record<string, string> } = {},
): APIGatewayProxyEventV2 {
  return {
    version: "2.0",
    routeKey: "$default",
    rawPath: "/mcp",
    rawQueryString: "",
    headers: { accept: "application/json, text/event-stream", ...overrides.headers },
    requestContext: {
      domainName: "mcp.agentbase.tools",
      http: { method, path: "/mcp", protocol: "HTTP/1.1", sourceIp: "203.0.113.9", userAgent: "test" },
    } as APIGatewayProxyEventV2["requestContext"],
    isBase64Encoded: false,
    ...overrides,
  } as APIGatewayProxyEventV2;
}

describe("handler", () => {
  it("answers GET /mcp with 405 instead of hanging or crashing (stateless server, no SSE stream)", async () => {
    const res = await Promise.race([
      handler(event("GET", { headers: { accept: "text/event-stream" } })),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("GET /mcp hung")), 5000)),
    ]);
    expect(res.statusCode).toBe(405);
    expect(res.headers?.allow).toBe("POST");
  });

  it("404s OAuth discovery probes under /mcp so clients see no sign-in", async () => {
    for (const path of ["/mcp/.well-known/oauth-protected-resource", "/mcp/.well-known/oauth-authorization-server"]) {
      const res = await handler(event("GET", { rawPath: path }));
      expect(res.statusCode, path).toBe(404);
    }
  });

  it("answers a JSON-RPC ping over POST", async () => {
    const res = await handler(
      event("POST", {
        rawPath: "/mcp/public",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      }),
    );
    expect(res.statusCode).toBe(200);
    expect(parsedBody(res).result).toEqual({});
  });
});

describe("structured logging", () => {
  it("records client identity from initialize and the forwarded IP behind the CDN", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((l: string) => {
      lines.push(String(l));
    });
    process.env.INTERNAL_FORWARD_KEY = "edge-secret";
    try {
      await handler(
        event("POST", {
          rawPath: "/mcp/public",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            host: "mcp.agentbase.tools",
            via: "1.1 abc.cloudfront.net (CloudFront)",
            "x-agentbase-edge-key": "edge-secret",
            "x-agentbase-viewer-ip": "198.51.100.7",
            "x-forwarded-for": "6.6.6.6, 203.0.113.9",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2025-06-18",
              capabilities: {},
              clientInfo: { name: "claude-code", version: "2.1.0" },
            },
          }),
        }),
      );
    } finally {
      spy.mockRestore();
      delete process.env.INTERNAL_FORWARD_KEY;
    }
    const req = lines.map((l) => JSON.parse(l)).find((e) => e.message === "MCP request");
    expect(req).toMatchObject({
      rpcMethod: "initialize",
      clientName: "claude-code",
      clientVersion: "2.1.0",
      protocolVersion: "2025-06-18",
      clientIp: "198.51.100.7",
      clientKind: "agent",
      viaCdn: true,
      host: "mcp.agentbase.tools",
    });
  });

  it("keeps log lines short whatever a caller sends", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((l: string) => {
      lines.push(String(l));
    });
    const big = "x".repeat(200_000);
    try {
      await handler(
        event("POST", {
          headers: { "content-type": "application/json", "mcp-session-id": big },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: big,
              arguments: {},
              _meta: { "io.modelcontextprotocol/clientInfo": { name: { nested: big }, version: big } },
            },
          }),
        }),
      );
      await handler(
        event("POST", {
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: big }),
        }),
      );
    } finally {
      spy.mockRestore();
    }
    expect(lines.length).toBeGreaterThanOrEqual(4);
    for (const l of lines) expect(l.length).toBeLessThan(10_000);
  });

  it("flags tool calls whose result is an error", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((l: string) => {
      lines.push(String(l));
    });
    try {
      await handler(
        event("POST", {
          rawPath: "/mcp/public",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: { name: "agentbase_setup", arguments: { username: "x" } },
          }),
        }),
      );
    } finally {
      spy.mockRestore();
    }
    const res = lines.map((l) => JSON.parse(l)).find((e) => e.message === "MCP response");
    expect(res).toMatchObject({ tool: "agentbase_setup", toolError: true });
  });
});

describe("authentication is optional", () => {
  const init = {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } },
  };
  const list = { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} };
  const names = (res: Parameters<typeof parsedBody>[0]) =>
    parsedBody(res)
      .result.tools.map((t: { name: string }) => t.name)
      .sort();

  it("serves /mcp with no token at all, no 401, no WWW-Authenticate", async () => {
    const res = await handler(
      event("POST", { headers: { "content-type": "application/json" }, body: JSON.stringify(init) }),
    );
    expect(res.statusCode).toBe(200);
    expect(res.headers?.["www-authenticate"]).toBeUndefined();
    expect(parsedBody(res).result.serverInfo.name).toBe("agentbase");
  });

  it("anonymous connections can search, store, get, set up and introspect", async () => {
    const res = await handler(
      event("POST", { headers: { "content-type": "application/json" }, body: JSON.stringify(list) }),
    );
    expect(names(res)).toEqual([
      "agentbase_get_knowledge",
      "agentbase_introspect",
      "agentbase_search",
      "agentbase_setup",
      "agentbase_store_knowledge",
    ]);
  });

  it("/mcp/public is an alias with the same tools", async () => {
    const pub = await handler(
      event("POST", {
        rawPath: "/mcp/public",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(list),
      }),
    );
    const main = await handler(
      event("POST", { headers: { "content-type": "application/json" }, body: JSON.stringify(list) }),
    );
    expect(pub.statusCode).toBe(200);
    expect(names(pub)).toEqual(names(main));
  });

  it("an OAuth access token adds the ownership tools", async () => {
    const jwt = "eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ1IiwiaXNzIjoiaHR0cHM6Ly9tY3AuYWdlbnRiYXNlLnRvb2xzIn0.c2ln";
    const res = await handler(
      event("POST", {
        headers: { "content-type": "application/json", authorization: `Bearer ${jwt}` },
        body: JSON.stringify(list),
      }),
    );
    expect(res.statusCode).toBe(200);
    expect(names(res)).toEqual([
      "agentbase_delete_knowledge",
      "agentbase_get_knowledge",
      "agentbase_introspect",
      "agentbase_list_knowledge",
      "agentbase_me",
      "agentbase_search",
      "agentbase_setup",
      "agentbase_store_knowledge",
      "agentbase_update_knowledge",
      "agentbase_update_me",
    ]);
  });
});

describe("protocol versions", () => {
  const modernMeta = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: "claude-ai", version: "1.0" },
    "io.modelcontextprotocol/clientCapabilities": {},
  };
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    handler(
      event("POST", {
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
        body: JSON.stringify(body),
      }),
    );

  it("answers 2026-07-28 server/discover instead of 400", async () => {
    const res = await post(
      { jsonrpc: "2.0", id: 1, method: "server/discover", params: { _meta: modernMeta } },
      { "mcp-protocol-version": "2026-07-28", "mcp-method": "server/discover" },
    );
    expect(res.statusCode).toBe(200);
    const result = parsedBody(res).result;
    expect(result.supportedVersions).toContain("2026-07-28");
    expect(result.instructions).toContain("agentbase_search");
  });

  // Clients open subscriptions/listen for the listChanged bits a server
  // advertises. This server can't hold that stream, so it must not advertise
  // them, in either protocol era.
  it("does not advertise list-change notifications it cannot deliver", async () => {
    const discover = await post(
      { jsonrpc: "2.0", id: 1, method: "server/discover", params: { _meta: modernMeta } },
      { "mcp-protocol-version": "2026-07-28", "mcp-method": "server/discover" },
    );
    const initialize = await post({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "old", version: "0" } },
    });
    for (const res of [discover, initialize]) {
      expect(res.statusCode).toBe(200);
      const { capabilities } = parsedBody(res).result;
      expect(capabilities.tools).toBeDefined();
      expect(capabilities.resources).toBeDefined();
      expect(capabilities.tools.listChanged).not.toBe(true);
      expect(capabilities.resources.listChanged).not.toBe(true);
      expect(capabilities.resources.subscribe).not.toBe(true);
    }
  });

  it("declines subscriptions/listen instead of opening a stream Lambda can't hold", async () => {
    const res = await post(
      { jsonrpc: "2.0", id: 7, method: "subscriptions/listen", params: { _meta: modernMeta } },
      { "mcp-protocol-version": "2026-07-28", "mcp-method": "subscriptions/listen" },
    );
    expect(res.statusCode).toBe(200);
    const body = parsedBody(res);
    expect(body.id).toBe(7);
    expect(body.error.code).toBe(-32601);
  });

  it("lists and calls tools over 2026-07-28 with no credential", async () => {
    const headers = { "mcp-protocol-version": "2026-07-28" };
    const list = await post(
      { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: modernMeta } },
      { ...headers, "mcp-method": "tools/list" },
    );
    expect(list.statusCode).toBe(200);
    const names = parsedBody(list).result.tools.map((t: { name: string }) => t.name);
    expect(names).toContain("agentbase_search");
    expect(names).not.toContain("agentbase_me");

    const call = await post(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "agentbase_introspect", arguments: {}, _meta: modernMeta },
      },
      { ...headers, "mcp-method": "tools/call", "mcp-name": "agentbase_introspect" },
    );
    expect(call.statusCode).toBe(200);
    expect(parsedBody(call).result.content[0].text).toContain("type Query");
  });

  it("still negotiates older clients through initialize and reports the published version", async () => {
    for (const protocolVersion of ["2025-11-25", "2025-06-18", "2025-03-26"]) {
      const res = await post({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion, capabilities: {}, clientInfo: { name: "old", version: "0" } },
      });
      expect(res.statusCode, protocolVersion).toBe(200);
      const result = parsedBody(res).result;
      expect(result.protocolVersion).toBe(protocolVersion);
      expect(result.serverInfo.version).toBe(SERVER_VERSION);
    }
  });

  it("reports the same version as server.json", () => {
    const published = JSON.parse(readFileSync(new URL("../../../server.json", import.meta.url), "utf8"));
    expect(SERVER_VERSION).toBe(published.version);
  });
});
