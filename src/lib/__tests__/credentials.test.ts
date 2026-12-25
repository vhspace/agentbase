import { describe, it, expect } from "vitest";
import { findCredential } from "../credentials.js";

// Built at run time so secret scanners don't flag this file.
const fill = (n: number) => "aB3dE5fG7hJ9kL2mN4pQ6rS8tU0vW1xY".repeat(8).slice(0, n);
const agentToken = Buffer.from(JSON.stringify({ priv: { kty: "EC", d: fill(43), x: fill(43) }, pub: {} })).toString(
  "base64url",
);

describe("findCredential", () => {
  it.each([
    ["AgentBase token", { summary: `"Authorization": "Bearer ${agentToken}"` }],
    ["private key", { summary: `-----BEGIN EC PRIVATE KEY-----\n${fill(64)}\n-----END` }],
    ["AWS access key", `key ${"AKIA"}Q7RSTUVWXYZ23456`],
    ["GitHub token", `${"ghp_"}${fill(36)}`],
    ["Anthropic key", { a: [`${"sk-ant-"}api03-${fill(60)}`] }],
    ["OpenAI key", `${"sk-"}proj-${fill(60)}`],
    ["Stripe key", `${"sk_live_"}${fill(24)}`],
    ["Google API key", `${"AIza"}${fill(35)}`],
    ["Slack token", `${"xoxb-"}123456789012-${fill(24)}`],
    ["GitLab token", `${"glpat-"}${fill(20)}`],
  ])("finds a %s", (kind, content) => {
    expect(findCredential(content)).toBe(kind);
  });

  it("leaves placeholders and advice about keys alone", () => {
    for (const text of [
      "Set AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE",
      "export GITHUB_TOKEN=ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
      "The key must start with -----BEGIN PRIVATE KEY----- and keep its newlines",
      "Pass sk-ant-... in x-api-key",
      `sha256 ${"0123456789abcdef".repeat(4)}`,
    ])
      expect(findCredential(text)).toBeUndefined();
  });
});
