import assert from "node:assert/strict";
import { test } from "node:test";
import { aggregateTraceMetricSamples, normalizeTraceMetricQuery } from "../dist/server/trace-metrics.js";

function query(overrides = {}) {
  return normalizeTraceMetricQuery({
    experimentIds: ["1"], viewType: "TRACES", metricName: "total_tokens",
    aggregations: [{ aggregation_type: "SUM" }, { aggregation_type: "PERCENTILE", percentile_value: 50 }],
    ...overrides,
  });
}

test("metric groups use SQL ordering, UTC buckets and interpolated percentiles", () => {
  const points = aggregateTraceMetricSamples(query({
    dimensions: ["trace_name"], timeIntervalSeconds: 60, startTimeMs: 0, endTimeMs: 120000,
  }), [
    { value: 4, timestampMs: 59999, dimensions: { trace_name: "a" } },
    { value: 8, timestampMs: 1, dimensions: { trace_name: "a" } },
    { value: 2, timestampMs: 2, dimensions: { trace_name: "Z" } },
    { value: 3, timestampMs: 60000, dimensions: { trace_name: "a" } },
    { value: 100, timestampMs: 5, dimensions: {} },
  ]);
  assert.deepEqual(points.map(({ dimensions, values }) => [dimensions.time_bucket, dimensions.trace_name, values]), [
    ["1970-01-01T00:00:00+00:00", "Z", { SUM: 2, "P50.0": 2 }],
    ["1970-01-01T00:00:00+00:00", "a", { SUM: 12, "P50.0": 6 }],
    ["1970-01-01T00:01:00+00:00", "a", { SUM: 3, "P50.0": 3 }],
  ]);
});

test("session counts are distinct and empty counts remain available", () => {
  const sessionQuery = query({ metricName: "session_count", aggregations: [{ aggregation_type: "COUNT" }] });
  assert.equal(aggregateTraceMetricSamples(sessionQuery, [
    { sessionId: "a", timestampMs: 0, dimensions: {} },
    { sessionId: "a", timestampMs: 1, dimensions: {} },
    { sessionId: "b", timestampMs: 2, dimensions: {} },
    { timestampMs: 3, dimensions: {} },
  ])[0].values.COUNT, 2);
  assert.equal(aggregateTraceMetricSamples(sessionQuery, [])[0].values.COUNT, 0);
});

test("metric validation rejects unsupported fields and invalid ranges", () => {
  for (const options of [
    { metricName: "toString" }, { dimensions: ["span_name"] }, { maxResults: 0 },
    { startTimeMs: 2, endTimeMs: 1 }, { timeIntervalSeconds: 1 },
    { aggregations: [{ aggregation_type: "PERCENTILE", percentile_value: 101 }] },
    { aggregations: [{ aggregation_type: "SUM", percentile_value: 50 }] },
  ]) assert.throws(() => query(options));
});

test("numeric aggregations handle empty and bounded groups", () => {
  const numeric = query({ aggregations: ["SUM", "AVG", "MIN", "MAX"].map((aggregation_type) => ({ aggregation_type })) });
  assert.deepEqual(aggregateTraceMetricSamples(numeric, [2, 4, 9].map((value) => ({ value, timestampMs: 0, dimensions: {} })))[0].values,
    { SUM: 15, AVG: 5, MIN: 2, MAX: 9 });
  assert.deepEqual(aggregateTraceMetricSamples(numeric, []), []);
  const limited = query({ dimensions: ["trace_name"], maxResults: 1 });
  assert.equal(aggregateTraceMetricSamples(limited, ["b", "a"].map((trace_name) => ({ value: 1, timestampMs: 0, dimensions: { trace_name } })))[0].dimensions.trace_name, "a");
});
