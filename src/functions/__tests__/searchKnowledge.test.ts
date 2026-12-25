import { describe, expect, it } from "vitest";
import { snippetOf } from "../resolvers/searchKnowledge.js";

describe("snippetOf", () => {
  it("puts the title first so a long summary can't push it past the cut", () => {
    const snippet = snippetOf({ summary: "s".repeat(600), tags: ["a"], title: "Lambda URLs rename a header" });
    expect(snippet).toHaveLength(500);
    expect(snippet.startsWith('{"title":"Lambda URLs rename a header","summary":"sss')).toBe(true);
  });

  it("leaves content without a title as it was stored", () => {
    expect(snippetOf({ fact: "x" })).toBe('{"fact":"x"}');
    expect(snippetOf("plain text")).toBe('"plain text"');
  });
});
