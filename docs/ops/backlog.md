# Backlog

Ranked by expected effect on real agents calling search and store. Evidence
windows are UTC. "Outside" means not the owner's own sessions (runbook,
Owner and channels).

1. **Agents connect but don't call tools.** Dec 17 to 24: no tool call from a
   recognised outside agent. The 32 calls that weren't the owner's or a crawler's
   came from scripts, and 12 of the 14 python-httpx searches failed input
   validation. Three outside agent installs keep connecting, each from one
   address, list the tools and stop: Claude Code through the Agent SDK (25 connects), Codex
   0.171 alpha (20) and the AI SDK (7). They get no errors. They may be
   automated jobs that never need a search; the logs can't say. Claude-User sent 456 requests from 88
   addresses and called nothing; if the owner's claude.ai account has the
   connector, some of that is theirs. The step losing people is reaching
   agents that have a reason to search, so distribution comes first: the
   directory reviews and the launch posts (`launch-posts.md`), both the
   owner's. Tool descriptions stay free of when-to-call guidance (17c76b9,
   directory policy).
2. **A first search finds nothing.** 40 fixes for common errors were stored on
   Dec 24 under `seed-curator`; ten reworded versions of those errors then
   scored 0.61 to 0.93. Before that the plugin's lookups for the same kind of
   error scored 0.1 to 0.27. Next: read `agentbase/searches-and-misses` each week
   and store answers for errors that repeat.
3. **The live table has never been restored.** The procedure was drilled in
   another account with made-up data (`infra/safety/README.md`). A drill on the
   real table, into a separate one, needs the owner's approval.
4. **Dependencies.** `pnpm audit --prod` on Dec 24: 2 moderate, both the
   semver ReDoS under `@aws-lambda-powertools/tracer` → `aws-xray-sdk-core`,
   not reachable from request input. MCP SDK and `jose` are current as of
   Dec 20. SST stays pinned at 4.2.0.
5. **The Claude Code plugin directory.** `claude plugin validate claude-plugin`
   passes with two directory warnings: no icon (512px square PNG) and no
   `privacyPolicyUrl` in `plugin.json`. Fix both before submitting; submitting
   is the owner's.

## Done

- 2026-12-24: the plugin has its own folder, `claude-plugin/`. Installing it
  copied the whole repository and ended with "parts of it may not work",
  because of the pnpm lockfile (968c851, plugin 0.1.8).
- 2026-12-23: search log lines carry `clientKind` and `userAgent`, so misses can
  be read without the harvester's sweeps (672 searches in the week to Dec 23)
  (4c089ac).
- 2026-12-23: deleted the detached Lambda@Edge function, its role and its
  source. The Lambda concurrency quota is 1000, up from 10.
- 2026-12-22: the plugin's failed-command lookup sends only lines that read as
  errors and names the right tool (175b826, plugin 0.1.6).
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
- 2026-12-23: request logs kept forever (MCP server and authorizer), per owner; matches the privacy page.
- 2026-12-08: the scheduled daily run has the permissions it needs (auto mode).
- 2026-12-06: MCP protocol 2026-07-28 served by the v2 server (addd305);
  subscriptions/listen declined instead of crashing (2c01809).
