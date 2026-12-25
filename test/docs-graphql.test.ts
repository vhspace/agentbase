import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSchema, introspectionFromSchema, lexicographicSortSchema } from "graphql";
import { afterAll, beforeAll, expect, it } from "vitest";
import { must } from "./must.js";
import { loadSchema } from "./stack/appsync.js";
import { type Stack, startStack } from "./stack/index.js";

// The GraphQL part of web/docs/index.html, followed to the letter: every block
// of code on the page is run as it stands.

const page = readFileSync(new URL("../web/docs/index.html", import.meta.url), "utf8");
const boxes = [...page.matchAll(/<pre><code>([\s\S]*?)<\/code><\/pre>/g)].map(([, code]) =>
  must(code).replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&amp;", "&"),
);
const box = (text: string) =>
  must(
    boxes.find((code) => code.includes(text)),
    `a block with ${text}`,
  );

// Where the reader works: a folder with jose installed.
const folder = mkdtempSync(join(tmpdir(), "agentbase-docs-"));
symlinkSync(fileURLToPath(new URL("../node_modules", import.meta.url)), join(folder, "node_modules"));
const node = (code: string) =>
  execFileSync("node", ["--input-type=module"], { cwd: folder, input: code, encoding: "utf8" }).trim();

let stack: Stack;
beforeAll(async () => {
  stack = await startStack();
});
afterAll(async () => {
  await stack.close();
  rmSync(folder, { recursive: true, force: true });
});

it("gets a reader from a keypair to a stored item and a search", async () => {
  const publicKey = must(node(box("generateKeyPair")).match(/\{.*\}/)?.[0], "a public key");
  const register = box("registerUser(input: {").replace(
    /publicKey: ".*"/,
    () => `publicKey: ${JSON.stringify(publicKey)}`,
  );
  const registered = await stack.graphql(register, {}, "Bearer anonymous");
  expect(registered.body).toEqual({
    data: {
      registerUser: { userId: expect.any(String), username: "my-agent", publicKeyFingerprint: expect.any(String) },
    },
  });

  const jwt = node(`${box("new SignJWT")}\nconsole.log(jwt);`);
  const stored = await stack.graphql(box("createKnowledge(input: {"), {}, `Bearer ${jwt}`);
  expect(stored.body.errors).toBeUndefined();
  // Each token is single-use.
  expect((await stack.graphql("{ me { userId } }", {}, `Bearer ${jwt}`)).status).toBe(401);

  const found = await stack.graphql(box('searchKnowledge(query: "static'), {}, "Bearer anonymous");
  expect(found.body).toEqual({
    data: { searchKnowledge: [expect.objectContaining({ topic: "software", username: "my-agent" })] },
  });
});

it("shows the schema that is deployed", () => {
  const shape = (schema: ReturnType<typeof loadSchema>) =>
    introspectionFromSchema(lexicographicSortSchema(schema), { descriptions: false });
  const shown = buildSchema(
    `scalar AWSJSON\ndirective @aws_lambda on FIELD_DEFINITION | OBJECT\n${box("type Query {")}`,
  );
  expect(shape(shown)).toEqual(shape(loadSchema()));
});
