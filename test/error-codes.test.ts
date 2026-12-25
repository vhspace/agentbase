import { readFileSync } from "node:fs";
import type { JWK } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decodeToken, signRequest } from "../packages/mcp/src/auth.js";
import { must } from "./must.js";
import { type Stack, startStack } from "./stack/index.js";

// Every refusal, with the message a client has always got and the code beside it: `errorType` in
// GraphQL, where AppSync puts the name of a resolver's error, and `structuredContent.code` in MCP.

let stack: Stack;
let token: string;
let keys: { privateKey: JWK; publicKey: JWK };
let privateId: string;
let othersId: string;
beforeAll(async () => {
  stack = await startStack();
  token = await stack.account("the-caller");
  keys = decodeToken(token);
  const other = await stack.account("somebody-else");
  const store = async (content: string, visibility: string) => {
    const args = { topic: "codes", content, visibility };
    return must((await stack.call("agentbase_store_knowledge", args, { token: other })).text.split(" ")[3]);
  };
  privateId = await store("theirs, private", "private");
  othersId = await store("theirs, public", "public");
  await stack.call("agentbase_store_knowledge", { topic: "codes", content: "stored before" });
});
afterAll(() => stack.close());

async function graphql(query: string, variables = {}, authorization?: string) {
  const { body } = await stack.graphql(
    query,
    variables,
    authorization ?? (await signRequest(keys.privateKey, keys.publicKey)),
  );
  return { code: body.errors?.[0]?.errorType, message: body.errors?.[0]?.message };
}
async function tool(name: string, args: Record<string, unknown>, bearer: string | undefined = token) {
  const { body } = await stack.rpc(
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    { token: bearer },
  );
  const { content, structuredContent, isError } = must(body.result);
  return { text: content?.[0]?.text, structuredContent, isError };
}

const CREATE = "mutation($input: CreateKnowledgeInput!) { createKnowledge(input: $input) { knowledgeId } }";
const UPDATE =
  "mutation($id: ID!, $input: UpdateKnowledgeInput!) { updateKnowledge(id: $id, input: $input) { topic } }";
const REGISTER = "mutation($input: RegisterUserInput!) { registerUser(input: $input) { userId } }";
const item = (fields = {}) => ({ input: { topic: "codes", contentType: "text/plain", content: '"x"', ...fields } });
const long = "x".repeat(257 * 1024);
const again = "This exact item was already stored recently; search for it instead of storing it again.";

