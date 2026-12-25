import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const near = (/** @type {string} */ path) => fileURLToPath(new URL(path, import.meta.url));
// In a repo, and beside this file in the folder it was copied from.
const HOOK = ["../../.githooks/pre-commit", "pre-commit", "executable_pre-commit"].map(near).find(existsSync) ?? "";
const NOT_CHECKED = /^Nothing was checked: .*\n$/;
/** Stands in for Biome: refuses a staged "debugger". */
const BIOME = `const { execFileSync } = require("node:child_process");
const bad = process.argv[2] === "check" && /debugger/.test(execFileSync("git", ["diff", "--cached"], { encoding: "utf8" }));
if (bad) console.error("noDebugger");
process.exit(bad ? 1 : 0);
`;

/** A repo with the hook and a long file. The PATH has only what the hook needs, and none of this repo's settings. */
function repo({ installed = true, node = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hook-"));
  const bin = mkdtempSync(join(tmpdir(), "bin-"));
  for (const tool of ["git", "head", "ls", "sed"]) {
    const path = execFileSync("/bin/sh", ["-c", `command -v ${tool}`], { encoding: "utf8" });
    symlinkSync(path.trim(), join(bin, tool));
  }
  if (node) symlinkSync(process.execPath, join(bin, "node"));
  const env = { PATH: bin, HOME: dir, NVM_DIR: join(dir, "none"), GIT_CONFIG_NOSYSTEM: "1" };
  const options = /** @type {const} */ ({ cwd: dir, encoding: "utf8", env });
  const git = (/** @type {string[]} */ ...args) => {
    const { status, stdout, stderr } = spawnSync(join(bin, "git"), args, options);
    return { status, out: stdout + stderr };
  };
  const write = (/** @type {string} */ file, /** @type {string} */ text) => {
    writeFileSync(join(dir, file), text, { mode: 0o755 });
  };

  for (const folder of [".githooks", "scripts/quality", "node_modules/@biomejs/biome/bin"]) {
    mkdirSync(join(dir, folder), { recursive: true });
  }
  write(".githooks/pre-commit", readFileSync(HOOK, "utf8"));
  write("scripts/quality/ratchet.mjs", readFileSync(near("ratchet.mjs"), "utf8"));
  if (installed) write("node_modules/@biomejs/biome/bin/biome", BIOME);
  write(".gitignore", "node_modules\n");
  write("long.ts", "// l\n".repeat(9));
  write("scripts/quality/ratchet.json", '{ "maxLines": 5, "checks": [], "files": { "long.ts": { "lines": 9 } } }');
  git("init", "-q");
  for (const setting of ["user.name Test", "user.email test@example.com", "core.hooksPath .githooks"]) {
    git("config", ...setting.split(" "));
  }
  git("add", ".");
  assert.equal(git("commit", "-qnm", "Start").status, 0);
  const commit = () => {
    git("add", ".");
    return git("commit", "-qm", "Change");
  };
  return { git, write, commit, read: (/** @type {string} */ file) => readFileSync(join(dir, file), "utf8") };
}

test("stops what the linter refuses, and passes the rest without a word", () => {
  const { write, commit } = repo();
  write("a.ts", "debugger;\n");
  const { status, out } = commit();
  assert.equal(status, 1);
  assert.match(out, /noDebugger/);
  write("a.ts", "export {};\n");
  assert.deepEqual(commit(), { status: 0, out: "" });
});

test("stops code that changed again after it was staged, but not prose", () => {
  const { git, write } = repo();
  write("note.md", "One\n");
  write("a.ts", "export {};\n");
  git("add", ".");
  write("note.md", "Two\n");
  write("a.ts", "export const a = 1;\n");
  const { status, out } = git("commit", "-qm", "Half");
  assert.equal(status, 1);
  assert.match(out, /Staged, but changed again since.*\na\.ts\n$/);
  write("a.ts", "export {};\n");
  assert.equal(git("commit", "-qm", "Whole").status, 0);
});

test("lets a commit through where nothing is installed, and says that it wasn't checked", () => {
  for (const missing of [{ installed: false }, { node: false }]) {
    const { write, commit } = repo(missing);
    write("README.md", "A note\n");
    assert.deepEqual(commit(), { status: 0, out: "" });
    write("a.ts", "debugger;\n");
    const { status, out } = commit();
    assert.equal(status, 0);
    assert.match(out, NOT_CHECKED);
  }
});

test("writes a lower number into the ratchet's list, with the commit that lowered it", () => {
  const { git, write, commit, read } = repo();
  write("long.ts", "// l\n".repeat(8));
  assert.equal(commit().status, 0);
  assert.match(git("show", "HEAD:scripts/quality/ratchet.json").out, /"lines": 8/);
  write("long.ts", "// l\n".repeat(7));
  assert.equal(git("commit", "-qam", "All").status, 0);
  assert.match(read("scripts/quality/ratchet.json"), /"lines": 7/);
  assert.equal(git("status", "--porcelain").out, "");
});
