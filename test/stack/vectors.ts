import { BedrockRuntimeClient, InvokeModelCommand, ValidationException } from "@aws-sdk/client-bedrock-runtime";
import {
  DeleteVectorsCommand,
  ListIndexesCommand,
  PutVectorsCommand,
  QueryVectorsCommand,
  S3VectorsClient,
} from "@aws-sdk/client-s3vectors";
import { mockClient } from "aws-sdk-client-mock";
import { must } from "../must.js";

type Metadata = Record<string, string>;
type Filter = { $and: Filter[] } | Record<string, { $eq: string }>;

export interface Embedder {
  embed(text: string): number[];
  similarity(a: number[], b: number[]): number;
}

/** Texts that share words are close; enough to tell items apart in a test. */
export const wordEmbedder: Embedder = {
  embed(text) {
    const v = new Array<number>(1024).fill(0);
    for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
      let h = 0;
      for (const c of word) h = (h * 31 + c.charCodeAt(0)) >>> 0;
      const slot = h % v.length;
      v[slot] = must(v[slot]) + 1;
    }
    const length = Math.hypot(...v) || 1;
    return v.map((x) => x / length);
  },
  similarity: (a, b) => a.reduce((sum, x, i) => sum + x * must(b[i]), 0),
};

function matches(filter: Filter | undefined, metadata: Metadata): boolean {
  if (!filter) return true;
  if ("$and" in filter) return (filter.$and as Filter[]).every((f) => matches(f, metadata));
  return Object.entries(filter).every(([key, { $eq }]) => metadata[key] === $eq);
}

/**
 * What Titan Text Embeddings V2 takes: at most 50,000 characters and 8,192 tokens. It counts about 4.7
 * characters of English to a token; other scripts take a token or more for each.
 */
function refuseLongInput(text: string) {
  const ascii = text.match(/[ -~\s]/g)?.length ?? 0;
  const tokens = Math.ceil(ascii / 4.7) + text.length - ascii;
  if (text.length > 50_000 || tokens > 8192) {
    throw new ValidationException({ message: `Too many input tokens: ${tokens}`, $metadata: {} });
  }
}

/** Bedrock and S3 Vectors, answered from memory. */
export async function mockVectors(embedder: Embedder) {
  const items = new Map<string, { vector: number[]; metadata: Metadata }>();
  const asked = { index: "", model: "", dimensions: 0, normalize: false };
  /** Every text the model has read, oldest first. */
  const read: string[] = [];

  // Same bucket and index names as production, apart from the stage.
  Object.assign(globalThis, { $app: { stage: "test" } });
  const { vectorConfig } = await import(/* @vite-ignore */ new URL("../../infra/vectors.ts", import.meta.url).href);
  Object.assign(process.env, {
    VECTOR_BUCKET_NAME: vectorConfig.bucketName,
    VECTOR_INDEX_NAME: vectorConfig.indexName,
  });

  const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

  mockClient(BedrockRuntimeClient)
    .on(InvokeModelCommand)
    .callsFake(({ modelId, body }: { modelId: string; body: Uint8Array }) => {
      const { inputText, dimensions, normalize } = JSON.parse(new TextDecoder().decode(body));
      Object.assign(asked, { model: modelId, dimensions, normalize });
      refuseLongInput(inputText);
      read.push(inputText);
      return { body: encode({ embedding: embedder.embed(inputText) }) };
    });

  const s3 = mockClient(S3VectorsClient);
  s3.on(ListIndexesCommand).callsFake(() => ({ indexes: [{ indexName: vectorConfig.indexName }] }));
  s3.on(PutVectorsCommand).callsFake(({ vectors }) => {
    for (const { key, data, metadata } of vectors) items.set(key, { vector: data.float32, metadata });
    return {};
  });
  s3.on(DeleteVectorsCommand).callsFake(({ keys }) => {
    for (const key of keys) items.delete(key);
    return {};
  });
  s3.on(QueryVectorsCommand).callsFake(({ vectorBucketName, indexName, queryVector, topK, filter }) => {
    asked.index = `${vectorBucketName}/${indexName}`;
    return {
      vectors: [...items]
        .filter(([, { metadata }]) => matches(filter, metadata))
        .map(([key, { vector }]) => ({ key, distance: 1 - embedder.similarity(queryVector.float32, vector) }))
        .sort((a, b) => a.distance - b.distance)
        .slice(0, topK),
    };
  });
  return { items, asked, read };
}
