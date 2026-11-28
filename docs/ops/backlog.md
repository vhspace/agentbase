# Backlog

Ranked. Evidence windows are UTC.

1. **Support MCP protocol 2026-07-28.** Claude-User sends `server/discover`
   with `mcp-protocol-version: 2026-07-28` first and gets 400 "Unsupported
   protocol version" from `@modelcontextprotocol/sdk` 1.32.2, the newest 1.x.
   It then falls back to `initialize` and lists tools, so it works with an
   extra round trip. 10 of 10 Claude-User discover calls, Nov 26 to 28.
   Fix: move `packages/mcp` to the 2.x server package
   (`@modelcontextprotocol/server`, 2.4.0), which is a separate migration.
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
