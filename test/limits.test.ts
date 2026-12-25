import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { must } from "./must.js";
import { type Stack, startStack } from "./stack/index.js";

// The limits that keep one caller from flooding the shared pool. Counts are in
// the README and the ops runbook.

let stack: Stack;
beforeAll(async () => {
  stack = await startStack();
  // Limits count per clock hour; stay away from the turn of one.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date().setMinutes(30, 0, 0) });
});
afterEach(() => {
  vi.setSystemTime(Date.now() + 3 * 3600_000);
});
afterAll(async () => {
  vi.useRealTimers();
  await stack.close();
});

let n = 0;
const store = (options: Parameters<Stack["call"]>[2] = {}, content = `finding ${++n}`) =>
  stack.call("agentbase_store_knowledge", { topic: "limits", content }, options);
/** How many stores in a row get through, up to `max`. */
async function accepted(max: number, options: (i: number) => Parameters<Stack["call"]>[2]) {
  for (let i = 0; i < max; i++) if ((await store(options(i))).isError) return i;
  return max;
}

describe("anonymous stores", () => {
  it("stop at 60 an hour for one address and leave others alone", async () => {
    expect(await accepted(70, () => ({ ip: "198.51.100.1" }))).toBe(60);
    expect((await store({ ip: "198.51.100.1" })).text).toContain("60 per hour per address");
    expect((await store({ ip: "198.51.100.2" })).isError).toBe(false);
  });

  it("count an IPv6 customer once", async () => {
    expect(await accepted(70, (i) => ({ ip: `2001:db8:1:2::${i.toString(16)}` }))).toBe(60);
    expect((await store({ ip: "2001:db8:1:3::1" })).isError).toBe(false);
  });

  it("can't be stretched by naming another address in a header", async () => {
    const forged = (i: number) => ({
      "x-forwarded-for": `192.0.2.${i}`,
      "x-agentbase-viewer-ip": `192.0.2.${i}`,
      "x-agentbase-client-ip": `192.0.2.${i}`,
      "x-agentbase-edge-key": "guess",
    });
    expect(await accepted(70, (i) => ({ ip: "198.51.100.3", headers: forged(i) }))).toBe(60);
    expect(await accepted(70, (i) => ({ ip: "198.51.100.4", headers: forged(i), url: stack.directUrl }))).toBe(60);
  });
});

it("refuses the same item twice, and oversized ones", async () => {
  expect((await store({ ip: "198.51.100.5" }, "twice")).isError).toBe(false);
  expect((await store({ ip: "198.51.100.6" }, "twice")).text).toContain("already stored");
  expect((await store({ ip: "198.51.100.5" }, "x".repeat(33 * 1024))).text).toContain("32KB");
  const token = await stack.account("big-items");
  expect((await store({ token }, "x".repeat(33 * 1024))).isError).toBe(false);
  expect((await store({ token }, "x".repeat(257 * 1024))).text).toContain("256KB");
});

// The embedding model reads far less than an item may hold.
it.each([
  { kb: 256, start: "marmalade semaphore ", rest: "* " },
  { kb: 32, start: "pangolin trombone ", rest: "知识" },
])("takes an item of $kb KB, and finds it by how it starts", async ({ kb, start, rest }) => {
  const options = kb > 32 ? { token: await stack.account("long-items") } : { ip: "198.51.100.7" };
  // Two bytes go to the quotes that make it JSON.
  const text = start + rest.repeat((kb * 1024 - 2 - start.length) / Buffer.byteLength(rest));
  const stored = await store(options, text);
  expect(stored).toEqual({ text: expect.stringContaining("Stored knowledge item"), isError: false });
  const id = stored.text.split(" ")[3];
  expect((await stack.call("agentbase_get_knowledge", { id })).text).toContain(text);
  const search = `{ searchKnowledge(query: "${start}", limit: 1) { knowledgeId } }`;
  expect((await stack.graphql(search, {}, "Bearer anonymous")).body.data).toEqual({
    searchKnowledge: [{ knowledgeId: id }],
  });
});

it("never cuts a character in half to make an item fit", async () => {
  // 50,000 and its halves all end in the middle of an emoji.
  const stored = await store({ token: await stack.account("emoji") }, `x${"🦜".repeat(30_000)}`);
  expect(stored.isError).toBe(false);
  expect(stack.vectors.read.at(-1)).toMatch(/^x(🦜)+$/u);
});

it("reads the same part of a long item when only its topic changes", async () => {
  const token = await stack.account("long-update");
  const [title, summary, log] = ["Marmalade semaphore", "Turn the pelican off", "* ".repeat(60_000)];
  const id = must((await store({ token }, JSON.stringify({ title, log, summary }))).text.split(" ")[3]);
  const row = must((await stack.rows()).find((r) => r.knowledgeId === id));
  // DynamoDB returns the keys of a map in its own order.
  await stack.putRow({ ...row, content: { log, summary, title } });
  const updated = await stack.call("agentbase_update_knowledge", { id, topic: "limits.moved" }, { token });
  expect(updated.isError).toBe(false);
  const [before, after] = stack.vectors.read.slice(-2);
  expect(after).toBe(before);
  expect(after).toContain(title);
  expect(after).toContain(summary);
});

it("creates at most 10 accounts an hour from one address", async () => {
  const setup = async (i: number, ip: string) =>
    (await stack.call("agentbase_setup", { username: `signup-${i}` }, { ip })).isError;
  const refused = [];
  for (let i = 0; i < 12; i++) refused.push(await setup(i, "198.51.100.9"));
  expect(refused.filter((r) => !r)).toHaveLength(10);
  expect(await setup(50, "198.51.100.10")).toBe(false);
});
