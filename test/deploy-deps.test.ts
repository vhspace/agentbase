import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const json = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));

// Packages under nodejs.install are not bundled: npm fetches them while
// deploying, at the version the root package.json names ("*" if it names none).
// A range would let production run a release these tests never saw.
describe("packages installed at deploy time", () => {
  const infra = readFileSync(new URL("../infra/mcp.ts", import.meta.url), "utf8");
  const list = infra.match(/\binstall:\s*\[([^\]]*)\]/)?.[1] ?? "";
  const packages = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);

  it.each(packages)("%s is pinned to the version under test", (name) => {
    const tested = json(`../packages/mcp/node_modules/${name}/package.json`).version;
    expect(json("../package.json").dependencies[name]).toBe(tested);
  });
});
