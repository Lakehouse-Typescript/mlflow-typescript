import { createInterface } from "node:readline";
import { packageVersion } from "./version.js";
import type { MlflowClient } from "./client.js";
import type {
  ExperimentTag,
  MlflowTrace,
  RunTag,
  TraceAssessment,
  TraceAssessmentSourceType,
  TraceAssessmentValue,
  ViewType,
} from "./types.js";

export type MlflowMcpToolCategory = "traces" | "scorers" | "experiments" | "runs";

export interface RunMlflowMcpServerOptions {
  client: MlflowClient;
  categories?: readonly MlflowMcpToolCategory[];
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
}

interface JsonSchema {
  type?: string | string[];
  description?: string;
  enum?: readonly (string | number | boolean)[];
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  minimum?: number;
  maximum?: number;
  default?: unknown;
  oneOf?: JsonSchema[];
}

interface McpToolDefinition {
  name: string;
  description: string;
  category: MlflowMcpToolCategory;
  properties: Record<string, JsonSchema>;
  required?: string[];
  readOnly?: boolean;
  destructive?: boolean;
  handler: (client: MlflowClient, args: Record<string, unknown>) => Promise<unknown>;
}

type JsonRpcId = string | number | null;

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: JsonRpcId;
  method: string;
  params?: unknown;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

const protocolVersion = "2025-11-25";
const stringSchema = (description?: string): JsonSchema => ({ type: "string", ...(description === undefined ? {} : { description }) });
const numberSchema = (description?: string): JsonSchema => ({ type: "number", ...(description === undefined ? {} : { description }) });
const integerSchema = (description?: string): JsonSchema => ({ type: "integer", ...(description === undefined ? {} : { description }) });
const booleanSchema = (description?: string): JsonSchema => ({ type: "boolean", ...(description === undefined ? {} : { description }) });
const stringArraySchema = (description?: string): JsonSchema => ({
  type: "array",
  items: { type: "string" },
  ...(description === undefined ? {} : { description }),
});
const stringMapSchema = (description?: string): JsonSchema => ({
  type: "object",
  additionalProperties: { type: "string" },
  ...(description === undefined ? {} : { description }),
});

