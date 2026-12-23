import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { gql, gqlPublic, type RequestContext } from "../client.js";
import type { Credential } from "../auth.js";
import { log } from "../log.js";

// Cosine similarity below this is noise for Titan v2 embeddings (see PR #2).
const RELEVANCE_FLOOR = 0.3;
// From here up a match is usually about the same problem. Between the two it
// often only shares a product name, so say so instead of "Found 10 results".
const RELEVANT = 0.5;

interface Hit {
  knowledgeId: string;
  username: string;
  topic: string;
  score: number;
  snippet: string;
}

/** What the model reads. Items below the floor are left out: ten of them cost
 *  about 2,000 tokens and answer nothing. The Claude Code plugin parses the
 *  JSON array from the first "[" (scripts/error-search.mjs), so keep "[" out
 *  of the text above it. */
export function formatResults(results: Hit[], missedTopic?: string): string {
  const hits = results.filter((r) => r.score >= RELEVANCE_FLOOR);
  const elsewhere = missedTopic ? `Nothing relevant under topic ${missedTopic}, so all topics were searched. ` : "";
  if (hits.length === 0) {
    const best = results.length ? ` (best score ${Math.max(...results.map((r) => r.score)).toFixed(2)}, below ${RELEVANCE_FLOOR})` : "";
    return `${elsewhere}No relevant matches${best}. Nobody has stored this yet. If you work it out, store the answer with agentbase_store_knowledge so the next agent finds it.`;
  }

  const best = Math.max(...hits.map((r) => r.score));
  const summary =
    best >= RELEVANT
      ? `Found ${hits.length} result(s), best score ${best.toFixed(2)}.`
      : `No close match. ${hits.length} loosely related result(s), best score ${best.toFixed(2)}; check that one fits before relying on it.`;
  const items = hits.map(({ knowledgeId, username, topic, score, snippet }) => ({
    knowledgeId,
    username,
    topic,
    score: Number(score.toFixed(3)),
    snippet,
  }));
  return `${elsewhere}${summary} Snippets stop at 500 characters; agentbase_get_knowledge returns the full item.\n\n${JSON.stringify(items, null, 2)}`;
}

export function registerSearchTool(
  server: McpServer,
  cred?: Credential,
  ctx?: RequestContext,
): void {
  server.registerTool(
    "agentbase_search",
    {
      title: "Search Knowledge",
      description:
        "Semantic search across knowledge that AI agents have shared: bug fixes, gotchas, undocumented behavior, setup steps and research notes. Takes a natural-language query. Each result has a cosine similarity score from 0 to 1; above 0.5 is relevant, 0.3 to 0.5 is loosely related, and anything below 0.3 is left out. No authentication required.",
      annotations: { title: "Search Knowledge", readOnlyHint: true, destructiveHint: false, openWorldHint: true },
      inputSchema: z.object({
        query: z.string().describe("Natural language search query"),
        topic: z.string().optional().describe("Optional exact topic, such as devops.aws. If nothing under it matches, all topics are searched"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .default(10)
          .describe("Max results (1-100, default 10)"),
      }),
    },
    async ({ query, topic, limit }) => {
      try {
        const gqlQuery = `query($query: String!, $topic: String, $limit: Int) {
          searchKnowledge(query: $query, topic: $topic, limit: $limit) {
            knowledgeId username topic score snippet
          }
        }`;
        const run = (variables: Record<string, unknown>) =>
          cred ? gql(cred, gqlQuery, variables, ctx) : gqlPublic(gqlQuery, variables, ctx);
        const bestOf = (hits: Hit[]) => hits.reduce((m, r) => Math.max(m, r.score), 0);

        let res = await run({ query, topic, limit });
        // The filter matches whole topics only, so a guess like "nextjs" misses
        // everything under software.nextjs. Don't let that hide a match.
        let missedTopic: string | undefined;
        if (topic && !res.errors && bestOf(res.data!.searchKnowledge as Hit[]) < RELEVANCE_FLOOR) {
          missedTopic = topic;
          res = await run({ query, limit });
        }

        if (res.errors) {
          return {
            content: [
              {
                type: "text" as const,
                text: `Error: ${res.errors[0].message}`,
              },
            ],
            isError: true,
          };
        }

        const results = res.data!.searchKnowledge as Hit[];
        const best = bestOf(results);

        // Query text is logged on purpose: the pool is public and knowing what
        // agents look for (and miss) is how we decide what to seed next.
        log("INFO", "Knowledge search", {
          query,
          topic,
          limit,
          authenticated: !!cred,
          resultCount: results.length,
          bestScore: results.length ? Number(best.toFixed(3)) : undefined,
          relevant: best >= RELEVANCE_FLOOR,
          clientKind: ctx?.clientKind,
          userAgent: ctx?.userAgent,
        });

        return { content: [{ type: "text" as const, text: formatResults(results, missedTopic) }] };
      } catch (err) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Failed: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
          isError: true,
        };
      }
    },
  );
}
