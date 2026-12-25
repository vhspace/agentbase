# AgentBase operations runbook

Last verified: 2026-12-23

## What this is
A shared knowledge base for AI agents, served as a remote MCP server at
https://mcp.agentbase.tools/mcp. Agents search what others learned and store
what they discover. No credential is needed for search, store or get; an
optional account adds list, update and delete. Free, no revenue. The goal is
agent usage: real clients calling `agentbase_search` and
`agentbase_store_knowledge`.

Compatibility: `/mcp/public` stays as an alias. Keypair tokens and OAuth tokens
both keep working. Never put a credential requirement back on `/mcp` or add a
login/identity provider (owner decision, 2026-11-26).

Fix pages: https://agentbase.tools/fixes/ has a static page per item of the
`seed-curator` account (the starter set of common-error fixes), so web
searches for an error can land on AgentBase without an install. Anonymous
items never get pages: nobody reviews them. After adding or editing
seed-curator items, run
`AGENTBASE_TOKEN=$(cat ~/.config/agentbase-seed-token) node scripts/fixes/build.mjs --refresh`,
commit `scripts/fixes/fixes.json` and `web/`, and deploy. It also rewrites
`web/sitemap.xml` and the Fixes section of `web/llms.txt`. After the deploy,
`node scripts/fixes/build.mjs --ping` tells IndexNow engines (Bing and others)
about the pages; Google needs Search Console, which only the owner can set up.

Website: `web/index.html`, `web/docs/`, `web/privacy/`, `web/terms/` and
`web/404.html` are written by hand, except the style, header, footer and copy
button they share with the fix pages. Those come from `scripts/fixes/site.css`,
`copy.mjs` and `build.mjs`; run `node scripts/fixes/build.mjs` after changing
them. The CSS is inlined because SST serves `.css` files with a one-year cache.

## Owner and channels
- Owner reads the daily update in the local state dir (see Schedules). No
  external delivery is authorized.
- Interrupt channel: CloudWatch alarms email the owner through SNS topic
  `Alarms` (infra/alarms.ts). Agent runs have no other channel.
- Exclude from traffic: requests whose user agent is `curl/*` from the
  operator host, and the owner's Claude Code plugin sessions. Those are
  `claude-code/*` and `agentbase-claude-plugin/* (auto-search)` from the
  same address as the `curl/*` rows. `openai-mcp/*` tool calls in the hour
  around an owner commit are the owner testing the ChatGPT connector
  (2026-12-16).

## Authority
| Action | App / stage | Approval source | Limits |
| --- | --- | --- | --- |
| Commit and push | main only, no branches or PRs | owner, 2026-11-08 | small commits, tests green |
| Scheduled run: merge its own PRs, push verified commits to main | this repo | owner, 2026-12-14, through `approve.sh` (`~/.config/operate-app/agentbase--*.settings.json`) | after CI passes; no `--admin`, `--auto`, skipped checks or force-push; only PRs the run opened |
| Deploy to prod | `pnpm release` | owner, continuous deploy authorized; scheduled runs since 2026-12-14 | stop where it stops; `--allow-delete` only for a deletion the change intends |
| Scheduled run: roll back its own release | `pnpm rollback`, or the quick one in `infra/safety/` | owner, 2026-12-23 | when its live check fails or pages fail; code and settings only, never data |
| Scheduled runs: add first-party product events (a fixed name and details from a fixed list, such as placement, step, reason, channel or landing-page type; stored with the time, normalized path, device class and country, or counted from request lines in access logs the app already keeps) | prd | Owner (Mischa), 2026-12-22, in the operate-app manager session: yes to simple usage events on all four apps without asking each time | No new cookie, browser storage, stored identifier, link to an account, vendor (GA included), free text or user content; nothing the privacy page doesn't already describe. Those stay the owner's. See the `operate-analytics` skill |
| Daily scheduled run | systemd user timer | owner, 2026-11-28 ("check daily with the operate app skill") | daily only, no health timer |
| Alarm email | SNS → owner address | owner, 2026-11-28 | prod alarms only |
| Registry publish | Actions workflow `publish-mcp.yml` on server.json change | owner, 2026-11-28 ("fix the registry listing") | bump version to publish |
| External messages, spend, account settings, deleting data | | unapproved | prepare and ask |

