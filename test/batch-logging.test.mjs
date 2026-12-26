import assert from "node:assert/strict";
import { test } from "node:test";
import { MlflowClient } from "mlflow-typescript/client";

test("large log batches are split sequentially by count and UTF-8 size", async () => {
  const requests = [];
  let inFlight = 0;
  let peak = 0;
  const client = new MlflowClient({ trackingUri: "http://localhost:5000", fetchImpl: async (_url, init) => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 2));
    requests.push(init.body);
    inFlight--;
    return new Response("{}", { status: 200 });
  } });
  const metrics = Array.from({ length: 2400 }, (_, step) => ({ key: "loss", value: step === 0 ? NaN : step, timestamp: 100, step }));
  const params = Array.from({ length: 230 }, (_, i) => ({ key: `param-${i}`, value: `${i}` }));
  const tags = Array.from({ length: 210 }, (_, i) => ({ key: `tag-${i}`, value: "😀".repeat(4000) }));
  await client.logBatch("run-id", { metrics, params, tags });
  assert.equal(peak, 1);
  assert.ok(requests.length > 3);
  const batches = requests.map((body) => {
    assert.ok(Buffer.byteLength(body) <= 1_000_000);
    const batch = JSON.parse(body);
    assert.equal(batch.run_id, "run-id");
    assert.ok(batch.metrics.length <= 1000 && batch.params.length <= 100 && batch.tags.length <= 100);
    assert.ok(batch.metrics.length + batch.params.length + batch.tags.length <= 1000);
    return batch;
  });
  assert.deepEqual(batches.flatMap((batch) => batch.metrics), metrics.map((metric) => ({ ...metric, value: Number.isNaN(metric.value) ? "NaN" : metric.value })));
  assert.deepEqual(batches.flatMap((batch) => batch.params), params);
  assert.deepEqual(batches.flatMap((batch) => batch.tags), tags);
});

test("invalid entries are rejected before any chunk is sent", async () => {
  let calls = 0;
  const client = new MlflowClient({ trackingUri: "http://localhost:5000", fetchImpl: async () => { calls++; return new Response("{}"); } });
  const params = Array.from({ length: 101 }, (_, i) => ({ key: `p${i}`, value: "value" }));
  await assert.rejects(client.logBatch("run", { params: [...params, params[0]] }), /unique/);
  await assert.rejects(client.logBatch("run", { metrics: [
    { key: "first", value: 1, timestamp: 1 },
    { key: "too-large", value: 1, timestamp: 1, dataset_name: "x".repeat(1_000_000) },
  ] }), /individual.*exceeds/i);
  assert.equal(calls, 0);
});

test("a failed chunk stops subsequent requests", async () => {
  let calls = 0;
  const client = new MlflowClient({ trackingUri: "http://localhost:5000", fetchImpl: async () => {
    calls++;
    return new Response(calls === 2 ? '{"message":"failed"}' : "{}", { status: calls === 2 ? 500 : 200 });
  } });
  await assert.rejects(client.logBatch("run", { metrics: Array.from({ length: 2500 }, (_, step) => ({ key: "m", value: step, timestamp: 1, step })) }));
  assert.equal(calls, 2);
});
