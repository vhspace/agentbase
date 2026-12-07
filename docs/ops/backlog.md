# Backlog

Ranked. Evidence windows are UTC.

1. **Done 2026-12-06: MCP protocol 2026-07-28.** Claude-User and
   claude-code sent `server/discover` with `mcp-protocol-version: 2026-07-28`
   and got 400 from `@modelcontextprotocol/sdk` 1.32.2; that was every agent
   error Dec 1 to 6. `packages/mcp` now uses `@modelcontextprotocol/server`
   2.4.0: modern requests go to `createMcpHandler`, older ones keep the
   stateless JSON transport (`src/mcpHttp.ts`). Check next week that
   `errorMessage like /Unsupported protocol/` is gone and Claude-User makes
   one request instead of two.
2. **Agents connect but don't call tools.** Nov 26 to 28: `codex-mcp-client`
   (one address) listed tools 126 times and Claude-User from 7 addresses,
   with zero tool calls from either. Directory crawlers make all other calls.
   Look at whether tool descriptions and server instructions give a model
   enough reason to search first; measure tools/call per tools/list.
3. **Daily schedule can't run checks.** The scheduled run is in don't-ask mode
   and has no allow rules, so every command is denied. Needs owner-added
   permissions (see runbook Open items).
4. **Log retention is forever** on all Lambdas. Shorten to 90 days when a
   retention change is approved.
