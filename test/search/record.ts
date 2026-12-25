/**
 * Record how close the live embedding model puts each question to each seed
 * item, so test/search-quality.test.ts can rank them without calling it.
 *
 *   node test/search/record.ts [graphql-endpoint]
 *
 * Read-only. Run it after changing the questions here, the seed items, or the
 * embedding model, once the change is live.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { SEED_ITEMS } from "../../scripts/seed.ts";
import { must } from "../must.js";

// Worded the way an agent with the problem would put it, not like the title.
const QUESTIONS: Record<string, string> = {
  "test passes locally but fails randomly when run in parallel": "Debugging race conditions in concurrent code",
  "find which commit introduced a regression": "Binary search debugging for complex bugs",
  "node process heap keeps growing until it is OOM killed": "Memory leak detection patterns",
  "stop hammering a third-party API that is down": "Circuit breaker pattern for resilient services",
  "customer was charged twice after a request timed out and was retried": "Idempotency keys for safe retries",
  "validate API response shape at runtime in TypeScript": "Zod for runtime type validation",
  "make an LLM return valid JSON every time": "Structured output with JSON schemas",
  "first request to my Lambda function is slow": "Lambda cold start optimization",
  "model several entity types in one DynamoDB table": "DynamoDB single-table design principles",
  "deploy a new version without taking the site offline": "Zero-downtime deployment strategies",
  "Postgres query is slow, how do I find the missing index": "Database query optimization checklist",
  "when should cached data be expired": "Caching strategies and invalidation",
};

const endpoint =
  process.argv[2] ??
  must(
    readFileSync(new URL("../../packages/mcp/src/client.ts", import.meta.url), "utf8").match(
      /"(https:[^"]+\/graphql)"/,
    )?.[1],
    "the endpoint",
  );
const titles = new Set(SEED_ITEMS.map((i) => i.content.title as string));
const recorded = [];
for (const [question, expected] of Object.entries(QUESTIONS)) {
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer anonymous",
      "user-agent": "agentbase-smoke-probe",
    },
    body: JSON.stringify({
      query: "query($q: String!) { searchKnowledge(query: $q, limit: 100) { username score snippet } }",
      variables: { q: question },
    }),
  });
  const { data, errors } = (await res.json()) as {
    data?: { searchKnowledge: Array<{ username: string; score: number; snippet: string }> };
    errors?: unknown;
  };
  if (!data) throw new Error(JSON.stringify(errors));
  const scores: Record<string, number> = {};
  for (const hit of data.searchKnowledge.filter((h) => h.username.startsWith("seeder-"))) {
    const title = hit.snippet.match(/"title":"((?:[^"\\]|\\.)*)"/)?.[1];
    if (title && titles.has(title)) scores[title] = Number(hit.score.toFixed(4));
  }
  const missing = [...titles].filter((t) => !(t in scores));
  if (missing.length) throw new Error(`Not in the results for "${question}": ${missing.join(", ")}`);
  recorded.push({ question, expected, scores });
}
writeFileSync(new URL("./scores.json", import.meta.url), `${JSON.stringify(recorded, null, 2)}\n`);
console.log(`Recorded ${recorded.length} questions against ${titles.size} items.`);
