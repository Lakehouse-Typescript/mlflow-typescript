import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMlflowJson } from "../dist/mlflow-json.js";
import { decodeTraceFromRest, encodeTraceForRest } from "../dist/trace-wire.js";

test("MLflow protobuf JSON preserves IDs, timestamps, values and enums", () => {
  const trace = parseMlflowJson(`{
    "trace_info": {"trace_id": "tr-1234567890abcdef1234567890abcdef"},
    "spans": [{
      "trace_id": "EjRWeJCrze8SNFZ4kKvN7w==", "span_id": "EjRWeJCrze8=",
      "parent_span_id": "q83vEjRWeJA=", "name": "child", "kind": "SPAN_KIND_CLIENT",
      "start_time_unix_nano": 1797354271330000123, "end_time_unix_nano": 1797354271330000456,
      "attributes": [{"key": "count", "value": {"int_value": 9007199254740993}}],
      "status": {"code": "STATUS_CODE_ERROR"},
      "links": [{"trace_id": "EjRWeJCrze8SNFZ4kKvN7w==", "span_id": "EjRWeJCrze8="}]
    }]
  }`);
  const decoded = decodeTraceFromRest(trace);
  const span = decoded.spans[0];
  assert.equal(span.traceId, "1234567890abcdef1234567890abcdef");
  assert.equal(span.spanId, "1234567890abcdef");
  assert.equal(span.parentSpanId, "abcdef1234567890");
  assert.equal(span.startTimeUnixNano, "1797354271330000123");
  assert.equal(span.endTimeUnixNano, "1797354271330000456");
  assert.equal(span.attributes[0].value.intValue, "9007199254740993");
  assert.equal(span.kind, 3);
  assert.equal(span.status.code, 2);
  assert.equal(span.links[0].spanId, span.spanId);
  assert.deepEqual(decodeTraceFromRest(encodeTraceForRest(decoded)), decoded);
});

test("partial traces accept omitted protobuf spans", () => {
  assert.deepEqual(decodeTraceFromRest({ trace_info: { trace_id: "tr-example" } }), {
    trace_info: { trace_id: "tr-example", trace_metadata: {}, tags: {}, assessments: [] },
    spans: [],
  });
});
