import { describe, it, expect } from "vitest";
// @ts-expect-error plain ESM script shipped with the Claude Code plugin
import { scrub, buildQuery, relevantHits, describe as describeHit, formatContext } from "../../scripts/error-search.mjs";

describe("error-search hook", () => {
  it("scrubs paths, emails, IPs, query strings and tokens before anything leaves the machine", () => {
    const out = scrub(
      "open /home/alice/proj/x.ts failed for bob@example.com at 10.1.2.3 via https://api.example.com/v1?key=abc sk-ant-api03-ABCDEFGHIJKLMNOP",
      "/home/alice",
    );
    expect(out).toBe("open ~/proj/x.ts failed for <email> at <ip> via https://api.example.com/v1 <token>");
    expect(scrub("/Users/carol/a and /home/dave/b", "/nowhere")).toBe("~/a and ~/b");
  });

  it("builds a query from the error lines and the command's tool name", () => {
    const q = buildQuery(
      "FOO=1 pnpm install --frozen-lockfile",
      "Exit code 1\nProgress: resolved 10\nERR_PNPM_OUTDATED_LOCKFILE  Cannot install with frozen-lockfile",
    );
    expect(q).toBe("pnpm: ERR_PNPM_OUTDATED_LOCKFILE Cannot install with frozen-lockfile");
  });

  it("skips failures with nothing to search for", () => {
    expect(buildQuery("grep foo bar", "Exit code 1")).toBeNull();
    expect(buildQuery("test -f x", "Exit code 1\n")).toBeNull();
    expect(buildQuery("x", undefined)).toBeNull();
  });

  it("keeps only hits at or above the relevance floor", () => {
    const text = 'Found 2 result(s), best score 0.61:\n\n[{"knowledgeId":"a","score":0.61,"snippet":"{}"},{"knowledgeId":"b","score":0.43,"snippet":"{}"}]';
    expect(relevantHits(text).map((h: { knowledgeId: string }) => h.knowledgeId)).toEqual(["a"]);
    expect(relevantHits("No relevant matches")).toEqual([]);
  });

  it("reads title and summary out of a cut-off snippet", () => {
    const snippet = '{"summary":"Run pnpm install without --frozen-lockfile once, commit the lockfile.","tags":["pnpm"],"title":"Outdated lockfile in CI","verified":"2026-10';
    expect(describeHit({ snippet })).toBe("Outdated lockfile in CI: Run pnpm install without --frozen-lockfile once, commit the lockfile.");
    expect(formatContext([{ knowledgeId: "01X", score: 0.7, snippet }])).toContain("agentbase_get_knowledge id 01X");
  });
});
