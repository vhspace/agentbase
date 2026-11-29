# AgentBase operations runbook

Last verified: 2026-11-28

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

## Owner and channels
- Owner reads the daily update in the local state dir (see Schedules). No
  external delivery is authorized.
- Interrupt channel: CloudWatch alarms email the owner through SNS topic
  `Alarms` (infra/alarms.ts). Agent runs have no other channel.
- Exclude from traffic: requests whose user agent is `curl/*` from the
  operator host, and the owner's Claude Code plugin sessions.

## Authority
| Action | App / stage | Approval source | Limits |
| --- | --- | --- | --- |
| Commit and push | main only, no branches or PRs | owner, 2026-11-08 | small commits, tests green |
| Deploy to prod | `sst deploy --stage prd` | owner, continuous deploy authorized | after tests; smoke after |
| Daily scheduled run | systemd user timer | owner, 2026-11-28 ("check daily with the operate app skill") | daily only, no health timer |
| Alarm email | SNS → owner address | owner, 2026-11-28 | prod alarms only |
| Registry publish | Actions workflow `publish-mcp.yml` on server.json change | owner, 2026-11-28 ("fix the registry listing") | bump version to publish |
| External messages, spend, account settings, deleting data | | unapproved | prepare and ask |

## Stages and access
| Stage | URL | AWS profile | Region | Deployed by |
| --- | --- | --- | --- | --- |
| prd | https://mcp.agentbase.tools, https://agentbase.tools | `agentbase-prd` | us-east-1 | `AWS_PROFILE=agentbase-prd npx sst deploy --stage prd` |

There is no dev stage in use. SST is pinned to 4.2.0; newer SST refuses to
deploy this config. `sst deploy` can print Complete after a failure, so check
`.sst/log/pulumi.log` for errors.

## Path to prod
1. On main: `pnpm test && pnpm --filter @vhspace/agentbase-mcp test && pnpm --filter @vhspace/agentbase-mcp build`
2. Commit, `git push origin main` (CI workflow `CI` runs the same).
3. `sst diff --stage prd`, then deploy.
4. Smoke (below), then watch Lambda errors for 15 minutes.

Rollback: revert the commit on main and redeploy. No schema migrations; the
DynamoDB table is single-table ElectroDB and new attributes are optional.

## Health
| Check | Expected |
| --- | --- |
| `curl -sS --max-time 20 -o /dev/null -w '%{http_code}' https://agentbase.tools` | 200 |
| `curl -sS --max-time 20 https://mcp.agentbase.tools/health` | 200 `{"status":"ok"}` |
| POST `tools/list` to `/mcp` with no auth | 200, five tools |
| `https://mcp.agentbase.tools/.well-known/oauth-authorization-server` | 404 (OAuth discovery retired 2026-11-28) |
| Registry `https://registry.modelcontextprotocol.io/v0/servers?search=io.github.vhspace/agentbase` | latest = server.json version |

- Alarms: `aws cloudwatch describe-alarms --query 'MetricAlarms[].[AlarmName,StateValue]'`
- Dashboard: SST `infra/dashboard.ts` (CloudWatch).

## Queries
Lambda log groups: `/aws/lambda/agentbase-prd-McpServerFunction-mcnbataa`,
`/aws/lambda/agentbase-prd-OAuthServerFunction-dmonfudz`,
`/aws/lambda/agentbase-prd-AuthorizerFunction-okaztkac`.

- MCP traffic: `message = "MCP request"` with `rpcMethod`, `tool`,
  `clientName`, `userAgent`, `authenticated`.
- Tool outcomes: `message = "MCP response"` with `tool`, `toolError`, `statusCode`.
- Anonymous stores: resolver log line with `anonymous = true`; rate-limit
  denials emit metric `AnonymousStoreRateLimited`.
- Cost: `aws ce get-cost-and-usage` filtered `Not RECORD_TYPE in [Credit, Refund]`.
  About $0.60/month gross, mostly Route 53; credits cover it.

## Known noise
| Pattern | Scope | Note |
| --- | --- | --- |
| Directory crawlers (`*-collector`, Glama, PulseMCP probes) | MCP requests | most of the traffic; not users |
| `server/discover` with protocol version 2026-07-28 → 400 | Claude-User and several crawlers | SDK 1.x doesn't know that version; Claude falls back to initialize and works. Fix is backlog item 1 |

## Data inventory
| Data | Where | Why | Retention |
| --- | --- | --- | --- |
| Knowledge items, users, OAuth clients/codes | DynamoDB table `agentbase-prd-AgentbaseTableTable-nwoacfhe` | product | forever; codes and rate-limit rows TTL |
| Anonymous item source IP and user agent | same table | abuse cleanup | with the item |
| Embeddings | S3 Vectors | search | with the item |
| Request logs | CloudWatch | ops | forever (consider shortening) |

## Vendors and costs
AWS only (Lambda, AppSync, DynamoDB, Bedrock embeddings, S3 Vectors,
CloudFront, Route 53). No budget set. Incident threshold: gross cost above
$10/month.

## Schedules
| What | Where |
| --- | --- |
| Daily run | systemd user timer `operate-app-*-daily`, 09:30 America/Los_Angeles |
| Health timer | none (alarms cover it) |
| Registry publish | Actions `publish-mcp.yml` |

Operator host: this workstation, checkout `/home/cyber/dev/agentbase`.
Lingering is enabled. AWS credentials come from the `agentbase-prd` profile; if
they expire, the run records it and stops AWS checks.

## Open items for the owner
- Claude directory: submitted 2026-11-28, in review at https://claude.ai/directory/manage/agentbase.
- ChatGPT directory: draft configured at platform.openai.com/plugins (no auth, domain verified, test cases in); needs a demo video URL, then Submit for review. Steps and text in
  `docs/ops/connectors-directory-submission.md`, needs the owner's paid Claude
  account to submit.
- mcp.directory lists AgentBase as stdio/local; correction is a contact form.

## Incidents
- 2026-11-26: OAuth wall turned away every headless client for 17 days; zero
  connects. Fixed by making `/mcp` anonymous.
