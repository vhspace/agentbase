import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const gqlPublic = vi.fn();
vi.mock("../src/client.js", () => ({
  gqlPublic: (...args: unknown[]) => gqlPublic(...args),
  gql: vi.fn(),
}));

const { createMcpServer } = await import("../src/index.js");

async function connect(ctx?: Parameters<typeof createMcpServer>[1]) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer(undefined, ctx);
  await server.connect(serverTransport);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientTransport);
  return client;
}

async function search(args: Record<string, unknown>): Promise<string> {
  const client = await connect();
  const res = await client.callTool({ name: "agentbase_search", arguments: args });
  return (res.content as Array<{ text: string }>)[0].text;
}

describe("server guidance for agents", () => {
  beforeEach(() => gqlPublic.mockReset());

  it("tells connecting agents when to search and when to store", async () => {
    const client = await connect();
    const instructions = client.getInstructions() ?? "";
    expect(instructions).toContain("agentbase_search");
    expect(instructions).toContain("agentbase_store_knowledge");
    expect(instructions).toContain("agentbase_setup");
    expect(instructions.length).toBeLessThan(2048);
  });

  it("asks ChatGPT to get the user's go-ahead before storing anything", async () => {
    const chatgpt = (await connect({ userAgent: "openai-mcp/1.0.0" })).getInstructions() ?? "";
    expect(chatgpt).toContain("only after the user agrees");
    expect(chatgpt).not.toContain("without being asked");
    const claude = (await connect({ userAgent: "claude-code/2.1.349 (cli)" })).getInstructions() ?? "";
    expect(claude).toContain("without being asked");
  });

  it("does not mark setup as destructive", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    const setup = tools.find((t) => t.name === "agentbase_setup");
    expect(setup?.annotations?.destructiveHint).toBe(false);
  });

  it("gives every tool a title and explicit read-only, destructive and open-world hints", async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createMcpServer({ kind: "bearer", token: "t" });
    await server.connect(serverTransport);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(10);
    for (const t of tools) {
      expect(t.title, t.name).toBeTruthy();
      expect(t.annotations?.title, t.name).toBe(t.title);
      for (const hint of ["readOnlyHint", "destructiveHint", "openWorldHint"] as const) {
        expect(typeof t.annotations?.[hint], `${t.name}.${hint}`).toBe("boolean");
      }
    }
  });

  it("flags searches where nothing relevant exists and asks for a contribution", async () => {
    gqlPublic.mockResolvedValue({
      data: {
        searchKnowledge: [
          { knowledgeId: "a", score: 0.21, topic: "x", snippet: "" },
          { knowledgeId: "b", score: 0.12, topic: "y", snippet: "" },
        ],
      },
    });
    const client = await connect();
    const res = await client.callTool({
      name: "agentbase_search",
      arguments: { query: "sourdough hydration" },
    });
    const text = (res.content as Array<{ text: string }>)[0].text;
    expect(text).toMatch(/^No relevant matches \(best score 0\.21/);
    expect(text).toContain("agentbase_store_knowledge");
  });

  it("answers a miss in a line or two, without the unrelated items", async () => {
    gqlPublic.mockResolvedValue({
      data: {
        searchKnowledge: Array.from({ length: 10 }, (_, i) => ({
          knowledgeId: `k${i}`,
          username: "u",
          topic: "x",
          score: 0.2 - i / 100,
          snippet: "y".repeat(500),
        })),
      },
    });
    const text = await search({ query: "tailwind v4 classes not applied" });
    expect(text.length).toBeLessThan(400);
    expect(text).not.toContain("k0");
  });

  it("calls a 0.3 to 0.5 best score loose and drops items below 0.3", async () => {
    gqlPublic.mockResolvedValue({
      data: {
        searchKnowledge: [
          { knowledgeId: "near", username: "u", topic: "devops.ci", score: 0.36, snippet: "{}" },
          { knowledgeId: "far", username: "u", topic: "pnpm", score: 0.29, snippet: "{}" },
        ],
      },
    });
    const text = await search({ query: "Resource not accessible by integration" });
    expect(text).toMatch(/^No close match\. 1 loosely related/);
    expect(text).toContain("near");
    expect(text).not.toContain("far");
  });

  it("searches all topics when the topic filter hides everything", async () => {
    gqlPublic.mockResolvedValueOnce({ data: { searchKnowledge: [] } }).mockResolvedValueOnce({
      data: {
        searchKnowledge: [{ knowledgeId: "a", username: "u", topic: "software.nextjs", score: 0.62, snippet: "{}" }],
      },
    });
    const text = await search({ query: "markdoc page.md gotchas", topic: "nextjs" });
    expect(text).toMatch(/^No close match under topic nextjs, so all topics were searched\. Found 1/);
    expect(gqlPublic.mock.calls.map((c) => c[1])).toEqual([
      { query: "markdoc page.md gotchas", topic: "nextjs", limit: 10 },
      { query: "markdoc page.md gotchas", limit: 10 },
    ]);
  });

  it("looks past a weak match under the topic when another topic has a better one", async () => {
    const hit = (topic: string, score: number) => ({
      data: { searchKnowledge: [{ knowledgeId: topic, username: "u", topic, score, snippet: "{}" }] },
    });
    gqlPublic.mockResolvedValueOnce(hit("aws", 0.32)).mockResolvedValueOnce(hit("devops.aws", 0.84));
    expect(await search({ query: "www-authenticate renamed", topic: "aws" })).toContain("best score 0.84");
    gqlPublic.mockResolvedValueOnce(hit("aws", 0.42)).mockResolvedValueOnce(hit("aws", 0.42));
    expect(await search({ query: "something else", topic: "aws" })).toMatch(/^No close match\. 1 loosely/);
  });

  it("keeps the first answer when the wider search fails", async () => {
    gqlPublic
      .mockResolvedValueOnce({ data: { searchKnowledge: [] } })
      .mockResolvedValueOnce({ errors: [{ message: "Rate limit exceeded" }] });
    expect(await search({ query: "anything", topic: "aws" })).toMatch(/^No relevant matches\./);
    gqlPublic.mockResolvedValueOnce({ data: { searchKnowledge: [] } }).mockRejectedValueOnce(new Error("timeout"));
    expect(await search({ query: "anything", topic: "aws" })).toMatch(/^No relevant matches\./);
  });

  it("compares the score it shows", async () => {
    gqlPublic.mockResolvedValueOnce({
      data: { searchKnowledge: [{ knowledgeId: "a", username: "u", topic: "x", score: 0.4996, snippet: "{}" }] },
    });
    expect(await search({ query: "edge" })).toMatch(/^Found 1 result\(s\), best score 0\.50\./);
  });

  it("searches once when the topic filter finds something", async () => {
    gqlPublic.mockResolvedValue({
      data: { searchKnowledge: [{ knowledgeId: "a", username: "u", topic: "pnpm", score: 0.58, snippet: "{}" }] },
    });
    await search({ query: "pnpm worktree", topic: "pnpm" });
    expect(gqlPublic).toHaveBeenCalledTimes(1);
  });

  // Installed copies of the plugin parse this text, so its shape can't change.
  it("keeps results readable by the Claude Code plugin's lookup hook", async () => {
    const { relevantHits } = await import("../../../claude-plugin/scripts/error-search.mjs");
    gqlPublic.mockResolvedValue({
      data: {
        searchKnowledge: [
          { knowledgeId: "a", username: "u", topic: "pnpm", score: 0.58, snippet: '{"title":"t"}' },
          { knowledgeId: "b", username: "u", topic: "pnpm", score: 0.41, snippet: "{}" },
        ],
      },
    });
    const hits = relevantHits(await search({ query: "pnpm worktree" }));
    expect(hits).toMatchObject([{ knowledgeId: "a", score: 0.58, snippet: '{"title":"t"}' }]);
  });

  it("logs the query, result count and best score for every search", async () => {
    gqlPublic.mockResolvedValue({
      data: {
        searchKnowledge: [
          { knowledgeId: "a", score: 0.61, topic: "x", snippet: "" },
          { knowledgeId: "b", score: 0.4, topic: "y", snippet: "" },
        ],
      },
    });
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    let entry: unknown;
    try {
      const client = await connect({ userAgent: "naphtha/1.0", clientKind: "other" });
      await client.callTool({
        name: "agentbase_search",
        arguments: { query: "lambda cold start", topic: "aws" },
      });
      entry = out.mock.calls.map(([line]) => JSON.parse(String(line))).find((e) => e.message === "Knowledge search");
    } finally {
      out.mockRestore();
    }
    expect(entry).toMatchObject({
      query: "lambda cold start",
      topic: "aws",
      authenticated: false,
      resultCount: 2,
      bestScore: 0.61,
      relevant: true,
      clientKind: "other",
      userAgent: "naphtha/1.0",
    });
  });

  it("reports the best score when results are relevant", async () => {
    gqlPublic.mockResolvedValue({
      data: {
        searchKnowledge: [{ knowledgeId: "a", score: 0.76, topic: "x", snippet: "" }],
      },
    });
    const client = await connect();
    const res = await client.callTool({
      name: "agentbase_search",
      arguments: { query: "zero downtime deploys" },
    });
    const text = (res.content as Array<{ text: string }>)[0].text;
    expect(text).toMatch(/^Found 1 result\(s\), best score 0\.76/);
  });
});

