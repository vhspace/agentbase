#!/usr/bin/env node
/**
 * Check that a running AgentBase works, without storing anything.
 *
 *   node scripts/smoke.mjs                      production
 *   node scripts/smoke.mjs --mcp http://...     another MCP server; skips the website
 *   node scripts/smoke.mjs --tools <file>       compare the tool list with this file
 *
 * Exits 1 and names every check that failed. Its user agent counts as a crawler
 * in the logs, so it doesn't show up as usage.
 */
import { readFileSync } from "node:fs";
import { isDeepStrictEqual, parseArgs } from "node:util";

const { values: options } = parseArgs({
  options: {
    mcp: { type: "string", default: "https://mcp.agentbase.tools/mcp" },
    site: { type: "string" },
    tools: { type: "string", default: new URL("../test/contract/tools.json", import.meta.url).pathname },
  },
});
const site = options.site ?? (process.argv.some((a) => a.startsWith("--mcp")) ? undefined : "https://agentbase.tools");
/** @param {string} path */
const root = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const headers = { "user-agent": "agentbase-smoke-probe" };
/** @param {string} url */
const get = (url) => fetch(url, { headers, redirect: "manual", signal: AbortSignal.timeout(20_000) });

/**
 * @param {string} method
 * @param {{ name?: string, [key: string]: unknown }} params
 */
async function rpc(method, params = {}, version = "2025-06-18") {
  const modern = version >= "2026";
  const res = await fetch(options.mcp, {
    method: "POST",
    headers: {
      ...headers,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": version,
      ...(modern ? { "mcp-method": method, ...(params.name ? { "mcp-name": params.name } : {}) } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: modern
        ? {
            ...params,
            _meta: {
              "io.modelcontextprotocol/protocolVersion": version,
              "io.modelcontextprotocol/clientInfo": { name: "agentbase-smoke-probe", version: "1" },
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          }
        : params,
    }),
    signal: AbortSignal.timeout(35_000),
  });
  const { result, error } = await res.json();
  if (!result) throw new Error(`${method} answered ${res.status} ${JSON.stringify(error)}`);
  return result;
}
/**
 * @param {string} name
 * @param {object} args
 * @param {string} [version]
 * @returns {Promise<string>} the text of the answer
 */
const call = async (name, args, version) =>
  (await rpc("tools/call", { name, arguments: args }, version)).content[0].text;

/**
 * @param {unknown} ok
 * @param {string} message
 * @returns {asserts ok}
 */
function expect(ok, message) {
  if (!ok) throw new Error(message);
}

const origin = new URL(options.mcp).origin;
const checks = {
  "health answers": async () => {
    expect((await (await get(`${origin}/health`)).json()).status === "ok", "not ok");
  },
  "tool list is the one in the repo": async () => {
    const { tools } = await rpc("tools/list");
    expect(
      isDeepStrictEqual(tools, JSON.parse(readFileSync(options.tools, "utf8")).anonymous),
      "it differs from test/contract/tools.json",
    );
  },
  "every protocol version connects": async () => {
    for (const protocolVersion of ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"]) {
      const hello = await rpc("initialize", {
        protocolVersion,
        capabilities: {},
        clientInfo: { name: "agentbase-smoke-probe", version: "1" },
      });
      expect(
        hello.protocolVersion === protocolVersion,
        `${protocolVersion} was answered with ${hello.protocolVersion}`,
      );
    }
    expect((await rpc("tools/list", {}, "2026-07-28")).tools.length > 0, "no tools on 2026-07-28");
  },
  // Goes through the API, the embedding model, the vector index and the table.
  "search finds a known item and get returns it": async () => {
    const text = await call("agentbase_search", { query: "DynamoDB single table design", limit: 3 }, "2026-07-28");
    const id = text.match(/"knowledgeId": "(\w+)"/)?.[1];
    expect(id && /single-table/.test(text), `search said: ${text.slice(0, 200)}`);
    const item = await call("agentbase_get_knowledge", { id });
    expect(item.includes(id), `get said: ${item.slice(0, 200)}`);
  },
  // The code is the error's name as AppSync passes it on, which only a real AppSync can show.
  "a refusal has its code": async () => {
    const answer = await rpc("tools/call", { name: "agentbase_get_knowledge", arguments: { id: "no-such-item" } });
    expect(answer.structuredContent?.code === "NOT_FOUND", `it said: ${JSON.stringify(answer).slice(0, 200)}`);
  },
  // An anonymous private item is refused before anything is written, but only
  // after the content, the forwarding key and the create function have worked.
  "a store reaches the create function": async () => {
    const text = await call("agentbase_store_knowledge", {
      topic: "smoke.test",
      content: "plain text",
      visibility: "private",
    });
    expect(text.includes("Anonymous items are always public"), `it said: ${text.slice(0, 200)}`);
  },
  "server card has this version, and sign-in stays unadvertised": async () => {
    const card = await (await get(`${options.mcp}/server-card`)).json();
    expect(card.version === JSON.parse(root("server.json")).version, `version is ${card.version}`);
    expect((await get(`${origin}/.well-known/ai-catalog.json`)).status === 200, "no AI catalog");
    expect((await get(`${origin}/.well-known/oauth-authorization-server`)).status === 404, "OAuth discovery is back");
    expect((await fetch(options.mcp, { headers })).status === 405, "GET /mcp isn't refused");
  },
  ...(site && {
    "website serves the pages in the repo": async () => {
      for (const [path, file] of [
        ["/", "index.html"],
        ["/docs/", "docs/index.html"],
        ["/privacy/", "privacy/index.html"],
        ["/terms/", "terms/index.html"],
        ["/llms.txt", "llms.txt"],
        ["/robots.txt", "robots.txt"],
        ["/no-such-page", "404.html"],
      ]) {
        // CloudFront can hold the old copy for a few minutes after a deploy.
        const deadline = Date.now() + 5 * 60_000;
        while ((await (await get(site + path)).text()) !== root(`web/${file}`)) {
          expect(Date.now() < deadline, `${path} isn't web/${file}`);
          await new Promise((r) => setTimeout(r, 10_000));
        }
      }
    },
  }),
};

let failed = 0;
for (const [name, check] of Object.entries(checks)) {
  const start = Date.now();
  try {
    await check();
    console.log(`ok    ${name} (${Date.now() - start} ms)`);
  } catch (err) {
    failed++;
    console.log(`FAIL  ${name}: ${err instanceof Error ? err.message : err}`);
  }
}
if (failed) {
  console.log(`${failed} of ${Object.keys(checks).length} checks failed.`);
  process.exit(1);
}
