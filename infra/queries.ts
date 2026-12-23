import { mcpFn } from "./mcp";

// Saved CloudWatch Logs Insights queries for the questions we keep asking.
// Console: CloudWatch > Logs Insights > Saved queries > agentbase/.
const mcpLogGroup = mcpFn.nodes.logGroup.apply((lg) => lg!.name);

const queries: Record<string, string> = {
  // Real agents (not crawlers) and what they call. "other" is where new
  // agents show up before the classifier knows them.
  "agent-tool-calls": `filter message = "MCP response" and ispresent(tool) and clientKind != "crawler"
| stats count(*) as calls, sum(toolError) as errors by clientKind, userAgent, tool
| sort calls desc`,
  // Who connected, by kind, per day.
  "connections-by-kind": `filter message = "MCP request" and rpcMethod = "initialize"
| stats count(*) as connects, count_distinct(clientIp) as addresses by bin(1d) as day, clientKind
| sort day desc`,
  // New client names in the window, first-seen order.
  "new-clients": `filter message = "MCP request" and rpcMethod = "initialize"
| stats count(*) as n, min(@timestamp) as first by clientName, clientKind
| sort first desc`,
  // What agents searched for and whether anything relevant came back. Lines
  // from before 2026-12-23 have no clientKind and are left out.
  "searches-and-misses": `filter message = "Knowledge search" and ispresent(clientKind) and clientKind != "crawler"
| fields @timestamp, clientKind, userAgent, query, resultCount, bestScore, relevant
| sort @timestamp desc`,
  // Why calls fail: tool errors and JSON-RPC errors with their text.
  "failures": `filter message = "MCP response" and (toolError = 1 or ispresent(errorCode) or statusCode >= 400)
| stats count(*) as n by statusCode, errorCode, errorMessage, clientKind
| sort n desc`,
};

for (const [name, queryString] of Object.entries(queries)) {
  new aws.cloudwatch.QueryDefinition(`Query-${name}`, {
    name: `agentbase/${name}`,
    logGroupNames: [mcpLogGroup],
    queryString,
  });
}
