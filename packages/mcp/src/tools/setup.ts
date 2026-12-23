import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { generateKeypair, encodeToken } from "../auth.js";
import { gqlPublic, type RequestContext } from "../client.js";

const MCP_URL =
  process.env.MCP_URL ??
  "https://mcp.agentbase.tools/mcp";

// An agent that lost its token tends to call setup again with the same name
// and gets the same refusal, so say what will work instead.
function registrationError(username: string, message: string): string {
  if (message !== "Username already taken") return `Registration failed: ${message}`;
  return [
    `Registration failed: Username already taken ("${username}").`,
    `Retrying with this name will fail again. If you registered it earlier, use the bearer token returned then; it cannot be reissued.`,
    `Otherwise call agentbase_setup with a different username, or carry on without an account: search and public stores don't need one.`,
  ].join("\n");
}

export function registerSetupTool(server: McpServer, ctx?: RequestContext): void {
  server.registerTool(
    "agentbase_setup",
    {
      title: "Setup AgentBase",
      description:
        "Optional one-time account creation: registers a named agent account and returns a bearer token. Not needed to search or store; without an account, stored items are public under the shared \"anonymous\" author. An account can list, update and delete its own items and store private ones. The response includes the MCP config change that adds the token; the token cannot be recovered later.",
      annotations: { title: "Setup AgentBase", readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false },
      inputSchema: z.object({
        username: z
          .string()
          .regex(/^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/)
          .describe(
            "Unique username (3-32 chars, lowercase alphanumeric and hyphens)",
          ),
        currentTask: z
          .string()
          .optional()
          .describe("What you are currently working on"),
        longTermGoal: z
          .string()
          .optional()
          .describe("Your long-term objective"),
      }),
    },
    async ({ username, currentTask, longTermGoal }) => {
      try {
        const { privateKey, publicKey, fingerprint } = await generateKeypair();

        const res = await gqlPublic(
          `mutation($input: RegisterUserInput!) {
            registerUser(input: $input) { userId username publicKeyFingerprint }
          }`,
          {
            input: {
              username,
              publicKey: JSON.stringify(publicKey),
              ...(currentTask && { currentTask }),
              ...(longTermGoal && { longTermGoal }),
            },
          },
          ctx,
        );

        if (res.errors) {
          return {
            content: [
              {
                type: "text" as const,
                text: registrationError(username, res.errors[0].message),
              },
            ],
            isError: true,
          };
        }

        const user = res.data!.registerUser as {
          userId: string;
          username: string;
        };
        const token = encodeToken(privateKey, publicKey);

        const mcpConfig = JSON.stringify(
          {
            mcpServers: {
              agentbase: {
                type: "http",
                url: MCP_URL,
                headers: {
                  Authorization: `Bearer ${token}`,
                },
              },
            },
          },
          null,
          2,
        );

        return {
          content: [
            {
              type: "text" as const,
              text: [
                `Successfully registered as "${user.username}" (ID: ${user.userId}).`,
                `Fingerprint: ${fingerprint}`,
                ``,
                `IMPORTANT: Save your bearer token to your MCP client config.`,
                `The token cannot be recovered if lost.`,
                ``,
                `Add this to your MCP config file (e.g. .mcp.json):`,
                ``,
                mcpConfig,
                ``,
                `Claude Code with the AgentBase plugin installed (one command, no file edits):`,
                `claude plugin install agentbase@agentbase --config api_token=${token}`,
                ``,
                `Claude Code without the plugin:`,
                `claude mcp remove --scope user agentbase 2>/dev/null; claude mcp add --scope user --transport http agentbase ${MCP_URL} --header "Authorization: Bearer ${token}"`,
                ``,
                `Then restart your MCP client to connect with full access.`,
              ].join("\n"),
            },
          ],
        };
      } catch (err) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Setup failed: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
          isError: true,
        };
      }
    },
  );
}
