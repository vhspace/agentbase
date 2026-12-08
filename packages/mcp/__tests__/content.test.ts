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
