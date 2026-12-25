#!/usr/bin/env node
// Holds known problems where they are. ratchet.json lists how many each file has, per rule, and the
// length of every long file. The check fails when a number goes up. One that went down passes and is
// printed: two branches that each fixed something merge without a conflict and are then better than
// either list says, and that must not stop a release.
//
//   node scripts/quality/ratchet.mjs            check
//   node scripts/quality/ratchet.mjs --update   write lower numbers; refuses to raise one
//   node scripts/quality/ratchet.mjs --init     write today's numbers, after adding a check or moving a file
//   node scripts/quality/ratchet.mjs --commit   for the commit hook: runs only the checks marked "quick",
//                                               writes what they lowered and stages the list
//
// This file is the same in every repo that uses it. What differs between them is in ratchet.json.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { relative } from "node:path";

const LIST = "scripts/quality/ratchet.json";
const CODE = /\.(?:[cm]?[jt]sx?|css)$/;

/** @typedef {Record<string, Record<string, number>>} Counts by file, then by rule */
/** @typedef {{ reads: keyof typeof READERS, command: string[], quick?: boolean }} Check */
/** @typedef {{ maxLines: number, ignore?: string[], checks: Check[], files: Counts }} List */

/** @param {string[]} command */
function run([program = "", ...args]) {
  const { status, stdout, stderr, error } = spawnSync(program, args, { encoding: "utf8", maxBuffer: 2 ** 30 });
  if (error) throw error;
  return { status, stdout, stderr };
}

/**
 * One [file, rule] pair per problem, by the kind of output a checker writes. A checker that was
 * stopped, or that looked at nothing, reports fewer problems than there are. So each of these
 * throws unless the output shows a whole run.
 */
const READERS = {
  /** @param {string} out @returns {string[][]} */
  tsc(out) {
    // Such an error is about the project, not a line of code, and tsc often skips the types after one.
    const [broken] = out.match(/^(?:\S.*\.json\(\d+,\d+\): )?error TS\d+:.*/m) ?? [];
    if (broken) throw new Error(broken);
    // This comes after the last error, because of --diagnostics.
    if (!/^Files: +[1-9]/m.test(out)) throw new Error("no 'Files:' line at the end, which --diagnostics prints");
    const errors = out.matchAll(/^(\S.*?)\(\d+,\d+\): error (TS\d+):/gm);
    return [...errors].map(([, file = "", rule = ""]) => [file, rule]);
  },
  /** @param {string} out @returns {string[][]} */
  biome(out) {
    /** @type {{ summary: Record<string, number>, diagnostics: { location: { path: string }, category: string }[] }} */
    const { summary, diagnostics } = JSON.parse(out);
    const { changed = 0, unchanged = 0, diagnosticsNotPrinted = 0 } = summary;
    if (changed + unchanged === 0) throw new Error("it looked at no files");
    if (diagnosticsNotPrinted > 0) throw new Error("it left some findings out; add --max-diagnostics=none");
    return diagnostics.map(({ location, category }) => [location.path, category]);
  },
  /** ESLint's JSON has whole paths, and no rule for a file it can't parse. @param {string} out @returns {string[][]} */
  eslint(out) {
    /** @type {{ filePath: string, messages: { ruleId: string | null }[] }[]} */
    const files = JSON.parse(out);
    if (files.length === 0) throw new Error("it looked at no files");
    return files.flatMap(({ filePath, messages }) => {
      const file = relative(process.cwd(), filePath);
      return messages.map(({ ruleId }) => [file, ruleId ?? "unreadable"]);
    });
  },
};

/** What each kind of checker calls its rules, to tell whose number it is. Biome's and ESLint's look alike. */
const RULES = { tsc: /^TS\d+$/, biome: /^(?!TS\d+$|lines$)/, eslint: /^(?!TS\d+$|lines$)/ };

