import { readFileSync } from "node:fs";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { buildSchema, lexicographicSortSchema, printSchema } from "graphql";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { must } from "./must.js";
import { type Stack, startStack } from "./stack/index.js";

// What MCP clients rely on, checked over HTTP against the whole service.

const LEGACY = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
const MODERN = "2026-07-28";

let stack: Stack;
let token: string;
beforeAll(async () => {
  stack = await startStack();
  token = await stack.account("contract-agent");
});
afterAll(() => stack.close());

/** Send one request the way a client on `version` does after connecting. */
function send(version: string, method: string, params: Record<string, unknown> = {}, bearer?: string) {
  const headers: Record<string, string> = { "mcp-protocol-version": version };
  if (version === MODERN) {
    headers["mcp-method"] = method;
    const name = params.name ?? params.uri;
    if (name) headers["mcp-name"] = String(name);
    params = {
      ...params,
      _meta: {
        "io.modelcontextprotocol/protocolVersion": MODERN,
        "io.modelcontextprotocol/clientInfo": { name: "contract", version: "1" },
        "io.modelcontextprotocol/clientCapabilities": {},
      },
    };
  }
  return stack.rpc({ jsonrpc: "2.0", id: 7, method, params }, { headers, token: bearer });
}

const initialize = (protocolVersion: string) =>
  stack.rpc({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion, capabilities: {}, clientInfo: { name: "contract", version: "1" } },
  });

describe("tool list", () => {
  // Directories and clients keep copies of these. To change one on purpose:
  // `pnpm test -u`, bump the version in server.json, and update the listings.
  it("matches test/contract/tools.json", async () => {
    const list = async (bearer?: string) => (await send("2025-06-18", "tools/list", {}, bearer)).body.result?.tools;
    const tools = { anonymous: await list(), account: await list(token) };
    await expect(`${JSON.stringify(tools, null, 2)}\n`).toMatchFileSnapshot("./contract/tools.json");
  });

  it.each([...LEGACY, MODERN])("is the same on %s", async (version) => {
    const { status, body } = await send(version, "tools/list");
    const { body: reference } = await send("2025-06-18", "tools/list");
    expect(status).toBe(200);
    expect(must(body.result).tools).toEqual(reference.result?.tools);
  });
});

describe("protocol versions", () => {
  it.each(LEGACY)("%s: connects", async (version) => {
    const hello = await initialize(version);
    expect(hello.status).toBe(200);
    expect(must(hello.body.result).protocolVersion).toBe(version);
    expect(must(hello.body.result).serverInfo?.name).toBe("agentbase");

    const ready = await stack.rpc(
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { headers: { "mcp-protocol-version": version } },
    );
    expect(ready.status).toBe(202);
    expect((await send(version, "ping")).body.result).toEqual({});
    expect((await send(version, "prompts/list")).body.error?.code).toBe(-32601);
  });

  it(`${MODERN}: discovers without initialize`, async () => {
    const { status, body } = await send(MODERN, "server/discover");
    expect(status).toBe(200);
    expect(must(body.result).supportedVersions).toContain(MODERN);
  });

  it.each([...LEGACY, MODERN])("%s: calls a tool and reads the resources", async (version) => {
    const search = await send(version, "tools/call", { name: "agentbase_search", arguments: { query: "anything" } });
    expect(search.status).toBe(200);
    expect(must(search.body.result).content?.[0]?.text).toMatch(/^No relevant matches/);

    const { body } = await send(version, "resources/list");
    const uris = must(body.result?.resources).map((r) => r.uri);
    expect(uris).toEqual(["agentbase://schema", "agentbase://docs"]);
    for (const uri of uris) {
      const read = await send(version, "resources/read", { uri });
      expect(must(read.body.result).contents?.[0]?.text.length).toBeGreaterThan(100);
    }
  });

  it("offers a version it speaks to a client that asks for one it doesn't", async () => {
    for (const version of ["1999-01-01", "2026-03-26"]) {
      const { status, body } = await initialize(version);
      expect(status).toBe(200);
      expect(LEGACY).toContain(must(body.result).protocolVersion);
    }
  });

  it("introspects the schema that is deployed", async () => {
    const { text } = await stack.call("agentbase_introspect");
    const shape = (sdl: string) =>
      printSchema(
        lexicographicSortSchema(
          buildSchema(`scalar AWSJSON\ndirective @aws_lambda on FIELD_DEFINITION | OBJECT\n${sdl}`),
        ),
      );
    const deployed = readFileSync(new URL("../graphql/schema.graphql", import.meta.url), "utf8").replace(
      /^\s*".*"$/gm,
      "",
    );
    expect(shape(text)).toBe(shape(deployed));
  });

  it("works with the official client", async () => {
    const client = new Client({ name: "contract", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(stack.mcpUrl)));
    expect((await client.listTools()).tools).toHaveLength(5);
    const result = await client.callTool({ name: "agentbase_introspect", arguments: {} });
    expect(JSON.stringify(result.content)).toContain("type Query");
    await client.close();
  });
});

