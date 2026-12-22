import type {
  QueryTraceMetricsOptions,
  TraceMetricAggregation,
  TraceMetricDataPoint,
  TraceMetricViewType,
} from "../types.js";
import { invalidParameter } from "./service-error.js";

interface MetricConfig {
  aggregations: ReadonlySet<TraceMetricAggregation["aggregation_type"]>;
  dimensions: ReadonlySet<string>;
}

export interface NormalizedTraceMetricQuery extends Omit<QueryTraceMetricsOptions, "dimensions" | "filters" | "aggregations" | "maxResults"> {
  dimensions: string[];
  filters: string[];
  aggregations: TraceMetricAggregation[];
  maxResults: number;
}

export interface TraceMetricSample {
  value?: number;
  sessionId?: string;
  timestampMs: number;
  dimensions: Record<string, string | undefined>;
}

const numericAggregations = new Set<TraceMetricAggregation["aggregation_type"]>([
  "SUM", "AVG", "MIN", "MAX", "PERCENTILE",
]);

const metricConfigs: Record<TraceMetricViewType, Record<string, MetricConfig>> = {
  TRACES: {
    trace_count: { aggregations: new Set(["COUNT"]), dimensions: new Set(["trace_name", "trace_status", "gateway_caller"]) },
    session_count: { aggregations: new Set(["COUNT"]), dimensions: new Set() },
    latency: { aggregations: new Set(["AVG", "MIN", "MAX", "PERCENTILE"]), dimensions: new Set(["trace_name"]) },
    input_tokens: { aggregations: numericAggregations, dimensions: new Set(["trace_name", "gateway_caller"]) },
    output_tokens: { aggregations: numericAggregations, dimensions: new Set(["trace_name", "gateway_caller"]) },
    total_tokens: { aggregations: numericAggregations, dimensions: new Set(["trace_name", "gateway_caller"]) },
    cache_read_input_tokens: { aggregations: numericAggregations, dimensions: new Set(["trace_name", "gateway_caller"]) },
    cache_creation_input_tokens: { aggregations: numericAggregations, dimensions: new Set(["trace_name", "gateway_caller"]) },
  },
  SPANS: {
    span_count: {
      aggregations: new Set(["COUNT"]),
      dimensions: new Set(["span_name", "span_type", "span_status", "span_model_name", "span_model_provider"]),
    },
    latency: { aggregations: new Set(["AVG", "MIN", "MAX", "PERCENTILE"]), dimensions: new Set(["span_name", "span_status"]) },
    input_cost: { aggregations: numericAggregations, dimensions: new Set(["span_model_name", "span_model_provider", "gateway_caller"]) },
    output_cost: { aggregations: numericAggregations, dimensions: new Set(["span_model_name", "span_model_provider", "gateway_caller"]) },
    total_cost: { aggregations: numericAggregations, dimensions: new Set(["span_model_name", "span_model_provider", "gateway_caller"]) },
  },
  ASSESSMENTS: {
    assessment_count: { aggregations: new Set(["COUNT"]), dimensions: new Set(["assessment_name", "assessment_value"]) },
    assessment_value: { aggregations: new Set(["AVG", "MIN", "MAX", "PERCENTILE"]), dimensions: new Set(["assessment_name"]) },
  },
};

