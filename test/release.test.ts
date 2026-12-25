import { execFile, execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// scripts/release.mjs in a real git repository with stand-ins for pnpm, gh and
// aws (test/release/fake-tools.mjs): what it refuses, and what it does.

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** A log as the deploy tool writes it. Each change is [mark, type, name, what]. */
const diffLog = (...changes: Array<[string, string, string, string]>) => {
  const count = (mark: string) => changes.filter(([m]) => m.trim() === mark).length;
  return [
    "Previewing update (prd):",
    "@ previewing update....",
    ...changes.map(([mark, type, name, what]) => ` ${mark} ${type} ${name} ${what} [diff: ~x]`),
    "",
    "Resources:",
    ...(count("~") ? [`    ~ ${count("~")} to update`] : []),
    ...(count("-") ? [`    - ${count("-")} to delete`] : []),
    ...(count("+-") ? [`    +-${count("+-")} to replace`] : []),
    `    ${changes.length} changes. 188 unchanged`,
  ].join("\n");
};
// What every code change looks like.
const CODE_ONLY = diffLog(
  ["~ ", "aws:lambda:Function", "McpServerFunction", "update"],
  ["+-", "aws:s3:BucketObjectv2", "McpServerCode", "replace"],
  ["+-", "aws:s3:BucketObjectv2", "McpServerSourcemap0", "replace[retain]"],
  ["+-", "command:local:Command", "AgentbaseSiteBuilder", "replace"],
);

let root: string;
let repo: string;
let fake: string;
let env: NodeJS.ProcessEnv;
const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: repo, env, encoding: "utf8", stdio: "pipe" }).trim();
const say = (name: string, text: string) => writeFileSync(join(fake, name), text);
const deployed = () => (existsSync(join(fake, "deployed")) ? readFileSync(join(fake, "deployed"), "utf8") : undefined);

function commit(message: string) {
  writeFileSync(join(repo, "app.txt"), message);
  git("add", "-A");
  git("commit", "-qm", message);
  git("push", "-q", "origin", "HEAD:main");
  return git("rev-parse", "HEAD");
}
/** Not the Sync kind: that holds up the worker, and Vitest gives up on one that is silent for a minute. */
function run(...args: string[]) {
  return new Promise<{ status: number | null; output: string }>((resolve) => {
    const command = ["scripts/release.mjs", ...args, "--watch", "1"];
    const child = execFile(process.execPath, command, { cwd: repo, env }, (_error, stdout, stderr) =>
      resolve({ status: child.exitCode, output: stdout + stderr }),
    );
  });
}

let first: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "release-test-"));
  repo = join(root, "repo");
  fake = join(root, "fake");
  const bin = join(root, "bin");
  for (const dir of [repo, fake, bin, join(repo, "scripts")]) mkdirSync(dir, { recursive: true });
  for (const tool of ["pnpm", "gh", "aws"]) symlinkSync(here("./release/fake-tools.mjs"), join(bin, tool));
  env = {
    PATH: `${bin}:${process.env.PATH}`,
    FAKE: fake,
    RELEASE_SECOND_MS: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(root, "origin.git")], { env });
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", join(root, "origin.git"));
  cpSync(here("../scripts/release.mjs"), join(repo, "scripts/release.mjs"));
  writeFileSync(join(repo, "scripts/smoke.mjs"), "process.exit(Number(process.env.SMOKE_EXIT ?? 0));");
  writeFileSync(join(repo, ".gitignore"), ".sst/\n");
  say("diff.log", CODE_ONLY);
  first = commit("first");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

/** It stopped for this reason and production is untouched. */
function expectRefusal(result: Awaited<ReturnType<typeof run>>, reason: string) {
  expect(result.output).toContain(reason);
  expect(result.status).toBe(1);
  expect(deployed()).toBeUndefined();
}