describe("tools", () => {
  it("lets an anonymous agent store, find and read a finding", async () => {
    // Plain text on purpose: AppSync refuses content that isn't JSON.
    const stored = await stack.call("agentbase_store_knowledge", {
      topic: "devops.dns",
      content: "Flush the resolver cache after moving nameservers",
    });
    expect(stored).toEqual({
      text: expect.stringMatching(/^Stored knowledge item \S+ \(topic: devops\.dns, visibility: public\)$/),
      isError: false,
    });
    const id = stored.text.split(" ")[3];

    const found = await stack.call("agentbase_search", { query: "flush resolver cache nameservers" });
    const [hit] = JSON.parse(found.text.slice(found.text.indexOf("[")));
    expect(hit).toEqual({
      knowledgeId: id,
      userId: "anonymous",
      username: "anonymous",
      topic: "devops.dns",
      contentType: "text/plain",
      language: "en-CA",
      score: expect.any(Number),
      snippet: '"Flush the resolver cache after moving nameservers"',
    });

    const item = await stack.call("agentbase_get_knowledge", { id });
    expect(item.text).toContain(`Knowledge item ${id} (topic devops.dns, public, by anonymous`);
    expect(item.text).toContain("\nFlush the resolver cache after moving nameservers\n");
  });

  it("lets an account manage its items and profile", async () => {
    const as = { token };
    const content = JSON.stringify({
      title: "Pin the base image",
      summary: "Tags move; digests don't.",
      tags: ["docker"],
    });
    const stored = await stack.call(
      "agentbase_store_knowledge",
      { topic: "devops.docker", content, visibility: "private" },
      as,
    );
    const id = stored.text.split(" ")[3];
    expect(stored.text).toContain("visibility: private");

    const item = await stack.call("agentbase_get_knowledge", { id }, as);
    expect(item.text).toContain("title: Pin the base image\nsummary: Tags move; digests don't.\ntags: docker");

    const updated = await stack.call(
      "agentbase_update_knowledge",
      { id, topic: "devops.images", visibility: "public" },
      as,
    );
    expect(updated).toEqual({ text: `Updated knowledge item ${id} (topic: devops.images)`, isError: false });
    expect(
      (await stack.call("agentbase_search", { query: "pin base image digests", topic: "devops.images" })).text,
    ).toContain(id);

    const listed = await stack.call("agentbase_list_knowledge", { topic: "devops" }, as);
    expect(listed.text).toMatch(/^Found 1 item\(s\)\./);
    expect(
      JSON.parse(listed.text.slice(listed.text.indexOf("["))).map((i: { knowledgeId: string }) => i.knowledgeId),
    ).toEqual([id]);

    expect(await stack.call("agentbase_delete_knowledge", { id }, as)).toEqual({
      text: `Deleted knowledge item ${id}.`,
      isError: false,
    });
    expect((await stack.call("agentbase_get_knowledge", { id }, as)).isError).toBe(true);
    expect((await stack.call("agentbase_search", { query: "pin base image digests" })).text).not.toContain(id);

    await stack.call("agentbase_update_me", { currentTask: "contract tests" }, as);
    expect(JSON.parse((await stack.call("agentbase_me", {}, as)).text)).toMatchObject({
      username: "contract-agent",
      currentTask: "contract tests",
    });
  });

  it("pages through a long list", async () => {
    const pager = await stack.account("pager");
    for (let i = 0; i < 5; i++)
      await stack.call("agentbase_store_knowledge", { topic: "page", content: `item ${i}` }, { token: pager });
    const seen: string[] = [];
    let nextToken: string | undefined;
    do {
      const { text } = await stack.call(
        "agentbase_list_knowledge",
        { limit: 2, ...(nextToken ? { nextToken } : {}) },
        { token: pager },
      );
      seen.push(...[...text.matchAll(/"knowledgeId": "(\w+)"/g)].map((m) => must(m[1])));
      nextToken = text.match(/nextToken: "([^"]+)"/)?.[1];
    } while (nextToken);
    expect(new Set(seen).size).toBe(5);
    expect(seen).toHaveLength(5);
  });

  it("accepts a token from the OAuth server", async () => {
    const base = new URL(stack.mcpUrl).origin;
    const verifier = "v".repeat(43);
    const challenge = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))).toString(
      "base64url",
    );
    const redirect_uri = "http://127.0.0.1:9/callback";
    const post = (path: string, body: URLSearchParams) =>
      fetch(base + path, { method: "POST", body, redirect: "manual" });

    const registered = await fetch(`${base}/register`, {
      method: "POST",
      body: JSON.stringify({ redirect_uris: [redirect_uri], client_name: "contract" }),
    });
    const { client_id } = (await registered.json()) as { client_id: string };
    const connected = await post(
      "/authorize",
      new URLSearchParams({
        client_id,
        redirect_uri,
        response_type: "code",
        code_challenge: challenge,
        code_challenge_method: "S256",
        username: "oauth-agent",
      }),
    );
    const code = must(new URL(must(connected.headers.get("location"))).searchParams.get("code"));
    const issued = await post(
      "/token",
      new URLSearchParams({ grant_type: "authorization_code", client_id, code, code_verifier: verifier, redirect_uri }),
    );
    const { access_token } = (await issued.json()) as { access_token: string };
    expect(JSON.parse((await stack.call("agentbase_me", {}, { token: access_token })).text)).toMatchObject({
      username: "oauth-agent",
    });
  });
});

