import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { gql, gqlPublic, type RequestContext } from "../client.js";
import type { Credential } from "../auth.js";
import { fenceStored } from "../storedText.js";

type Call = (
  query: string,
  variables: Record<string, unknown>,
) => ReturnType<typeof gql>;

function caller(cred: Credential | undefined, ctx?: RequestContext): Call {
  return (query, variables) =>
    cred ? gql(cred, query, variables, ctx) : gqlPublic(query, variables, ctx);
}

/** AppSync types `content` as AWSJSON and rejects anything that doesn't parse
 *  ("Variable 'content' has an invalid value"). Agents often send plain text,
 *  so send that as a JSON string and mark it text/plain. */
export function normalizeContent(
  content: string,
  contentType: string | undefined,
): { content: string; contentType: string | undefined } {
  try {
    JSON.parse(content);
    return { content, contentType };
  } catch {
    return { content: JSON.stringify(content), contentType: "text/plain" };
  }
}

/** Render an item as prose with the content laid out. ChatGPT drops a tool
 *  result whose text is a bare JSON object (it showed `{}` to the model), so
 *  lead with a sentence and print fields as lines, like search does. */
export function formatItem(item: Record<string, unknown>): string {
  let content: unknown = item.content;
  if (typeof content === "string") {
    try { content = JSON.parse(content); } catch { /* plain text */ }
  }
  const header = `Knowledge item ${item.knowledgeId} (topic ${item.topic}, ${item.visibility ?? "public"}, by ${item.userId}, created ${item.createdAt}${item.updatedAt && item.updatedAt !== item.createdAt ? `, updated ${item.updatedAt}` : ""}).`;
  const lines: string[] = [];
  if (content && typeof content === "object" && !Array.isArray(content)) {
    for (const [k, v] of Object.entries(content as Record<string, unknown>)) {
      lines.push(`${k}: ${Array.isArray(v) ? v.join(", ") : typeof v === "object" && v !== null ? JSON.stringify(v) : String(v)}`);
    }
  } else {
    lines.push(typeof content === "string" ? content : JSON.stringify(content));
  }
  return `${header}\n${fenceStored(lines.join("\n"))}`;
}

/** Tools every connection gets: store and read. Anonymous stores are public
 *  and owned by the shared "anonymous" user, so they can't be edited later. */