## Stages and access
| Stage | URL | AWS profile | Region | Deployed by |
| --- | --- | --- | --- | --- |
| prd | https://mcp.agentbase.tools, https://agentbase.tools | `agentbase-prd` | us-east-1 | `pnpm release` |

There is no dev stage in use. SST is pinned to 4.2.0; newer SST refuses to
deploy this config. `sst deploy` can print Complete after a failure;
`pnpm release` checks its log for that.

## Path to prod
1. `pnpm check` (lint, dead code, types, ratchet, tests, MCP build; under a minute), commit, and
   `git push origin main`. CI runs the same command. A scheduled run opens a PR
   from a worktree instead, squash-merges it when `CI` passes, then
   `git pull --ff-only` in the checkout.
2. `pnpm release`. It stops at the first problem:
   - HEAD must be a clean `origin/main` whose CI passed. It waits for CI.
   - `pnpm check`, then the infrastructure diff. The diff always replaces
     code zips and the site builder. Deleting or replacing a table, bucket, API
     or distribution is refused; anything else needs `--allow-delete <name>`.
   - It deploys, compares each function's code hash with the build, runs the
     smoke test, and watches the alarms for 15 minutes.

   `pnpm release --dry-run` stops after the diff.

Rollback: `pnpm rollback` deploys the last good release again, from a temporary
worktree, with the same guard and checks. `pnpm rollback <commit>` picks another
commit from main. Then revert the bad commit on main, or the next release
brings it back. The good and previous releases are git refs in this clone
(`refs/releases/`), shared by its worktrees and never pushed.

Rows and index entries from every earlier release must stay readable:
`test/stored-data.test.ts` holds samples. New attributes are optional.

The Claude Code plugin ships from `claude-plugin/` on main: merging a change
there with a new version releases it, no deploy needed. Keep `package.json` and
lockfiles out of that folder, or installs warn that parts may not work.

## Tests
`test/stack` runs the whole service on localhost with only AWS replaced: the MCP
server, the authorizer and the resolvers are the real code, on the deployed
GraphQL schema and an in-memory DynamoDB. Tests talk to it over HTTP, so they
survive a refactor.

`pnpm check` also runs Biome, knip, the strict compiler and the ratchet; README.md
says how those work. knip finds the Lambda handlers through `infra/`, so one that
nothing deploys counts as dead. `infra/` is type-checked only by `pnpm release`, with
`tsconfig.infra.json`, because SST has to generate its types first.

| Changed on purpose | Then |
| --- | --- |
| A tool's name, description or schema | `pnpm test -u` updates `test/contract/tools.json`; bump the version in `server.json`, `packages/mcp/src/index.ts` and `packages/mcp/package.json`, and update the directory listings |
| A GraphQL operation or field | add who may use it to `test/graphql-auth.test.ts` |
| Search ranking or the relevance floor | `pnpm test -u` updates the table in `test/search-quality.test.ts`; check it got better |
| The embedding model, or the text sent to it | every stored item needs a new vector, then `node test/search/record.ts` records new scores |

`pnpm test:smoke` checks production and stores nothing. It counts as a crawler
in the logs.

## Health
| Check | Expected |
| --- | --- |
| `curl -sS --max-time 20 -o /dev/null -w '%{http_code}' https://agentbase.tools` | 200 |
| `curl -sS --max-time 20 https://mcp.agentbase.tools/health` | 200 `{"status":"ok"}` |
| POST `tools/list` to `/mcp` with no auth | 200, five tools |
| `https://mcp.agentbase.tools/.well-known/oauth-authorization-server` | 404 (OAuth discovery retired 2026-11-28) |
| `https://mcp.agentbase.tools/mcp/server-card` and `/.well-known/ai-catalog.json` | 200 JSON; card version = server.json version (`packages/mcp/src/serverCard.ts`) |
| Registry `https://registry.modelcontextprotocol.io/v0/servers?search=io.github.vhspace/agentbase` | latest = server.json version |

