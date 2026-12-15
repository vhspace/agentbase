# Backlog

Ranked. Evidence windows are UTC.

1. **Agents connect but don't call tools.** Still zero agent `tools/call`
   as of 2026-12-14. Dec 13 17:35 to Dec 14 17:30: Claude-User came from
   53 addresses with 90 `subscriptions/listen`, 35 `server/discover` and 13
   `tools/list`; 22 of those addresses sent only `subscriptions/listen`
   (answered -32601) and nothing else. Anthropic egress addresses are shared,
   so this doesn't prove the decline stops a session, but it is the next thing
   to rule out: compare against a server that serves the listen stream, or
   test a claude.ai connector against `/mcp` and watch its requests. Tool
   descriptions stay free of when-to-call guidance (17c76b9, directory
   policy).
2. **Public pool is thin for generic queries.** The search-sweep scraper's
   one-word topics (`memory`, `python`, `security`) find nothing above 0.3;
   only `MCP server` and agent-coordination queries score as relevant. Not a
   bug, but it is what a first-time agent sees.

## Done

- 2026-12-06: MCP protocol 2026-07-28 served by the v2 server (addd305);
  subscriptions/listen declined instead of crashing (2c01809).
- 2026-12-08: the scheduled daily run has the permissions it needs (auto mode).
- 2026-12-10: MCP log retention 90 days (eab64c3).