const tools: McpToolDefinition[] = [
  {
    name: "search_traces",
    description: "Search traces in one MLflow experiment with filters, ordering, paging, and field selection.",
    category: "traces",
    readOnly: true,
    properties: {
      experiment_id: stringSchema("Experiment ID; defaults to MLFLOW_EXPERIMENT_ID when set."),
      filter_string: stringSchema("MLflow trace filter expression."),
      max_results: integerSchema("Maximum number of traces to return."),
      order_by: stringSchema("Trace ordering expression, such as execution_time_ms DESC."),
      page_token: stringSchema("Token returned by the previous search page."),
      include_spans: booleanSchema("Include span data in each trace. Defaults to true."),
      extract_fields: stringSchema("Comma-separated trace fields to return, using dot paths and * wildcards."),
    },
    handler: async (client, args) => {
      const experimentId = experimentIdFrom(args);
      const filter = optionalString(args, "filter_string");
      const maxResults = optionalInteger(args, "max_results");
      const orderBy = optionalString(args, "order_by");
      const pageToken = optionalString(args, "page_token");
      const includeSpans = optionalBoolean(args, "include_spans");
      const page = await client.searchTraces({
        experimentIds: [experimentId],
        ...(filter === undefined ? {} : { filter }),
        ...(maxResults === undefined ? {} : { maxResults }),
        ...(orderBy === undefined ? {} : { orderBy: [orderBy] }),
        ...(pageToken === undefined ? {} : { pageToken }),
        ...(includeSpans === undefined ? {} : { includeSpans }),
      });
      const extractFields = optionalString(args, "extract_fields");
      return {
        traces: page.items.map((trace) => selectTraceFields(traceJson(trace), extractFields)),
        next_page_token: page.nextPageToken ?? null,
      };
    },
  },
  {
    name: "get_trace",
    description: "Retrieve one complete MLflow trace, optionally selecting fields.",
    category: "traces",
    readOnly: true,
    properties: {
      trace_id: stringSchema("MLflow trace ID."),
      extract_fields: stringSchema("Comma-separated trace fields to return, using dot paths and * wildcards."),
    },
    required: ["trace_id"],
    handler: async (client, args) => {
      const trace = await client.getTrace(requiredString(args, "trace_id"));
      return selectTraceFields(traceJson(trace), optionalString(args, "extract_fields"));
    },
  },
  {
    name: "delete_traces",
    description: "Delete traces from an experiment by IDs or by their maximum timestamp.",
    category: "traces",
    destructive: true,
    properties: {
      experiment_id: stringSchema("Experiment ID; defaults to MLFLOW_EXPERIMENT_ID when set."),
      trace_ids: stringArraySchema("Trace IDs to delete. Use this or max_timestamp_millis."),
      max_timestamp_millis: integerSchema("Delete traces whose request time is at or before this Unix timestamp in milliseconds."),
      max_traces: integerSchema("Maximum number of traces to delete when using max_timestamp_millis."),
    },
    handler: async (client, args) => {
      const traceIds = optionalStringArray(args, "trace_ids");
      const maxTimestampMillis = optionalInteger(args, "max_timestamp_millis");
      const maxTraces = optionalInteger(args, "max_traces");
      if ((traceIds === undefined || traceIds.length === 0) === (maxTimestampMillis === undefined)) {
        throw new TypeError("Provide either trace_ids or max_timestamp_millis.");
      }
      const deleted = await client.deleteTraces(experimentIdFrom(args), {
        ...(traceIds === undefined ? {} : { requestIds: traceIds }),
        ...(maxTimestampMillis === undefined ? {} : { maxTimestampMillis }),
        ...(maxTraces === undefined ? {} : { maxTraces }),
      });
      return { experiment_id: experimentIdFrom(args), traces_deleted: deleted };
    },
  },
  {
    name: "set_trace_tag",
    description: "Set or replace a tag on an MLflow trace.",
    category: "traces",
    properties: { trace_id: stringSchema(), key: stringSchema(), value: stringSchema() },
    required: ["trace_id", "key", "value"],
    handler: async (client, args) => {
      const traceId = requiredString(args, "trace_id");
      const key = requiredString(args, "key");
      await client.setTraceTag(traceId, key, requiredString(args, "value"));
      return { trace_id: traceId, key, updated: true };
    },
  },
  {
    name: "delete_trace_tag",
    description: "Delete a tag from an MLflow trace.",
    category: "traces",
    properties: { trace_id: stringSchema(), key: stringSchema() },
    required: ["trace_id", "key"],
    handler: async (client, args) => {
      const traceId = requiredString(args, "trace_id");
      const key = requiredString(args, "key");
      await client.deleteTraceTag(traceId, key);
      return { trace_id: traceId, key, deleted: true };
    },
  },
  {
    name: "log_trace_feedback",
    description: "Log a feedback value or judgment on an MLflow trace.",
    category: "traces",
    properties: {
      trace_id: stringSchema(),
      name: stringSchema("Feedback name."),
      value: { description: "JSON feedback value: scalar, array, object, or null." },
      source_type: { type: "string", enum: ["HUMAN", "LLM_JUDGE", "CODE"] },
      source_id: stringSchema("Identity of the feedback source."),
      rationale: stringSchema(),
      metadata: stringMapSchema("Optional string metadata."),
      span_id: stringSchema("Optional span to associate with this feedback."),
    },
    required: ["trace_id", "name", "value"],
    handler: async (client, args) => {
      const traceId = requiredString(args, "trace_id");
      const sourceType = assessmentSourceType(args, "source_type", "HUMAN");
      const spanId = optionalString(args, "span_id");
      const sourceId = optionalString(args, "source_id");
      const rationale = optionalString(args, "rationale");
      const metadata = optionalStringMap(args, "metadata");
      const assessment = await client.createAssessment({
        trace_id: traceId,
        ...(spanId === undefined ? {} : { span_id: spanId }),
        assessment_name: requiredString(args, "name"),
        source: { source_type: sourceType, source_id: sourceId ?? "mlflow-mcp" },
        feedback: { value: assessmentValue(args.value, "value") },
        ...(rationale === undefined ? {} : { rationale }),
        ...(metadata === undefined ? {} : { metadata }),
      });
      return assessment;
    },
  },
  {
    name: "log_trace_expectation",
    description: "Log a ground-truth expectation on an MLflow trace.",
    category: "traces",
    properties: {
      trace_id: stringSchema(),
      name: stringSchema("Expectation name."),
      value: { description: "JSON expectation value: scalar, array, or object." },
      source_type: { type: "string", enum: ["HUMAN", "LLM_JUDGE", "CODE"] },
      source_id: stringSchema("Identity of the expectation source."),
      metadata: stringMapSchema("Optional string metadata."),
      span_id: stringSchema("Optional span to associate with this expectation."),
    },
    required: ["trace_id", "name", "value"],
    handler: async (client, args) => {
      const traceId = requiredString(args, "trace_id");
      const spanId = optionalString(args, "span_id");
      const sourceId = optionalString(args, "source_id");
      const metadata = optionalStringMap(args, "metadata");
      return client.createAssessment({
        trace_id: traceId,
        ...(spanId === undefined ? {} : { span_id: spanId }),
        assessment_name: requiredString(args, "name"),
        source: {
          source_type: assessmentSourceType(args, "source_type", "HUMAN"),
          source_id: sourceId ?? "mlflow-mcp",
        },
        expectation: { value: assessmentValue(args.value, "value") },
        ...(metadata === undefined ? {} : { metadata }),
      });
    },
  },
  {
    name: "get_trace_assessment",
    description: "Retrieve one trace assessment by ID.",
    category: "traces",
    readOnly: true,
    properties: { trace_id: stringSchema(), assessment_id: stringSchema() },
    required: ["trace_id", "assessment_id"],
    handler: async (client, args) => client.getAssessment(requiredString(args, "trace_id"), requiredString(args, "assessment_id")),
  },
  {
    name: "update_trace_assessment",
    description: "Update an assessment value, rationale, or metadata while keeping its identity intact.",
    category: "traces",
    properties: {
      trace_id: stringSchema(),
      assessment_id: stringSchema(),
      value: { description: "Replacement JSON feedback or expectation value." },
      rationale: stringSchema(),
      metadata: stringMapSchema("Replacement string metadata."),
    },
    required: ["trace_id", "assessment_id"],
    handler: async (client, args) => {
      const traceId = requiredString(args, "trace_id");
      const assessmentId = requiredString(args, "assessment_id");
      const existing = await client.getAssessment(traceId, assessmentId);
      const updates: Partial<TraceAssessment> = {};
      const updateMask: Array<keyof TraceAssessment> = [];
      if (Object.hasOwn(args, "value")) {
        if (existing.feedback !== undefined) updates.feedback = { ...existing.feedback, value: assessmentValue(args.value, "value") };
        else if (existing.expectation !== undefined) updates.expectation = { ...existing.expectation, value: assessmentValue(args.value, "value") };
        else throw new TypeError("This assessment does not contain a feedback or expectation value.");
        updateMask.push(existing.feedback !== undefined ? "feedback" : "expectation");
      }
      if (Object.hasOwn(args, "rationale")) {
        updates.rationale = requiredString(args, "rationale");
        updateMask.push("rationale");
      }
      if (Object.hasOwn(args, "metadata")) {
        updates.metadata = requiredStringMap(args, "metadata");
        updateMask.push("metadata");
      }
      if (updateMask.length === 0) throw new TypeError("Provide at least one of value, rationale, or metadata.");
      return client.updateAssessment(traceId, assessmentId, updates, updateMask);
    },
  },
  {
    name: "delete_trace_assessment",
    description: "Delete an assessment from an MLflow trace.",
    category: "traces",
    destructive: true,
    properties: { trace_id: stringSchema(), assessment_id: stringSchema() },
    required: ["trace_id", "assessment_id"],
    handler: async (client, args) => {
      const traceId = requiredString(args, "trace_id");
      const assessmentId = requiredString(args, "assessment_id");
      await client.deleteAssessment(traceId, assessmentId);
      return { trace_id: traceId, assessment_id: assessmentId, deleted: true };
    },
  },
  {
    name: "list_scorers",
    description: "List registered scorers for an experiment.",
    category: "scorers",
    readOnly: true,
    properties: { experiment_id: stringSchema("Defaults to MLFLOW_EXPERIMENT_ID when set.") },
    handler: async (client, args) => {
      const experimentId = experimentIdFrom(args);
      return { scorers: await client.listScorers({ experimentId }) };
    },
  },
  {
    name: "register_scorer",
    description: "Register a versioned scorer definition in an experiment.",
    category: "scorers",
    properties: {
      experiment_id: stringSchema("Defaults to MLFLOW_EXPERIMENT_ID when set."),
      name: stringSchema("Scorer name."),
      serialized_scorer: stringSchema("Scorer definition serialized as JSON."),
    },
    required: ["name", "serialized_scorer"],
    handler: async (client, args) => client.registerScorer(
      experimentIdFrom(args),
      requiredString(args, "name"),
      requiredString(args, "serialized_scorer"),
    ),
  },
  {
    name: "get_scorer",
    description: "Retrieve a registered scorer version.",
    category: "scorers",
    readOnly: true,
    properties: {
      experiment_id: stringSchema("Defaults to MLFLOW_EXPERIMENT_ID when set."),
      name: stringSchema(),
      version: integerSchema("Omit to retrieve the latest version."),
    },
    required: ["name"],
    handler: async (client, args) => client.getScorer(
      experimentIdFrom(args),
      requiredString(args, "name"),
      optionalInteger(args, "version"),
    ),
  },
  {
    name: "list_scorer_versions",
    description: "List all registered versions of a scorer.",
    category: "scorers",
    readOnly: true,
    properties: {
      experiment_id: stringSchema("Defaults to MLFLOW_EXPERIMENT_ID when set."),
      name: stringSchema(),
    },
    required: ["name"],
    handler: async (client, args) => ({
      scorers: await client.listScorerVersions(experimentIdFrom(args), requiredString(args, "name")),
    }),
  },
  {
    name: "delete_scorer",
    description: "Delete a registered scorer version.",
    category: "scorers",
    destructive: true,
    properties: {
      experiment_id: stringSchema("Defaults to MLFLOW_EXPERIMENT_ID when set."),
      name: stringSchema(),
      version: integerSchema("Omit to delete the latest version."),
    },
    required: ["name"],
    handler: async (client, args) => {
      const experimentId = experimentIdFrom(args);
      const name = requiredString(args, "name");
      await client.deleteScorer(experimentId, name, optionalInteger(args, "version"));
      return { experiment_id: experimentId, name, deleted: true };
    },
  },
  {
    name: "create_experiment",
    description: "Create an MLflow experiment.",
    category: "experiments",
    properties: {
      experiment_name: stringSchema("Unique experiment name."),
      artifact_location: stringSchema("Optional artifact root for runs in this experiment."),
      tags: stringMapSchema("Optional experiment tags."),
    },
    required: ["experiment_name"],
    handler: async (client, args) => {
      const experimentName = requiredString(args, "experiment_name");
      const tags = optionalStringMap(args, "tags");
      const artifactLocation = optionalString(args, "artifact_location");
      const experimentId = await client.createExperiment(experimentName, {
        ...(artifactLocation === undefined ? {} : { artifactLocation }),
        ...(tags === undefined ? {} : { tags: tagsToEntries(tags) }),
      });
      return { experiment_id: experimentId, name: experimentName };
    },
  },
  {
    name: "search_experiments",
    description: "Search MLflow experiments with filters, ordering, and paging.",
    category: "experiments",
    readOnly: true,
    properties: {
      filter: stringSchema("MLflow experiment filter expression."),
      view_type: { type: "string", enum: ["ACTIVE_ONLY", "DELETED_ONLY", "ALL"] },
      max_results: integerSchema(),
      order_by: stringSchema("Experiment ordering expression."),
      page_token: stringSchema(),
    },
    handler: async (client, args) => {
      const filter = optionalString(args, "filter");
      const viewType = optionalViewType(args, "view_type");
      const maxResults = optionalInteger(args, "max_results");
      const orderBy = optionalString(args, "order_by");
      const pageToken = optionalString(args, "page_token");
      const page = await client.searchExperiments({
        ...(filter === undefined ? {} : { filter }),
        ...(viewType === undefined ? {} : { viewType }),
        ...(maxResults === undefined ? {} : { maxResults }),
        ...(orderBy === undefined ? {} : { orderBy: [orderBy] }),
        ...(pageToken === undefined ? {} : { pageToken }),
      });
      return { experiments: page.items, next_page_token: page.nextPageToken ?? null };
    },
  },
  {
    name: "get_experiment",
    description: "Get an MLflow experiment by ID or name.",
    category: "experiments",
    readOnly: true,
    properties: { experiment_id: stringSchema(), experiment_name: stringSchema() },
    handler: async (client, args) => {
      const id = optionalString(args, "experiment_id");
      const name = optionalString(args, "experiment_name");
      if ((id === undefined) === (name === undefined)) throw new TypeError("Provide exactly one of experiment_id or experiment_name.");
      return id === undefined ? client.getExperimentByName(name!) : client.getExperiment(id);
    },
  },
  {
    name: "update_experiment",
    description: "Update an experiment name or trace archival retention setting.",
    category: "experiments",
    properties: {
      experiment_id: stringSchema(),
      new_name: stringSchema(),
      trace_archival_retention: stringSchema("Retention duration such as 30d or 12h."),
    },
    required: ["experiment_id"],
    handler: async (client, args) => {
      const experimentId = requiredString(args, "experiment_id");
      const newName = optionalString(args, "new_name");
      const retention = optionalString(args, "trace_archival_retention");
      if (newName === undefined && retention === undefined) throw new TypeError("Provide new_name or trace_archival_retention.");
      if (newName !== undefined) await client.updateExperiment(experimentId, newName);
      if (retention !== undefined) await client.setTraceArchivalRetention(experimentId, retention);
      return client.getExperiment(experimentId);
    },
  },
  {
    name: "delete_experiment",
    description: "Mark an experiment for deletion.",
    category: "experiments",
    destructive: true,
    properties: { experiment_id: stringSchema() },
    required: ["experiment_id"],
    handler: async (client, args) => {
      const experimentId = requiredString(args, "experiment_id");
      await client.deleteExperiment(experimentId);
      return { experiment_id: experimentId, deleted: true };
    },
  },
  {
    name: "restore_experiment",
    description: "Restore a soft-deleted experiment.",
    category: "experiments",
    properties: { experiment_id: stringSchema() },
    required: ["experiment_id"],
    handler: async (client, args) => {
      const experimentId = requiredString(args, "experiment_id");
      await client.restoreExperiment(experimentId);
      return { experiment_id: experimentId, restored: true };
    },
  },
  {
    name: "set_experiment_tag",
    description: "Set or replace an experiment tag.",
    category: "experiments",
    properties: { experiment_id: stringSchema(), key: stringSchema(), value: stringSchema() },
    required: ["experiment_id", "key", "value"],
    handler: async (client, args) => {
      const experimentId = requiredString(args, "experiment_id");
      const key = requiredString(args, "key");
      await client.setExperimentTag(experimentId, key, requiredString(args, "value"));
      return { experiment_id: experimentId, key, updated: true };
    },
  },
  {
    name: "delete_experiment_tag",
    description: "Delete an experiment tag.",
    category: "experiments",
    properties: { experiment_id: stringSchema(), key: stringSchema() },
    required: ["experiment_id", "key"],
    handler: async (client, args) => {
      const experimentId = requiredString(args, "experiment_id");
      const key = requiredString(args, "key");
      await client.deleteExperimentTag(experimentId, key);
      return { experiment_id: experimentId, key, deleted: true };
    },
  },
  {
    name: "search_runs",
    description: "Search MLflow runs across one or more experiments with filters and paging.",
    category: "runs",
    readOnly: true,
    properties: {
      experiment_ids: stringArraySchema("Experiment IDs to search."),
      filter: stringSchema("MLflow run filter expression."),
      view_type: { type: "string", enum: ["ACTIVE_ONLY", "DELETED_ONLY", "ALL"] },
      max_results: integerSchema(),
      order_by: stringSchema("Run ordering expression."),
      page_token: stringSchema(),
    },
    required: ["experiment_ids"],
    handler: async (client, args) => {
      const filter = optionalString(args, "filter");
      const viewType = optionalViewType(args, "view_type");
      const maxResults = optionalInteger(args, "max_results");
      const orderBy = optionalString(args, "order_by");
      const pageToken = optionalString(args, "page_token");
      const page = await client.searchRuns({
        experimentIds: requiredStringArray(args, "experiment_ids"),
        ...(filter === undefined ? {} : { filter }),
        ...(viewType === undefined ? {} : { viewType }),
        ...(maxResults === undefined ? {} : { maxResults }),
        ...(orderBy === undefined ? {} : { orderBy: [orderBy] }),
        ...(pageToken === undefined ? {} : { pageToken }),
      });
      return { runs: page.items, next_page_token: page.nextPageToken ?? null };
    },
  },
  {
    name: "get_run",
    description: "Retrieve complete metadata for one MLflow run.",
    category: "runs",
    readOnly: true,
    properties: { run_id: stringSchema() },
    required: ["run_id"],
    handler: async (client, args) => client.getRun(requiredString(args, "run_id")),
  },
  {
    name: "create_run",
    description: "Create a running MLflow run in an experiment.",
    category: "runs",
    properties: {
      experiment_id: stringSchema("Defaults to MLFLOW_EXPERIMENT_ID when set."),
      run_name: stringSchema(),
      tags: stringMapSchema("Optional run tags."),
    },
    handler: async (client, args) => {
      const tags = optionalStringMap(args, "tags");
      const runName = optionalString(args, "run_name");
      return client.createRun(experimentIdFrom(args), {
        ...(runName === undefined ? {} : { runName }),
        ...(tags === undefined ? {} : { tags: tagsToEntries(tags) }),
      });
    },
  },
  {
    name: "update_run",
    description: "Update a run name, final status, or end timestamp.",
    category: "runs",
    properties: {
      run_id: stringSchema(),
      run_name: stringSchema(),
      status: { type: "string", enum: ["RUNNING", "SCHEDULED", "FINISHED", "FAILED", "KILLED"] },
      end_time: integerSchema("End timestamp in milliseconds."),
    },
    required: ["run_id"],
    handler: async (client, args) => {
      const runId = requiredString(args, "run_id");
      const status = optionalString(args, "status");
      if (status !== undefined && !["RUNNING", "SCHEDULED", "FINISHED", "FAILED", "KILLED"].includes(status)) {
        throw new TypeError("status must be RUNNING, SCHEDULED, FINISHED, FAILED, or KILLED.");
      }
      const endTime = optionalInteger(args, "end_time");
      const runName = optionalString(args, "run_name");
      return client.updateRun(runId, {
        ...(status === undefined ? {} : { status: status as "RUNNING" | "SCHEDULED" | "FINISHED" | "FAILED" | "KILLED" }),
        ...(endTime === undefined ? {} : { endTime }),
        ...(runName === undefined ? {} : { runName }),
      });
    },
  },
  {
    name: "delete_run",
    description: "Mark an MLflow run for deletion.",
    category: "runs",
    destructive: true,
    properties: { run_id: stringSchema() },
    required: ["run_id"],
    handler: async (client, args) => {
      const runId = requiredString(args, "run_id");
      await client.deleteRun(runId);
      return { run_id: runId, deleted: true };
    },
  },
  {
    name: "restore_run",
    description: "Restore a soft-deleted MLflow run.",
    category: "runs",
    properties: { run_id: stringSchema() },
    required: ["run_id"],
    handler: async (client, args) => {
      const runId = requiredString(args, "run_id");
      await client.restoreRun(runId);
      return { run_id: runId, restored: true };
    },
  },
  {
    name: "set_run_tag",
    description: "Set or replace a run tag.",
    category: "runs",
    properties: { run_id: stringSchema(), key: stringSchema(), value: stringSchema() },
    required: ["run_id", "key", "value"],
    handler: async (client, args) => {
      const runId = requiredString(args, "run_id");
      const key = requiredString(args, "key");
      await client.setTag(runId, key, requiredString(args, "value"));
      return { run_id: runId, key, updated: true };
    },
  },
  {
    name: "delete_run_tag",
    description: "Delete a run tag.",
    category: "runs",
    properties: { run_id: stringSchema(), key: stringSchema() },
    required: ["run_id", "key"],
    handler: async (client, args) => {
      const runId = requiredString(args, "run_id");
      const key = requiredString(args, "key");
      await client.deleteTag(runId, key);
      return { run_id: runId, key, deleted: true };
    },
  },
  {
    name: "log_metric",
    description: "Append a metric value to an MLflow run.",
    category: "runs",
    properties: { run_id: stringSchema(), key: stringSchema(), value: numberSchema(), timestamp: integerSchema(), step: integerSchema() },
    required: ["run_id", "key", "value"],
    handler: async (client, args) => {
      const runId = requiredString(args, "run_id");
      const key = requiredString(args, "key");
      const value = requiredNumber(args, "value");
      const timestamp = optionalInteger(args, "timestamp");
      const step = optionalInteger(args, "step");
      await client.logMetric(runId, key, value, {
        ...(timestamp === undefined ? {} : { timestamp }),
        ...(step === undefined ? {} : { step }),
      });
      return { run_id: runId, key, logged: true };
    },
  },
  {
    name: "log_param",
    description: "Log a parameter on an MLflow run.",
    category: "runs",
    properties: { run_id: stringSchema(), key: stringSchema(), value: { type: ["string", "number", "boolean"] } },
    required: ["run_id", "key", "value"],
    handler: async (client, args) => {
      const runId = requiredString(args, "run_id");
      const key = requiredString(args, "key");
      const value = args.value;
      if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
        throw new TypeError("value must be a string, number, or boolean.");
      }
      await client.logParam(runId, key, value);
      return { run_id: runId, key, logged: true };
    },
  },
];