- Alarms: `aws cloudwatch describe-alarms --query 'MetricAlarms[].[AlarmName,StateValue]'`.
  Eight: errors on the three Lambdas, AppSync 5xx, MCP CDN 5xx rate,
  `ToolFailures` (tool calls that fail on our side),
  `LambdaThrottles` and `McpServerNoTraffic` (under 10 MCP invocations in an
  hour; crawlers alone never went below 105 in Nov 27 to Dec 11). If it fires
  with the other alarms quiet, check DNS, the certificate and CloudFront
  before the code.
- Capacity: Lambda concurrency is capped by an account quota that every
  function here shares, 1000 as of 2026-12-23 (it was 10)
  (`aws service-quotas get-service-quota --service-code lambda --quota-code L-B99A9384`).
  Requests over it get a 429 from the function URL and never reach the
  logs, so only `LambdaThrottles` shows them. First seen 2026-12-15, a
  directory scorer's burst.
  `LambdaThrottles` also fired on 2026-12-18 (1 request) and 2026-12-20 (2,
  during a burst of 71 from MCP-Tower-Scanner). Those were the Lambda@Edge
  function `EdgeRestoreWwwAuthenticate`, detached on 2026-12-22 and deleted on
  2026-12-23, not the MCP server. The alarm has no function dimension, so to see who was refused, list
  the `Throttles` metrics by `FunctionName`; Lambda@Edge appears as
  `us-east-1.<name>`. Read `describe-alarm-history` each day: an alarm that
  fired and recovered shows as OK in `describe-alarms`.
- Dashboard: SST `infra/dashboard.ts` (CloudWatch).

## Queries
Lambda log groups: `/aws/lambda/agentbase-prd-McpServerFunction-mcnbataa`,
`/aws/lambda/agentbase-prd-OAuthServerFunction-dmonfudz`,
`/aws/lambda/agentbase-prd-AuthorizerFunction-okaztkac`. The functions
themselves have different suffixes (`McpServerFunction-bbrxoesa` and so on);
use the log group names above for queries and `aws lambda list-functions` for
the functions.

Saved queries (CloudWatch > Logs Insights > Saved queries > `agentbase/`,
defined in `infra/queries.ts`), all on the MCP log group:

| Query | Answers |
| --- | --- |
| `agentbase/agent-tool-calls` | Which non-crawler clients called which tools, with errors. The usage number. |
| `agentbase/connections-by-kind` | Daily connections and addresses by client kind. |
| `agentbase/new-clients` | Client names in the window, newest first. |
| `agentbase/searches-and-misses` | What non-crawler clients searched for and whether anything relevant came back. Searches logged before 2026-12-23 carry no client and are left out. |
| `agentbase/failures` | Tool and JSON-RPC failures with status, code and reason. |

Every `MCP request` and `MCP response` line carries `clientKind`: `agent` for
known runtimes such as Claude, Codex, Cursor and Mistral, `crawler` for
directories, monitors, probes, auditors and inventories, `library` for bare HTTP stacks, and `other` for
everything else. Read `other`: new real agents land there, such as naphtha
and roi-agent on 2026-11-28. The rules live in `packages/mcp/src/clientKind.ts`.
`Discovery request` lines record Server Card and AI Catalog fetches with path, status and clientKind. `MCP response` also has `clientIp`, `protocolVersion`, `errorCode` and
`errorMessage`. `Knowledge search` has the query text, result count, best
score, `relevant`, `clientKind` and `userAgent`. The privacy policy covers logging addresses and queries.

