import type { OtlpSpan, TraceMetricViewType, TraceState } from "../types.js";
import { otlpAttributeValue, type ParsedOtlpSpan } from "./otlp.js";
import { invalidParameter } from "./service-error.js";
import { TraceMetricAggregator, type NormalizedTraceMetricQuery } from "./trace-metrics.js";
import { aggregateTraceUsage, parseUsage, type TraceUsageSpan } from "./trace-usage.js";
import { telemetryString } from "./trace-telemetry.js";
import type { MlflowDatabase } from "./database.js";

export interface TraceRow {
  trace_id: string;
  experiment_id: number;
  run_id: string | null;
  client_request_id: string | null;
  name: string;
  timestamp_ms: number;
  execution_time_ms: number;
  status: TraceState;
  request_preview: string | null;
  response_preview: string | null;
}

export type TraceMetricRow = Pick<TraceRow, "trace_id" | "name" | "status" | "timestamp_ms" | "execution_time_ms">;

interface TraceMetricSpanRow {
  span_json?: string;
  trace_id: string;
  name: string;
  span_type: string | null;
  start_time_unix_nano: string;
  end_time_unix_nano: string;
  status_code: number | null;
}

interface TraceSummary {
  name: string;
  timestampMs: number;
  executionTimeMs: number;
  status: "OK" | "ERROR";
  metadata: Record<string, string>;
  tags: Record<string, string>;
  clientRequestId?: string;
  requestPreview?: string;
  responsePreview?: string;
  runId?: string;
}

export function summarizePersistedTrace(
  root: ParsedOtlpSpan,
  startNanos: string,
  endNanos: string,
  hasError: boolean,
  runId?: string,
): TraceSummary {
  const attributes = getSpanAttributeMap(root.span);
  const metadata: Record<string, string> = {};
  const tags: Record<string, string> = {};
  for (const entry of [...root.resourceAttributes, ...root.scope.attributes, ...root.span.attributes]) {
    const value = otlpAttributeValue(entry.value);
    if (value === undefined) continue;
    const stringValue = traceAttributeToString(value);
    if (entry.key.startsWith("mlflow.traceTag.")) {
      const key = entry.key.slice("mlflow.traceTag.".length);
      if (key.length > 0) tags[key] = stringValue;
    } else if (entry.key !== "mlflow.spanInputs" && entry.key !== "mlflow.spanOutputs") {
      metadata[entry.key] = stringValue;
    }
  }

  const start = BigInt(startNanos);
  const end = BigInt(endNanos);
  const summary: TraceSummary = {
    name: attributes.get("mlflow.traceTag.mlflow.traceName") ?? attributes.get("mlflow.traceName") ?? root.span.name,
    timestampMs: Number(start / 1_000_000n),
    executionTimeMs: Number((end > start ? end - start : 0n) / 1_000_000n),
    status: hasError ? "ERROR" : "OK",
    metadata,
    tags,
  };
  if (summary.name.length > 0) metadata["mlflow.traceName"] = summary.name;
  const clientRequestId = attributes.get("mlflow.traceRequestId");
  const requestPreview = attributes.get("mlflow.spanInputs");
  const responsePreview = attributes.get("mlflow.spanOutputs");
  if (clientRequestId !== undefined) summary.clientRequestId = clientRequestId;
  if (requestPreview !== undefined) summary.requestPreview = requestPreview;
  if (responsePreview !== undefined) summary.responsePreview = responsePreview;
  if (runId !== undefined) summary.runId = runId;
  return summary;
}

export function getSpanAttributeMap(span: OtlpSpan): Map<string, string> {
  const result = new Map<string, string>();
  for (const entry of span.attributes) {
    const value = otlpAttributeValue(entry.value);
    if (value !== undefined) result.set(entry.key, traceAttributeToString(value));
  }
  return result;
}

