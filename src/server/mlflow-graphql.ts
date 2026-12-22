import { readFileSync } from "node:fs";
import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  buildSchema, execute, getOperationAST, GraphQLError, GraphQLScalarType, Kind, parse, validate,
} from "graphql";
import type {
  DocumentNode, FieldNode, GraphQLFieldResolver, SelectionSetNode,
} from "graphql";

export const mlflowGraphqlSchema = buildSchema(
  readFileSync(new URL("../../data/mlflow-graphql-schema.graphql", import.meta.url), "utf8"),
);

const longString = mlflowGraphqlSchema.getType("LongString");
if (longString instanceof GraphQLScalarType) {
  longString.serialize = (value) => String(value);
  longString.parseValue = (value) => {
    if ((typeof value !== "number" && typeof value !== "string") || !/^-?\d+$/.test(String(value))) {
      throw new GraphQLError("LongString must be an integer.");
    }
    return value;
  };
  longString.parseLiteral = (node) => node.kind === Kind.INT ? node.value : null;
}

type JsonObject = Record<string, unknown>;
type GraphqlContext = {
  app: FastifyInstance;
  headers: Record<string, string>;
  calls: Map<string, Promise<JsonObject>>;
};

function snakeCase(name: string): string {
  return name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

function inputObject(value: unknown): JsonObject {
  if (value === undefined || value === null) return {};
  return Object.fromEntries(
    Object.entries(value as JsonObject)
      .filter(([, item]) => item !== undefined && item !== null)
      .map(([key, item]) => [snakeCase(key), item]),
  );
}

function queryString(input: JsonObject): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(input)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item !== null && item !== undefined) params.append(key, String(item));
    }
  }
  return params.toString();
}

function rest(context: GraphqlContext, method: "GET" | "POST", path: string, input: JsonObject): Promise<JsonObject> {
  const key = JSON.stringify([method, path, input]);
  let call = context.calls.get(key);
  if (call === undefined) {
    const query = method === "GET" ? queryString(input) : "";
    call = context.app.inject({
      method,
      url: `/api/2.0/mlflow/${path}${query ? `?${query}` : ""}`,
      headers: context.headers,
      ...(method === "POST" ? { payload: input } : {}),
    }).then((response) => {
      const body = response.json() as JsonObject;
      if (response.statusCode >= 400) {
        throw new GraphQLError(typeof body.message === "string" ? body.message : "MLflow request failed.");
      }
      return body;
    });
    context.calls.set(key, call);
  }
  return call;
}

const rootOperations: Record<string, readonly ["GET" | "POST", string]> = {
  mlflowGetExperiment: ["GET", "experiments/get"],
  mlflowGetMetricHistoryBulkInterval: ["GET", "metrics/get-history-bulk-interval"],
  mlflowGetRun: ["GET", "runs/get"],
  mlflowListArtifacts: ["GET", "artifacts/list"],
  mlflowSearchModelVersions: ["GET", "model-versions/search"],
  mlflowSearchRuns: ["POST", "runs/search"],
  mlflowSearchDatasets: ["POST", "experiments/search-datasets"],
};

const fieldResolver: GraphQLFieldResolver<unknown, GraphqlContext> = async (source, args, context, info) => {
  const field = info.fieldName;
  if (info.parentType.name === "Query" || info.parentType.name === "Mutation") {
    if (field === "test" || field === "testMutation") return { output: args.inputString ?? null };
    const operation = rootOperations[field];
    if (operation !== undefined) return rest(context, operation[0], operation[1], inputObject(args.input));
  }
  const object = source as JsonObject | null | undefined;
  if (object === null || object === undefined) return null;
  if (info.parentType.name === "MlflowRunExtension") {
    const runInfo = object.info as JsonObject | undefined;
    if (field === "experiment" && runInfo?.experiment_id !== undefined) {
      return (await rest(context, "GET", "experiments/get", { experiment_id: runInfo.experiment_id })).experiment;
    }
    if (field === "modelVersions" && typeof runInfo?.run_id === "string") {
      const escaped = runInfo.run_id.replaceAll("\\", "\\\\").replaceAll("'", "\\'");
      return (await rest(context, "GET", "model-versions/search", { filter: `run_id = '${escaped}'` })).model_versions;
    }
  }
  const value = object[snakeCase(field)] ?? (field === "runUuid" ? object.run_id : object[field]);
  if (field === "value" && (value === "NaN" || (typeof value === "number" && !Number.isFinite(value)))) return null;
  return value ?? null;
};

