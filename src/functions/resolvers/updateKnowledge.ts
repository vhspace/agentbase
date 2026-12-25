import type { AppSyncIdentityLambda, AppSyncResolverEvent } from "aws-lambda";
import { assertNoCredential } from "../../lib/credentials.js";
import { storeEmbedding } from "../../lib/embeddings.js";
import { KnowledgeEntity } from "../../lib/entities/knowledge.js";
import { AppError, withClientInput } from "../../lib/errors.js";
import { assertLabels, assertTopic } from "../../lib/labels.js";
import { assertContentSize, limitAccountStores } from "../../lib/limits.js";
import { logger } from "../../lib/powertools.js";
import type { UpdateKnowledgeInput } from "../../lib/types.js";

export async function handler(event: AppSyncResolverEvent<{ id: string; input: UpdateKnowledgeInput }>) {
  const identity = event.identity as AppSyncIdentityLambda | null;
  const userId = identity?.resolverContext?.userId;
  if (!userId) {
    throw new AppError("AUTH_FAILED", "Not authenticated");
  }

  const { id, input } = event.arguments;

  // Fetch existing item to check ownership
  const { data: existing } = await KnowledgeEntity.get({ knowledgeId: id }).go();
  if (!existing) {
    throw new AppError("NOT_FOUND", "Knowledge item not found");
  }
  if (existing.userId !== userId) {
    throw new AppError("FORBIDDEN", "Only the owner can update this item");
  }

  if (input.topic) assertTopic(input.topic);
  assertLabels(input);
  if (input.content !== undefined) assertContentSize(JSON.stringify(input.content));

  if (
    (input.visibility ?? existing.visibility) === "public" &&
    (input.content !== undefined || existing.visibility !== "public")
  ) {
    assertNoCredential(input.content ?? existing.content);
  }

  await limitAccountStores(userId);

  const now = new Date().toISOString();
  const updates: Record<string, unknown> = { updatedAt: now };
  for (const field of ["topic", "contentType", "content", "language", "visibility"] as const) {
    if (input[field] !== undefined) updates[field] = input[field];
  }

  const { data: updated } = await withClientInput(() =>
    KnowledgeEntity.patch({ knowledgeId: id })
      .set(updates)
      .composite({ createdAt: existing.createdAt })
      .go({ response: "all_new" }),
  );

  // The index entry carries topic, language and visibility next to the vector,
  // and search filters on them, so it has to follow every change to those too.
  const reindex =
    input.content !== undefined ||
    (["topic", "contentType", "language", "visibility"] as const).some(
      (k) => input[k] !== undefined && input[k] !== existing[k],
    );
  if (reindex) {
    const content = updated.content ?? existing.content;
    const contentType = updated.contentType ?? existing.contentType;
    await storeEmbedding(id, content, contentType, {
      knowledgeId: id,
      userId,
      topic: updated.topic ?? existing.topic,
      contentType,
      language: updated.language ?? existing.language,
      visibility: updated.visibility ?? existing.visibility,
    });
  }

  logger.info("Knowledge updated", { userId, knowledgeId: id });
  return updated;
}
