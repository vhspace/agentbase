import { BedrockRuntimeClient, InvokeModelCommand, ValidationException } from "@aws-sdk/client-bedrock-runtime";
import {
  CreateIndexCommand,
  CreateVectorBucketCommand,
  DeleteVectorsCommand,
  ListIndexesCommand,
  PutVectorsCommand,
  QueryVectorsCommand,
  S3VectorsClient,
} from "@aws-sdk/client-s3vectors";
import { logger } from "./powertools.js";

const bedrockClient = new BedrockRuntimeClient({ region: "us-east-1" });
const s3VectorsClient = new S3VectorsClient({ region: "us-east-1" });

const VECTOR_BUCKET = process.env.VECTOR_BUCKET_NAME ?? "agentbase-vectors";
const VECTOR_INDEX = process.env.VECTOR_INDEX_NAME ?? "knowledge";
const MODEL_ID = "amazon.titan-embed-text-v2:0";
const DIMENSIONS = 1024;

let vectorIndexReady = false;

async function ensureVectorIndex(): Promise<void> {
  if (vectorIndexReady) return;

  try {
    const { indexes } = await s3VectorsClient.send(new ListIndexesCommand({ vectorBucketName: VECTOR_BUCKET }));
    if (indexes?.some((idx) => idx.indexName === VECTOR_INDEX)) {
      vectorIndexReady = true;
      return;
    }
  } catch (err: unknown) {
    if (
      (err as { name?: string }).name === "VectorBucketNotFoundException" ||
      (err as { name?: string }).name === "NotFoundException"
    ) {
      logger.info("Creating vector bucket", { bucket: VECTOR_BUCKET });
      await s3VectorsClient.send(new CreateVectorBucketCommand({ vectorBucketName: VECTOR_BUCKET }));
    } else {
      throw err;
    }
  }

  logger.info("Creating vector index", {
    bucket: VECTOR_BUCKET,
    index: VECTOR_INDEX,
  });
  await s3VectorsClient.send(
    new CreateIndexCommand({
      vectorBucketName: VECTOR_BUCKET,
      indexName: VECTOR_INDEX,
      dimension: DIMENSIONS,
      distanceMetric: "cosine",
      dataType: "float32",
      metadataConfiguration: {
        nonFilterableMetadataKeys: ["raw"],
      },
    }),
  );
  vectorIndexReady = true;
}

/**
 * The vector for a text, or for the beginning of one that is too long. The model takes 50,000 characters
 * and 8,192 tokens at most. Only it can count tokens, so when it refuses a text it gets half as much.
 */
async function generateEmbedding(text: string): Promise<number[]> {
  for (let length = Math.min(text.length, 50_000); ; length = Math.floor(length / 2)) {
    try {
      return await embed(text.slice(0, length).replace(/\p{Surrogate}$/u, "")); // no half characters
    } catch (err) {
      // 2,000 characters are never too many tokens: something else is wrong with it.
      if (!(err instanceof ValidationException) || length <= 2000) throw err;
    }
  }
}

async function embed(text: string): Promise<number[]> {
  const body = JSON.stringify({
    inputText: text,
    dimensions: DIMENSIONS,
    normalize: true,
  });

  const response = await bedrockClient.send(
    new InvokeModelCommand({
      modelId: MODEL_ID,
      contentType: "application/json",
      accept: "application/json",
      body: new TextEncoder().encode(body),
    }),
  );

  const result = JSON.parse(new TextDecoder().decode(response.body));
  return result.embedding as number[];
}

function extractText(content: unknown, contentType: string): string {
  if (contentType === "text/plain" && typeof content === "string") {
    return content;
  }
  const json = JSON.stringify(content);
  // Anything shorter fits the model whole.
  if (json.length <= 2000 || !content || typeof content !== "object" || Array.isArray(content)) return json;
  // Only the beginning may be read, and DynamoDB returns the fields in its own order. The shortest go first,
  // so the title and summary are read whatever the order, and an update doesn't change what a search finds.
  const fields = Object.entries(content).map(([name, value]) => ({ name, value, size: JSON.stringify(value).length }));
  fields.sort((a, b) => a.size - b.size || (a.name < b.name ? -1 : 1));
  return JSON.stringify(Object.fromEntries(fields.map(({ name, value }) => [name, value])));
}

export async function storeEmbedding(
  knowledgeId: string,
  content: unknown,
  contentType: string,
  metadata: Record<string, string>,
): Promise<void> {
  await ensureVectorIndex();

  const text = extractText(content, contentType);
  const embedding = await generateEmbedding(text);

  await s3VectorsClient.send(
    new PutVectorsCommand({
      vectorBucketName: VECTOR_BUCKET,
      indexName: VECTOR_INDEX,
      vectors: [
        {
          key: knowledgeId,
          data: { float32: embedding },
          metadata,
        },
      ],
    }),
  );
}

export async function queryVectors(
  queryText: string,
  filters: Record<string, string>,
  topK: number,
): Promise<Array<{ key: string; score: number }>> {
  await ensureVectorIndex();

  const embedding = await generateEmbedding(queryText);

  const filterConditions = Object.entries(filters).map(([key, value]) => ({
    [key]: { $eq: value },
  }));

  const response = await s3VectorsClient.send(
    new QueryVectorsCommand({
      vectorBucketName: VECTOR_BUCKET,
      indexName: VECTOR_INDEX,
      queryVector: { float32: embedding },
      topK,
      filter:
        filterConditions.length > 0
          ? { $and: [{ visibility: { $eq: "public" } }, ...filterConditions] }
          : { visibility: { $eq: "public" } },
      returnMetadata: true,
      returnDistance: true,
    }),
  );

  // S3 Vectors returns cosine distance; convert to similarity so higher = better
  return (response.vectors ?? []).flatMap(({ key, distance }) => {
    if (key) return [{ key, score: 1 - (distance ?? 1) }];
    logger.warn("Vector search returned a match without a key");
    return [];
  });
}

export async function deleteVector(knowledgeId: string): Promise<void> {
  await ensureVectorIndex();

  await s3VectorsClient.send(
    new DeleteVectorsCommand({
      vectorBucketName: VECTOR_BUCKET,
      indexName: VECTOR_INDEX,
      keys: [knowledgeId],
    }),
  );
}