export async function runMlflowMcpServer(options: RunMlflowMcpServerOptions): Promise<void> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const enabledCategories = new Set(options.categories ?? categoriesFromEnvironment());
  const availableTools = tools.filter((tool) => enabledCategories.has(tool.category));
  const toolByName = new Map(availableTools.map((tool) => [tool.name, tool]));
  const serverVersion = packageVersion();
  const lines = createInterface({ input, crlfDelay: Infinity });

  for await (const line of lines) {
    if (line.trim().length === 0) continue;
    let request: unknown;
    try {
      request = JSON.parse(line);
    } catch {
      writeRpcMessage(output, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      continue;
    }
    if (!isJsonRpcRequest(request)) {
      writeRpcMessage(output, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } });
      continue;
    }
    if (request.id === undefined) continue;

    let response: JsonRpcResponse;
    try {
      switch (request.method) {
        case "initialize": {
          response = {
            jsonrpc: "2.0",
            id: request.id,
            result: {
              protocolVersion,
              capabilities: { tools: { listChanged: false } },
              serverInfo: { name: "mlflow-typescript", version: serverVersion },
              instructions: "Use the available tools to search and manage data in the configured MLflow tracking server.",
            },
          };
          break;
        }
        case "ping":
          response = { jsonrpc: "2.0", id: request.id, result: {} };
          break;
        case "tools/list":
          response = {
            jsonrpc: "2.0",
            id: request.id,
            result: {
              tools: availableTools.map((tool) => ({
                name: tool.name,
                description: tool.description,
                inputSchema: {
                  type: "object",
                  properties: tool.properties,
                  ...(tool.required === undefined ? {} : { required: tool.required }),
                  additionalProperties: false,
                },
                annotations: {
                  readOnlyHint: tool.readOnly ?? false,
                  destructiveHint: tool.destructive ?? false,
                  ...(tool.name.startsWith("set_") ? { idempotentHint: true } : {}),
                  openWorldHint: false,
                },
              })),
            },
          };
          break;
        case "tools/call": {
          const params = asRecord(request.params);
          const name = requiredString(params, "name");
          const tool = toolByName.get(name);
          if (tool === undefined) {
            response = { jsonrpc: "2.0", id: request.id, error: { code: -32602, message: `Unknown tool '${name}'.` } };
            break;
          }
          try {
            const args = asRecord(params.arguments);
            validateToolArguments(tool, args);
            const result = await tool.handler(options.client, args);
            response = {
              jsonrpc: "2.0",
              id: request.id,
              result: {
                content: [{ type: "text", text: formatToolResult(result) }],
                ...(isRecord(result) ? { structuredContent: result } : {}),
                isError: false,
              },
            };
          } catch (error) {
            response = {
              jsonrpc: "2.0",
              id: request.id,
              result: { content: [{ type: "text", text: errorMessage(error) }], isError: true },
            };
          }
          break;
        }
        default:
          response = { jsonrpc: "2.0", id: request.id, error: { code: -32601, message: `Method '${request.method}' is not supported.` } };
      }
    } catch (error) {
      response = { jsonrpc: "2.0", id: request.id, error: { code: -32602, message: errorMessage(error) } };
    }
    writeRpcMessage(output, response);
  }
}

