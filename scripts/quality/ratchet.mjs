#!/usr/bin/env node
// Holds known problems where they are. ratchet.json lists how many each file has, per rule, and the
// length of every long file. The check fails when a number goes up, and when one went down without
// the list following.
//
//   node scripts/quality/ratchet.mjs            check
//   node scripts/quality/ratchet.mjs --update   write lower numbers; refuses to raise one
//   node scripts/quality/ratchet.mjs --init     write today's numbers, after adding a check or moving a file
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const LIST = "scripts/quality/ratchet.json";
const CODE = /\.(?:[cm]?[jt]sx?|css)$/;

/** @typedef {Record<string, Record<string, number>>} Counts by file, then by rule */

/** @param {string[]} command */
function run([program = "", ...args]) {
  const { status, stdout, stderr, error } = spawnSync(program, args, { encoding: "utf8", maxBuffer: 2 ** 30 });
  if (error) throw error;
  return { status, stdout, stderr };
}

/** One [file, rule] pair per problem, by the kind of output a checker writes. */
const READERS = {
  /** @param {string} out @returns {string[][]} */
  tsc: (out) =>
    [...out.matchAll(/^(\S.*?)\(\d+,\d+\): error (TS\d+):/gm)].map(([, file = "", rule = ""]) => [file, rule]),
  /** @param {string} out @returns {string[][]} */
  biome: (out) =>
    JSON.parse(out).diagnostics.map((/** @type {{ location: { path: string }, category: string }} */ d) => [
      d.location.path,
      d.category,
    ]),
};

/** @param {{ maxLines: number, ignore?: string[], checks: { reads: keyof typeof READERS, command: string[] }[] }} list */
function count({ maxLines, ignore = [], checks }) {
  /** @type {Counts} */
  const counts = {};
  const add = (/** @type {string} */ file, /** @type {string} */ rule, n = 1) => {
    const rules = counts[file] ?? {};
    counts[file] = { ...rules, [rule]: (rules[rule] ?? 0) + n };
  };
  for (const { reads, command } of checks) {
    const { status, stdout, stderr } = run(command);
    const found = READERS[reads](stdout);
    // A checker that failed to start must not look like a clean run.
    if (status !== 0 && found.length === 0) throw new Error(`${command.join(" ")} failed\n${stdout}${stderr}`);
    for (const [file = "", rule = ""] of found) add(file, rule);
  }
  const listed = run(["git", "ls-files", "--cached", "--others", "--exclude-standard"]);
  if (listed.status !== 0) throw new Error(`git ls-files failed\n${listed.stderr}`);
  const files = listed.stdout.split("\n");
  for (const file of new Set(files)) {
    if (!CODE.test(file) || ignore.some((path) => file.startsWith(path)) || !existsSync(file)) continue;
    const lines = readFileSync(file, "utf8").split("\n").length - 1;
    if (lines > maxLines) add(file, "lines", lines);
  }
  return counts;
}

/** @param {Counts} before @param {Counts} now */
function compare(before, now) {
  /** @type {string[]} */
  const worse = [];
  /** @type {string[]} */
  const better = [];
  for (const file of new Set([...Object.keys(before), ...Object.keys(now)])) {
    for (const rule of new Set([...Object.keys(before[file] ?? {}), ...Object.keys(now[file] ?? {})])) {
      const [was, is] = [before[file]?.[rule] ?? 0, now[file]?.[rule] ?? 0];
      if (is !== was) (is > was ? worse : better).push(`  ${file}  ${rule}  ${was} -> ${is}`);
    }
  }
  return { worse, better };
}

/** @param {Counts} counts */
const sorted = (counts) =>
  Object.fromEntries(
    Object.entries(counts)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([file, rules]) => [file, Object.fromEntries(Object.entries(rules).sort(([a], [b]) => (a < b ? -1 : 1)))]),
  );

const mode = process.argv[2];
const list = JSON.parse(readFileSync(LIST, "utf8"));
const now = count(list);
const { worse, better } = compare(list.files, now);
const total = Object.values(now).reduce((sum, rules) => sum + Object.keys(rules).length, 0);

if (worse.length > 0 && mode !== "--init") {
  console.error(`Worse than ${LIST} allows (over ${list.maxLines} lines counts too):\n${worse.join("\n")}`);
  process.exitCode = 1;
} else if (mode === "--update" || mode === "--init") {
  writeFileSync(LIST, `${JSON.stringify({ ...list, files: sorted(now) }, null, 2)}\n`);
  console.log(`${LIST}: ${total} numbers held`);
} else if (better.length > 0) {
  console.error(
    `Better than ${LIST} says:\n${better.join("\n")}\nKeep it that way: node scripts/quality/ratchet.mjs --update`,
  );
  process.exitCode = 1;
} else {
  console.log(`Ratchet: ${total} numbers held, none worse`);
}
