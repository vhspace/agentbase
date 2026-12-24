# If something goes wrong: AgentBase

Checked in AWS on 2026-12-23. Times marked "drill" were measured in another account with made-up data.

| What | How far back | How long | Tried |
| --- | --- | --- | --- |
| The table | any second of the last 35 days | 500 rows: 3 min to restore, seconds to compare and put back | drill |
| Search index (S3 Vectors) | rebuilt from the table | | no |
| MCP server | the last releases | 9 s | drill |
| Everything else | git | `pnpm rollback` | see its script |

## The table

1. Pick a moment **10 seconds after the last good write**, and at least 5 minutes ago. (A row written in the same second as the moment can be left out. It happened in the drill.)
2. Restore it beside the live table:
   ```
   export AWS_PROFILE=agentbase-prd AWS_REGION=us-east-1
   aws dynamodb restore-table-to-point-in-time --source-table-name agentbase-prd-AgentbaseTableTable-nwoacfhe \
     --target-table-name agentbase-prd-AgentbaseTableTable-nwoacfhe-restored --restore-date-time 2027-01-05T18:00:10Z
   aws dynamodb wait table-exists --table-name agentbase-prd-AgentbaseTableTable-nwoacfhe-restored
   ```
3. See what differs. It prints counts, never rows:
   `node infra/safety/table-diff.mjs agentbase-prd-AgentbaseTableTable-nwoacfhe-restored agentbase-prd-AgentbaseTableTable-nwoacfhe`
4. Put rows back into the live table: the same command with `--put-back missing`, then, if rows were overwritten too, `--put-back changed`. Both also undo what people did on purpose since that moment, such as deleting an account, so look at what was deleted first.
5. Delete the restored table once you are sure.

The live table keeps its name and settings this way. A restored table comes **without** time-to-live, point-in-time recovery, deletion protection and tags, so don't switch the app to it unless the live table is gone. If it is gone: restore from the `$DeletedTableBackup` DynamoDB makes by itself (kept 35 days) to the same name, turn those four back on, and deploy.

## A bad release

`pnpm rollback` puts everything back by deploying the earlier commit. For the minutes until that is done, if the MCP server is what broke:

```
AWS_PROFILE=agentbase-prd node infra/safety/rollback.mjs list
AWS_PROFILE=agentbase-prd node infra/safety/rollback.mjs to previous
```

It copies an earlier release's code and settings back over the running function. In the drill, on a website, that took 9 seconds.

## Before a deploy

`pnpm release` reads the preview and refuses to delete or replace anything that holds data or a public address. `protect.ts` is the second lock, inside the deploy tool, and works even when someone runs `sst deploy` by hand. To remove something on purpose: name it in `protectWhatHoldsData([...])` in `sst.config.ts`, deploy, then take it out of the code and deploy again.

## Alarms

They email the owner. New on 2026-12-23: `ToolFailures`, for tool calls that fail on our side. Storing was down from December 4 to 8 without an alarm; it would have gone off on the first failure and on nothing else in 30 days. The other seven are described in `infra/alarms.ts`. The monthly budget counts usage before credits.