export function mlflowMcpCategoriesFromEnvironment(value = process.env.MLFLOW_MCP_TOOLS): MlflowMcpToolCategory[] {
  if (value === undefined || value.trim() === "" || value.trim().toLowerCase() === "genai" || value.trim().toLowerCase() === "all") {
    return ["traces", "scorers", "experiments", "runs"];
  }
  const categories = value.split(",").map((part) => part.trim().toLowerCase()).filter((part) => part.length > 0);
  const accepted = new Set<MlflowMcpToolCategory>(["traces", "scorers", "experiments", "runs"]);
  const unsupported = categories.filter((category) => !accepted.has(category as MlflowMcpToolCategory));
  if (unsupported.length > 0) {
    throw new Error(`Unsupported MLFLOW_MCP_TOOLS category '${unsupported[0]}'. Choose traces, scorers, experiments, runs, genai, or all.`);
  }
  return [...new Set(categories as MlflowMcpToolCategory[])];
}

function categoriesFromEnvironment(): MlflowMcpToolCategory[] {
  return mlflowMcpCategoriesFromEnvironment();
}

function traceJson(trace: MlflowTrace): Record<string, unknown> {
  return { info: trace.trace_info, data: { spans: trace.spans } };
}

const missing = Symbol("missing");

function selectTraceFields(trace: Record<string, unknown>, fieldList?: string): Record<string, unknown> {
  if (fieldList === undefined) return trace;
  const selectors = parseFieldSelectors(fieldList);
  let result: unknown = Object.create(null) as Record<string, unknown>;
  for (const selector of selectors) {
    const projected = projectField(trace, selector, 0);
    if (projected !== missing) result = mergeProjection(result, projected);
  }
  return result as Record<string, unknown>;
}

