import assert from "node:assert/strict";
import { test } from "node:test";
import { aggregateTraceMetricSamples, normalizeTraceMetricQuery } from "../dist/server/trace-metrics.js";
import { MlflowStore } from "../dist/server/store.js";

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

test("mixed aggregates keep input order for sums and interpolate all percentiles after limiting groups", () => {
  const options = query({
    dimensions: ["trace_name"], maxResults: 1,
    aggregations: [
      ...[100, 0, 50, 37.5].map((percentile_value) => ({ aggregation_type: "PERCENTILE", percentile_value })),
      ...["SUM", "AVG", "MIN", "MAX"].map((aggregation_type) => ({ aggregation_type })),
    ],
  });
  const samples = [1e16, -1e16, 1, 5, 3].map((value) => ({ value, timestampMs: 0, dimensions: { trace_name: "a" } }));
  samples.unshift({ value: 7, timestampMs: 0, dimensions: { trace_name: "z" } });
  assert.deepEqual(aggregateTraceMetricSamples(options, samples), [{
    metric_name: "total_tokens", dimensions: { trace_name: "a" },
    values: { SUM: 9, AVG: 1.8, MIN: -1e16, MAX: 1e16, "P100.0": 1e16, "P0.0": -1e16, "P50.0": 3, "P37.5": 2 },
  }]);
});

test("trace metrics combine batches and only fetch spans for missing usage or sessions", async (t) => {
  const store = new MlflowStore({ backendStoreUri: ":memory:", artifactStore: {} });
  t.after(() => store.close());
  await store.ready;
  await store.db.exec(`
    WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 501)
    INSERT INTO traces(trace_id, experiment_id, name, timestamp_ms, creation_time, last_update_time)
    SELECT 't' || n, 0, 'predict', n, 0, 0 FROM seq;
    INSERT INTO trace_metadata SELECT trace_id, 'mlflow.gateway.caller', 'api' FROM traces;
    INSERT INTO trace_metadata SELECT trace_id, 'mlflow.trace.session', 'shared' FROM traces;
    INSERT INTO trace_metadata SELECT trace_id, 'mlflow.trace.tokenUsage', '{"total_tokens":2}' FROM traces;
  `);
  const reads = t.mock.method(store.db, "prepare").mock;
  const metrics = async (metricName, aggregations, dimensions = []) => {
    reads.resetCalls();
    const result = await store.queryTraceMetrics({
      experimentIds: ["0"], viewType: "TRACES", metricName, dimensions, aggregations,
    });
    return result.data_points;
  };
  const count = [{ aggregation_type: "COUNT" }];
  const tokens = [{ aggregation_type: "SUM" }, { aggregation_type: "PERCENTILE", percentile_value: 100 }];
  const spanReads = () => reads.calls.filter((call) => /FROM trace_spans/i.test(call.arguments[0]));
  assert.deepEqual((await metrics("trace_count", count))[0].values, { COUNT: 501 });
  assert.equal(reads.callCount(), 1);
  assert.deepEqual((await metrics("total_tokens", tokens))[0].values, { SUM: 1002, "P100.0": 2 });
  assert.equal(spanReads().length, 0);
  assert.deepEqual((await metrics("session_count", count))[0].values, { COUNT: 1 });
  assert.equal(spanReads().length, 0);

  await store.db.exec(`
    INSERT INTO trace_metadata VALUES ('t1', 'session.id', 'lower-priority');
    DELETE FROM trace_metadata WHERE trace_id = 't501' AND key = 'mlflow.trace.session';
    UPDATE trace_metadata SET value = 'invalid' WHERE trace_id = 't501' AND key = 'mlflow.trace.tokenUsage';
    INSERT INTO trace_spans(trace_id, span_id, name, start_time_unix_nano, end_time_unix_nano, span_json)
    VALUES ('t501', 's', 'predict', '501000000', '503000000', '{"spanId":"s","attributes":[
      {"key":"gen_ai.conversation.id","value":{"stringValue":"other"}},
      {"key":"gen_ai.usage.input_tokens","value":{"intValue":"3"}},
      {"key":"gen_ai.usage.output_tokens","value":{"intValue":"4"}}]}');
  `);
  assert.deepEqual(await metrics("total_tokens", tokens, ["gateway_caller"]), [{
    metric_name: "total_tokens", dimensions: { gateway_caller: "api" }, values: { SUM: 1007, "P100.0": 7 },
  }]);
  assert.equal(spanReads().length, 1);
  assert.deepEqual((await metrics("session_count", count))[0].values, { COUNT: 2 });
  assert.equal(spanReads().length, 1);
});

test("span and assessment counts skip payloads unless a dimension needs them", async (t) => {
  const store = new MlflowStore({ backendStoreUri: ":memory:", artifactStore: {} });
  t.after(() => store.close());
  await store.ready;
  await store.db.exec(`
    INSERT INTO traces(trace_id, experiment_id, name, timestamp_ms, creation_time, last_update_time)
    VALUES ('t', 0, 'chat', 0, 0, 0);
    INSERT INTO trace_spans(trace_id, span_id, name, span_type, start_time_unix_nano, end_time_unix_nano, span_json)
    VALUES ('t', 's', 'reply', 'LLM', '0', '2000000', '{"spanId":"s","attributes":[
      {"key":"gen_ai.provider.name","value":{"stringValue":"acme"}}]}');
    INSERT INTO trace_assessments(assessment_id, trace_id, assessment_name, create_time, last_update_time, search_type, assessment_json)
    VALUES ('a', 't', 'quality', '0', '0', 'feedback', '{"feedback":{"value":3}}');
  `);
  const reads = t.mock.method(store.db, "prepare").mock;
  for (const [viewType, metricName, filter, dimension, expected] of [
    ["SPANS", "span_count", "span.type = 'LLM'", "span_model_provider", "acme"],
    ["ASSESSMENTS", "assessment_count", "assessment.type = 'feedback'", "assessment_value", "3.0"],
  ]) {
    const options = { experimentIds: ["0"], viewType, metricName, filters: [filter], aggregations: [{ aggregation_type: "COUNT" }] };
    reads.resetCalls();
    assert.deepEqual((await store.queryTraceMetrics(options)).data_points[0].values, { COUNT: 1 });
    for (const call of reads.calls) {
      assert.doesNotMatch(call.arguments[0], /span_json|assessment_json|trace_metadata/i);
    }
    const grouped = await store.queryTraceMetrics({ ...options, dimensions: [dimension] });
    assert.deepEqual(grouped.data_points, [{ metric_name: metricName, dimensions: { [dimension]: expected }, values: { COUNT: 1 } }]);
  }
});
