import { afterAll, beforeAll, expect, it } from "vitest";
import { type Stack, startStack } from "./stack/index.js";
import { wordEmbedder } from "./stack/vectors.js";

let stack: Stack;
let modelDown = false;
beforeAll(async () => {
  stack = await startStack({
    embedder: {
      ...wordEmbedder,
      embed(text) {
        if (modelDown) throw new Error("Too many requests, please wait before trying again.");
        return wordEmbedder.embed(text);
      },
    },
  });
});
afterAll(() => stack.close());

it("stores nothing when the item can't be indexed, and accepts it on the next try", async () => {
  const finding = { topic: "devops.retry", content: "pelican turbine workaround" };
  modelDown = true;
  expect((await stack.call("agentbase_store_knowledge", finding)).isError).toBe(true);
  expect((await stack.rows()).filter((r) => r.knowledgeId)).toEqual([]);

  modelDown = false;
  expect(await stack.call("agentbase_store_knowledge", finding)).toMatchObject({ isError: false });
  expect((await stack.call("agentbase_search", { query: finding.content })).text).toMatch(/^Found 1 result/);
});
