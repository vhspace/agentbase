import { describe, it, expect } from "vitest";
import { classifyClient } from "../src/clientKind.js";

describe("classifyClient", () => {
  it.each([
    ["Claude-User", undefined, "agent"],
    ["Claude-User", "claude-code", "agent"],
    ["codex-mcp-client/0.169.0-alpha.11.1", undefined, "agent"],
    ["coda-agent-runtime", undefined, "agent"],
    ["node", "glama", "crawler"],
    ["FixterMonitoring/1.0 (+https://fixter.dev)", "fixter-monitoring", "crawler"],
    ["SentinelOracle/0.1 (+https://glimind.com/opt-out; liveness-only, never invokes tools)", undefined, "crawler"],
    ["histor/0.12.0 (+https://histor.modelmarket.dev/#crawler; read-only: discover + tools/list)", undefined, "crawler"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 16_4 like Mac OS X)", undefined, "crawler"],
    ["BrickBlueBot/0.1 (+https://brick.blue/bot)", undefined, "crawler"],
    ["python-httpx/0.28.1", undefined, "library"],
    ["curl/8.5.0", undefined, "library"],
    ["Bun/1.4.2", undefined, "library"],
    [undefined, undefined, "library"],
    ["mcp4copilot-probe/0.1 (+https://mcp4copilot.dev/about/probe)", undefined, "crawler"],
    ["claude-code/2.1.337 (sdk-cli)", undefined, "agent"],
    ["mcp-geo-measurement/1.0 (academic network measurement; read-only search calls)", undefined, "crawler"],
    ["naphtha/1.0", undefined, "other"],
    ["roi-agent/0.1", "roi", "other"],
  ])("%s / %s -> %s", (ua, name, kind) => {
    expect(classifyClient(ua, name)).toBe(kind);
  });
});
