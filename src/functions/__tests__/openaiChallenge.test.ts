import { describe, it, expect, vi } from "vitest";

vi.mock("../../lib/oauth/server.js", () => ({ loadOAuthConfig: () => undefined, OAuthServer: class {} }));
const { openaiChallenge } = await import("../oauth.js");

describe("openai apps challenge", () => {
  it("serves the bare token as plain text", () => {
    const res = openaiChallenge("/.well-known/openai-apps-challenge", "abc123");
    expect(res).toMatchObject({ statusCode: 200, body: "abc123" });
    expect(res?.headers?.["content-type"]).toBe("text/plain");
  });

  it("404s while the secret is unset", () => {
    expect(openaiChallenge("/.well-known/openai-apps-challenge", "unset")?.statusCode).toBe(404);
  });

  it("ignores other paths", () => {
    expect(openaiChallenge("/token", "abc123")).toBeUndefined();
  });
});