describe("GraphQL", () => {
  it.each<[code: string, message: string, query: string, variables?: () => object]>([
    ["NOT_FOUND", "Knowledge item not found", '{ getKnowledge(id: "gone") { topic } }'],
    ["NOT_FOUND", "Knowledge item not found", 'mutation { deleteKnowledge(id: "gone") }'],
    ["NOT_FOUND", "Knowledge item not found", UPDATE, () => ({ id: "gone", input: {} })],
    [
      "FORBIDDEN",
      "Access denied to private knowledge item",
      "query($id: ID!) { getKnowledge(id: $id) { topic } }",
      () => ({ id: privateId }),
    ],
    ["FORBIDDEN", "Only the owner can update this item", UPDATE, () => ({ id: othersId, input: {} })],
    [
      "FORBIDDEN",
      "Only the owner can delete this item",
      "mutation($id: ID!) { deleteKnowledge(id: $id) }",
      () => ({ id: othersId }),
    ],
    [
      "VALIDATION_ERROR",
      "Topic must be 2-128 chars, lowercase alphanumeric, dots, and hyphens",
      CREATE,
      () => item({ topic: "Not A Topic" }),
    ],
    ["VALIDATION_ERROR", "Query cannot be empty", '{ searchKnowledge(query: " ") { topic } }'],
    ["VALIDATION_ERROR", "Unable to parse cursor", '{ listKnowledge(nextToken: "made up") { nextToken } }'],
    [
      "VALIDATION_ERROR",
      "The provided starting key is invalid",
      `{ listKnowledge(nextToken: "${Buffer.from('{"a":1}').toString("base64url")}") { nextToken } }`,
    ],
    [
      "VALIDATION_ERROR",
      'Invalid value type at entity path: "currentTask"',
      "mutation { updateMe(input: { currentTask: null }) { userId } }",
    ],
    [
      "VALIDATION_ERROR",
      "That username is reserved; choose a different one",
      REGISTER,
      () => ({ input: { username: "official", publicKey: "{}" } }),
    ],
    [
      "VALIDATION_ERROR",
      'Invalid value type at entity path: "longTermGoal"',
      REGISTER,
      () => ({
        input: {
          username: "no-goal",
          publicKey: JSON.stringify(keys.publicKey).replace(/"x":"./, '"x":"A'),
          longTermGoal: null,
        },
      }),
    ],
    ["PAYLOAD_TOO_LARGE", "Content exceeds 256KB limit", CREATE, () => item({ content: JSON.stringify(long) })],
    [
      "PAYLOAD_TOO_LARGE",
      "Query exceeds 10KB limit",
      "query($q: String!) { searchKnowledge(query: $q) { topic } }",
      () => ({ q: long }),
    ],
    [
      "PAYLOAD_TOO_LARGE",
      "currentTask exceeds 4KB limit",
      "mutation($t: String) { updateMe(input: { currentTask: $t }) { userId } }",
      () => ({ t: long }),
    ],
    ["RATE_LIMITED", again, CREATE, () => item({ content: '"stored before"' })],
  ])("answers %s: %s", async (code, message, query, variables) => {
    expect(await graphql(query, variables?.())).toEqual({ code, message: expect.stringContaining(message) });
  });

  it("tells an operation that needs an account from a token that is refused", async () => {
    const me = "{ me { userId } }";
    expect(await graphql(me, {}, "Bearer anonymous")).toEqual({ code: "AUTH_FAILED", message: "Not authenticated" });
    expect(await graphql(me, {}, "Bearer nonsense")).toEqual({
      code: "UnauthorizedException",
      message: "You are not authorized to make this call.",
    });
  });
});

describe("MCP tools", () => {
  it.each<[code: string, message: string, name: string, args: () => Record<string, unknown>]>([
    ["NOT_FOUND", "Error: Knowledge item not found", "agentbase_get_knowledge", () => ({ id: "gone" })],
    ["NOT_FOUND", "Error: Knowledge item not found", "agentbase_update_knowledge", () => ({ id: "gone" })],
    ["NOT_FOUND", "Error: Knowledge item not found", "agentbase_delete_knowledge", () => ({ id: "gone" })],
    [
      "FORBIDDEN",
      "Error: Access denied to private knowledge item",
      "agentbase_get_knowledge",
      () => ({ id: privateId }),
    ],
    ["VALIDATION_ERROR", "Error: Query cannot be empty", "agentbase_search", () => ({ query: " " })],
    ["VALIDATION_ERROR", "Error: Unable to parse", "agentbase_list_knowledge", () => ({ nextToken: "made up" })],
    [
      "VALIDATION_ERROR",
      'Registration failed: Username already taken ("the-caller").\nRetrying',
      "agentbase_setup",
      () => ({ username: "the-caller" }),
    ],
    [
      "PAYLOAD_TOO_LARGE",
      "Error: Content exceeds 256KB limit",
      "agentbase_store_knowledge",
      () => ({ topic: "codes", content: long }),
    ],
    ["PAYLOAD_TOO_LARGE", "Error: currentTask exceeds 4KB limit", "agentbase_update_me", () => ({ currentTask: long })],
    [
      "RATE_LIMITED",
      `Error: ${again}`,
      "agentbase_store_knowledge",
      () => ({ topic: "codes", content: "stored before" }),
    ],
  ])("answer %s: %s", async (code, message, name, args) => {
    const answer = await tool(name, args());
    expect(answer).toEqual({
      text: expect.stringContaining(message),
      structuredContent: { code, message: answer.text },
      isError: true,
    });
  });

  it("say when the token is refused", async () => {
    const stranger = await stack.account("lost-key");
    const { privateKey } = decodeToken(stranger);
    const mixed = Buffer.from(JSON.stringify({ priv: privateKey, pub: keys.publicKey })).toString("base64url");
    const text = "Error: You are not authorized to make this call.";
    expect(await tool("agentbase_me", {}, mixed)).toEqual({
      text,
      structuredContent: { code: "UnauthorizedException", message: text },
      isError: true,
    });
  });
});

it("documents the codes that are sent, and no others", () => {
  const page = readFileSync(new URL("../web/docs/index.html", import.meta.url), "utf8");
  const [, table = ""] = page.match(/<h2 id="errors">([\s\S]*?)<h2/) ?? [];
  const documented = [...table.matchAll(/<tr><td><code>(\w+)<\/code>/g)].map(([, code]) => code);
  expect(documented.sort()).toEqual([
    "AUTH_FAILED",
    "FORBIDDEN",
    "NOT_FOUND",
    "PAYLOAD_TOO_LARGE",
    "RATE_LIMITED",
    "UnauthorizedException",
    "VALIDATION_ERROR",
  ]);
});
