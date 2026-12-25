#!/usr/bin/env node
/**
 * Put main into production, or put an earlier commit back.
 *
 *   pnpm release                 check, test, show the diff, deploy, verify, watch
 *   pnpm release --dry-run       the same, stopping before the deploy
 *   pnpm rollback [commit]       deploy an earlier commit (default: the one before the last release)
 *
 *   --allow-delete <name>        let the deploy delete or replace this resource
 *   --watch <minutes>            how long to watch the alarms afterwards (15)
 *
 * It stops at the first problem. Anything that would delete or replace stored
 * data or a public address is refused whatever the options say.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs, stripVTControlCharacters } from "node:util";

/** @typedef {[program: string, ...args: string[]]} Command */
/** @typedef {{ type: string, name: string }} Resource */
/** @typedef {{ status: number | null, output: string, log: string }} SstRun `output` is what it printed, `log` its own full log */

const STAGE = "prd";
// Everything that knows about the deploy tool is these two commands, removals,
// deployProblem and builtCode.
/** @type {Command} */
const DIFF = ["pnpm", "exec", "sst", "diff", "--stage", STAGE];
/** @type {Command} */
const DEPLOY = ["pnpm", "exec", "sst", "deploy", "--stage", STAGE];

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    "dry-run": { type: "boolean", default: false },
    "allow-delete": { type: "string", multiple: true, default: [] },
    watch: { type: "string", default: "15" },
  },
});

process.env.AWS_PROFILE ??= "agentbase-prd";
process.env.AWS_REGION ??= "us-east-1";

// Tests shorten the waits.
const SECOND = Number(process.env.RELEASE_SECOND_MS ?? 1000);

class Stop extends Error {}
/** @param {string} text */
const step = (text) => console.log(`\n== ${text}`);

/**
 * Run a command and return its output, or let it print for itself with `show`.
 * @param {Command} command
 * @param {{ cwd?: string, show?: boolean, check?: boolean }} [options]
 */
function run(command, { cwd = process.cwd(), show = false, check = true } = {}) {
  const [file, ...args] = command;
  const stdio = show ? "inherit" : "pipe";
  const { status, stdout, stderr, error } = spawnSync(file, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", stdio, stdio],
  });
  if (error) throw new Stop(`${file}: ${error.message}`);
  if (check && status !== 0)
    throw new Stop(`${command.join(" ")} failed (exit ${status})\n${stdout ?? ""}${stderr ?? ""}`);
  return { status, stdout: (stdout ?? "").trim() };
}
/** @param {string[]} args */
const git = (...args) => run(["git", ...args]).stdout;

// Never deleted or replaced from here. A new table or bucket would be empty,
// and a new API or distribution has a new address.
const PRECIOUS =
  /^(aws:(dynamodb:Table|appsync:GraphQLApi|cloudfront:Distribution|s3:Bucket(V2)?)|sst:aws:(Dynamo|AppSync|StaticSite|Bucket|Vector))$|s3vectors/i;
// Replaced whenever code changes: the uploaded zips, and the site's empty build step.
const ROUTINE = /^(aws:s3:BucketObjectv2|command:local:Command)$/;

/**
 * Run the deploy tool, showing and returning what it prints, plus its own full log.
 * @param {Command} command
 * @param {string} dir
 * @returns {Promise<SstRun>}
 */
