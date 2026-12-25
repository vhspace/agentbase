import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { must } from "./must.js";
import { type Stack, startStack } from "./stack/index.js";

// Two promises: a private item reaches its owner and nobody else, and an
// anonymous item can't be changed by anyone.

let stack: Stack;
let owner: string;
let stranger: string;
beforeAll(async () => {
  stack = await startStack();
  owner = await stack.account("item-owner");
  stranger = await stack.account("item-stranger");
});
afterAll(() => stack.close());

let run = 0;
const SECRET = "marmalade lighthouse";
const store = async (args: Record<string, unknown>, token?: string) => {
  const { text, isError } = await stack.call(
    "agentbase_store_knowledge",
    { topic: "secret.notes", content: `${SECRET} ${++run}`, ...args },
    { token, ip: `203.0.113.${run}` },
  );
  if (isError) throw new Error(text);
  return must(text.split(" ")[3], "an id");
};
const everyoneElse = (): Array<[string, string | undefined]> => [
  ["anonymous", undefined],
  ["another account", stranger],
];

describe("a private item", () => {
  let id: string;
  beforeEach(async () => {
    id = await store({ visibility: "private" }, owner);
  });

  /** Try every read there is and fail if any of them shows the item. */
  async function expectHidden() {
    for (const [who, token] of everyoneElse()) {
      const get = await stack.call("agentbase_get_knowledge", { id }, { token });
      expect(get.isError, who).toBe(true);
      const reads = [
        get,
        await stack.call("agentbase_search", { query: SECRET, limit: 100 }, { token }),
        await stack.call("agentbase_search", { query: SECRET, topic: "secret.notes", limit: 100 }, { token }),
        ...(token ? [await stack.call("agentbase_list_knowledge", { limit: 100 }, { token })] : []),
      ];
      for (const { text } of reads) {
        expect(text, who).not.toContain(SECRET);
        expect(text, who).not.toContain(id);
      }
    }
  }

  it("is readable by its owner", async () => {
    expect((await stack.call("agentbase_get_knowledge", { id }, { token: owner })).text).toContain(SECRET);
    expect((await stack.call("agentbase_list_knowledge", { limit: 100 }, { token: owner })).text).toContain(id);
  });

  it("never reaches anyone else", expectHidden);

  it("disappears from search when a public item becomes private", async () => {
    id = await store({}, owner);
    expect((await stack.call("agentbase_search", { query: SECRET, limit: 100 })).text).toContain(id);
    await stack.call("agentbase_update_knowledge", { id, visibility: "private" }, { token: owner });
    await expectHidden();
  });

  it("stays hidden when the search index is out of date", async () => {
    must(stack.vectors.items.get(id)).metadata.visibility = "public";
    await expectHidden();
  });

  it("can't be changed or deleted by another account", async () => {
    for (const [tool, args] of [
      ["agentbase_update_knowledge", { visibility: "public" }],
      ["agentbase_delete_knowledge", {}],
    ] as const) {
      expect((await stack.call(tool, { id, ...args }, { token: stranger })).isError).toBe(true);
    }
    await expectHidden();
    expect((await stack.call("agentbase_get_knowledge", { id }, { token: owner })).text).toContain(SECRET);
  });
});

describe("an anonymous item", () => {
  let id: string;
  const row = async () => (await stack.rows()).find((r) => r.knowledgeId === id);
  beforeEach(async () => {
    id = await store({});
  });

  it("can't be updated or deleted by anyone", async () => {
    const before = await row();
    for (const [name, args] of [
      ["agentbase_update_knowledge", { content: "changed" }],
      ["agentbase_delete_knowledge", {}],
    ] as const) {
      expect((await stack.call(name, { id, ...args }, { token: owner })).isError).toBe(true);
      const { body } = await stack.rpc({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: { id, ...args } },
      });
      expect(body.error?.message).toContain("not found");
    }
    const viaApi = await stack.graphql("mutation($id: ID!) { deleteKnowledge(id: $id) }", { id }, "Bearer anonymous");
    expect(viaApi.body.errors?.[0]?.message).toBe("Not authenticated");
    expect(await row()).toEqual(before);
  });

  it("can't be private, and keeps its author's address to itself", async () => {
    await expect(store({ visibility: "private" })).rejects.toThrow("Anonymous items are always public");
    expect((await row())?.sourceIp).toBe(`203.0.113.${run - 1}`);
    for (const [tool, args] of [
      ["agentbase_get_knowledge", { id }],
      ["agentbase_search", { query: SECRET, limit: 100 }],
    ] as const) {
      const { text } = await stack.call(tool, args);
      expect(text).toContain(id);
      expect(text).not.toContain("203.0.113.");
    }
  });
});