function configuredLimit(name: string): number {
  const value = Number(process.env[name] ?? 10);
  return Number.isSafeInteger(value) && value >= 0 ? value : 10;
}

function checkLimits(document: DocumentNode): void {
  const fragments = new Map(document.definitions
    .filter((definition) => definition.kind === Kind.FRAGMENT_DEFINITION)
    .map((definition) => [definition.name.value, definition.selectionSet]));
  let total = 0;
  let roots = 0;
  let maxAliases = 0;
  function visit(set: SelectionSetNode, depth: number, ancestors: Set<string>): void {
    if (depth > 10) throw new GraphQLError("Query exceeds maximum depth of 10");
    const fields: FieldNode[] = [];
    const queue: SelectionSetNode[] = [set];
    const seen = new Set(ancestors);
    while (queue.length > 0) {
      const current = queue.pop()!;
      for (const selection of current.selections) {
        if (selection.kind === Kind.FIELD) {
          fields.push(selection);
          if (++total > 1000) throw new GraphQLError("Query exceeds maximum total selections of 1000");
        } else if (selection.kind === Kind.INLINE_FRAGMENT) {
          queue.push(selection.selectionSet);
        } else if (!seen.has(selection.name.value)) {
          seen.add(selection.name.value);
          const fragment = fragments.get(selection.name.value);
          if (fragment !== undefined) queue.push(fragment);
        }
      }
    }
    if (depth === 1) roots += fields.length;
    maxAliases = Math.max(maxAliases, fields.filter((field) => field.alias !== undefined).length);
    for (const field of fields) {
      if (field.selectionSet !== undefined) visit(field.selectionSet, depth + 1, seen);
    }
  }
  for (const definition of document.definitions) {
    if (definition.kind === Kind.OPERATION_DEFINITION) visit(definition.selectionSet, 1, new Set());
  }
  if (roots > configuredLimit("MLFLOW_SERVER_GRAPHQL_MAX_ROOT_FIELDS")) {
    throw new GraphQLError("Query exceeds maximum root fields");
  }
  if (maxAliases > configuredLimit("MLFLOW_SERVER_GRAPHQL_MAX_ALIASES")) {
    throw new GraphQLError("Query exceeds maximum aliases");
  }
}

export async function executeMlflowGraphql(request: FastifyRequest, app: FastifyInstance): Promise<{
  data: unknown;
  errors: string[] | null;
}> {
  try {
    const parameters = (request.method === "GET" ? request.query : request.body) as JsonObject | undefined;
    if (typeof parameters?.query !== "string" || parameters.query.length > 100_000) {
      throw new GraphQLError("A GraphQL query of at most 100000 characters is required.");
    }
    const document = parse(parameters.query, { maxTokens: 10_000 });
    checkLimits(document);
    const errors = validate(mlflowGraphqlSchema, document);
    if (errors.length > 0) return { data: null, errors: errors.map((error) => error.message) };
    const operationName = typeof parameters.operationName === "string" ? parameters.operationName : undefined;
    const operation = getOperationAST(document, operationName);
    if (request.method === "GET" && operation?.operation === "mutation") {
      throw new GraphQLError("Mutations require POST.");
    }
    let variables = parameters.variables;
    if (typeof variables === "string") variables = JSON.parse(variables) as unknown;
    if (variables !== undefined && variables !== null && (typeof variables !== "object" || Array.isArray(variables))) {
      throw new GraphQLError("GraphQL variables must be an object.");
    }
    const headers: Record<string, string> = {};
    for (const key of ["authorization", "x-mlflow-workspace", "host"] as const) {
      const value = request.headers[key];
      if (typeof value === "string") headers[key] = value;
    }
    const context: GraphqlContext = { app, headers, calls: new Map() };
    const result = await execute({
      schema: mlflowGraphqlSchema,
      document,
      ...(operationName === undefined ? {} : { operationName }),
      ...(variables === undefined || variables === null ? {} : { variableValues: variables as JsonObject }),
      contextValue: context,
      fieldResolver,
    });
    return { data: result.data ?? null, errors: result.errors?.map((error) => error.message) ?? null };
  } catch (error) {
    return { data: null, errors: [error instanceof Error ? error.message : "GraphQL request failed."] };
  }
}
