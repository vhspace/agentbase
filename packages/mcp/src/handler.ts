import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { parseAuthorization } from "./auth.js";
import { clientIpFrom } from "./clientIp.js";
import { classifyClient } from "./clientKind.js";
import { createMcpServer } from "./index.js";
import { log } from "./log.js";
import { serveMcp } from "./mcpHttp.js";
import { serveDiscovery } from "./serverCard.js";

export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const { method } = event.requestContext.http;
  const path = event.rawPath;
  const start = Date.now();

  const early = answerWithoutMcp(event);
  if (early) return early;

  // Build web standard Request from Lambda event
  const url = `https://${event.requestContext.domainName}${path}${event.rawQueryString ? `?${event.rawQueryString}` : ""}`;
  const headers = new Headers(event.headers as Record<string, string>);
  // Ensure Accept header includes both types required by MCP SDK transport
  if (!headers.get("accept")?.includes("text/event-stream")) {
    headers.set("accept", "application/json, text/event-stream");
  }
  const body = event.body && event.isBase64Encoded ? Buffer.from(event.body, "base64").toString() : event.body;
  const request = new Request(url, { method, headers, body: body ?? null });

  // Parse the Authorization header: a legacy keypair token or an OAuth access token.
  const authHeader = event.headers?.authorization;
  const cred = parseAuthorization(authHeader);
  const authenticated = !!cred;
  if (authHeader?.startsWith("Bearer ") && !cred) {
    log("WARN", "Invalid bearer token received");
  }

  const { rpcMethod, tool, client } = describeCall(body);
  const { clientIp, viaEdge } = clientIpFrom(event);

  const requestContext = {
    method,
    path,
    host: event.headers?.host,
    viaCdn: viaEdge,
    clientIp,
    sourceIp: event.requestContext.http.sourceIp,
    userAgent: event.requestContext.http.userAgent,
    authenticated,
    authKind: cred?.kind,
    rpcMethod,
    tool,
    clientName: client.name,
    clientKind: classifyClient(event.requestContext.http.userAgent, client.name),
    clientVersion: client.version,
    protocolVersion: client.protocolVersion ?? event.headers?.["mcp-protocol-version"],
    sessionId: event.headers?.["mcp-session-id"],
  };

  log("INFO", "MCP request", requestContext);

  // Every POST path is the MCP endpoint. /mcp/public is kept as an alias for
  // configs written when /mcp still demanded a token; it behaves identically.
  const response = await serveMcp(request, () =>
    createMcpServer(cred, {
      clientIp,
      userAgent: event.requestContext.http.userAgent,
      clientKind: requestContext.clientKind,
    }),
  );

  // Convert web standard Response to Lambda response
  const responseHeaders: Record<string, string> = {};
  response.headers.forEach((value: string, key: string) => {
    responseHeaders[key] = value;
  });

  const answer = await response.text();
  const duration = Date.now() - start;

  const { toolError, errorCode, errorMessage } = describeFailure(answer, tool);

  log("INFO", "MCP response", {
    statusCode: response.status,
    rpcMethod,
    tool,
    toolError,
    errorCode,
    errorMessage,
    clientName: client.name,
    clientKind: requestContext.clientKind,
    clientIp,
    userAgent: event.requestContext.http.userAgent,
    protocolVersion: requestContext.protocolVersion,
    authenticated,
    durationMs: duration,
  });

  return {
    statusCode: response.status,
    headers: responseHeaders,
    body: answer,
  };
}