export function normalizeTraceMetricQuery(options: QueryTraceMetricsOptions): NormalizedTraceMetricQuery {
  if (!Array.isArray(options.experimentIds) || options.experimentIds.length === 0 ||
    options.experimentIds.some((id) => typeof id !== "string" || id.trim().length === 0)) {
    throw invalidParameter("At least one non-empty experiment_id is required.");
  }
  if (!Object.hasOwn(metricConfigs, options.viewType)) throw invalidParameter("'view_type' must be TRACES, SPANS, or ASSESSMENTS.");
  const viewConfig = metricConfigs[options.viewType];
  const metricConfig = Object.hasOwn(viewConfig, options.metricName) ? viewConfig[options.metricName] : undefined;
  if (metricConfig === undefined) {
    throw invalidParameter(`Unsupported metric_name '${options.metricName}' for view_type '${options.viewType}'.`);
  }
  if (!Array.isArray(options.aggregations) || options.aggregations.length === 0) {
    throw invalidParameter("At least one metric aggregation is required.");
  }
  for (const aggregation of options.aggregations) {
    if (aggregation === null || typeof aggregation !== "object" ||
      !metricConfig.aggregations.has(aggregation.aggregation_type)) {
      throw invalidParameter(`Unsupported aggregation for metric '${options.metricName}'.`);
    }
    if (aggregation.aggregation_type === "PERCENTILE") {
      if (aggregation.percentile_value === undefined || !Number.isFinite(aggregation.percentile_value) ||
        aggregation.percentile_value < 0 || aggregation.percentile_value > 100) {
        throw invalidParameter("PERCENTILE aggregation requires percentile_value from 0 to 100.");
      }
    } else if (aggregation.percentile_value !== undefined) {
      throw invalidParameter("percentile_value is supported only for PERCENTILE aggregation.");
    }
  }

  const dimensions = options.dimensions ?? [];
  if (!Array.isArray(dimensions) || dimensions.some((dimension) => typeof dimension !== "string" || dimension.trim().length === 0)) {
    throw invalidParameter("'dimensions' must contain non-empty strings.");
  }
  const invalidDimensions = [...new Set(dimensions)].filter((dimension) => !metricConfig.dimensions.has(dimension));
  if (invalidDimensions.length > 0) {
    throw invalidParameter(`Unsupported dimension(s) for metric '${options.metricName}': ${invalidDimensions.join(", ")}.`);
  }

  const filters = options.filters ?? [];
  if (!Array.isArray(filters) || filters.some((filter) => typeof filter !== "string" || filter.trim().length === 0)) {
    throw invalidParameter("'filters' must contain non-empty strings.");
  }
  const maxResults = options.maxResults ?? 1000;
  if (!Number.isSafeInteger(maxResults) || maxResults < 1) throw invalidParameter("'max_results' must be a positive safe integer.");
  for (const [value, name] of [[options.startTimeMs, "start_time_ms"], [options.endTimeMs, "end_time_ms"]] as const) {
    if (value !== undefined && !Number.isSafeInteger(value)) throw invalidParameter(`'${name}' must be a safe integer.`);
  }
  if (options.timeIntervalSeconds !== undefined) {
    if (!Number.isSafeInteger(options.timeIntervalSeconds) || options.timeIntervalSeconds < 1) {
      throw invalidParameter("'time_interval_seconds' must be a positive safe integer.");
    }
    if (!Number.isSafeInteger(options.timeIntervalSeconds * 1000)) {
      throw invalidParameter("'time_interval_seconds' is too large to form a millisecond time bucket.");
    }
    if (options.startTimeMs === undefined || options.endTimeMs === undefined) {
      throw invalidParameter("start_time_ms and end_time_ms are required when time_interval_seconds is set.");
    }
    if (Math.abs(options.startTimeMs) > 8_640_000_000_000_000 || Math.abs(options.endTimeMs) > 8_640_000_000_000_000) {
      throw invalidParameter("Time bucket ranges must be representable as UTC timestamps.");
    }
  }
  if (options.startTimeMs !== undefined && options.endTimeMs !== undefined && options.startTimeMs > options.endTimeMs) {
    throw invalidParameter("'end_time_ms' must be greater than or equal to 'start_time_ms'.");
  }

  return {
    ...options,
    dimensions: [...new Set(dimensions)],
    filters: [...filters],
    aggregations: options.aggregations.map((aggregation) => ({ ...aggregation })),
    maxResults,
  };
}