function parseFieldSelectors(value: string): string[][] {
  const selectors: string[][] = [];
  let selector: string[] = [];
  let segment = "";
  let quoted = false;
  let quotedSegment = false;
  let closedQuotedSegment = false;
  const pushSegment = (): void => {
    const field = quotedSegment ? segment : segment.trim();
    if (field.length === 0) throw new TypeError("extract_fields must contain non-empty comma-separated field paths.");
    selector.push(field);
    segment = "";
    quotedSegment = false;
    closedQuotedSegment = false;
  };
  const pushSelector = (): void => {
    pushSegment();
    selectors.push(selector);
    selector = [];
  };
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index]!;
    if (character === "`") {
      if (quoted && value[index + 1] === "`") {
        segment += "`";
        index += 1;
      } else if (quoted) {
        quoted = false;
        closedQuotedSegment = true;
      } else {
        if (segment.trim().length > 0 || quotedSegment) throw new TypeError("Backticks must quote a complete field name.");
        quoted = true;
        quotedSegment = true;
      }
    } else if (!quoted && (character === "." || character === ",")) {
      pushSegment();
      if (character === ",") {
        selectors.push(selector);
        selector = [];
      }
    } else if (closedQuotedSegment && /\s/.test(character)) {
      continue;
    } else if (closedQuotedSegment) {
      throw new TypeError("Backticks must quote a complete field name.");
    } else {
      segment += character;
    }
  }
  if (quoted) throw new TypeError("extract_fields contains an unclosed backtick-quoted field name.");
  pushSelector();
  return selectors;
}

