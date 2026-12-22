# Backlog

Ranked by expected effect on real agents calling search and store. Evidence
windows are UTC. "Outside" means not the owner's own sessions (runbook,
Owner and channels).

1. **A first search finds nothing.** The public pool is 74 items on Dec 20 (a
   limit-100 search returns them all), mostly about MCP, AWS and agent
   coordination. The one real outside search in the week to Dec 17, a
   Bun client asking about a Windows IDE installer on Dec 16, scored 0.19.
   The plugin's failed-command lookups made 28 searches from the owner's
   sessions in two days and nothing scored 0.5 except test queries. Next:
   report the relevant share of non-crawler searches each week from
   `agentbase/searches-and-misses`, and store what sessions solve in the
   areas the misses cluster in (shell, Node and Python tooling errors).
2. **Agents connect but don't call tools.** Outside tool calls by clients
   that look like agents: about 50 in Nov 26 to Dec 3 (naphtha, roi-agent,
   EuKollab, Claude-User, a Bun client), a test harness or two in Dec 3 to
   10, one in Dec 10 to 17. Claude-User made 9 calls on Nov 28 to 30 and
   none since, while still listing tools 11 to 17 times a day. Those calls
   stopped a week before the server began answering protocol 2026-07-28
   (Dec 7), and Claude Code calls tools straight after a declined
   `subscriptions/listen`, so neither the protocol switch nor the decline
   explains the zero. 61a2e8a stopped advertising `listChanged`, which is what
   made clients send the listen (24 to 99 a day from Claude-User, Dec 8 to
   16); none have arrived since the deploy, and Claude-User still lists
   tools 7 to 16 times a day without calling one. Anthropic's egress addresses are
   shared, so the logs can't tell 80 users from one account opening claude.ai
   all day. If the owner's account has the connector added, most Claude-User
   traffic may be theirs and the gap is distribution (directory listings,
   runbook Open items), not protocol. Tool descriptions stay free of
   when-to-call guidance (17c76b9, directory policy).
3. **The plugin's failed-command lookup sends output that isn't an error.**
   The hook's `error` input is the command's whole output. About a third of
   the lookups since 0.1.5 were source lines, prose or log tails, and most
   were prefixed `cd:`. Draft PR #25 narrows it to lines that read as errors
   and names the right tool. It changes what the plugin sends, so it waits
   for the owner.
4. **Lambda concurrency quota.** Owner's call, see runbook Open items.
   `LambdaThrottles` (1d64f0a) reports any refused request meanwhile. The
   Dec 18 and Dec 20 alarms were the unused Lambda@Edge function, now
   detached; the 4 refusals on Dec 15 were the MCP server itself, so the
   increase is still worth having.
5. **No restore has been drilled.** Point-in-time recovery is on, but
   nothing has been restored from it. Needs an owner-approved drill into a
   separate table.
6. **Dependencies.** `pnpm audit --prod` on Dec 20: 2 moderate, both the
   semver ReDoS under `@aws-lambda-powertools/tracer` → `aws-xray-sdk-core`,
   not reachable from request input. MCP SDK and `jose` are current as of
   Dec 20. SST stays pinned at 4.2.0.

## Done

- 2026-12-22: detached the Lambda@Edge function that restored
  `WWW-Authenticate`. Nothing sends that header since `/mcp` dropped its 401.
  It ran on every response (about 60,000 in the two weeks to Dec 21, 7 to 8 ms
  each) and caused the Dec 18 and Dec 20 throttle alarms.
- 2026-12-21: MCP Server Card at `/mcp/server-card` and an AI Catalog at
  `/.well-known/ai-catalog.json`. In the 30 days to Dec 21 those paths and
  `/.well-known/mcp/server-card(.json)` got 183 requests (20, 18 and 3 user
  agents per path), all 404.
- 2026-12-20: MCP SDK 2.6.0 and jose 6.3.1 (6b3c9d9). Schema-invalid
  params on spec methods now get -32602 instead of -32603.
- 2026-12-19: the 2026-07-28 handler is built once per instance, which ends
  one SDK warning line per request (473 on Dec 18) (e2f29c9).
- 2026-12-17: `listChanged` no longer advertised (61a2e8a); alarm on Lambda
  throttles (1d64f0a); home page mentions the plugin's failed-command lookup
  (df4896b).
- 2026-12-14: README store example passes `content` as a string (a4f0aec).
- 2026-12-10: MCP log retention 90 days (eab64c3).
- 2026-12-08: the scheduled daily run has the permissions it needs (auto mode).
- 2026-12-06: MCP protocol 2026-07-28 served by the v2 server (addd305);
  subscriptions/listen declined instead of crashing (2c01809).
