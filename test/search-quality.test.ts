import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { SEED_ITEMS } from "../scripts/seed.js";
import { must } from "./must.js";
import { type Stack, startStack } from "./stack/index.js";
import type { Embedder } from "./stack/vectors.js";

// Twelve questions an agent might ask, each with the seed item that answers it,
// scored with similarities recorded from the live embedding model
// (test/search/record.ts). Everything after the model is the real code.

const recorded: Array<{ question: string; expected: string; scores: Record<string, number> }> = JSON.parse(
  readFileSync(new URL("./search/scores.json", import.meta.url), "utf8"),
);
const titles = SEED_ITEMS.map((i) => i.content.title as string);

/** Stands in for the model: a "vector" just says which recorded text it is. */
const recording: Embedder = {
  embed(text) {
    const question = recorded.findIndex((r) => r.question === text);
    if (question >= 0) return [question];
    const item = SEED_ITEMS.findIndex((i) => JSON.stringify(i.content) === text);
    if (item >= 0) return [item];
    throw new Error(
      `The text sent to the embedding model changed, so the recorded scores no longer apply: ${text.slice(0, 80)}`,
    );
  },
  similarity: ([question], [item]) =>
    must(recorded[must(question)]?.scores[must(titles[must(item)])], "a recorded score"),
};

let stack: Stack;
beforeAll(async () => {
  stack = await startStack({ embedder: recording });
  const token = await stack.account("seeder");
  for (const { topic, content } of SEED_ITEMS) {
    const stored = await stack.call(
      "agentbase_store_knowledge",
      { topic, content: JSON.stringify(content) },
      { token },
    );
    expect(stored).toMatchObject({ isError: false });
  }
});
afterAll(() => stack.close());

it("puts the right item where it was", async () => {
  const table = [];
  for (const { question, expected } of recorded) {
    const { body } = await stack.graphql(
      "query($query: String!) { searchKnowledge(query: $query, limit: 100) { snippet } }",
      { query: question },
      "Bearer anonymous",
    );
    const hits = must(body.data).searchKnowledge as Array<{ snippet: string }>;
    const place = hits.findIndex((h) => h.snippet.includes(JSON.stringify(expected))) + 1;
    const { text } = await stack.call("agentbase_search", { query: question });
    table.push(`#${place} ${text.includes(expected) ? "shown" : "left out"}: ${question}`);
  }
  // A change here is a change in what agents find. If it's an improvement,
  // `pnpm test -u` accepts it.
  expect(table).toMatchInlineSnapshot(`
    [
      "#1 left out: test passes locally but fails randomly when run in parallel",
      "#1 shown: find which commit introduced a regression",
      "#1 left out: node process heap keeps growing until it is OOM killed",
      "#6 left out: stop hammering a third-party API that is down",
      "#1 left out: customer was charged twice after a request timed out and was retried",
      "#1 shown: validate API response shape at runtime in TypeScript",
      "#1 left out: make an LLM return valid JSON every time",
      "#1 shown: first request to my Lambda function is slow",
      "#1 shown: model several entity types in one DynamoDB table",
      "#1 shown: deploy a new version without taking the site offline",
      "#1 shown: Postgres query is slow, how do I find the missing index",
      "#1 shown: when should cached data be expired",
    ]
  `);
});
