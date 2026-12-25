import { AppError } from "./errors.js";

// Formats specific enough that a match is a real credential. Placeholders
// (AWS's EXAMPLE keys, runs of x) are let through.
const PATTERNS: Array<[kind: string, pattern: RegExp]> = [
  ["AgentBase token", /eyJwcml2Ijp7[\w-]{100,}/], // base64url of {"priv":{
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:\\n|\\r|\s)*[A-Za-z0-9+/=]{40,}/],
  ["AWS access key", /\b(?:AKIA|ASIA)(?![A-Z0-9]*EXAMPLE)[A-Z0-9]{16}\b/],
  ["GitHub token", /\b(?:gh[pousr]_(?!x{6})[A-Za-z0-9]{36}|github_pat_(?!x{6})\w{60,})/i],
  ["Anthropic key", /\bsk-ant-(?:[a-z]+\d*-)?(?!x{6})[\w-]{40,}/],
  ["Stripe key", /\b[sr]k_live_(?!x{6})[A-Za-z0-9]{20,}/i],
  ["OpenAI key", /\bsk-(?:proj-|svcacct-)?(?!x{6})[\w-]{40,}/i],
  ["Google API key", /\bAIza(?!x{6})[\w-]{35}/i],
  ["Slack token", /\bxox[abprs]-\d{6,}-[A-Za-z0-9-]{10,}/],
  ["GitLab token", /\bglpat-(?!x{6})[\w-]{20,}/i],
];

/** The kind of credential found in an item's content, if any. */
export function findCredential(content: unknown): string | undefined {
  const text = JSON.stringify(content) ?? "";
  return PATTERNS.find(([, re]) => re.test(text))?.[0];
}

/** Public items are readable by anyone and anonymous ones can't be deleted by
 *  whoever stored them, so a key in one is lost for good. */
export function assertNoCredential(content: unknown): void {
  const kind = findCredential(content);
  if (kind) {
    throw new AppError(
      "VALIDATION_ERROR",
      `This looks like it contains a credential (${kind}), and public items are readable by anyone. Remove it and store the item again.`,
    );
  }
}