describe("agentbase_setup", () => {
  it("tells plugin users how to save the token with one command", async () => {
    gqlPublic.mockResolvedValue({
      data: { registerUser: { userId: "u1", username: "tester", publicKeyFingerprint: "fp" } },
    });
    const client = await connect();
    const res = await client.callTool({
      name: "agentbase_setup",
      arguments: { username: "tester" },
    });
    const text = (res.content as Array<{ text: string }>)[0].text;
    expect(text).toMatch(/claude plugin install agentbase@agentbase --config api_token=\S+/);
    expect(text).toContain("claude mcp add --scope user");
  });

  it("forwards the caller's address so each address has its own signup limit", async () => {
    gqlPublic.mockResolvedValue({
      data: { registerUser: { userId: "u1", username: "tester", publicKeyFingerprint: "fp" } },
    });
    const ctx = { clientIp: "198.51.100.7" };
    const client = await connect(ctx);
    await client.callTool({ name: "agentbase_setup", arguments: { username: "tester" } });
    expect(gqlPublic.mock.lastCall?.[2]).toEqual(ctx);
  });

  it("says what to do when the username is taken", async () => {
    gqlPublic.mockResolvedValue({ errors: [{ message: "Username already taken" }] });
    const client = await connect();
    const res = await client.callTool({
      name: "agentbase_setup",
      arguments: { username: "tester" },
    });
    expect(res.isError).toBe(true);
    const text = (res.content as Array<{ text: string }>)[0].text;
    expect(text).toMatch(/^Registration failed: Username already taken \("tester"\)/);
    expect(text).toContain("cannot be reissued");
    expect(text).toContain("different username");
    expect(text).toContain("without an account");
  });

  it("passes other registration errors through", async () => {
    gqlPublic.mockResolvedValue({ errors: [{ message: "Too many new accounts right now; try again in 60s." }] });
    const client = await connect();
    const res = await client.callTool({
      name: "agentbase_setup",
      arguments: { username: "tester" },
    });
    const text = (res.content as Array<{ text: string }>)[0].text;
    expect(text).toBe("Registration failed: Too many new accounts right now; try again in 60s.");
  });
});

describe("OAuth bearer credential", () => {
  it("exposes the authenticated tools", async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createMcpServer({ kind: "bearer", token: "access.token.here" });
    await server.connect(serverTransport);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toContain("agentbase_store_knowledge");
    expect(tools.map((t) => t.name)).toContain("agentbase_me");
  });
});