export function aggregateTraceMetricSamples(
  query: NormalizedTraceMetricQuery,
  samples: TraceMetricSample[],
): TraceMetricDataPoint[] {
  const dimensionKeys = [
    ...(query.timeIntervalSeconds === undefined ? [] : ["time_bucket"]),
    ...query.dimensions,
  ];
  const groups = new Map<string, { dimensions: Record<string, string>; values: number[]; sessions: Set<string> }>();
  for (const sample of samples) {
    if (query.metricName === "session_count" ? sample.sessionId === undefined : sample.value === undefined) continue;
    const dimensions: Record<string, string> = {};
    let hasMissingDimension = false;
    for (const dimension of query.dimensions) {
      const value = sample.dimensions[dimension];
      if (value === undefined || value === null) {
        hasMissingDimension = true;
        break;
      }
      dimensions[dimension] = value;
    }
    if (hasMissingDimension) continue;
    if (query.timeIntervalSeconds !== undefined) {
      const bucketSizeMs = query.timeIntervalSeconds * 1000;
      const bucketStart = Math.floor(sample.timestampMs / bucketSizeMs) * bucketSizeMs;
      const iso = new Date(bucketStart).toISOString();
      dimensions.time_bucket = iso.replace(/\.([0-9]{3})Z$/, (_match, milliseconds: string) =>
        milliseconds === "000" ? "+00:00" : `.${milliseconds}000+00:00`,
      );
    }
    const groupKey = JSON.stringify(dimensionKeys.map((dimension) => dimensions[dimension]));
    let group = groups.get(groupKey);
    if (group === undefined) {
      group = { dimensions, values: [], sessions: new Set() };
      groups.set(groupKey, group);
    }
    if (query.metricName === "session_count") group.sessions.add(sample.sessionId!);
    else group.values.push(sample.value!);
  }

  if (groups.size === 0 && dimensionKeys.length === 0) {
    groups.set("[]", { dimensions: {}, values: [], sessions: new Set() });
  }
  const points = [...groups.values()].map((group): TraceMetricDataPoint => {
    const values: Record<string, number> = {};
    for (const aggregation of query.aggregations) {
      const key = aggregation.aggregation_type === "PERCENTILE"
        ? `P${Number.isInteger(aggregation.percentile_value) ? aggregation.percentile_value!.toFixed(1) : aggregation.percentile_value}`
        : aggregation.aggregation_type;
      const result = aggregateValues(
        aggregation,
        query.metricName === "session_count" ? group.sessions.size : group.values.length,
        group.values,
      );
      if (result !== undefined) values[key] = result;
    }
    return { metric_name: query.metricName, dimensions: group.dimensions, values };
  }).filter((point) => Object.keys(point.values).length > 0);
  points.sort((left, right) => {
    for (const key of dimensionKeys) {
      const leftValue = left.dimensions[key] ?? "";
      const rightValue = right.dimensions[key] ?? "";
      const comparison = Buffer.compare(Buffer.from(leftValue), Buffer.from(rightValue));
      if (comparison !== 0) return comparison;
    }
    return 0;
  });
  return points.slice(0, query.maxResults);
}

function aggregateValues(
  aggregation: TraceMetricAggregation,
  count: number,
  values: number[],
): number | undefined {
  switch (aggregation.aggregation_type) {
    case "COUNT": return count;
    case "SUM": return values.length === 0 ? undefined : values.reduce((sum, value) => sum + value, 0);
    case "AVG": return values.length === 0 ? undefined : values.reduce((sum, value) => sum + value, 0) / values.length;
    case "MIN": return values.length === 0 ? undefined : values.reduce((minimum, value) => Math.min(minimum, value), Number.POSITIVE_INFINITY);
    case "MAX": return values.length === 0 ? undefined : values.reduce((maximum, value) => Math.max(maximum, value), Number.NEGATIVE_INFINITY);
    case "PERCENTILE": {
      if (values.length === 0) return undefined;
      const sorted = [...values].sort((left, right) => left - right);
      const index = aggregation.percentile_value! / 100 * (sorted.length - 1);
      const lower = Math.floor(index);
      const upper = Math.ceil(index);
      return sorted[lower]! + (sorted[upper]! - sorted[lower]!) * (index - lower);
    }
  }
}
