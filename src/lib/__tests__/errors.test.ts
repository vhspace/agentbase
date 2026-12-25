import { DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { mockClient } from "aws-sdk-client-mock";
import { expect, it } from "vitest";
import { KnowledgeEntity } from "../entities/knowledge.js";
import { withClientInput } from "../errors.js";

it.each([
  ["ValidationException", "VALIDATION_ERROR"],
  ["ProvisionedThroughputExceededException", "ElectroError"],
  ["TimeoutError", "ElectroError"],
])("reports DynamoDB's %s as %s", async (cause, name) => {
  mockClient(DynamoDBDocumentClient)
    .on(QueryCommand)
    .rejects(Object.assign(new Error("no"), { name: cause }));
  const list = withClientInput(() => KnowledgeEntity.query.byUserAndTopic({ userId: "u" }).go());
  await expect(list).rejects.toMatchObject({ name, message: expect.stringContaining('"no"') });
});