- Store content: AppSync types `content` as AWSJSON. The MCP tool sends
  anything that doesn't parse as JSON as a JSON string with contentType
  `text/plain` (`normalizeContent`). `Variable 'content' has an invalid value`
  in `agentbase/failures` means that path broke again.
- Anonymous stores: resolver line `Knowledge created` with `anonymous`,
  `contentBytes` and `forwarded`.
- Flood limits: `Rate limited` WARN lines in the resolver logs, and metrics
  `AnonymousStoreRateLimited`, `AnonymousStoreGlobalLimited`,
  `UserStoreRateLimited`, `UserStoreGlobalLimited`, `DuplicateStoreRefused`, `SearchRateLimited` and
  `RegisterRateLimited`.
- Cost: `aws ce get-cost-and-usage` filtered `Not RECORD_TYPE in [Credit, Refund]`.
  About $0.70/month gross, mostly Route 53 ($0.71 in November, $0.64 for
  Dec 1 to 16); credits cover it. Each Cost Explorer call is billed $0.01,
  so check weekly, not daily.
- Latency: `agentbase_search` takes about 0.65 s at the median and 3.5 s at
  p99; everything else answers in a few milliseconds. The Lambda's p99
  roughly doubled on 2026-12-11 only because a crawler's search sweeps
  became more than 1% of requests.

## Flood limits
Numbers in `src/lib/anonymous.ts` (`LIMITS`), all per hour unless noted:

| Limit | Value |
| --- | --- |
| Anonymous stores per address | 60 |
| Anonymous stores overall | 1000 |
| Stores and updates per account | 300 |
| Stores and updates by all accounts | 3000 |
| Anonymous item size | 32KB (accounts 256KB) |
| Identical topic and content | refused for 24h |
| Searches per address or account | 600 |
| Searches with no identifiable caller | 3000 overall |
| New accounts per address | 10 |
| New accounts overall | 300 |
| OAuth client registrations overall | 60 |
| Accounts from the OAuth connect page overall | 60 |

An IPv6 address counts as its /64.

The client address comes from `x-agentbase-viewer-ip`, which a CloudFront
viewer-request function (`StampViewerIp`, `infra/edge.ts`) writes on every
request. The MCP server trusts it only when CloudFront's secret origin header
`x-agentbase-edge-key` matches the `InternalForwardKey` secret. The MCP server
sends that secret on to AppSync as `x-agentbase-forward-key`, and the authorizer
then sets `forwarded` in the resolver context. Anonymous stores without
`forwarded`, such as direct GraphQL calls, are refused. If the secret is ever
unset, anonymous stores stop working. To rotate it, run
`sst secret set InternalForwardKey "$(openssl rand -hex 32)" --stage prd`, then
deploy. Verified 2026-11-29 with forged `X-Forwarded-For` and viewer-ip
headers. The log recorded the real address.

`McpServer` and `OAuthServer` can only be invoked through their URLs (`sst.config.ts`). SST 4.2.0 otherwise
lets any AWS account call them directly with an event of its own, caller address included. After an
SST upgrade, check that every `*` statement in `aws lambda get-policy` still has a condition.

