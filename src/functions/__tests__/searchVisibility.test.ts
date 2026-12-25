import type { AppSyncResolverEvent } from "aws-lambda";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Entities and vectors backed by maps, so update and search see the same state.
const items = new Map<string, Record<string, unknown>>();
const vectors = new Map<string, Record<string, string>>();
const storeEmbedding = vi.fn(async (id: string, _content: unknown, _type: string, metadata: Record<string, string>) => {
  vectors.set(id, metadata);
});

vi.mock("../../lib/embeddings.js", () => ({
  storeEmbedding,
  deleteVector: vi.fn(),
  queryVectors: async (_q: string, filters: Record<string, string>) =>
    [...vectors]
      .filter(([, m]) => m.visibility === "public" && Object.entries(filters).every(([k, v]) => m[k] === v))
      .map(([key]) => ({ key, score: 0.9 })),
}));
vi.mock("../../lib/powertools.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  metrics: { addMetric: vi.fn(), addMetadata: vi.fn() },
  withMetrics: (fn: unknown) => fn,
  MetricUnit: { Count: "Count" },
}));
vi.mock("../../lib/ratelimit.js", () => ({
  consumeRateLimit: async () => ({ allowed: true, count: 1, limit: 1, resetInSeconds: 1 }),
}));
vi.mock("../../lib/entities/user.js", () => ({
  UserEntity: { get: () => ({ go: async () => ({ data: { username: "owner" } }) }) },
}));
vi.mock("../../lib/entities/knowledge.js", () => ({
  KnowledgeEntity: {
    get: ({ knowledgeId }: { knowledgeId: string }) => ({ go: async () => ({ data: items.get(knowledgeId) ?? null }) }),
    patch: ({ knowledgeId }: { knowledgeId: string }) => ({
      set: (updates: Record<string, unknown>) => {
        const go = async () => {
          items.set(knowledgeId, { ...items.get(knowledgeId), ...updates });
          return { data: items.get(knowledgeId) };
        };
        return { go, composite: () => ({ go }) };
      },
    }),
  },
}));

const { handler: search } = await import("../resolvers/searchKnowledge.js");
const { handler: update } = await import("../resolvers/updateKnowledge.js");

const event = <T>(args: T, userId?: string) =>
  ({
    arguments: args,
    identity: { resolverContext: userId ? { userId } : {} },
    request: { headers: {} },
  }) as unknown as AppSyncResolverEvent<T>;

const find = (topic?: string) => search(event({ query: "deploy", ...(topic ? { topic } : {}) }));
const change = (input: Record<string, unknown>) => update(event({ id: "k1", input }, "u1") as never);

describe("search after an item changes", () => {
  beforeEach(() => {
    storeEmbedding.mockClear();
    const meta = {
      knowledgeId: "k1",
      userId: "u1",
      topic: "devops",
      contentType: "text/plain",
      language: "en",
      visibility: "public",
    };
    items.set("k1", { ...meta, content: "how we deploy", createdAt: "2026-12-01", updatedAt: "2026-12-01" });
    vectors.set("k1", meta);
  });

  it("stops returning an item once its owner makes it private", async () => {
    expect(await find()).toHaveLength(1);
    await change({ visibility: "private" });
    expect(await find()).toEqual([]);
    expect(vectors.get("k1")?.visibility).toBe("private");
  });

  it("never returns a private item, even when the index still says public", async () => {
    items.set("k1", { ...items.get("k1"), visibility: "private" });
    expect(vectors.get("k1")?.visibility).toBe("public");
    expect(await find()).toEqual([]);
  });

  it("finds an item under its new topic", async () => {
    await change({ topic: "aws.lambda" });
    expect(await find("aws.lambda")).toHaveLength(1);
    expect(await find("devops")).toEqual([]);
  });

  it("does not re-embed when nothing changed", async () => {
    await change({ visibility: "public", topic: "devops" });
    expect(storeEmbedding).not.toHaveBeenCalled();
  });
});
