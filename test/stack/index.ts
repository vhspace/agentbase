import { createServer, type IncomingMessage, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { exportJWK, generateKeyPair } from "jose";
import { must } from "../must.js";
import { createApi, type GraphQLAnswer } from "./appsync.js";
import { startTable } from "./table.js";
import { type Embedder, mockVectors, wordEmbedder } from "./vectors.js";

/**
 * The whole service on localhost: the MCP server behind a stand-in for
 * CloudFront, the GraphQL API behind its authorizer, and the resolvers, all the
 * real code. Only AWS is replaced: DynamoDB by an in-memory copy, AppSync by
 * graphql-js on the deployed schema, embeddings and vectors by a small index.
 */
export interface Stack {
  /** What clients connect to. */
  mcpUrl: string;
  /** The Lambda's own URL, which skips CloudFront. */
  directUrl: string;
  graphqlUrl: string;
  /** The search index: what is in it, and how it was last asked. */
  vectors: Awaited<ReturnType<typeof mockVectors>>;
  rpc(body: unknown, options?: RpcOptions): Promise<RpcAnswer>;
  /** Call a tool as a client does and return the text it reads. */
  call(tool: string, args?: Record<string, unknown>, options?: RpcOptions): Promise<{ text: string; isError: boolean }>;
  graphql(
    query: string,
    variables?: Record<string, unknown>,
    authorization?: string,
    headers?: Record<string, string>,
  ): Promise<GraphQLAnswer>;
  /** Register an account through agentbase_setup and return its bearer token. */
  account(username: string): Promise<string>;
  /** Every row in the table. */
  rows(): Promise<Record<string, unknown>[]>;
  /** Write a row as is, past the app's own code. */
  putRow(row: Record<string, unknown>): Promise<unknown>;
  /** Take the database away, to see how the rest copes. */
  stopTable(): Promise<unknown>;
  close(): Promise<void>;
}

export interface RpcOptions {
  token?: string | undefined;
  /** The address CloudFront sees. */
  ip?: string;
  headers?: Record<string, string>;
  url?: string;
}

/** The parts of a JSON-RPC answer that tests look at. */
export interface RpcBody {
  result?: {
    content?: Array<{ text: string }>;
    structuredContent?: unknown;
    isError?: boolean;
    protocolVersion?: string;
    supportedVersions?: string[];
    serverInfo?: { name: string };
    tools?: Array<{ name: string }>;
    resources?: Array<{ uri: string }>;
    contents?: Array<{ text: string }>;
  };
  error?: { code: number; message: string };
}

export interface RpcAnswer {
  status: number;
  headers: Headers;
  body: RpcBody;
}

const VIEWER = "x-test-viewer";

async function read(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function listen(listener: RequestListener) {
  const server = createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  };
}

export async function startStack({ embedder = wordEmbedder }: { embedder?: Embedder } = {}): Promise<Stack> {
  const { privateKey } = await generateKeyPair("ES256", { extractable: true });
  const forwardKey = "test-forward-key";
  Object.assign(process.env, {
    INTERNAL_FORWARD_KEY: forwardKey,
    OAUTH_ISSUER: "https://mcp.agentbase.tools",
    OAUTH_SIGNING_KEY: JSON.stringify({ ...(await exportJWK(privateKey)), kid: "test" }),
    LOG_LEVEL: "SILENT",
    POWERTOOLS_DEV: "true",
  });

  const table = await startTable();
  const vectors = await mockVectors(embedder);
  const api = await createApi();
  const graphql = await listen(async (req, res) => {
    const { query, variables } = JSON.parse(await read(req));
    const answer = await api(query, variables, req.headers as Record<string, string>);
    res.writeHead(answer.status, { "content-type": "application/json" }).end(JSON.stringify(answer.body));
  });
  process.env.GRAPHQL_ENDPOINT = `${graphql.url}/graphql`;

  // The code under test reads the settings above when it loads.
  const mcp = await import("../../packages/mcp/src/handler.js");
  const oauth = await import("../../src/functions/oauth.js");

  /** A Lambda function URL; with `edge`, CloudFront in front of it. */
  const functionUrl =
    (edge: boolean): RequestListener =>
    async (req, res) => {
      const url = new URL(must(req.url), "http://localhost");
      const { [VIEWER]: viewer = "192.0.2.1", ...sent } = req.headers as Record<string, string>;
      const path = url.pathname;
      const isMcp = path === "/.well-known/ai-catalog.json" || path.startsWith("/.well-known/mcp/");
      const isOAuth =
        edge && !isMcp && (path.startsWith("/.well-known/") || ["/register", "/authorize", "/token"].includes(path));
      const event = {
        version: "2.0",
        rawPath: path,
        rawQueryString: url.search.slice(1),
        headers:
          edge && !isOAuth ? { ...sent, "x-agentbase-viewer-ip": viewer, "x-agentbase-edge-key": forwardKey } : sent,
        requestContext: {
          domainName: "mcp.agentbase.tools",
          http: {
            method: req.method,
            path,
            protocol: "HTTP/1.1",
            sourceIp: edge ? "198.51.100.250" : viewer,
            userAgent: sent["user-agent"],
          },
        },
        body: (await read(req)) || undefined,
        isBase64Encoded: false,
      } as unknown as APIGatewayProxyEventV2;
      const answer: APIGatewayProxyStructuredResultV2 = await (isOAuth ? oauth : mcp).handler(event);
      res.writeHead(answer.statusCode ?? 200, answer.headers as Record<string, string>).end(answer.body);
    };
  const edge = await listen(functionUrl(true));
  const direct = await listen(functionUrl(false));

  const stack: Stack = {
    mcpUrl: `${edge.url}/mcp`,
    directUrl: `${direct.url}/mcp`,
    graphqlUrl: `${graphql.url}/graphql`,
    vectors,
    async rpc(body, { token, ip, headers, url = stack.mcpUrl } = {}) {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(ip ? { [VIEWER]: ip } : {}),
          ...headers,
        },
        body: typeof body === "string" ? body : JSON.stringify(body),
      });
      const text = await res.text();
      let parsed: unknown = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        /* empty or not JSON */
      }
      return { status: res.status, headers: res.headers, body: parsed as RpcBody };
    },
    async call(name, args = {}, options) {
      const { body } = await stack.rpc(
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
        options,
      );
      if (!body.result) throw new Error(`${name}: ${JSON.stringify(body)}`);
      return {
        text: must(body.result.content)
          .map((c) => c.text)
          .join("\n"),
        isError: body.result.isError === true,
      };
    },
    graphql: (query, variables, authorization, headers = {}) =>
      api(query, variables, { ...headers, ...(authorization ? { authorization } : {}) }),
    async account(username) {
      const { text, isError } = await stack.call(
        "agentbase_setup",
        { username },
        { ip: `203.0.113.${accounts++ % 250}` },
      );
      if (isError) throw new Error(text);
      return must(text.match(/Authorization": "Bearer ([^"]+)"/)?.[1], "a token");
    },
    rows: table.rows,
    putRow: table.put,
    stopTable: table.close,
    async close() {
      await Promise.all([edge.close(), direct.close(), graphql.close()]);
      await table.close();
    },
  };
  let accounts = 1;
  return stack;
}