describe("before a deploy", () => {
  it("wants a clean, pushed main", async () => {
    writeFileSync(join(repo, "app.txt"), "edited");
    expectRefusal(await run(), "uncommitted changes");
    git("commit", "-qam", "not pushed");
    expectRefusal(await run(), "HEAD isn't origin/main");
  });

  it("wants CI and the local checks to pass", async () => {
    say("ci", '[{"status":"completed","conclusion":"failure"}]');
    expectRefusal(await run(), "CI ended in failure");
    say("ci", "[]");
    expectRefusal(await run(), "CI never ran on this commit");
    say("ci", '[{"status":"completed","conclusion":"success"}]');
    say("check.exit", "1");
    expectRefusal(await run(), "pnpm check failed");
  });

  it.each([
    ["+-", "aws:dynamodb:Table", "AgentbaseTableTable", "replace[retain]"],
    ["- ", "aws:dynamodb:Table", "AgentbaseTableTable", "delete[retain]"],
    ["+-", "aws:appsync:GraphQLApi", "AgentbaseApiApi", "replace"],
    ["- ", "aws:cloudfront:Distribution", "McpCdn", "delete"],
    ["+-", "aws:s3:BucketV2", "AgentbaseSiteAssetsBucket", "replace"],
  ])("never deletes or replaces data or an address: %s %s", async (...change) => {
    say("diff.log", diffLog(change as [string, string, string, string]));
    expectRefusal(await run(), "Not from here");
    expectRefusal(await run("--allow-delete", change[2]), "Not from here");
  });

  it("deletes anything else only when told to", async () => {
    say("diff.log", diffLog(["- ", "aws:lambda:Permission", "OldPermission", "delete"]));
    expectRefusal(await run(), "--allow-delete OldPermission");
    expect((await run("--allow-delete", "OldPermission")).status).toBe(0);
    expect(deployed()).toBe(first);
  });

  it.each([
    ["it failed", "diff.exit", "1"],
    ["the log is empty", "diff.log", ""],
    ["the log is cut short", "diff.log", CODE_ONLY.slice(0, CODE_ONLY.indexOf("Resources:"))],
    ["the totals don't match", "diff.log", CODE_ONLY.replace("+-3 to replace", "+-4 to replace")],
  ])("doesn't trust a diff when %s", async (_why, file, text) => {
    say(file, text);
    expectRefusal(await run(), "no telling what a deploy would do");
  });

  it("stops there on a dry run", async () => {
    const { status, output } = await run("--dry-run");
    expect(output).toContain("Dry run");
    expect(status).toBe(0);
    expect(deployed()).toBeUndefined();
  });
});

describe("after a deploy", () => {
  it.each([
    ["the tool fails", () => say("deploy.exit", "1"), "exited with 1"],
    [
      "it says Complete but logged an error",
      () => say("deploy.log", "    error: failed to compute asset hash"),
      "failed to compute asset hash",
    ],
    ["it doesn't say Complete", () => say("deploy.out", "✕  Interrupted"), "never said Complete"],
    ["the functions still run other code", () => say("stuck", ""), "Still running other code: McpServer"],
    [
      "the smoke test fails",
      () => {
        env.SMOKE_EXIT = "1";
      },
      "smoke.mjs failed",
    ],
  ])("says how to go back when %s", async (_why, breakIt, reason) => {
    expect((await run()).status).toBe(0);
    commit("second");
    breakIt();
    const { status, output } = await run();
    expect(status).toBe(1);
    expect(output).toContain(reason);
    expect(output).toContain(`pnpm rollback ${first.slice(0, 9)}`);
  });

  it("stops when a new alarm fires, but not for one that was already on", async () => {
    say("alarms", "Old");
    expect((await run()).status).toBe(0);
    writeFileSync(
      join(repo, "scripts/smoke.mjs"),
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(join(fake, "alarms"))}, "Old McpServerErrors");`,
    );
    commit("second");
    const { status, output } = await run();
    expect(status).toBe(1);
    expect(output).toContain("Alarm since the deploy: McpServerErrors");
  });
});

describe("rollback", () => {
  it("puts the previous good release back, even after a failed one in between", async () => {
    expect((await run()).status).toBe(0);
    const second = commit("second");
    say("deploy.log", "error: broken");
    expect((await run()).status).toBe(1);
    say("deploy.log", "");
    expect(deployed()).toBe(second);

    const { status, output } = await run("rollback");
    expect(output).toContain(`Production is back on ${first.slice(0, 9)}`);
    expect(status).toBe(0);
    expect(deployed()).toBe(first);
    expect(git("worktree", "list").split("\n")).toHaveLength(1);
    expect(git("rev-parse", "HEAD")).toBe(second);
  });

  it("keeps the same guard on data, and only takes commits from main", async () => {
    say("diff.log", diffLog(["+-", "aws:dynamodb:Table", "AgentbaseTableTable", "replace"]));
    expectRefusal(await run("rollback", first), "Not from here");
    git("checkout", "-qb", "side");
    git("commit", "-q", "--allow-empty", "-m", "side");
    expectRefusal(await run("rollback", git("rev-parse", "HEAD")), "never on main");
    expectRefusal(await run("rollback"), "No earlier release is recorded");
  });
});
