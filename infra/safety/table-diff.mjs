#!/usr/bin/env node
// After a point-in-time restore: compares the restored copy of a table with the live one and puts
// lost rows back. Prints counts only, never rows. Writes nothing without --put-back.
//
//   AWS_PROFILE=... AWS_REGION=... node infra/safety/table-diff.mjs <restored> <live>
//   ... --put-back missing   rows the live table no longer has
//   ... --put-back changed   rows that differ (this also undoes good changes made since then)
//
// "missing" includes rows people deleted on purpose after that moment, so for a table with
// people's data check what was deleted, and why, before putting anything back.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [restored, live, flag, which] = process.argv.slice(2);
if (!restored || !live || (flag && !(flag === "--put-back" && ["missing", "changed"].includes(which ?? "")))) {
  console.error("usage: table-diff.mjs <restored> <live> [--put-back missing|changed]");
  process.exit(2);
}
/** @typedef {Record<string, unknown>} Row in DynamoDB's own JSON */

/** @param {string[]} args */
const aws = (...args) => {
  const out = execFileSync("aws", ["dynamodb", ...args, "--output", "json"], {
    encoding: "utf8",
    maxBuffer: 1 << 30,
    env: { ...process.env, AWS_PAGER: "" },
  });
  return out.trim() ? JSON.parse(out) : {};
};
/** @type {{ AttributeName: string }[]} */
const keySchema = aws("describe-table", "--table-name", live).Table.KeySchema;
const keyNames = keySchema.map((k) => k.AttributeName);
/**
 * The same value with its keys in order.
 * @param {unknown} v
 * @returns {unknown}
 */
const stable = (v) =>
  Array.isArray(v)
    ? v.map(stable)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.entries(v)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([k, value]) => [k, stable(value)]),
        )
      : v;
/** @param {string} table */
const rows = (table) => {
  /** @type {Row[]} */
  const items = aws("scan", "--table-name", table, "--consistent-read").Items;
  return new Map(items.map((item) => [JSON.stringify(keyNames.map((k) => item[k])), item]));
};

const old = rows(restored);
const now = rows(live);
const missing = [...old].filter(([k]) => !now.has(k)).map(([, v]) => v);
const changed = [...old]
  .filter(([k, v]) => now.has(k) && JSON.stringify(stable(v)) !== JSON.stringify(stable(now.get(k))))
  .map(([, v]) => v);
console.log(
  `restored ${old.size}, live ${now.size}: ${missing.length} missing, ${changed.length} changed, ${[...now.keys()].filter((k) => !old.has(k)).length} new since`,
);
if (!flag) process.exit(0);

const put = which === "missing" ? missing : changed;
const dir = mkdtempSync(join(tmpdir(), "table-diff-"));
try {
  const file = join(dir, "batch.json");
  for (let i = 0; i < put.length; i += 25) {
    let batch = { [live]: put.slice(i, i + 25).map((Item) => ({ PutRequest: { Item } })) };
    for (let tries = 0; Object.keys(batch).length; tries++) {
      if (tries > 8) throw new Error(`gave up after ${i} rows`);
      if (tries) await new Promise((r) => setTimeout(r, 2 ** tries * 100));
      writeFileSync(file, JSON.stringify(batch), { mode: 0o600 });
      batch = aws("batch-write-item", "--request-items", `file://${file}`).UnprocessedItems ?? {};
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(`put back ${put.length} rows`);