function traceAttributeToString(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export interface TraceMetricEntityFilter {
  scope: "span" | "assessment";
  key: string;
  value: string;
}

export function partitionTraceMetricFilters(
  filters: string[],
  viewType: TraceMetricViewType,
): { traceFilters: string[]; entityFilters: TraceMetricEntityFilter[] } {
  const traceFilters: string[] = [];
  const entityFilters: TraceMetricEntityFilter[] = [];
  for (const expression of filters) {
    const match = /^(trace|span|assessment)\.([a-z_]+)(?:\.([A-Za-z_][A-Za-z0-9_.-]*|`(?:[^`]|``)+`))?\s*=\s*(?:'((?:[^']|'')*)'|"((?:[^"]|"")*)")$/i.exec(expression.trim());
    if (match === null) throw invalidParameter(`Invalid trace metric filter '${expression}'.`);
    const scope = match[1]!.toLowerCase();
    const key = match[2]!.toLowerCase();
    const subkey = match[3];
    if (scope === "trace") {
      if ((key === "status" && subkey !== undefined) ||
        (!["tag", "metadata"].includes(key) && key !== "status") ||
        (["tag", "metadata"].includes(key) && subkey === undefined)) {
        throw invalidParameter(`Invalid trace metric filter field '${expression}'.`);
      }
      traceFilters.push(expression);
      continue;
    }
    if (scope === "span" && viewType !== "SPANS") {
      throw invalidParameter(`Filtering by span is supported only for the SPANS view, not ${viewType}.`);
    }
    if (scope === "assessment" && viewType !== "ASSESSMENTS") {
      throw invalidParameter(`Filtering by assessment is supported only for the ASSESSMENTS view, not ${viewType}.`);
    }
    const supportedKeys = scope === "span" ? ["name", "status", "type"] : ["name", "type"];
    if (!supportedKeys.includes(key) || subkey !== undefined) {
      throw invalidParameter(`Unknown ${scope} metric filter field '${key}'.`);
    }
    entityFilters.push({
      scope: scope as TraceMetricEntityFilter["scope"],
      key,
      value: (match[4] ?? match[5]!).replaceAll(match[4] === undefined ? '""' : "''", match[4] === undefined ? '"' : "'"),
    });
  }
  return { traceFilters, entityFilters };
}

export function matchesTraceMetricEntityFilter(
  filter: TraceMetricEntityFilter,
  entity: Record<string, string>,
): boolean {
  return entity[filter.key] === filter.value;
}

type TraceTokenUsage = NonNullable<ReturnType<typeof parseUsage>>;

export interface TraceMetricMetadata {
  caller?: string;
  sessionId?: string;
  usage?: TraceTokenUsage;
}

export async function addTraceMetrics(
  db: MlflowDatabase,
  rows: TraceMetricRow[],
  metadata: Map<string, TraceMetricMetadata>,
  query: NormalizedTraceMetricQuery,
  aggregator: TraceMetricAggregator,
): Promise<void> {
  const sessions = query.metricName === "session_count";
  if (sessions || isTokenTraceMetric(query.metricName)) {
    const field = sessions ? "sessionId" : "usage";
    const missing = rows.map((row) => row.trace_id).filter((id) => metadata.get(id)?.[field] === undefined);
    if (missing.length > 0) {
      await fillTraceMetricMetadata(db, missing, metadata, sessions);
    }
  }

  for (const row of rows) {
    const entry = metadata.get(row.trace_id);
    const dimensions = { trace_name: row.name, trace_status: row.status, gateway_caller: entry?.caller };
    if (sessions) {
      if (entry?.sessionId !== undefined) {
        aggregator.add({ sessionId: entry.sessionId, timestampMs: row.timestamp_ms, dimensions });
      }
      continue;
    }
    let value: number | undefined;
    if (query.metricName === "trace_count") {
      value = 1;
    } else if (query.metricName === "latency") {
      value = row.execution_time_ms;
    } else {
      value = entry?.usage?.[query.metricName as keyof TraceTokenUsage];
    }
    if (value !== undefined) {
      aggregator.add({ value, timestampMs: row.timestamp_ms, dimensions });
    }
  }
}

async function fillTraceMetricMetadata(
  db: MlflowDatabase,
  ids: string[],
  metadata: Map<string, TraceMetricMetadata>,
  sessions: boolean,
): Promise<void> {
  const spans = await db.prepare(`
    SELECT trace_id, span_json FROM trace_spans WHERE trace_id IN (${ids.map(() => "?").join(", ")})
    ORDER BY trace_id, start_time_unix_nano, span_id
  `).all<{ trace_id: string; span_json: string }>(...ids);
  const usageSpans = new Map<string, TraceUsageSpan[]>();
  for (const row of spans) {
    if (sessions && metadata.get(row.trace_id)?.sessionId !== undefined) { continue; }
    const span = JSON.parse(row.span_json) as OtlpSpan;
    if (sessions) {
      const attributes = getSpanAttributeMap(span);
      const sessionId = attributes.get("session.id") ?? attributes.get("gen_ai.conversation.id");
      if (sessionId !== undefined && sessionId.length > 0) {
        metadata.set(row.trace_id, { ...metadata.get(row.trace_id), sessionId });
      }
    } else {
      const values = usageSpans.get(row.trace_id) ?? [];
      values.push(traceUsageSpan(span));
      usageSpans.set(row.trace_id, values);
    }
  }
  for (const [id, values] of usageSpans) {
    const usage = aggregateTraceUsage(values);
    if (usage !== undefined) { metadata.set(id, { ...metadata.get(id), usage }); }
  }
}

export async function addSpanMetrics(
  db: MlflowDatabase,
  ids: string[],
  metadata: Map<string, TraceMetricMetadata>,
  query: NormalizedTraceMetricQuery,
  aggregator: TraceMetricAggregator,
  filters: TraceMetricEntityFilter[],
  spanCostMetric: boolean,
): Promise<void> {
  const needsModel = query.dimensions.includes("span_model_name");
  const needsProvider = query.dimensions.includes("span_model_provider");
  const needsJson = spanCostMetric || needsModel || needsProvider;
  const spans = await db.prepare(`
    SELECT trace_id, name, span_type, start_time_unix_nano, end_time_unix_nano, status_code${needsJson ? ", span_json" : ""}
    FROM trace_spans WHERE trace_id IN (${ids.map(() => "?").join(", ")})
    ORDER BY trace_id, start_time_unix_nano, span_id
  `).all<TraceMetricSpanRow>(...ids);
  const emptyAttributes = new Map<string, string>();
  for (const span of spans) {
    let status = "UNSET";
    if (span.status_code === 2) { status = "ERROR"; }
    if (span.status_code === 1) { status = "OK"; }
    const entity: Record<string, string> = { name: span.name, status };
    if (span.span_type !== null) { entity.type = span.span_type; }
    if (!filters.every((filter) => matchesTraceMetricEntityFilter(filter, entity))) { continue; }
    const startTimeMs = Number(BigInt(span.start_time_unix_nano) / 1_000_000n);
    if (spanCostMetric && query.startTimeMs !== undefined && startTimeMs < query.startTimeMs) { continue; }
    if (spanCostMetric && query.endTimeMs !== undefined && startTimeMs > query.endTimeMs) { continue; }
    const attributes = span.span_json === undefined ? emptyAttributes : getSpanAttributeMap(JSON.parse(span.span_json) as OtlpSpan);
    const value = spanMetricValue(query.metricName, span, attributes);
    if (value === undefined) { continue; }
    aggregator.add({
      value,
      timestampMs: startTimeMs,
      dimensions: {
        span_name: span.name,
        span_type: span.span_type ?? undefined,
        span_status: status,
        span_model_name: needsModel ? traceModelName(attributes)?.slice(0, 500) : undefined,
        span_model_provider: needsProvider ? traceModelProvider(attributes)?.slice(0, 500) : undefined,
        gateway_caller: metadata.get(span.trace_id)?.caller,
      },
    });
  }
}

export function isTokenTraceMetric(metricName: string): boolean {
  return ["input_tokens", "output_tokens", "total_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"].includes(metricName);
}

function traceUsageSpan(span: OtlpSpan): TraceUsageSpan {
  return {
    id: span.spanId,
    ...(span.parentSpanId === undefined ? {} : { parentId: span.parentSpanId }),
    attributes: getSpanAttributeMap(span),
  };
}

function spanMetricValue(
  metricName: string,
  span: TraceMetricSpanRow,
  attributes: Map<string, string>,
): number | undefined {
  if (metricName === "span_count") return 1;
  if (metricName === "latency") {
    const duration = BigInt(span.end_time_unix_nano) - BigInt(span.start_time_unix_nano);
    return Number(duration / 1_000_000n);
  }
  const costs = parseJsonRecord(attributes.get("mlflow.llm.cost"));
  const property = ({ input_cost: "input_cost", output_cost: "output_cost", total_cost: "total_cost" } as Record<string, string>)[metricName];
  return property === undefined ? undefined : firstNumber(costs, [property]);
}

export function firstAttribute(attributes: Map<string, string>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = telemetryString(attributes.get(key));
    if (value !== undefined && value.length > 0) return value;
  }
  return undefined;
}

export function traceModelName(attributes: Map<string, string>): string | undefined {
  const named = firstAttribute(attributes, ["mlflow.llm.model", "llm.response.model_name", "llm.model_name", "llm.request.model_name", "gen_ai.response.model", "gen_ai.request.model"]);
  if (named !== undefined) return named;
  for (const key of ["mlflow.spanInputs", "mlflow.spanOutputs"]) {
    const model = parseJsonRecord(attributes.get(key)).model;
    if (typeof model === "string" && model.length > 0) return model;
  }
  return undefined;
}

export function traceModelProvider(attributes: Map<string, string>): string | undefined {
  return firstAttribute(attributes, ["mlflow.llm.provider", "llm.provider", "gen_ai.provider.name", "gen_ai.system"]);
}

function firstNumber(record: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim().length > 0 && Number.isFinite(Number(value))) return Number(value);
  }
  return undefined;
}

function parseJsonRecord(value: string | undefined): Record<string, unknown> {
  if (value === undefined) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}