function projectField(value: unknown, path: string[], index: number): unknown | typeof missing {
  if (index === path.length) return value;
  const segment = path[index]!;
  if (segment === "*") {
    if (Array.isArray(value)) {
      return value.map((entry) => {
        const child = projectField(entry, path, index + 1);
        return child === missing ? Object.create(null) as Record<string, unknown> : child;
      });
    }
    if (typeof value === "object" && value !== null) {
      const projected: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      for (const [key, entry] of Object.entries(value)) {
        const child = projectField(entry, path, index + 1);
        projected[key] = child === missing ? Object.create(null) as Record<string, unknown> : child;
      }
      return projected;
    }
    return missing;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value) || !Object.hasOwn(value, segment)) return missing;
  const child = projectField((value as Record<string, unknown>)[segment], path, index + 1);
  if (child === missing) return missing;
  const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  result[segment] = child;
  return result;
}

function mergeProjection(target: unknown, source: unknown): unknown {
  if (Array.isArray(target) && Array.isArray(source)) {
    return source.map((entry, index) => index < target.length ? mergeProjection(target[index], entry) : entry);
  }
  if (isRecord(target) && isRecord(source)) {
    const result: Record<string, unknown> = Object.assign(Object.create(null) as Record<string, unknown>, target);
    for (const [key, value] of Object.entries(source)) {
      result[key] = Object.hasOwn(result, key) ? mergeProjection(result[key], value) : value;
    }
    return result;
  }
  return source;
}