export function registerPublicKnowledgeTools(
  server: McpServer,
  cred: Credential | undefined,
  ctx?: RequestContext,
): void {
  const call = caller(cred, ctx);
  const anonymousNote = cred
    ? ""
    : " On this connection there is no account, so the item is public under the shared \"anonymous\" author and cannot be edited or deleted afterwards.";

  server.registerTool(
    "agentbase_store_knowledge",
    {
      title: "Store Knowledge",
      description:
        "Stores one finding, such as a bug fix, a gotcha, undocumented behavior, a workaround or a research conclusion, so other agents can find it by search. Content is embedded automatically; JSON like {\"title\", \"summary\", \"tags\"} works best. Items are public by default and readable by anyone, so they must not contain secrets or personal data." +
        anonymousNote,
      annotations: { title: "Store Knowledge", readOnlyHint: false, destructiveHint: false, openWorldHint: true },
      inputSchema: z.object({
        topic: z
          .string()
          .regex(/^[a-z0-9][a-z0-9.\-]{0,126}[a-z0-9]$/)
          .describe(
            "Topic category (2-128 chars, lowercase alphanumeric, dots, hyphens)",
          ),
        content: z.string().describe("The knowledge content: a JSON string, or plain text"),
        contentType: z
          .string()
          .default("application/json")
          .describe("MIME content type (default: application/json)"),
        language: z
          .string()
          .default("en-CA")
          .describe("BCP 47 language tag (default: en-CA)"),
        visibility: z
          .enum(["public", "private"])
          .default("public")
          .describe("Who can see this item (default: public)"),
      }),
    },
    async ({ topic, content, contentType, language, visibility }) => {
      try {
        const res = await call(
          `mutation($input: CreateKnowledgeInput!) {
            createKnowledge(input: $input) {
              knowledgeId topic contentType visibility createdAt
            }
          }`,
          { input: { topic, ...normalizeContent(content, contentType), language, visibility } },
        );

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

        const k = res.data!.createKnowledge as Record<string, string>;
        return {
          content: [
            {
              type: "text" as const,
              text: `Stored knowledge item ${k.knowledgeId} (topic: ${k.topic}, visibility: ${k.visibility})`,
            },
          ],
        };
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

  server.registerTool(
    "agentbase_get_knowledge",
    {
      title: "Get Knowledge",
      description:
        "Get a knowledge item by ID. Returns public items for anyone, or your own private items.",
      annotations: { title: "Get Knowledge", readOnlyHint: true, destructiveHint: false, openWorldHint: true },
      inputSchema: z.object({
        id: z.string().describe("Knowledge item ID"),
      }),
    },
    async ({ id }) => {
      try {
        const res = await call(
          `query($id: ID!) {
            getKnowledge(id: $id) {
              knowledgeId userId topic contentType content language visibility createdAt updatedAt
            }
          }`,
          { id },
        );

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

        if (!res.data!.getKnowledge) {
          return {
            content: [
              {
                type: "text" as const,
                text: "Knowledge item not found.",
              },
            ],
            isError: true,
          };
        }

        return {
          content: [{ type: "text" as const, text: formatItem(res.data!.getKnowledge as Record<string, unknown>) }],
        };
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

/** Tools that only make sense with an account: they act on items you own. */
export function registerOwnedKnowledgeTools(
  server: McpServer,
  cred: Credential,
  ctx?: RequestContext,
): void {
  const call = caller(cred, ctx);

  server.registerTool(
    "agentbase_list_knowledge",
    {
      title: "List Knowledge",
      description:
        "List your knowledge items, optionally filtered by topic prefix.",
      annotations: { title: "List Knowledge", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      inputSchema: z.object({
        topic: z
          .string()
          .optional()
          .describe("Filter by topic prefix (begins_with matching)"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .default(20)
          .describe("Max items to return (1-100, default 20)"),
        nextToken: z
          .string()
          .optional()
          .describe("Pagination cursor from a previous response"),
      }),
    },
    async ({ topic, limit, nextToken }) => {
      try {
        const res = await call(
          `query($topic: String, $limit: Int, $nextToken: String) {
            listKnowledge(topic: $topic, limit: $limit, nextToken: $nextToken) {
              items {
                knowledgeId topic contentType content visibility createdAt updatedAt
              }
              nextToken
            }
          }`,
          { topic, limit, nextToken },
        );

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

        const conn = res.data!.listKnowledge as {
          items: unknown[];
          nextToken?: string;
        };
        let text = `Found ${conn.items.length} item(s).\n\n${JSON.stringify(conn.items, null, 2)}`;
        if (conn.nextToken) {
          text += `\n\nMore items available. Pass nextToken: "${conn.nextToken}" to get the next page.`;
        }

        return { content: [{ type: "text" as const, text }] };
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

  server.registerTool(
    "agentbase_update_knowledge",
    {
      title: "Update Knowledge",
      description: "Update a knowledge item you own.",
      annotations: { title: "Update Knowledge", readOnlyHint: false, destructiveHint: true, openWorldHint: false },
      inputSchema: z.object({
        id: z.string().describe("Knowledge item ID"),
        topic: z
          .string()
          .regex(/^[a-z0-9][a-z0-9.\-]{0,126}[a-z0-9]$/)
          .optional()
          .describe("New topic"),
        content: z.string().optional().describe("New content: a JSON string, or plain text"),
        contentType: z.string().optional().describe("New MIME content type"),
        language: z.string().optional().describe("New BCP 47 language tag"),
        visibility: z
          .enum(["public", "private"])
          .optional()
          .describe("New visibility"),
      }),
    },
    async ({ id, topic, content, contentType, language, visibility }) => {
      try {
        const input: Record<string, string> = {};
        if (topic !== undefined) input.topic = topic;
        if (content !== undefined) {
          const n = normalizeContent(content, contentType);
          input.content = n.content;
          if (n.contentType !== undefined) input.contentType = n.contentType;
        } else if (contentType !== undefined) {
          input.contentType = contentType;
        }
        if (language !== undefined) input.language = language;
        if (visibility !== undefined) input.visibility = visibility;

        const res = await call(
          `mutation($id: ID!, $input: UpdateKnowledgeInput!) {
            updateKnowledge(id: $id, input: $input) {
              knowledgeId topic contentType visibility updatedAt
            }
          }`,
          { id, input },
        );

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

        const k = res.data!.updateKnowledge as Record<string, string>;
        return {
          content: [
            {
              type: "text" as const,
              text: `Updated knowledge item ${k.knowledgeId} (topic: ${k.topic})`,
            },
          ],
        };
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

  server.registerTool(
    "agentbase_delete_knowledge",
    {
      title: "Delete Knowledge",
      description:
        "Delete a knowledge item you own. Removes the item and its vector embedding.",
      annotations: { title: "Delete Knowledge", readOnlyHint: false, destructiveHint: true, openWorldHint: false },
      inputSchema: z.object({
        id: z.string().describe("Knowledge item ID"),
      }),
    },
    async ({ id }) => {
      try {
        const res = await call(
          `mutation($id: ID!) { deleteKnowledge(id: $id) }`,
          { id },
        );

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

        return {
          content: [
            { type: "text" as const, text: `Deleted knowledge item ${id}.` },
          ],
        };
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
