import { McpServer } from "@modelcontextprotocol/server";
import { describe, expect, it, vi } from "vitest";
import { serveMcp } from "../src/mcpHttp.js";

const modernMeta = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

function toolsList(): Request {
  return new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/list",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: modernMeta } }),
  });
}

// A server whose only tool is named after its caller, so a response shows
// which request's factory built it.
function serverFor(caller: string, delayMs = 0) {
  return () => {
    const server = new McpServer({ name: "t", version: "0" });
    server.registerTool(`tool_${caller}`, { description: caller }, async () => {
      await new Promise((r) => setTimeout(r, delayMs));
      return { content: [{ type: "text", text: caller }] };
    });
    return server;
  };
}

async function toolNames(res: Response): Promise<string[]> {
  const body = (await res.json()) as { result: { tools: { name: string }[] } };
  return body.result.tools.map((t) => t.name);
}

describe("serveMcp", () => {
  it("does not log the SDK's responseMode warning on every 2026-07-28 request", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (let i = 0; i < 3; i++) {
        const res = await serveMcp(toolsList(), serverFor("a"));
        expect(res.status).toBe(200);
      }
      const responseModeWarnings = warn.mock.calls.filter((c) => String(c[0]).includes("responseMode"));
      expect(responseModeWarnings.length).toBeLessThanOrEqual(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("serves each request from its own factory when requests overlap", async () => {
    const [a, b] = await Promise.all([
      serveMcp(toolsList(), serverFor("alice")),
      serveMcp(toolsList(), serverFor("bob")),
    ]);
    expect(await toolNames(a)).toEqual(["tool_alice"]);
    expect(await toolNames(b)).toEqual(["tool_bob"]);
  });
});