function experimentIdFrom(args: Record<string, unknown>): string {
  return optionalString(args, "experiment_id") ?? process.env.MLFLOW_EXPERIMENT_ID ?? requiredString(args, "experiment_id");
}

function requiredString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value.length === 0) throw new TypeError(`${key} must be a non-empty string.`);
  return value;
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new TypeError(`${key} must be a string.`);
  return value;
}

function requiredNumber(args: Record<string, unknown>, key: string): number {
  const value = args[key];
  if (typeof value !== "number" || !Number.isFinite(value)) throw new TypeError(`${key} must be a finite number.`);
  return value;
}

function optionalInteger(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new TypeError(`${key} must be a safe integer.`);
  return value;
}

function optionalBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw new TypeError(`${key} must be a boolean.`);
  return value;
}

function requiredStringArray(args: Record<string, unknown>, key: string): string[] {
  const value = args[key];
  if (!Array.isArray(value) || value.length === 0 || value.some((item) => typeof item !== "string" || item.length === 0)) {
    throw new TypeError(`${key} must be a non-empty array of strings.`);
  }
  return value as string[];
}

function optionalStringArray(args: Record<string, unknown>, key: string): string[] | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item.length === 0)) {
    throw new TypeError(`${key} must be an array of non-empty strings.`);
  }
  return value as string[];
}

