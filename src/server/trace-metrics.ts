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

interface MetricGroup {
  dimensions: Record<string, string>;
  count: number;
  sum: number;
  min: number;
  max: number;
  values?: number[];
  sessions?: Set<string>;
}

export class TraceMetricAggregator {
  private readonly groups = new Map<string, MetricGroup>();
  private readonly dimensionKeys: string[];
  private readonly needsPercentiles: boolean;
  private readonly needsSum: boolean;
  private readonly needsMin: boolean;
  private readonly needsMax: boolean;
  private readonly ungrouped?: MetricGroup;

  constructor(private readonly query: NormalizedTraceMetricQuery) {
    this.dimensionKeys = query.timeIntervalSeconds === undefined
      ? query.dimensions : ["time_bucket", ...query.dimensions];
    const types = new Set(query.aggregations.map((aggregation) => aggregation.aggregation_type));
    this.needsPercentiles = types.has("PERCENTILE");
    this.needsSum = types.has("SUM") || types.has("AVG");
    this.needsMin = types.has("MIN");
    this.needsMax = types.has("MAX");
    if (this.dimensionKeys.length === 0) {
      this.ungrouped = this.createGroup("", {});
    }
  }

  add(sample: TraceMetricSample): void {
    if (this.query.metricName === "session_count") {
      if (sample.sessionId !== undefined) {
        this.groupFor(sample)?.sessions?.add(sample.sessionId);
      }
      return;
    }
    const value = sample.value;
    if (value === undefined) {
      return;
    }
    const group = this.groupFor(sample);
    if (group === undefined) {
      return;
    }
    group.count++;
    if (this.needsSum) { group.sum += value; }
    if (this.needsMin) { group.min = Math.min(group.min, value); }
    if (this.needsMax) { group.max = Math.max(group.max, value); }
    group.values?.push(value);
  }

  private createGroup(key: string, dimensions: Record<string, string>): MetricGroup {
    const group: MetricGroup = {
      dimensions, count: 0, sum: 0, min: Number.POSITIVE_INFINITY, max: Number.NEGATIVE_INFINITY,
    };
    if (this.needsPercentiles) { group.values = []; }
    if (this.query.metricName === "session_count") { group.sessions = new Set(); }
    this.groups.set(key, group);
    return group;
  }

  private groupFor(sample: TraceMetricSample): MetricGroup | undefined {
    if (this.ungrouped !== undefined) {
      return this.ungrouped;
    }
    const dimensions: Record<string, string> = {};
    for (const dimension of this.query.dimensions) {
      const value = sample.dimensions[dimension];
      if (value === undefined || value === null) {
        return undefined;
      }
      dimensions[dimension] = value;
    }
    if (this.query.timeIntervalSeconds !== undefined) {
      const bucketSizeMs = this.query.timeIntervalSeconds * 1000;
      const bucketStart = Math.floor(sample.timestampMs / bucketSizeMs) * bucketSizeMs;
      const iso = new Date(bucketStart).toISOString();
      dimensions.time_bucket = iso.replace(/\.([0-9]{3})Z$/, (_match, milliseconds: string) =>
        milliseconds === "000" ? "+00:00" : `.${milliseconds}000+00:00`,
      );
    }
    const key = this.dimensionKeys.length === 1
      ? dimensions[this.dimensionKeys[0]!]!
      : JSON.stringify(this.dimensionKeys.map((dimension) => dimensions[dimension]));
    return this.groups.get(key) ?? this.createGroup(key, dimensions);
  }

  results(): TraceMetricDataPoint[] {
    const groups = [...this.groups.values()];
    groups.sort((left, right) => {
      for (const key of this.dimensionKeys) {
        const comparison = Buffer.compare(Buffer.from(left.dimensions[key]!), Buffer.from(right.dimensions[key]!));
        if (comparison !== 0) { return comparison; }
      }
      return 0;
    });

    const points: TraceMetricDataPoint[] = [];
    for (const group of groups.slice(0, this.query.maxResults)) {
      const values = this.aggregate(group);
      if (Object.keys(values).length > 0) {
        points.push({ metric_name: this.query.metricName, dimensions: group.dimensions, values });
      }
    }
    return points;
  }

  private aggregate(group: MetricGroup): Record<string, number> {
    // All percentiles in a returned group share one sorted array.
    group.values?.sort((left, right) => left - right);
    const values: Record<string, number> = {};
    for (const { aggregation_type: type, percentile_value } of this.query.aggregations) {
      if (group.count === 0 && type !== "COUNT") { continue; }
      switch (type) {
        case "COUNT": values.COUNT = group.sessions?.size ?? group.count; break;
        case "SUM": values.SUM = group.sum; break;
        case "AVG": values.AVG = group.sum / group.count; break;
        case "MIN": values.MIN = group.min; break;
        case "MAX": values.MAX = group.max; break;
        case "PERCENTILE": {
          const p = percentile_value!;
          values[`P${Number.isInteger(p) ? p.toFixed(1) : p}`] = percentile(group.values!, p);
          break;
        }
      }
    }
    return values;
  }
}

function percentile(sorted: number[], p: number): number {
  const index = p / 100 * (sorted.length - 1);
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  return sorted[lower]! + (sorted[upper]! - sorted[lower]!) * (index - lower);
}

export function aggregateTraceMetricSamples(
  query: NormalizedTraceMetricQuery,
  samples: TraceMetricSample[],
): TraceMetricDataPoint[] {
  const aggregator = new TraceMetricAggregator(query);
  for (const sample of samples) {
    aggregator.add(sample);
  }
  return aggregator.results();
}