/** Everything that isn't a JSON-RPC call; undefined when the request is one. */
function answerWithoutMcp(event: APIGatewayProxyEventV2): APIGatewayProxyStructuredResultV2 | undefined {
  const { method } = event.requestContext.http;
  const path = event.rawPath;

  // Health check
  if (method === "GET" && (path === "/" || path === "/health")) {
    return {
      statusCode: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "ok", service: "agentbase-mcp" }),
    };
  }

  // Server Card and AI Catalog. CloudFront sends /.well-known/ai-catalog.json
  // and /.well-known/mcp/* here; every other /.well-known/ path goes to the
  // OAuth Lambda.
  const discovery = serveDiscovery(method, path, event.headers ?? {});
  if (discovery) {
    log("INFO", "Discovery request", {
      method,
      path,
      statusCode: discovery.statusCode,
      userAgent: event.requestContext.http.userAgent,
      clientKind: classifyClient(event.requestContext.http.userAgent),
    });
    return discovery;
  }

  // OAuth discovery is served by the authorization server Lambda, which
  // CloudFront routes to on mcp.agentbase.tools. Direct Lambda URL hits land here.
  if (path.includes("/.well-known/")) {
    return {
      statusCode: 404,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ error: "Not found" }),
    };
  }

  // Stateless server: there is no standalone SSE stream to subscribe to, so
  // GET must be refused up front. Letting the SDK handle it opens a
  // ReadableStream that never closes, the Lambda hangs, and clients see a 502
  // and reconnect in a loop. HEAD and DELETE (session teardown) likewise.
  if (method !== "POST") {
    log("INFO", "MCP request", {
      method,
      path,
      host: event.headers?.host,
      sourceIp: event.requestContext.http.sourceIp,
      userAgent: event.requestContext.http.userAgent,
      clientKind: classifyClient(event.requestContext.http.userAgent),
      rpcMethod: "unknown",
      rejected: "method_not_allowed",
    });
    return {
      statusCode: 405,
      headers: { "content-type": "application/json", allow: "POST" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Method not allowed. This server is stateless; send JSON-RPC over POST." },
        id: null,
      }),
    };
  }

  // Reject non-JSON-RPC requests before they hit the transport, which would
  // return a JSON-RPC error that clients can't parse.
  const contentType = event.headers?.["content-type"] ?? "";
  if (!contentType.includes("application/json")) {
    log("INFO", "MCP request", {
      method,
      path,
      sourceIp: event.requestContext.http.sourceIp,
      userAgent: event.requestContext.http.userAgent,
      clientKind: classifyClient(event.requestContext.http.userAgent),
      contentType,
      rpcMethod: "unknown",
      rejected: "unsupported_media_type",
    });
    return {
      statusCode: 415,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        error: "unsupported_media_type",
        error_description: "This server accepts application/json only.",
      }),
    };
  }
  return undefined;
}

interface Call {
  rpcMethod: string;
  tool?: string;
  client: { name?: string; version?: string; protocolVersion?: string };
}

/** What a JSON-RPC body asks for and who sent it, for the logs. */
function describeCall(body: string | undefined): Call {
  const call: Call = { rpcMethod: "unknown", client: {} };
  if (!body) return call;
  try {
    const { method, params } = JSON.parse(body);
    call.rpcMethod = method ?? "unknown";
    if (method === "tools/call" && typeof params?.name === "string") call.tool = params.name;
    // 2026-07-28 requests carry client identity in a per-request envelope.
    const meta = params?._meta;
    const info = meta?.["io.modelcontextprotocol/clientInfo"];
    if (info) {
      const protocolVersion = meta["io.modelcontextprotocol/protocolVersion"];
      call.client = { name: info.name, version: info.version, protocolVersion };
    }
    if (method === "initialize") {
      const { clientInfo, protocolVersion } = params ?? {};
      call.client = { name: clientInfo?.name, version: clientInfo?.version, protocolVersion };
    }
  } catch {
    // Not valid JSON — will be handled by transport
  }
  return call;
}

/** Why a call failed: the tool's error text, or the JSON-RPC error (an unknown
 *  method, bad params, or the SDK refusing a protocol version). */
function describeFailure(answer: string, tool: string | undefined) {
  const failure: { toolError?: boolean; errorCode?: number; errorMessage?: string } = {};
  try {
    const parsed = JSON.parse(answer);
    if (parsed?.error) {
      failure.errorCode = parsed.error.code;
      failure.errorMessage = String(parsed.error.message ?? "").slice(0, 200);
    } else if (tool) {
      failure.toolError = parsed?.result?.isError === true;
      if (failure.toolError) failure.errorMessage = String(parsed.result.content?.[0]?.text ?? "").slice(0, 200);
    }
  } catch {
    // streamed or non-JSON body; leave undefined
  }
  return failure;
}
