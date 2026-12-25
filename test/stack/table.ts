import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { CreateTableCommand, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, PutCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";
// @ts-expect-error ships no types
import dynalite from "dynalite";
import { must } from "../must.js";

interface TableArgs {
  fields: Record<string, "string" | "number" | "binary">;
  primaryIndex: { hashKey: string; rangeKey?: string };
  globalIndexes: Record<string, { hashKey: string; rangeKey?: string }>;
}

/** The keys and indexes production has, read from infra/database.ts. */
async function tableArgs(): Promise<TableArgs> {
  let args: TableArgs | undefined;
  Object.assign(globalThis, {
    sst: {
      aws: {
        Dynamo: class {
          constructor(_name: string, a: TableArgs) {
            args = a;
          }
        },
      },
    },
  });
  // The name is built at run time so type checks don't pull in infra/, which
  // needs SST's generated types.
  await import(/* @vite-ignore */ new URL("../../infra/database.ts", import.meta.url).href);
  return must(args, "a table in infra/database.ts");
}

const keySchema = (k: { hashKey: string; rangeKey?: string }) => [
  { AttributeName: k.hashKey, KeyType: "HASH" as const },
  ...(k.rangeKey ? [{ AttributeName: k.rangeKey, KeyType: "RANGE" as const }] : []),
];

/** An in-memory DynamoDB with the app's table in it. Points the AWS SDK at itself. */
export async function startTable() {
  const server: Server = dynalite({ createTableMs: 0 });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const tableName = "agentbase-test";
  Object.assign(process.env, {
    AWS_ENDPOINT_URL_DYNAMODB: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    AWS_REGION: "us-east-1",
    AWS_ACCESS_KEY_ID: "test",
    AWS_SECRET_ACCESS_KEY: "test",
    TABLE_NAME: tableName,
  });
  delete process.env.AWS_PROFILE;

  const { fields, primaryIndex, globalIndexes } = await tableArgs();
  const client = DynamoDBDocumentClient.from(new DynamoDBClient({}));
  await client.send(
    new CreateTableCommand({
      TableName: tableName,
      BillingMode: "PAY_PER_REQUEST",
      AttributeDefinitions: Object.keys(fields).map((name) => ({ AttributeName: name, AttributeType: "S" })),
      KeySchema: keySchema(primaryIndex),
      GlobalSecondaryIndexes: Object.entries(globalIndexes).map(([IndexName, index]) => ({
        IndexName,
        KeySchema: keySchema(index),
        Projection: { ProjectionType: "ALL" },
      })),
    }),
  );
  return {
    rows: async () => (await client.send(new ScanCommand({ TableName: tableName }))).Items ?? [],
    put: (Item: Record<string, unknown>) => client.send(new PutCommand({ TableName: tableName, Item })),
    close: () => {
      client.destroy();
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}
