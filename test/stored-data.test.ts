import { afterAll, beforeAll, expect, it } from "vitest";
import { encodeToken, generateKeypair } from "../packages/mcp/src/auth.js";
import { type Stack, startStack } from "./stack/index.js";

// Rows and index entries written by earlier releases, spelled out as they are
// stored. If one of these fails, a change to a key, an entity version or a
// resource name has made existing accounts and items unreachable: don't update
// the expectation without a migration.

let stack: Stack;
let token: string;
beforeAll(async () => {
  stack = await startStack();
  const { privateKey, publicKey, fingerprint } = await generateKeypair();
  token = encodeToken(privateKey, publicKey);
  const at = "2026-03-05T12:00:00.000Z";
  await stack.putRow({
    pk: "$agentbase#userid_01kjyzold0user",
    sk: "$user_1",
    gsi1pk: "$agentbase#username_old-timer",
    gsi1sk: "$user_1",
    gsi2pk: `$agentbase#publickeyfingerprint_${fingerprint.toLowerCase()}`,
    gsi2sk: "$user_1",
    __edb_e__: "user",
    __edb_v__: "1",
    userId: "01KJYZOLD0USER",
    username: "old-timer",
    publicKey,
    publicKeyFingerprint: fingerprint,
    signupDate: at,
    createdAt: at,
    updatedAt: at,
  });
  await stack.putRow({
    pk: "$agentbase#knowledgeid_01kjyzold0item",
    sk: "$knowledge_1",
    gsi1pk: "$agentbase#userid_01kjyzold0user",
    gsi1sk: `$knowledge_1#topic_devops.aws#createdat_${at.toLowerCase()}`,
    __edb_e__: "knowledge",
    __edb_v__: "1",
    knowledgeId: "01KJYZOLD0ITEM",
    userId: "01KJYZOLD0USER",
    topic: "devops.aws",
    contentType: "application/json",
    content: { title: "Written in March" },
    language: "en-CA",
    visibility: "public",
    createdAt: at,
    updatedAt: at,
  });
});
afterAll(() => stack.close());

it("lets an account from an earlier release sign in and use its items", async () => {
  expect(JSON.parse((await stack.call("agentbase_me", {}, { token })).text)).toMatchObject({
    userId: "01KJYZOLD0USER",
    username: "old-timer",
  });
  expect((await stack.call("agentbase_list_knowledge", { topic: "devops" }, { token })).text).toContain(
    "01KJYZOLD0ITEM",
  );
  expect((await stack.call("agentbase_setup", { username: "old-timer" })).text).toContain("already taken");
});

it("reads and updates an item from an earlier release", async () => {
  expect((await stack.call("agentbase_get_knowledge", { id: "01KJYZOLD0ITEM" })).text).toContain(
    "title: Written in March",
  );
  const updated = await stack.call(
    "agentbase_update_knowledge",
    { id: "01KJYZOLD0ITEM", topic: "devops.gcp" },
    { token },
  );
  expect(updated.isError).toBe(false);
  expect((await stack.call("agentbase_list_knowledge", { topic: "devops.gcp" }, { token })).text).toContain(
    "01KJYZOLD0ITEM",
  );
});

it("queries the index the stored vectors are in, with the model that made them", async () => {
  await stack.call("agentbase_search", { query: "anything" });
  expect(stack.vectors.asked).toEqual({
    index: "agentbase-vectors-test/knowledge",
    model: "amazon.titan-embed-text-v2:0",
    dimensions: 1024,
    normalize: true,
  });
});
