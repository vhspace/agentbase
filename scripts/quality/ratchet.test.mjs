import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const RATCHET = fileURLToPath(new URL("ratchet.mjs", import.meta.url));

/** A checker written here instead of installed. What the ratchet adds to the command comes after "--". @param {string} code */
const checker = (code) => [process.execPath, "-e", code, "--"];
/** Prints errors.txt, then what --diagnostics adds, and fails when there are errors. */
const TSC = checker(`const errors = fs.readFileSync("errors.txt", "utf8");
  console.log(errors + (process.argv.includes("--diagnostics") ? "Files:              3" : ""));
  process.exitCode = errors ? 2 : 0;`);
const LINT = checker('console.log(fs.readFileSync("lint.json", "utf8"))');
const SILENT = checker("");
const TYPES = [{ reads: "tsc", command: TSC }];

/** A repo that starts with two errors in a.ts and no lint findings. */
function repo(checks = [...TYPES, { reads: "biome", quick: true, command: LINT }]) {
  const dir = mkdtempSync(join(tmpdir(), "ratchet-"));
  // Nothing of the repo around this test: git sets GIT_DIR and GIT_INDEX_FILE for what its hooks run.
  const options = /** @type {const} */ ({ cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH } });
  mkdirSync(join(dir, "scripts/quality"), { recursive: true });
  const git = (/** @type {string[]} */ ...args) => execFileSync("git", args, { ...options, stdio: "pipe" });
  git("init", "-q");
  const write = (/** @type {string} */ file, /** @type {string} */ text) => writeFileSync(join(dir, file), text);
  const LIST = "scripts/quality/ratchet.json";
  const list = () => JSON.parse(readFileSync(join(dir, LIST), "utf8"));
  /** Other checks, with the same numbers. @param {object[]} now */
  const use = (now) => write(LIST, JSON.stringify({ ...list(), checks: now }));
  write(LIST, JSON.stringify({ maxLines: 5, ignore: ["made/"], checks, files: {} }));
  const errors = (/** @type {number} */ n) => write("errors.txt", "a.ts(1,2): error TS2532: Oops.\n".repeat(n));
  errors(2);
  const report = (/** @type {object[]} */ diagnostics, /** @type {object} */ summary) => {
    write("lint.json", JSON.stringify({ summary, diagnostics }));
  };
  /** One finding in each of these files. @param {string[]} paths */
  const lint = (paths) => {
    const findings = paths.map((path) => ({ location: { path }, category: "lint/x" }));
    report(findings, { changed: 0, unchanged: 3, diagnosticsNotPrinted: 0 });
  };
  lint([]);
  const run = (/** @type {string[]} */ ...args) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [RATCHET, ...args], options);
    return { status, out: stdout + stderr };
  };
  /** Fails in every mode, for this reason, and leaves the numbers alone. @param {RegExp} reason */
  const refuses = (reason) => {
    const before = list().files;
    for (const mode of [[], ["--update"], ["--init"]]) {
      const { status, out } = run(...mode);
      assert.equal(status, 1, `${mode} ${out}`);
      assert.match(out, reason);
      assert.deepEqual(list().files, before);
    }
  };
  return { dir, git, write, use, errors, report, lint, run, refuses, files: () => list().files };
}

test("passes on the recorded numbers and fails when one goes up", () => {
  const { errors, run, files } = repo();
  assert.equal(run().status, 1);
  assert.equal(run("--init").status, 0);
  assert.deepEqual(files(), { "a.ts": { TS2532: 2 } });
  assert.equal(run().status, 0);
  errors(3);
  assert.match(run().out, /a\.ts {2}TS2532 {2}2 -> 3/);
  assert.equal(run("--update").status, 1);
  assert.deepEqual(files(), { "a.ts": { TS2532: 2 } });
});

test("passes when a number went down, says so, and --update records it", () => {
  const { errors, run, files } = repo();
  run("--init");
  errors(1);
  const { status, out } = run();
  assert.equal(status, 0);
  assert.match(out, /a\.ts {2}TS2532 {2}2 -> 1/);
  assert.match(out, /ratchet\.mjs --update/);
  assert.deepEqual(files(), { "a.ts": { TS2532: 2 } });
  assert.equal(run("--update").status, 0);
  assert.deepEqual(files(), { "a.ts": { TS2532: 1 } });
  assert.doesNotMatch(run().out, /Better/);
  errors(2);
  assert.equal(run().status, 1);
});

test("one number that went down doesn't make up for one that went up", () => {
  const { write, run } = repo();
  run("--init");
  write("errors.txt", "a.ts(1,2): error TS2532: Oops.\nb.ts(1,2): error TS2532: Oops.\n");
  assert.equal(run().status, 1);
  assert.equal(run("--update").status, 1);
});

