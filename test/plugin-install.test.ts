import { execFileSync, spawn } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { type Stack, startStack } from "./stack/index.js";

// The Claude Code plugin as people get it: the folder the marketplace points
// at, copied somewhere empty, nothing installed, hooks run by a shell.

const repo = fileURLToPath(new URL("..", import.meta.url));
const plugin = mkdtempSync(join(tmpdir(), "agentbase-plugin-"));
const json = (path: string, root = plugin) => JSON.parse(readFileSync(join(root, path), "utf8"));
const { source } = json(".claude-plugin/marketplace.json", repo).plugins[0];

const files = execFileSync("git", ["ls-files"], { cwd: join(repo, source), encoding: "utf8" })
  .trim()
  .split("\n");

let stack: Stack;
beforeAll(async () => {
  for (const file of files) {
    cpSync(join(repo, source, file), join(plugin, file), { force: true });
  }
  stack = await startStack();
  await stack.call("agentbase_store_knowledge", {
    topic: "devops.pnpm",
    content: JSON.stringify({
      title: "ERR_PNPM_OUTDATED_LOCKFILE Cannot install with frozen-lockfile",
      summary: "Commit the lockfile.",
    }),
  });
});
afterAll(async () => {
  await stack.close();
  rmSync(plugin, { recursive: true, force: true });
});

/** Run an event's hook the way Claude Code does. */
function hook(event: string, input: unknown = {}, endpoint = stack.mcpUrl, settings: Record<string, string> = {}) {
  const { command } = json("hooks/hooks.json").hooks[event][0].hooks[0];
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn("sh", ["-c", command], {
      cwd: tmpdir(),
      env: {
        PATH: process.env.PATH,
        HOME: plugin,
        TMPDIR: plugin,
        CLAUDE_PLUGIN_ROOT: plugin,
        AGENTBASE_MCP_URL: endpoint,
        ...settings,
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d;
    });
    child.stderr.on("data", (d) => {
      stderr += d;
    });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    // A hook that has nothing to do can be gone before it has read its input.
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(input));
  });
}
const failure = (error: string, session_id: string) => ({
  tool_name: "Bash",
  tool_input: { command: "pnpm install" },
  error,
  session_id,
});
const silent = { code: 0, stdout: "", stderr: "" };

it("reminds the agent at the start of a session", async () => {
  const { code, stdout } = await hook("SessionStart");
  expect(code).toBe(0);
  expect(stdout).toContain("agentbase_search");
});

it("looks a failed command up and hands over the stored fix", async () => {
  const { code, stdout } = await hook(
    "PostToolUseFailure",
    failure("Exit code 1\nERR_PNPM_OUTDATED_LOCKFILE  Cannot install with frozen-lockfile", "a"),
  );
  expect(code).toBe(0);
  expect(JSON.parse(stdout).hookSpecificOutput.additionalContext).toContain("Commit the lockfile.");
});

it("stays silent when nothing matches or the server is down", async () => {
  expect(await hook("PostToolUseFailure", failure("Exit code 1\nError: flux capacitor misaligned", "b"))).toEqual(
    silent,
  );
  const down = await hook(
    "PostToolUseFailure",
    failure("Exit code 1\nERR_PNPM_OUTDATED_LOCKFILE  Cannot install with frozen-lockfile", "c"),
    "http://127.0.0.1:9/mcp",
  );
  expect(down).toEqual(silent);
});

// README.md and the docs page promise both. The lookup sends error text off the machine.
it("sends nothing when switched off, and at most 8 lookups a session", async () => {
  const sent: string[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    sent.push(JSON.parse(body).params.arguments.query);
    res.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  const fail = (text: string, session: string, settings = {}) =>
    hook("PostToolUseFailure", failure(`Error: ${text}`, session), url, settings);
  try {
    expect(await fail("the widget exploded", "off", { AGENTBASE_AUTO_SEARCH: "0" })).toEqual(silent);
    expect(sent).toEqual([]);

    for (let i = 1; i <= 10; i++) await fail(`widget ${i} exploded`, "busy");
    expect(sent).toHaveLength(8);
    await fail("widget 1 exploded", "another");
    await fail("widget 1 exploded", "another");
    expect(sent.slice(8)).toEqual(["pnpm: Error: widget 1 exploded"]);
  } finally {
    server.close();
  }
});

// With a package.json and a pnpm lockfile beside it, Claude Code ends the
// install with "parts of it may not work".
it("ships only the plugin's own files", () => {
  expect([...new Set(files.map((file) => file.split("/")[0]))].sort()).toEqual([
    ".claude-plugin",
    "LICENSE",
    "hooks",
    "scripts",
    "skills",
  ]);
});

it("points every client at the same server and names its own version", () => {
  const { version, mcpServers } = json(".claude-plugin/plugin.json");
  const [{ url }] = json("server.json", repo).remotes;
  expect(mcpServers.agentbase.url).toBe(url);
  expect(json("openai-plugin/mcp.json", repo).mcpServers.agentbase.url).toBe(url);
  expect(readFileSync(join(plugin, "scripts/error-search.mjs"), "utf8")).toContain(
    `agentbase-claude-plugin/${version} `,
  );
  for (const skill of readdirSync(join(plugin, "skills"))) {
    expect(readFileSync(join(plugin, "skills", skill, "SKILL.md"), "utf8")).toMatch(
      new RegExp(`^---\\nname: ${skill}\\ndescription: \\S`),
    );
  }
});
