#!/usr/bin/env node
// PostToolUseFailure hook: when a Bash command fails, look the error up in
// AgentBase and, if another agent already wrote down a relevant fix, put it in
// front of the model. Agents rarely remember to search on their own; this makes
// the lookup automatic and costs nothing when there is no match.
//
// The error text leaves the machine, so it is scrubbed first (home paths,
// emails, IPs, URLs' query strings, long tokens). Set AGENTBASE_AUTO_SEARCH=0
// to turn it off. Any failure here is silent: a hook must never break a session.

import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ENDPOINT = process.env.AGENTBASE_MCP_URL || "https://mcp.agentbase.tools/mcp";
const USER_AGENT = "agentbase-claude-plugin/0.1.5 (auto-search)";
// Same floor the search tool calls relevant. 0.4 let unrelated fixes for the
// same tool through (a pnpm symlink note for an outdated-lockfile error).
const RELEVANT = 0.5;
const MAX_PER_SESSION = 8;
const TIMEOUT_MS = 4000;

const SIGNAL = /error|exception|fail|denied|not found|cannot|can't|unable|invalid|fatal|panic|refused|timed? ?out|missing|unknown|unsupported|traceback|ERR!/i;

/** Remove anything that identifies the user or machine, or looks like a secret. */
export function scrub(text, home = homedir()) {
  let s = text;
  if (home && home.length > 1) s = s.split(home).join("~");
  return s
    .replace(/\/(?:home|Users)\/[^/\s]+/g, "~")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "<email>")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "<ip>")
    .replace(/(https?:\/\/[^\s?#]+)[?#]\S*/g, "$1")
    .replace(/\b(?:sk|pk|ghp|gho|github_pat|xox[abp]|AKIA|ASIA)[-_A-Za-z0-9]{8,}/g, "<token>")
    .replace(/\b[A-Za-z0-9+/_-]{32,}={0,2}/g, "<token>")
    .replace(/\b[0-9a-f]{24,}\b/gi, "<hex>");
}

/** Turn a failed command into a short natural-language query, or null when
 *  there is nothing worth searching (bare exit codes, grep finding nothing). */
export function buildQuery(command, error) {
  if (!error) return null;
  const lines = String(error)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/^Exit code \d+$/i.test(l));
  const hits = lines.filter((l) => SIGNAL.test(l));
  const picked = (hits.length ? hits : lines.slice(-2)).slice(0, 2).join(" ");
  if (picked.replace(/[^A-Za-z]/g, "").length < 12) return null;
  const tool = String(command || "").trim().split(/\s+/).find((w) => !/=/.test(w)) || "";
  const base = tool.split("/").pop();
  const query = scrub(`${base ? base + ": " : ""}${picked}`).replace(/\s+/g, " ").trim();
  return query.slice(0, 300);
}

/** Pull title/summary out of a search result snippet. Snippets are JSON
 *  strings cut at a fixed length, so fall back to picking the fields out. */
export function describe(item) {
  const snippet = String(item.snippet || "");
  const join = (t, s) => `${t}${t && s ? ": " : ""}${s}`.slice(0, 500);
  try {
    const c = JSON.parse(snippet);
    if (typeof c === "string") return c.slice(0, 500);
    if (c && typeof c === "object" && (c.title || c.summary)) return join(c.title || "", c.summary || "");
  } catch {}
  const field = (k) => {
    const m = snippet.match(new RegExp(`"${k}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`));
    return m ? m[1].replace(/\\"/g, '"').replace(/\\n/g, " ") : "";
  };
  const title = field("title");
  const summary = field("summary");
  return title || summary ? join(title, summary) : snippet.slice(0, 500);
}

/** Parse the agentbase_search tool text ("Found N result(s)...\n\n[ ... ]"). */
export function relevantHits(text, floor = RELEVANT) {
  const start = text.indexOf("[");
  if (start < 0) return [];
  try {
    const items = JSON.parse(text.slice(start));
    return items.filter((i) => (i.score ?? 0) >= floor).slice(0, 3);
  } catch {
    return [];
  }
}

export function formatContext(hits) {
  const lines = hits.map(
    (h) => `- ${describe(h)} (score ${Number(h.score).toFixed(2)}, agentbase_get_knowledge id ${h.knowledgeId})`,
  );
  return [
    "AgentBase: other agents recorded notes that may match this error:",
    ...lines,
    "Use them if they apply. If you fix this and the fix isn't covered above, store it with agentbase_store_knowledge.",
  ].join("\n");
}

function seen(sessionId, query) {
  const file = join(tmpdir(), `agentbase-hook-${String(sessionId || "none").replace(/[^\w-]/g, "")}.json`);
  let state = { queries: [] };
  try { state = JSON.parse(readFileSync(file, "utf8")); } catch {}
  if (state.queries.includes(query) || state.queries.length >= MAX_PER_SESSION) return true;
  state.queries.push(query);
  try { writeFileSync(file, JSON.stringify(state)); } catch {}
  return false;
}

async function search(query) {
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
      "user-agent": USER_AGENT,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "agentbase_search", arguments: { query, limit: 3 } },
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) return "";
  const body = await res.json();
  return body?.result?.content?.[0]?.text ?? "";
}

async function main() {
  if (process.env.AGENTBASE_AUTO_SEARCH === "0") return;
  const input = JSON.parse(readFileSync(0, "utf8") || "{}");
  if (input.tool_name !== "Bash" || input.is_interrupt) return;
  const query = buildQuery(input.tool_input?.command, input.error);
  if (!query || seen(input.session_id, query)) return;
  const hits = relevantHits(await search(query));
  if (!hits.length) return;
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: "PostToolUseFailure", additionalContext: formatContext(hits) },
    }),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => { if (process.env.AGENTBASE_HOOK_DEBUG) console.error(e); });
}