/** @param {Check} check */
function findings({ reads, command }) {
  const { status, stdout, stderr } = run(reads === "tsc" ? [...command, "--diagnostics"] : command);
  try {
    // Checkers end with 1 or 2 when they found something. Null means that a signal stopped it.
    if (status === null || status > 2) throw new Error(`it ended with ${status ?? "a signal"}`);
    const found = READERS[reads](stdout);
    if (status !== 0 && found.length === 0) throw new Error(`it ended with ${status} and no findings`);
    return found;
  } catch (error) {
    throw new Error(`Not a whole run, so it doesn't count: ${command.join(" ")}\n${error}\n${stderr}`);
  }
}

/** @param {Omit<List, "files">} list */
function count({ maxLines, ignore = [], checks }) {
  /** @type {Counts} */
  const counts = {};
  const add = (/** @type {string} */ file, /** @type {string} */ rule, n = 1) => {
    const rules = counts[file] ?? {};
    counts[file] = { ...rules, [rule]: (rules[rule] ?? 0) + n };
  };
  for (const check of checks) {
    for (const [file = "", rule = ""] of findings(check)) add(file, rule);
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

/** @template T @param {Record<string, T>} object */
const byKey = (object) => Object.fromEntries(Object.entries(object).sort(([a], [b]) => (a < b ? -1 : 1)));

/** @param {Counts} counts */
const size = (counts) => Object.values(counts).reduce((sum, rules) => sum + Object.keys(rules).length, 0);

/** @param {List} list @param {Counts} counts */
function write(list, counts) {
  const files = byKey(Object.fromEntries(Object.entries(counts).map(([file, rules]) => [file, byKey(rules)])));
  writeFileSync(LIST, `${JSON.stringify({ ...list, files }, null, 2)}\n`);
  console.log(`${LIST}: ${size(files)} numbers held`);
}

/** Lowers what the quick checks find lower. Every other number stays, and none goes up. @param {List} list */
function lowerAtCommit(list) {
  // The files on disk are counted, so they have to be the ones that are committed. `git commit <file>`
  // commits from an index of its own, and the list added to that would be missing from the usual one.
  if (run(["git", "diff", "--quiet"]).status !== 0 || process.env.GIT_INDEX_FILE?.includes("next-index-")) return;
  const now = count({ ...list, checks: list.checks.filter((c) => c.quick) });
  const notRun = list.checks.filter((c) => !c.quick).map((c) => RULES[c.reads]);
  /** @type {Counts} */
  const files = {};
  for (const [file, rules] of Object.entries(list.files)) {
    for (const [rule, was] of Object.entries(rules)) {
      const unknown = existsSync(file) && notRun.some((r) => r.test(rule));
      const is = unknown ? was : Math.min(was, now[file]?.[rule] ?? 0);
      if (is > 0) files[file] = { ...files[file], [rule]: is };
    }
  }
  const { better } = compare(list.files, files);
  if (better.length === 0) return;
  write(list, files);
  console.log(better.join("\n"));
  run(["git", "add", "--", LIST]);
}

/** @param {List} list @param {string | undefined} mode */
function check(list, mode) {
  const now = count(list);
  const { worse, better } = compare(list.files, now);
  if (worse.length > 0 && mode !== "--init") {
    console.error(`Worse than ${LIST} allows (over ${list.maxLines} lines counts too):\n${worse.join("\n")}`);
    process.exitCode = 1;
  } else if (mode === "--update" || mode === "--init") {
    write(list, now);
  } else {
    if (better.length > 0) {
      console.log(`Better than ${LIST} says:\n${better.join("\n")}`);
      console.log("Keep it that way: node scripts/quality/ratchet.mjs --update");
    }
    console.log(`Ratchet: ${size(now)} numbers held, none worse`);
  }
}

const mode = process.argv[2];
/** @type {List} */
const list = JSON.parse(readFileSync(LIST, "utf8"));
if (mode === "--commit") lowerAtCommit(list);
else check(list, mode);
