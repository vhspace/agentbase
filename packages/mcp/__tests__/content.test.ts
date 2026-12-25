import { describe, it, expect } from "vitest";
import { normalizeContent } from "../src/tools/knowledge.js";

describe("normalizeContent", () => {
  it("passes JSON through untouched", () => {
    const json = JSON.stringify({ title: "t", summary: "s" });
    expect(normalizeContent(json, "application/json")).toEqual({ content: json, contentType: "application/json" });
  });

  it("sends plain text as a JSON string, which AppSync accepts as AWSJSON", () => {
    const n = normalizeContent("Use --frozen-lockfile in CI", "application/json");
    expect(JSON.parse(n.content)).toBe("Use --frozen-lockfile in CI");
    expect(n.contentType).toBe("text/plain");
  });

  it("wraps almost-JSON instead of letting AppSync reject it", () => {
    const n = normalizeContent('{"title": "x",}', undefined);
    expect(JSON.parse(n.content)).toBe('{"title": "x",}');
    expect(n.contentType).toBe("text/plain");
  });
});

import { formatItem } from "../src/tools/knowledge.js";

describe("formatItem", () => {
  const base = {
    knowledgeId: "01X",
    topic: "mcp.auth",
    visibility: "public",
    userId: "anonymous",
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
  };

  it("leads with prose and lays out JSON content as lines, not a bare JSON object", () => {
    const text = formatItem({ ...base, content: JSON.stringify({ title: "T", summary: "S", tags: ["a", "b"] }) });
    expect(text.startsWith("Knowledge item 01X (topic mcp.auth")).toBe(true);
    expect(text).toContain("title: T\nsummary: S\ntags: a, b");
    expect(() => JSON.parse(text)).toThrow();
  });

  it("prints plain-text content as is", () => {
    expect(formatItem({ ...base, content: JSON.stringify("just text") })).toContain("\n\njust text");
  });
});
