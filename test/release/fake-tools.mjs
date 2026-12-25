#!/usr/bin/env node
import { execFileSync } from "node:child_process";
// Stands in for pnpm, gh and aws while scripts/release.mjs is under test. What
// each says comes from files in $FAKE; what was deployed is written there.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const [, script = "", ...rest] = process.argv;
const tool = basename(script);
const args = rest.join(" ");
/** @param {string} name */
const file = (name) => join(process.env.FAKE ?? "", name);
/** @param {string} name */
const says = (name, otherwise = "") => (existsSync(file(name)) ? readFileSync(file(name), "utf8") : otherwise);
/** @param {string} name */
const exit = (name) => process.exit(Number(says(name, "0")));

if (tool === "gh") console.log(says("ci", '[{"status":"completed","conclusion":"success"}]'));
else if (tool === "aws") console.log(args.startsWith("lambda") ? says("live") : says("alarms"));
else if (args.startsWith("exec sst")) {
  const deploy = args.includes("deploy");
  mkdirSync(".sst/log", { recursive: true });
  writeFileSync(".sst/log/pulumi.log", says(deploy ? "deploy.log" : "diff.log"));
  if (deploy) {
    const commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    mkdirSync(".sst/artifacts/McpServer", { recursive: true });
    writeFileSync(".sst/artifacts/McpServer/code.zip", commit);
    writeFileSync(file("deployed"), commit);
    if (!existsSync(file("stuck"))) writeFileSync(file("live"), createHash("sha256").update(commit).digest("base64"));
  }
  console.log(says(deploy ? "deploy.out" : "diff.out", deploy ? "✓  Complete" : "✓  Generated"));
  exit(deploy ? "deploy.exit" : "diff.exit");
} else exit(args.startsWith("check") ? "check.exit" : "other.exit");
