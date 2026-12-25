import { readFileSync } from "node:fs";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { describe, expect, it } from "vitest";
import { handler } from "../src/handler.js";
import { AI_CATALOG, SERVER_CARD } from "../src/serverCard.js";
import { parsedBody } from "./text.js";

function get(path: string, headers: Record<string, string> = {}, method = "GET"): APIGatewayProxyEventV2 {
  return {
    version: "2.0",
    routeKey: "$default",
    rawPath: path,
    rawQueryString: "",
    headers,
    requestContext: {
      domainName: "mcp.agentbase.tools",
      http: { method, path, protocol: "HTTP/1.1", sourceIp: "203.0.113.9", userAgent: "test" },
    } as APIGatewayProxyEventV2["requestContext"],
    isBase64Encoded: false,
  } as APIGatewayProxyEventV2;
}

describe("server card", () => {
  it("matches the registry entry in server.json", () => {
    const published = JSON.parse(readFileSync(new URL("../../../server.json", import.meta.url), "utf8"));
    expect(SERVER_CARD.name).toBe(published.name);
    expect(SERVER_CARD.title).toBe(published.title);
    expect(SERVER_CARD.description).toBe(published.description);
    expect(SERVER_CARD.version).toBe(published.version);
    expect(SERVER_CARD.repository).toEqual(published.repository);
    expect(SERVER_CARD.remotes.map((r) => [r.type, r.url])).toEqual(
      published.remotes.map((r: { type: string; url: string }) => [r.type, r.url]),
    );
  });

  it("has the fields and formats the v1 schema requires", () => {
    expect(SERVER_CARD.$schema).toBe("https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json");
    expect(SERVER_CARD.name).toMatch(/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/);
    expect(SERVER_CARD.description.length).toBeGreaterThan(0);
    expect(SERVER_CARD.version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("is served at <mcp url>/server-card with the card media type, CORS and caching", async () => {
    const res = await handler(get("/mcp/server-card", { accept: "application/mcp-server-card+json" }));
    expect(res.statusCode).toBe(200);
    expect(res.headers?.["content-type"]).toBe("application/mcp-server-card+json");
    expect(res.headers?.["access-control-allow-origin"]).toBe("*");
    expect(res.headers?.["cache-control"]).toBe("public, max-age=3600");
    expect(parsedBody(res)).toEqual(SERVER_CARD);
  });

  it("answers the .well-known paths crawlers ask for", async () => {
    for (const path of ["/.well-known/mcp/server-card.json", "/.well-known/mcp/server-card"]) {
      const res = await handler(get(path));
      expect(res.statusCode, path).toBe(200);
      expect(parsedBody(res).name, path).toBe(SERVER_CARD.name);
    }
  });

  it("gives application/json to a client that asks only for JSON", async () => {
    const res = await handler(get("/mcp/server-card", { accept: "application/json" }));
    expect(res.headers?.["content-type"]).toBe("application/json");
  });

  it("returns 304 for a matching If-None-Match", async () => {
    const first = await handler(get("/mcp/server-card"));
    const etag = first.headers?.etag as string;
    expect(etag).toMatch(/^".+"$/);
    const again = await handler(get("/mcp/server-card", { "if-none-match": etag }));
    expect(again.statusCode).toBe(304);
    expect(again.body).toBeUndefined();
  });

  it("answers a CORS preflight and refuses writes", async () => {
    expect((await handler(get("/mcp/server-card", {}, "OPTIONS"))).statusCode).toBe(204);
    const post = await handler(get("/mcp/server-card", { "content-type": "application/json" }, "POST"));
    expect(post.statusCode).toBe(405);
  });
});

describe("AI catalog", () => {
  it("points at the server card", async () => {
    const res = await handler(get("/.well-known/ai-catalog.json"));
    expect(res.statusCode).toBe(200);
    expect(res.headers?.["content-type"]).toBe("application/ai-catalog+json");
    const body = parsedBody(res);
    expect(body).toEqual(AI_CATALOG);
    expect(body.entries[0]).toMatchObject({
      type: "application/mcp-server-card+json",
      url: "https://mcp.agentbase.tools/mcp/server-card",
    });
  });

  it("leaves other .well-known paths and GET /mcp as they were", async () => {
    expect((await handler(get("/.well-known/oauth-protected-resource"))).statusCode).toBe(404);
    expect((await handler(get("/mcp"))).statusCode).toBe(405);
  });
});