async function sst([file, ...args], dir) {
  const log = join(dir, ".sst/log/pulumi.log");
  rmSync(log, { force: true });
  const child = spawn(file, args, { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  /** @type {[import("node:stream").Readable, NodeJS.WriteStream][]} */
  const pipes = [
    [child.stdout, process.stdout],
    [child.stderr, process.stderr],
  ];
  for (const [from, to] of pipes) {
    from.setEncoding("utf8").on("data", (/** @type {string} */ text) => {
      output += text;
      to.write(text);
    });
  }
  const [status] = await once(child, "close");
  return {
    status,
    output: stripVTControlCharacters(output),
    log: existsSync(log) ? stripVTControlCharacters(readFileSync(log, "utf8")) : "",
  };
}

/**
 * The resources a deploy would delete or replace.
 * @param {SstRun} diff
 * @returns {Resource[]}
 */
function removals({ status, log }) {
  const found = [...log.matchAll(/^ (?:\+-|- ) +(\S+) (\S+) (?:replace|delete)/gm)].map(([, type = "", name = ""]) => ({
    type,
    name,
  }));
  // The log ends with totals. If they are missing or don't add up, don't guess.
  const summary = log.split(/^Resources:$/m)[1] ?? "";
  const total = [...summary.matchAll(/^ +(?:\+-|- ) *(\d+) to (?:replace|delete)/gm)].reduce(
    (sum, m) => sum + Number(m[1]),
    0,
  );
  if (
    status !== 0 ||
    !log.startsWith("Previewing update") ||
    !/\bunchanged\b/.test(summary) ||
    found.length !== total
  ) {
    throw new Stop("The diff didn't finish or can't be read, so there is no telling what a deploy would do.");
  }
  return found;
}

/** @param {string} dir */
async function guardDiff(dir) {
  step("Infrastructure diff");
  const removed = removals(await sst(DIFF, dir)).filter((r) => !ROUTINE.test(r.type));
  const precious = removed.filter((r) => PRECIOUS.test(r.type));
  if (precious.length) {
    throw new Stop(
      `This would delete or replace ${list(precious)}, which holds data or a public address. Not from here.`,
    );
  }
  const unexpected = removed.filter((r) => !options["allow-delete"].includes(r.name));
  if (unexpected.length) {
    const flags = unexpected.map((r) => `--allow-delete ${r.name}`).join(" ");
    throw new Stop(`This would delete or replace ${list(unexpected)}. If that is intended, add ${flags}`);
  }
}
/** @param {Resource[]} resources */
const list = (resources) => resources.map((r) => `${r.name} (${r.type})`).join(", ");

/**
 * Why a deploy that may have said "Complete" didn't work, if it didn't.
 * @param {SstRun} deploy
 */
function deployProblem({ status, output, log }) {
  if (status !== 0) return `it exited with ${status}`;
  if (!/✓\s+(Complete|No changes)/.test(output)) return "it never said Complete";
  const line = log.split("\n").find((l) => /\berror:|\bexception\b/i.test(l));
  return line ? `its log has an error: ${line.trim()}` : undefined;
}

/**
 * The hash AWS should report for each function that was just built.
 * @param {string} dir
 */
function builtCode(dir) {
  const artifacts = join(dir, ".sst/artifacts");
  return readdirSync(artifacts)
    .map((name) => ({ name, zip: join(artifacts, name, "code.zip") }))
    .filter(({ zip }) => existsSync(zip))
    .map(({ name, zip }) => ({ name, sha: createHash("sha256").update(readFileSync(zip)).digest("base64") }));
}

/** @param {string} dir */
async function verifyCode(dir) {
  step("Is the new code live?");
  const built = builtCode(dir);
  if (!built.length) throw new Stop("The deploy left no function code to compare with.");
  let stale = built;
  for (let attempt = 0; attempt < 6 && stale.length; attempt++) {
    if (attempt) await sleep(10 * SECOND);
    const live = new Set(
      run(["aws", "lambda", "list-functions", "--query", "Functions[].CodeSha256", "--output", "text"]).stdout.split(
        /\s+/,
      ),
    );
    stale = built.filter(({ sha }) => !live.has(sha));
  }
  if (stale.length) throw new Stop(`Still running other code: ${stale.map((f) => f.name).join(", ")}`);
  console.log(`All ${built.length} functions run the code that was just built.`);
}

const firing = () =>
  run([
    "aws",
    "cloudwatch",
    "describe-alarms",
    "--state-value",
    "ALARM",
    "--query",
    "MetricAlarms[].AlarmName",
    "--output",
    "text",
  ])
    .stdout.split(/\s+/)
    .filter(Boolean);

/** @param {string[]} before the alarms that were already on */
async function watch(before) {
  const minutes = Number(options.watch);
  step(`Watching the alarms for ${minutes} minutes`);
  for (let minute = 0; ; minute++) {
    const fired = firing().filter((name) => !before.includes(name));
    if (fired.length) throw new Stop(`Alarm since the deploy: ${fired.join(", ")}`);
    if (minute >= minutes) break;
    await sleep(60 * SECOND);
  }
  console.log("Quiet.");
}

/**
 * Deploy the checkout in `dir` and make sure it works.
 * @param {string} dir
 * @param {string} commit
 */
async function ship(dir, commit) {
  const alarmsBefore = firing();
  if (alarmsBefore.length) console.log(`Already in alarm: ${alarmsBefore.join(", ")}`);

  step(`Deploying ${commit.slice(0, 9)}`);
  rmSync(join(dir, ".sst/artifacts"), { recursive: true, force: true });
  const problem = deployProblem(await sst(DEPLOY, dir));
  if (problem) throw new Stop(`The deploy failed: ${problem}`);
  await verifyCode(dir);

  step("Smoke test");
  const own = join(dir, "scripts/smoke.mjs");
  run(["node", existsSync(own) ? own : new URL("./smoke.mjs", import.meta.url).pathname], { cwd: dir, show: true });
  await watch(alarmsBefore);
  git("update-ref", "refs/releases/good", commit);
}

/** @param {"good" | "previous"} name */
const released = (name) =>
  run(["git", "rev-parse", "--verify", "--quiet", `refs/releases/${name}`], { check: false }).stdout;

async function release() {
  step("Is this main, pushed, and green?");
  git("fetch", "--quiet", "origin", "main");
  const head = git("rev-parse", "HEAD");
  if (git("status", "--porcelain")) throw new Stop("There are uncommitted changes.");
  if (head !== git("rev-parse", "origin/main")) throw new Stop("HEAD isn't origin/main. Push or pull first.");
  for (let waited = 0; ; waited++) {
    const [ci] = JSON.parse(
      run([
        "gh",
        "run",
        "list",
        "--workflow",
        "ci.yml",
        "--branch",
        "main",
        "--commit",
        head,
        "--limit",
        "1",
        "--json",
        "status,conclusion,url",
      ]).stdout,
    );
    if (ci?.status === "completed") {
      if (ci.conclusion !== "success") throw new Stop(`CI ended in ${ci.conclusion}: ${ci.url}`);
      break;
    }
    if (waited >= 40) throw new Stop(ci ? `CI is still ${ci.status}: ${ci.url}` : "CI never ran on this commit.");
    if (!waited) console.log("Waiting for CI.");
    await sleep(15 * SECOND);
  }
  console.log(`${head.slice(0, 9)} ${git("log", "-1", "--format=%s")}`);

  step("Types and tests");
  run(["pnpm", "install", "--frozen-lockfile"]);
  run(["pnpm", "check"], { show: true });

  const dir = process.cwd();
  await guardDiff(dir);
  // The diff generates the types that infra/ needs, so this can't run in CI.
  run(["pnpm", "exec", "tsc", "--noEmit", "-p", "tsconfig.infra.json"]);
  if (options["dry-run"]) return console.log("\nDry run: stopping before the deploy.");

  const good = released("good");
  if (good && good !== head) git("update-ref", "refs/releases/previous", good);
  const previous = released("previous");
  await withRollbackAdvice(previous, () => ship(dir, head));
  console.log(`\nReleased ${head.slice(0, 9)}.${previous ? ` To go back: pnpm rollback ${previous.slice(0, 9)}` : ""}`);
}

async function rollback(target = released("previous")) {
  if (!target) throw new Stop("No earlier release is recorded in this clone. Name a commit: pnpm rollback <commit>");
  git("fetch", "--quiet", "origin", "main");
  const commit = git("rev-parse", "--verify", `${target}^{commit}`);
  if (run(["git", "merge-base", "--is-ancestor", commit, "origin/main"], { check: false }).status !== 0) {
    throw new Stop(`${target} was never on main.`);
  }
  const dir = mkdtempSync(join(tmpdir(), "agentbase-rollback-"));
  git("worktree", "add", "--quiet", "--detach", dir, commit);
  try {
    step(`Rolling back to ${commit.slice(0, 9)} ${git("log", "-1", "--format=%s", commit)}`);
    run(["pnpm", "install", "--frozen-lockfile"], { cwd: dir });
    await guardDiff(dir);
    if (options["dry-run"]) return console.log("\nDry run: stopping before the deploy.");
    await ship(dir, commit);
  } finally {
    git("worktree", "remove", "--force", dir);
  }
  console.log(
    `\nProduction is back on ${commit.slice(0, 9)}. main still has the newer code: revert it there, or the next release brings it back.`,
  );
}

/**
 * @param {string} previous
 * @param {() => Promise<void>} work
 */
async function withRollbackAdvice(previous, work) {
  try {
    await work();
  } catch (err) {
    if (err instanceof Error)
      err.message += `\n\nProduction may be running the new code. To go back: pnpm rollback ${previous ? previous.slice(0, 9) : "<commit>"}`;
    throw err;
  }
}

try {
  const [command = "release", commit] = positionals;
  if (command === "rollback") await rollback(commit);
  else if (command === "release") await release();
  else throw new Stop(`Unknown command ${command}. Use release or rollback.`);
} catch (err) {
  const why = err instanceof Stop ? err.message : err instanceof Error ? err.stack : err;
  console.error(`\nSTOPPED: ${why}`);
  process.exit(1);
}