function optionalStringMap(args: Record<string, unknown>, key: string): Record<string, string> | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value) || Object.values(value).some((item) => typeof item !== "string")) {
    throw new TypeError(`${key} must be an object with string values.`);
  }
  return value as Record<string, string>;
}

function requiredStringMap(args: Record<string, unknown>, key: string): Record<string, string> {
  const value = optionalStringMap(args, key);
  if (value === undefined) throw new TypeError(`${key} must be an object with string values.`);
  return value;
}

function tagsToEntries(tags: Record<string, string>): Array<ExperimentTag | RunTag> {
  return Object.entries(tags).map(([key, value]) => ({ key, value }));
}

function optionalViewType(args: Record<string, unknown>, key: string): ViewType | undefined {
  const value = optionalString(args, key);
  if (value === undefined) return undefined;
  const normalized = value.toUpperCase();
  if (normalized !== "ACTIVE_ONLY" && normalized !== "DELETED_ONLY" && normalized !== "ALL") {
    throw new TypeError(`${key} must be ACTIVE_ONLY, DELETED_ONLY, or ALL.`);
  }
  return normalized as ViewType;
}

function assessmentSourceType(args: Record<string, unknown>, key: string, fallback: TraceAssessmentSourceType): TraceAssessmentSourceType {
  const value = optionalString(args, key);
  if (value === undefined) return fallback;
  if (value !== "HUMAN" && value !== "LLM_JUDGE" && value !== "CODE") {
    throw new TypeError(`${key} must be HUMAN, LLM_JUDGE, or CODE.`);
  }
  return value;
}

function assessmentValue(value: unknown, key: string): TraceAssessmentValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map((item) => assessmentValue(item, key));
  if (isRecord(value)) {
    const output: Record<string, TraceAssessmentValue> = Object.create(null) as Record<string, TraceAssessmentValue>;
    for (const [name, item] of Object.entries(value)) output[name] = assessmentValue(item, key);
    return output;
  }
  throw new TypeError(`${key} must be a JSON value.`);
}

function validateToolArguments(tool: McpToolDefinition, args: Record<string, unknown>): void {
  const properties = tool.properties;
  for (const required of tool.required ?? []) {
    if (!Object.hasOwn(args, required)) throw new TypeError(`Missing required argument '${required}'.`);
  }
  for (const [key, value] of Object.entries(args)) {
    const schema = properties[key];
    if (schema === undefined) throw new TypeError(`Unknown argument '${key}'.`);
    validateSchema(value, schema, key);
  }
}

function validateSchema(value: unknown, schema: JsonSchema, path: string): void {
  const types = schema.type === undefined ? undefined : Array.isArray(schema.type) ? schema.type : [schema.type];
  if (types !== undefined && !types.some((type) => matchesJsonType(value, type))) {
    throw new TypeError(`${path} must be ${types.join(" or ")}.`);
  }
  if (schema.enum !== undefined && !schema.enum.includes(value as string | number | boolean)) {
    throw new TypeError(`${path} must be one of ${schema.enum.join(", ")}.`);
  }
  if (Array.isArray(value) && schema.items !== undefined) {
    value.forEach((item, index) => validateSchema(item, schema.items!, `${path}[${index}]`));
  }
  if (isRecord(value) && schema.additionalProperties !== undefined) {
    if (schema.additionalProperties === false && Object.keys(value).length > 0) {
      throw new TypeError(`${path} does not accept additional properties.`);
    }
    if (typeof schema.additionalProperties === "object") {
      for (const [key, entry] of Object.entries(value)) {
        validateSchema(entry, schema.additionalProperties, `${path}.${key}`);
      }
    }
  }
}

function matchesJsonType(value: unknown, type: string): boolean {
  switch (type) {
    case "array": return Array.isArray(value);
    case "object": return isRecord(value);
    case "string": return typeof value === "string";
    case "boolean": return typeof value === "boolean";
    case "integer": return typeof value === "number" && Number.isSafeInteger(value);
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "null": return value === null;
    default: return false;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (!isRecord(value)) throw new TypeError("Expected an object of parameters.");
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJsonRpcRequest(value: unknown): value is JsonRpcRequest {
  if (!isRecord(value) || value.jsonrpc !== "2.0" || typeof value.method !== "string") return false;
  if (Object.hasOwn(value, "id") && value.id !== null && typeof value.id !== "string" && typeof value.id !== "number") return false;
  return true;
}

function formatToolResult(result: unknown): string {
  if (result === undefined) return "{}";
  if (typeof result === "string") return result;
  return JSON.stringify(result, null, 2);
}

function writeRpcMessage(output: NodeJS.WritableStream, message: JsonRpcResponse): void {
  output.write(JSON.stringify(message) + "\n");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
