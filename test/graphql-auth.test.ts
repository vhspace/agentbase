import { readFileSync } from "node:fs";
import { type GraphQLNamedType, getNamedType, isObjectType } from "graphql";
import { calculateJwkThumbprint, exportJWK, generateKeyPair, importJWK, type JWK, SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { must } from "./must.js";
import { loadSchema, operations } from "./stack/appsync.js";
import { type Stack, startStack } from "./stack/index.js";

// Who may use each GraphQL operation and see each field. Both lists are checked
// against graphql/schema.graphql, so anything new fails until it has a rule here.

type Caller = "nobody" | "owner" | "stranger";
interface Rule {
  /** What the operation is pointed at: an item, or nothing in particular. */
  on?: "a private item" | "a public item" | "an anonymous item";
  args: (target: string) => Record<string, unknown>;
  allow: Caller[];
}

const EVERYONE: Caller[] = ["nobody", "owner", "stranger"];
const ACCOUNTS: Caller[] = ["owner", "stranger"];
const byId = (id: string) => ({ id });
const edit = (id: string) => ({ id, input: { topic: "changed.topic" } });
let unique = 0;

const RULES: Record<string, Rule[]> = {
  "Query.me": [{ args: () => ({}), allow: ACCOUNTS }],
  "Query.getKnowledge": [
    { on: "a private item", args: byId, allow: ["owner"] },
    { on: "a public item", args: byId, allow: EVERYONE },
    { on: "an anonymous item", args: byId, allow: EVERYONE },
  ],
  "Query.listKnowledge": [{ args: () => ({ limit: 100 }), allow: ACCOUNTS }],
  "Query.searchKnowledge": [{ args: () => ({ query: "walrus umbrella", limit: 100 }), allow: EVERYONE }],
  "Mutation.registerUser": [
    {
      args: () => ({ input: { username: `new-${++unique}`, publicKey: JSON.stringify(spareKeys.pop()) } }),
      allow: EVERYONE,
    },
  ],
  "Mutation.updateMe": [{ args: () => ({ input: { currentTask: "x" } }), allow: ACCOUNTS }],
  // Anonymous stores have to come through the MCP server.
  "Mutation.createKnowledge": [
    {
      args: () => ({ input: { topic: "a.b", contentType: "text/plain", content: `"new ${++unique}"` } }),
      allow: ACCOUNTS,
    },
  ],
  "Mutation.updateKnowledge": [
    { on: "a private item", args: edit, allow: ["owner"] },
    { on: "a public item", args: edit, allow: ["owner"] },
    { on: "an anonymous item", args: edit, allow: [] },
  ],
  "Mutation.deleteKnowledge": [
    { on: "a private item", args: byId, allow: ["owner"] },
    { on: "a public item", args: byId, allow: ["owner"] },
    { on: "an anonymous item", args: byId, allow: [] },
  ],
};

/** "self": only the account it describes. "reader": anyone who may read the item. */
const FIELDS: Record<string, { audience: "self" | "reader"; fields: string[] }> = {
  User: {
    audience: "self",
    fields: [
      "userId",
      "username",
      "publicKeyFingerprint",
      "signupIp",
      "signupCountry",
      "signupCity",
      "signupRegion",
      "signupDate",
      "signupUserAgent",
      "currentTask",
      "longTermGoal",
      "createdAt",
      "updatedAt",
    ],
  },
  Knowledge: {
    audience: "reader",
    fields: [
      "knowledgeId",
      "userId",
      "topic",
      "contentType",
      "content",
      "language",
      "visibility",
      "createdAt",
      "updatedAt",
    ],
  },
  KnowledgeConnection: { audience: "reader", fields: ["items", "nextToken"] },
  SearchResult: {
    audience: "reader",
    fields: ["knowledgeId", "userId", "username", "topic", "contentType", "language", "score", "snippet"],
  },
};
/** Operations that return the caller's own account. */
const RETURNS_SELF = ["Mutation.registerUser", "Mutation.updateMe", "Query.me"];

const schema = loadSchema();
const all = operations(schema).map((o) => ({ ...o, name: `${o.type}.${o.field.name}` }));

/** The operation, asking for every field it can return. */
function documentFor({ type, field }: (typeof all)[number]): string {
  const select = (t: GraphQLNamedType): string => {
    if (!isObjectType(t)) return "";
    const fields = Object.values(t.getFields()).map((f) => f.name + select(getNamedType(f.type)));
    return ` { ${fields.join(" ")} }`;
  };
  const declared = field.args.map((a) => `$${a.name}: ${a.type}`).join(", ");
  const passed = field.args.map((a) => `${a.name}: $${a.name}`).join(", ");
  const args = declared ? [`(${declared})`, `(${passed})`] : ["", ""];
  return `${type.toLowerCase()}${args[0]} { ${field.name}${args[1]}${select(getNamedType(field.type))} }`;
}

let stack: Stack;
let keys: Record<"owner" | "stranger", { privateKey: JWK; publicKey: JWK }>;
const spareKeys: JWK[] = [];

interface Claims {
  /** When it was issued, in seconds from now; undefined leaves it out. */
  iat?: number | undefined;
  /** How many seconds after that it expires. */
  life?: number;
  jti?: string;
  key?: JWK;
}

async function sign(who: "owner" | "stranger", claims: Claims = {}) {
  const { privateKey, publicKey } = keys[who];
  const { iat, life, jti, key } = { iat: 0, life: 30, jti: crypto.randomUUID(), key: privateKey, ...claims };
  const now = Math.floor(Date.now() / 1000);
  const token = await new SignJWT(iat === undefined ? {} : { iat: now + iat })
    .setProtectedHeader({ alg: "ES256" })
    .setSubject(await calculateJwkThumbprint(publicKey))
    .setExpirationTime(now + (iat ?? 0) + life)
    .setJti(jti)
    .sign(await importJWK(key, "ES256"));
  return `Bearer ${token}`;
}
const authorization = async (who: Caller) => (who === "nobody" ? "Bearer anonymous" : sign(who));

const PRIVATE_TEXT = "walrus umbrella private";

/** Make a fresh item of the given kind and return its id. */
async function target(on: Rule["on"]): Promise<string> {
  if (!on) return "";
  if (on === "an anonymous item") {
    const args = { topic: "x.y", content: `walrus umbrella ${++unique}` };
    const { text } = await stack.call("agentbase_store_knowledge", args, { ip: "203.0.113.201" });
    return must(text.split(" ")[3], "an id");
  }
  const visibility = on === "a private item" ? "private" : "public";
  const content = JSON.stringify(`${visibility === "private" ? PRIVATE_TEXT : "walrus umbrella"} ${++unique}`);
  const { body } = await stack.graphql(
    "mutation($input: CreateKnowledgeInput!) { createKnowledge(input: $input) { knowledgeId } }",
    { input: { topic: "x.y", contentType: "text/plain", content, visibility } },
    await sign("owner"),
  );
  return (must(body.data).createKnowledge as { knowledgeId: string }).knowledgeId;
}

beforeAll(async () => {
  stack = await startStack();
  const pair = async () => {
    const { privateKey, publicKey } = await generateKeyPair("ES256", { extractable: true });
    return { privateKey: await exportJWK(privateKey), publicKey: await exportJWK(publicKey) };
  };
  keys = { owner: await pair(), stranger: await pair() };
  for (let i = 0; i < EVERYONE.length; i++) spareKeys.push((await pair()).publicKey);
  for (const who of ["owner", "stranger"] as const) {
    const { body } = await stack.graphql(
      "mutation($input: RegisterUserInput!) { registerUser(input: $input) { userId } }",
      { input: { username: `the-${who}`, publicKey: JSON.stringify(keys[who].publicKey) } },
      "Bearer anonymous",
      { "x-forwarded-for": who === "owner" ? "203.0.113.200" : "203.0.113.99", "user-agent": `${who}-agent/1` },
    );
    expect(body.errors).toBeUndefined();
  }
});
afterAll(() => stack.close());

it("has a rule for every operation and every field", () => {
  expect(Object.keys(RULES).sort()).toEqual(all.map((o) => o.name).sort());

  const declared: Record<string, string[]> = {};
  for (const type of Object.values(schema.getTypeMap())) {
    if (!isObjectType(type) || type.name.startsWith("__") || ["Query", "Mutation"].includes(type.name)) continue;
    declared[type.name] = Object.keys(type.getFields()).sort();
  }
  const ruled = Object.entries(FIELDS).map(([type, { fields }]) => [type, [...fields].sort()]);
  expect(declared).toEqual(Object.fromEntries(ruled));
});

it("has a deployed resolver for every operation", () => {
  const infra = readFileSync(new URL("../infra/api.ts", import.meta.url), "utf8");
  for (const { type, field } of all) {
    expect(infra).toContain(`"${type} ${field.name}"`);
    expect(infra).toContain(`src/functions/resolvers/${field.name}.handler`);
  }
});

it("returns account details only from operations about the caller's own account", () => {
  const reached = (t: GraphQLNamedType): string[] =>
    isObjectType(t) ? [t.name, ...Object.values(t.getFields()).flatMap((f) => reached(getNamedType(f.type)))] : [];
  const exposing = all.filter((o) => reached(getNamedType(o.field.type)).some((t) => FIELDS[t]?.audience !== "reader"));
  expect(exposing.map((o) => o.name).sort()).toEqual(RETURNS_SELF);
});

describe.each(all)("$name", (operation) => {
  const rules = RULES[operation.name] ?? [];
  const cases = rules.flatMap((rule) =>
    EVERYONE.map((caller) => {
      const may = rule.allow.includes(caller);
      return { rule, caller, may, title: `${may ? "allows" : "refuses"} ${caller}${rule.on ? ` on ${rule.on}` : ""}` };
    }),
  );

  it.each(cases)("$title", async ({ rule, caller, may }) => {
    const id = await target(rule.on);
    const ownersItem = await target("a private item");
    const { body } = await stack.graphql(documentFor(operation), rule.args(id), await authorization(caller));
    if (may) {
      expect(body.errors).toBeUndefined();
      expect(must(body.data)[operation.field.name]).toBeTruthy();
    } else {
      expect(body.errors?.length).toBeGreaterThan(0);
      expect(body.data?.[operation.field.name] ?? null).toBeNull();
    }
    if (caller === "owner") return;
    // Whatever was asked, nothing the owner or an anonymous author keeps private.
    const answer = JSON.stringify(body);
    for (const secret of [PRIVATE_TEXT, ownersItem, "203.0.113.200", "203.0.113.201", "owner-agent"]) {
      expect(answer).not.toContain(secret);
    }
  });

  it("refuses a bad token outright", async () => {
    const args = rules[0]?.args("x") ?? {};
    const jti = crypto.randomUUID();
    expect((await stack.graphql("{ me { userId } }", {}, await sign("owner", { jti }))).status).toBe(200);
    const bad = {
      missing: undefined,
      garbage: "Bearer nonsense",
      expired: await sign("owner", { iat: -90 }),
      "made to live longer than 30 seconds": await sign("owner", { life: 60 }),
      "more than 30 seconds old, whatever it says": await sign("owner", { iat: -40, life: 3600 }),
      "issued in the future": await sign("owner", { iat: 60 }),
      "without an issue time": await sign("owner", { iat: undefined }),
      "signed by someone else": await sign("owner", { key: keys.stranger.privateKey }),
      replayed: await sign("owner", { jti }),
    };
    for (const [why, header] of Object.entries(bad)) {
      expect((await stack.graphql(documentFor(operation), args, header)).status, why).toBe(401);
    }
  });
});

// The claims are whole seconds, so a token made as the second turns can say 31.
it.each<Claims>([{ life: 31 }, { iat: 4 }, { iat: -34 }])("allows a few seconds between clocks: %o", async (claims) => {
  expect((await stack.graphql("{ me { userId } }", {}, await sign("owner", claims))).status).toBe(200);
});
