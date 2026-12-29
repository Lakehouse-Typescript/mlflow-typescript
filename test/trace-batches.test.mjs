import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MlflowClient, createMlflowServer } from "../dist/index.js";

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), "trace-batches-"));
  const server = createMlflowServer({ port: 0, databasePath: join(dir, "test.db"), artifactRoot: join(dir, "artifacts") });
  t.after(async () => {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  });
  const trackingUri = await server.listen();
  const client = new MlflowClient({ trackingUri });
  const experiment = await client.createExperiment("receipts");
  const traceId = randomUUID().replaceAll("-", "");
  const spanId = (n) => n.toString(16).padStart(16, "0");
  const span = (id, start, attributes, parent = 1) => ({
    traceId, spanId: spanId(id), name: "step-" + id,
    ...(id === 1 ? {} : { parentSpanId: spanId(parent) }),
    startTimeUnixNano: String(1797354271330000000n + BigInt(start)),
    endTimeUnixNano: String(1797354271331000000n + BigInt(start)),
    attributes: Object.entries(attributes).map(([key, value]) => ({
      key, value: typeof value === "string" ? { stringValue: value } : { intValue: String(value) },
    })),
  });
  const send = async (...spans) => {
    const response = await fetch(trackingUri + "/v1/traces", {
      method: "POST", headers: { "content-type": "application/json", "x-mlflow-experiment-id": experiment },
      body: JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans }] }] }),
    });
    assert.equal(response.status, 200, await response.text());
  };
  const matches = async (filter) => (await client.searchTraces({ experimentIds: [experiment], filter })).items.length;
  return { client, experiment, traceId: "tr-" + traceId, get: () => client.getTrace("tr-" + traceId), span, send, matches };
}

test("OTLP split batches retain chronological previews and searchable inferred span types", async (t) => {
  const { client, experiment, get, span, send, matches } = await setup(t);
  const root = span(1, 0, { "snapshot.id": "9223372036854775807" });
  const retrieve = span(4, 7, { "openinference.span.kind": "RETRIEVER", "gen_ai.output.messages": "9007199254740995" });
  const embed = span(3, 2, { "gen_ai.operation.name": "embeddings", "gen_ai.usage.input_tokens": 4,
    "gen_ai.usage.output_tokens": 0, "gen_ai.input.messages": "second", "gen_ai.output.messages": "intermediate" });
  const catalog = span(2, 2, { "gen_ai.input.messages": "tax receipt" });
  await send(root);
  await send(retrieve);
  await send(embed, catalog);
  await send(embed, catalog);
  const trace = await get();
  assert.deepEqual(trace.spans.map((s) => s.name), ["step-1", "step-2", "step-3", "step-4"]);
  assert.equal(trace.trace_info.request_preview, "tax receipt");
  assert.equal(trace.trace_info.response_preview, "9007199254740995");
  assert.equal(trace.trace_info.trace_metadata["snapshot.id"], "9223372036854775807");
  assert.equal(JSON.parse(trace.trace_info.trace_metadata["mlflow.trace.tokenUsage"]).total_tokens, 4);
  assert.equal(await matches("span.type = 'EMBEDDING'"), 1);
  assert.equal(await matches("span.type = 'RETRIEVER'"), 1);
  const page = await client.queryTraceMetrics({
    experimentIds: [experiment], viewType: "SPANS", metricName: "span_count", dimensions: ["span_type"],
    filters: ["span.type = 'EMBEDDING'"], aggregations: [{ aggregation_type: "COUNT" }],
  });
  assert.deepEqual(page.items.map((point) => [point.dimensions.span_type, point.values.COUNT]), [["EMBEDDING", 1]]);
  await send(span(4, 7, {}), span(2, 2, {}));
  const replaced = await get();
  assert.equal(replaced.trace_info.request_preview, "second");
  assert.equal(replaced.trace_info.response_preview, "intermediate");
  await send(span(3, 2, {}));
  const cleared = await get();
  assert.equal(cleared.trace_info.request_preview, undefined);
  assert.equal(cleared.trace_info.response_preview, undefined);
  await send(span(1, 0, { "mlflow.spanInputs": "manual", "mlflow.spanOutputs": "final" }));
  await send(catalog, retrieve);
  assert.equal((await get()).trace_info.request_preview, "manual");
  assert.equal((await get()).trace_info.response_preview, "final");
});

test("a repeated span replaces its indexed attributes across batches and within one export", async (t) => {
  const { get, span, send, matches } = await setup(t);
  const children = Array.from({ length: 215 }, (_, i) => span(i + 2, i + 1, { batch: "earlier", id: i }));
  await send(...children);
  assert.equal(await matches("span.attributes.batch = 'earlier'"), 1);
  const updated = children.map((s, i) => span(i + 2, i + 1, { id: i, batch: "current" }));
  await send(span(1, 0, {}), children[0], ...updated, span(216, 215, {}));
  assert.equal(await matches("span.attributes.batch = 'earlier'"), 0);
  assert.equal(await matches("span.attributes.batch = 'current'"), 1);
  assert.equal(await matches("span.attributes.id = '214'"), 0);
  assert.equal((await get()).spans.length, 216);
});

test("trace previews provided through the tracking client survive ordinary OTLP span updates", async (t) => {
  const { client, traceId, experiment, get, span, send } = await setup(t);
  await client.startTraceV3({
    traceId, experimentId: experiment, requestTime: new Date().toISOString(),
    requestPreview: "provided request", responsePreview: "provided response",
  });
  await send(span(1, 0, {}));
  await send(span(2, 1, { "mlflow.spanInputs": "provided request" }));
  await send(span(2, 1, { "gen_ai.operation.name": "embeddings" }));
  const trace = await get();
  assert.equal(trace.trace_info.request_preview, "provided request");
  assert.equal(trace.trace_info.response_preview, "provided response");
});