test("--commit lowers what the quick checks count, stages the list and leaves the rest", () => {
  const { git, write, run, files, lint } = repo();
  write("a.ts", "x\n".repeat(8));
  write("gone.ts", "x\n");
  const a = { TS2532: 2, "lint/x": 2, lines: 8 };
  const all = { "a.ts": a, "gone.ts": { "lint/x": 1 }, "worse.ts": { "lint/x": 1 } };
  lint(["a.ts", "a.ts", "gone.ts", "worse.ts"]);
  run("--init");
  assert.deepEqual(files(), all);
  git("add", ".");
  write("a.ts", "x\n".repeat(7));
  write("errors.txt", ""); // the slow check would find less too, but isn't run
  lint(["a.ts", "worse.ts", "worse.ts"]);
  assert.deepEqual(run("--commit"), { status: 0, out: "" });
  assert.deepEqual(files(), all, "nothing is written while the files on disk aren't what is committed");
  git("add", ".");
  assert.match(run("--commit").out, /a\.ts {2}lint\/x {2}2 -> 1/);
  assert.deepEqual(files(), { "a.ts": { TS2532: 2, "lint/x": 1, lines: 7 }, "worse.ts": { "lint/x": 1 } });
  assert.equal(git("diff", "--name-only"), "", "the list is staged");
});

test("--commit leaves the numbers of a linter that isn't quick", () => {
  const { git, write, run, files, lint, use } = repo();
  write("a.ts", "x\n".repeat(8));
  lint(["a.ts"]);
  run("--init");
  use([...TYPES, { reads: "eslint", command: SILENT }]);
  write("a.ts", "x\n");
  git("add", ".");
  assert.equal(run("--commit").status, 0);
  assert.deepEqual(files(), { "a.ts": { TS2532: 2, "lint/x": 1 } });
});

test("holds the length of long files", () => {
  const { write, errors, run } = repo();
  errors(0);
  assert.equal(run().status, 0);
  write("long.ts", "x\n".repeat(6));
  assert.match(run().out, /long\.ts {2}lines {2}0 -> 6/);
  run("--init");
  assert.equal(run().status, 0);
  write("long.ts", "x\n".repeat(7));
  assert.equal(run().status, 1);
});

test("counts ESLint's findings by file and rule", () => {
  const { dir, run, files, write } = repo([{ reads: "eslint", command: LINT }]);
  const messages = [{ ruleId: "no-console" }, { ruleId: "no-console" }, { ruleId: null }];
  const clean = { filePath: join(dir, "web/b.ts"), messages: [] };
  write("lint.json", JSON.stringify([{ filePath: join(dir, "web/a.ts"), messages }, clean]));
  assert.equal(run("--init").status, 0);
  assert.deepEqual(files(), { "web/a.ts": { "no-console": 2, unreadable: 1 } });
  assert.equal(run().status, 0);
});

test("a checker that ends well without a word is not a clean run", () => {
  for (const reads of ["tsc", "biome", "eslint"]) {
    const { run, use, refuses } = repo();
    run("--init");
    use([{ reads, command: SILENT }]);
    refuses(/Not a whole run/);
  }
});

test("neither is one that was stopped halfway", () => {
  const half = 'console.log("a.ts(1,2): error TS2532: Oops.");';
  const killed = 'process.kill(process.pid, "SIGKILL"); setTimeout(() => {}, 9e3)';
  for (const end of [killed, "process.exit(137)", "process.exit(2)"]) {
    const { run, use, refuses } = repo();
    run("--init");
    use([{ reads: "tsc", command: checker(half + end) }]);
    refuses(/Not a whole run/);
  }
});

test("neither is one with an error about the project beside the known ones", () => {
  const { write, run, refuses } = repo();
  run("--init");
  const known = "a.ts(1,2): error TS2532: Oops.\n".repeat(2);
  write("errors.txt", `error TS2688: Cannot find type definition file for 'node'.\n${known}`);
  refuses(/TS2688: Cannot find type/);
  write("errors.txt", `${known}tsconfig.json(3,5): error TS5023: Unknown compiler option 'x'.\n`);
  refuses(/TS5023: Unknown compiler option/);
  write("errors.txt", "error TS5083: Cannot read file");
  refuses(/TS5083/);
});

test("neither is a linter that looked at no files or left findings out", () => {
  const { report, run, refuses, use, write } = repo([{ reads: "biome", command: LINT }]);
  run("--init");
  report([], { changed: 0, unchanged: 0, diagnosticsNotPrinted: 0 });
  refuses(/looked at no files/);
  report([], { changed: 0, unchanged: 3, diagnosticsNotPrinted: 7 });
  refuses(/left some findings out/);
  use([{ reads: "eslint", command: LINT }]);
  write("lint.json", "[]");
  refuses(/looked at no files/);
});

test("fails outside a git repo instead of finding no files", () => {
  const { write, run } = repo();
  assert.equal(run("--init").status, 0);
  write(".git/HEAD", "broken");
  const { status, out } = run();
  assert.equal(status, 1);
  assert.match(out, /git ls-files failed/);
});