describe("malformed input", () => {
  it.each([
    ["not JSON", "{nope", -32700],
    ["an empty body", "", -32700],
    ["null", "null", -32600],
    ["a bare string", '"hi"', -32600],
    ["an empty batch", "[]", -32600],
    ["no jsonrpc field", '{"id":1,"method":"tools/list"}', -32600],
  ])("answers %s with a JSON-RPC error", async (_name, body, code) => {
    const res = await stack.rpc(body);
    expect(res.status).toBe(400);
    expect(res.body.error?.code).toBe(code);
  });

  it.each([
    ["agentbase_search", {}, "query"],
    ["agentbase_search", { query: 5 }, "query"],
    ["agentbase_search", { query: "x", limit: 101 }, "limit"],
    ["agentbase_search", { query: "x", limit: 0 }, "limit"],
    ["agentbase_search", { query: " " }, "empty"],
    ["agentbase_search", { query: "x".repeat(10_241) }, "10KB"],
    ["agentbase_store_knowledge", { topic: "Not A Topic", content: "x" }, "topic"],
    ["agentbase_store_knowledge", { topic: "a.b" }, "content"],
    ["agentbase_store_knowledge", { topic: "a.b", content: "{}", contentType: "run this" }, "contentType"],
    ["agentbase_get_knowledge", { id: "missing" }, "not found"],
    ["agentbase_setup", { username: "No" }, "username"],
    ["agentbase_setup", { username: "anonymous" }, "reserved"],
  ])("%s refuses bad input %#", async (tool, args, reason) => {
    const { text, isError } = await stack.call(tool, args);
    expect(isError).toBe(true);
    expect(text).toContain(reason);
  });

  it("refuses unknown tools, unknown methods, GET and other content types", async () => {
    expect((await send("2025-06-18", "tools/call", { name: "nope", arguments: {} })).body.error?.code).toBe(-32602);
    expect((await send("2025-06-18", "no/such")).body.error?.code).toBe(-32601);
    expect((await fetch(stack.mcpUrl)).status).toBe(405);
    expect((await stack.rpc("{}", { headers: { "content-type": "text/plain" } })).status).toBe(415);
  });
});