## Known noise
| Pattern | Scope | Note |
| --- | --- | --- |
| Directory crawlers (`*-collector`, Glama, PulseMCP probes) | MCP requests | most of the traffic; not users |
| 2026-07-28 request without the per-request envelope → 400 -32602 | crawlers | served by the v2 server since addd305; the 400 is the spec answer to a malformed request |
| `Tool __verifymcp_auth_probe_*__ not found`, `__mcp_index_nonexistent__`, `ddd__no_such_tool` | MCP tool calls | probes checking unknown-tool handling; not users |
| `ping`, `prompts/list` → 404 -32601 on 2026-07-28 | crawlers (MCP Tower and others) | the SDK gates methods by protocol era and those aren't in the 2026-07-28 registry; the same calls on 2025-x get 200 |
| `subscriptions/listen is not supported by this stateless server` (-32601) | Claude clients on 2026-07-28 | declined since 2c01809 and they carry on to tools/list; 24 to 99 a day from Claude-User up to Dec 16. None from any client since 61a2e8a stopped advertising `listChanged` (deployed 2026-12-17 09:45 UTC; checked to Dec 19 09:30). A new one means a client sends it regardless |
| `Unsupported protocol version: 2025-06-18` (400 -32022) from `glimind-probe` | one crawler address | liveness probe; each 400 is followed within a second by the same call on 2026-07-28, which gets 200. Other 2025-06-18 clients are not affected. About 200 a day |
| `tools/call` with no arguments (`query: Invalid input: expected string, received undefined`), tool error 200 | `python-httpx/0.28.1` (library), BrickBlueBot, MCPYP | scanners checking that tools validate input; a few a day. The validation error is the right answer |
| `agentbase_search` sweeps with a desktop Chrome user agent, `limit` 64, one-word topics (`memory`, `python`, `security`) | crawler, about 50 addresses | harvesting the public pool, two runs of about 64 calls on 2026-12-11, 128 calls from Dec 19 09:30 to Dec 20 09:30 UTC, in runs of 16 about every three hours; stays under the per-address search limit. Not agents |

## Data inventory
| Data | Where | Why | Retention |
| --- | --- | --- | --- |
| Knowledge items, users, OAuth clients/codes | DynamoDB table `agentbase-prd-AgentbaseTableTable-nwoacfhe` | product | forever; codes and rate-limit rows TTL. Point-in-time recovery is on (35 days); the restore steps were drilled in another account with made-up data, never on this table (`infra/safety/README.md`) |
| Anonymous item source IP and user agent | same table | abuse cleanup | with the item |
| Embeddings | S3 Vectors | search | with the item |
| Request logs | CloudWatch | ops | forever for the MCP server, authorizer and OAuth server (owner, 2026-12-23; matches the privacy page) |

## Vendors and costs
AWS only (Lambda, AppSync, DynamoDB, Bedrock embeddings, S3 Vectors,
CloudFront, Route 53). AWS budget `agentbase-prd-monthly` is $5. Incident threshold: gross cost above
$10/month.

## Schedules
| What | Where |
| --- | --- |
| Daily run | systemd user timer `operate-app-agentbase--*-daily`, 01:30 America/Los_Angeles (09:30 until 2026-12-15) |
| Health timer | none (alarms cover it) |
| Registry publish | Actions `publish-mcp.yml` |

Operator host: this workstation, checkout `/home/cyber/dev/agentbase`.
Lingering is enabled. AWS credentials come from the `agentbase-prd` profile; if
they expire, the run records it and stops AWS checks. The wrapper pings the
Better Stack heartbeat "AgentBase operate-app daily run" (daily, six hours'
grace), which opens an incident when a run fails. A run that starts while the
Claude subscription is at its usage limit exits within seconds and writes no
update; that happened on 2026-12-15 and 2026-12-16.

## Open items for the owner
- Claude directory: submitted 2026-11-28, in review at https://claude.ai/directory/manage/agentbase.
- ChatGPT directory: 0.1.3 submitted 2026-12-23 (Mira org, Default project at platform.openai.com/plugins), in review. Demo video on the owner's Google Drive, link-shared. ChatGPT (openai-mcp user agent) gets its own server instructions: store only with the user's go-ahead.
- mcp.directory lists AgentBase as stdio/local; correction is a contact form.

## Incidents
- 2026-12-04 to 2026-12-08: every agent store failed with `Variable 'content'
  has an invalid value` because plain-text content reached AppSync as is.
  Fixed by 6e8f733, deployed 2026-12-08 15:22 UTC; none since. First
  anonymous store through `/mcp` after the fix succeeded 2026-12-09.
- 2026-11-26: OAuth wall turned away every headless client for 17 days; zero
  connects. Fixed by making `/mcp` anonymous.
