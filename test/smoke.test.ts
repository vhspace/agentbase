import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startStack, type Stack } from "./stack/index.js";

// scripts/smoke.mjs runs against production after every deploy, so check here
// that it passes on a working server, stores nothing, and notices breakage.

let stack: Stack;
beforeAll(async () => {
  stack = await startStack();
  await stack.call("agentbase_store_knowledge", {
    topic: "devops.aws",
    content: JSON.stringify({
      title: "DynamoDB single-table design principles",
      summary: "One table design for every entity.",
    }),
  });
});
afterAll(() => stack.close());

const smoke = (...args: string[]) =>
  new Promise<{ code: number; output: string }>((resolve) => {
    const script = fileURLToPath(new URL("../scripts/smoke.mjs", import.meta.url));
    execFile(process.execPath, [script, "--mcp", stack.mcpUrl, ...args], (err, stdout, stderr) =>
      resolve({ code: err ? Number(err.code) : 0, output: stdout + stderr }),
    );
  });

it("passes on a working server and stores nothing", async () => {
  const items = async () => (await stack.rows()).filter((r) => !String(r.pk).startsWith("ratelimit#"));
  const before = await items();
  expect(await smoke()).toEqual({ code: 0, output: expect.not.stringContaining("FAIL") });
  expect(await items()).toEqual(before);
});

it("fails when the live tool list isn't the expected one", async () => {
  const dir = mkdtempSync(join(tmpdir(), "smoke-"));
  writeFileSync(join(dir, "tools.json"), '{"anonymous":[]}');
  const { code, output } = await smoke("--tools", join(dir, "tools.json"));
  rmSync(dir, { recursive: true });
  expect(code).toBe(1);
  expect(output).toContain("FAIL  tool list");
});

it("fails when search or the table is down", async () => {
  await stack.stopTable();
  const { code, output } = await smoke();
  expect(code).toBe(1);
  expect(output).toContain("FAIL  search finds a known item");
});
