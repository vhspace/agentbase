import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const RATCHET = fileURLToPath(new URL("ratchet.mjs", import.meta.url));

/** A repo whose "compiler" prints errors.txt and fails when there are any. */
function repo() {
  const dir = mkdtempSync(join(tmpdir(), "ratchet-"));
  mkdirSync(join(dir, "scripts/quality"), { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: dir });
  const write = (/** @type {string} */ file, /** @type {string} */ text) => writeFileSync(join(dir, file), text);
  const compiler = 'const t = fs.readFileSync("errors.txt", "utf8"); console.log(t); process.exit(t ? 2 : 0)';
  const checks = [{ reads: "tsc", command: [process.execPath, "-e", compiler] }];
  write("scripts/quality/ratchet.json", JSON.stringify({ maxLines: 5, ignore: ["made/"], checks, files: {} }));
  const errors = (/** @type {number} */ n) => write("errors.txt", "a.ts(1,2): error TS2532: Oops.\n".repeat(n));
  errors(2);
  const run = (/** @type {string[]} */ ...args) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [RATCHET, ...args], { cwd: dir, encoding: "utf8" });
    return { status, out: stdout + stderr };
  };
  const files = () => JSON.parse(readFileSync(join(dir, "scripts/quality/ratchet.json"), "utf8")).files;
  return { write, errors, run, files };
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

test("fails when a number went down, until --update records it", () => {
  const { errors, run, files } = repo();
  run("--init");
  errors(1);
  const { status, out } = run();
  assert.equal(status, 1);
  assert.match(out, /ratchet\.mjs --update/);
  assert.equal(run("--update").status, 0);
  assert.deepEqual(files(), { "a.ts": { TS2532: 1 } });
  assert.equal(run().status, 0);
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

test("a checker that breaks is not a clean run", () => {
  const { write, run } = repo();
  write("errors.txt", "error TS5083: Cannot read file");
  assert.notEqual(run("--init").status, 0);
});

test("fails outside a git repo instead of finding no files", () => {
  const { write, run } = repo();
  assert.equal(run("--init").status, 0);
  write(".git/HEAD", "broken");
  const { status, out } = run();
  assert.equal(status, 1);
  assert.match(out, /git ls-files failed/);
});
