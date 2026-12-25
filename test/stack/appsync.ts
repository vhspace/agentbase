import { readFileSync } from "node:fs";
import type { AppSyncAuthorizerEvent } from "aws-lambda";
import {
  buildSchema,
  execute,
  GraphQLError,
  type GraphQLScalarType,
  type GraphQLSchema,
  isObjectType,
  parse,
  validate,
  valueFromASTUntyped,
} from "graphql";
import { must } from "../must.js";

type Handler = (event: never) => Promise<unknown>;
type Headers = Record<string, string | undefined>;

export interface GraphQLAnswer {
  status: number;
  body: { data?: Record<string, unknown> | null; errors?: Array<{ message: string; errorType?: string }> };
}

/** The deployed schema, plus the scalar and directive AppSync supplies. */
export function loadSchema(): GraphQLSchema {
  const sdl = readFileSync(new URL("../../graphql/schema.graphql", import.meta.url), "utf8");
  const schema = buildSchema(`scalar AWSJSON\ndirective @aws_lambda on FIELD_DEFINITION | OBJECT\n${sdl}`);
  const json = schema.getType("AWSJSON") as GraphQLScalarType;
  // Callers send a JSON string, resolvers get the parsed value, and the way out reverses it.
  json.parseValue = (value) => {
    try {
      return JSON.parse(value as string);
    } catch {
      throw new GraphQLError("has an invalid value.");
    }
  };
  // The same for JSON written into the query itself, which graphql-js reads on its own path.
  json.parseLiteral = (node, variables) => json.parseValue(valueFromASTUntyped(node, variables));
  json.serialize = (value) => JSON.stringify(value);
  return schema;
}

/** Every operation as [type, field], such as ["Query", "me"]. */
export function operations(schema: GraphQLSchema) {
  return [schema.getQueryType(), schema.getMutationType()].flatMap((type) =>
    Object.values(type?.getFields() ?? {}).map((field) => ({ type: type?.name as "Query" | "Mutation", field })),
  );
}

const lambda = async (handler: Handler, event: unknown) => {
  const result = await handler(JSON.parse(JSON.stringify(event)) as never);
  return JSON.parse(JSON.stringify(result ?? null));
};

/**
 * AppSync in front of the real authorizer and resolvers. Each operation is
 * served by src/functions/resolvers/<field>.ts, so one without a file fails.
 */
export async function createApi() {
  const schema = loadSchema();
  const authorizer = (await import("../../src/functions/authorizer.js")).handler as unknown as Handler;
  for (const { type, field } of operations(schema)) {
    const { handler } = (await import(`../../src/functions/resolvers/${field.name}.ts`)) as { handler: Handler };
    const parent = schema.getType(type);
    if (!isObjectType(parent)) continue;
    must(parent.getFields()[field.name]).resolve = (
      _source,
      args,
      context: { headers: Headers; resolverContext: unknown },
    ) =>
      lambda(handler, {
        arguments: args,
        identity: { resolverContext: context.resolverContext },
        request: { headers: context.headers },
        source: null,
        prev: null,
        stash: {},
      });
  }

  const refused: GraphQLAnswer = {
    status: 401,
    body: { errors: [{ errorType: "UnauthorizedException", message: "You are not authorized to make this call." }] },
  };

  return async (
    query: string,
    variables: Record<string, unknown> | undefined,
    headers: Headers,
  ): Promise<GraphQLAnswer> => {
    if (!headers.authorization) return refused;
    const event: Partial<AppSyncAuthorizerEvent> = {
      authorizationToken: headers.authorization,
      requestHeaders: headers as Record<string, string>,
    };
    const verdict = (await lambda(authorizer, event)) as { isAuthorized: boolean; resolverContext: unknown };
    if (!verdict.isAuthorized) return refused;

    const document = parse(query);
    const invalid = validate(schema, document);
    if (invalid.length)
      return { status: 200, body: { data: null, errors: invalid.map((e) => ({ message: e.message })) } };
    const { data, errors } = await execute({
      schema,
      document,
      variableValues: variables,
      contextValue: { headers, resolverContext: verdict.resolverContext },
    });
    return {
      status: 200,
      body: {
        data: data as Record<string, unknown> | null,
        ...(errors
          ? {
              errors: errors.map((e) => ({
                message: e.message,
                ...(e.originalError ? { errorType: e.originalError.name } : {}),
              })),
            }
          : {}),
      },
    };
  };
}
