import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import Database from "better-sqlite3";
import { MlflowClient } from "../dist/client.js";
import * as fluent from "../dist/fluent.js";
import { createMlflowServer } from "../dist/server/app.js";

let directory;
let server;
let client;
let uri;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "mlflow-tracking-test-"));
  server = createMlflowServer({
    port: 0,
    databasePath: join(directory, "tracking.db"),
    artifactRoot: join(directory, "artifacts"),
  });
  uri = await server.listen();
  client = new MlflowClient({ trackingUri: uri });
});

after(async () => {
  await server?.close();
  if (directory !== undefined) await rm(directory, { recursive: true, force: true });
});

test("a fresh server exposes health and creates the guardrail relationship", async () => {
  const health = await fetch(`${uri}/health`);
  assert.equal(health.status, 200);
  assert.equal(await health.text(), "OK");
  const database = new Database(join(directory, "tracking.db"), { readonly: true });
  try {
    const secrets = database.pragma("foreign_key_list(gateway_secrets)");
    const guardrails = database.pragma("foreign_key_list(gateway_guardrails)");
    assert.ok(!secrets.some((key) => key.table === "scorer_versions"));
    assert.deepEqual(
      guardrails.filter((key) => key.table === "scorer_versions").map((key) => [key.from, key.to, key.on_delete]),
      [["scorer_id", "scorer_id", "RESTRICT"], ["scorer_version", "scorer_version", "RESTRICT"]],
    );
  } finally {
    database.close();
  }
});

test("batch logging, metric history and filtered search agree", async () => {
  const experiment = await client.createExperiment("tracking");
  const run = await client.createRun(experiment, { runName: "baseline", userId: "user03" });
  const id = run.info.run_id;
  await client.logBatch(id, {
    metrics: [
      { key: "loss", value: 0.4, timestamp: 100, step: 1 },
      { key: "loss", value: 0.2, timestamp: 200, step: 2 },
    ],
    params: [{ key: "learning_rate", value: "0.1" }],
    tags: [{ key: "environment", value: "dev" }],
  });
  const result = await client.getRun(id);
  assert.equal(result.info.user_id, "user03");
  assert.equal(result.data.metrics.find((metric) => metric.key === "loss").value, 0.2);
  assert.equal((await client.getMetricHistory(id, "loss")).items.length, 2);
  const search = await client.searchRuns({
    experimentIds: [experiment],
    filter: "metrics.loss < 0.3 AND tags.environment = 'dev'",
  });
  assert.deepEqual(search.items.map((item) => item.info.run_id), [id]);
});

test("a conflicting parameter rolls back the entire batch", async () => {
  const experiment = await client.createExperiment("batch rollback");
  const run = await client.createRun(experiment);
  const id = run.info.run_id;
  await client.logParam(id, "seed", "1");
  await assert.rejects(client.logBatch(id, {
    metrics: [{ key: "loss", value: 1, timestamp: 100 }],
    params: [{ key: "seed", value: "2" }],
    tags: [{ key: "state", value: "changed" }],
  }));
  const result = await client.getRun(id);
  assert.deepEqual(result.data.metrics, []);
  assert.equal(result.data.params.find((param) => param.key === "seed").value, "1");
  assert.ok(!result.data.tags.some((tag) => tag.key === "state"));
});

test("batch logging supports MLflow value limits and rejects duplicate parameters", async () => {
  const experiment = await client.createExperiment("batch limits");
  const { info: { run_id: id } } = await client.createRun(experiment);
  const parameter = "p".repeat(6000);
  const tag = "t".repeat(8000);
  await client.logBatch(id, { params: [{ key: "config", value: parameter }], tags: [{ key: "notes", value: tag }] });
  const run = await client.getRun(id);
  assert.equal(run.data.params.find((entry) => entry.key === "config").value, parameter);
  assert.equal(run.data.tags.find((entry) => entry.key === "notes").value, tag);
  await assert.rejects(client.logBatch(id, { params: [{ key: "x", value: "1" }, { key: "x", value: "1" }] }));
  const response = await fetch(`${uri}/api/2.0/mlflow/runs/log-batch`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ run_id: id, params: [{ key: "x", value: "1" }, { key: "x", value: "1" }] }),
  });
  assert.equal(response.status, 400);
});

test("metric history pages retain all values and reject tokens from another query", async () => {
  const experiment = await client.createExperiment("pagination");
  const { info: { run_id: id } } = await client.createRun(experiment);
  await client.logBatch(id, {
    metrics: [1, 2, 3].map((value) => ({ key: "loss", value, timestamp: value, step: value })),
  });
  const first = await client.getMetricHistory(id, "loss", { maxResults: 2 });
  assert.deepEqual(first.items.map((metric) => metric.value), [1, 2]);
  assert.ok(first.nextPageToken);
  const second = await client.getMetricHistory(id, "loss", { maxResults: 2, pageToken: first.nextPageToken });
  assert.deepEqual(second.items.map((metric) => metric.value), [3]);
  assert.equal(second.nextPageToken, undefined);
  await assert.rejects(client.getMetricHistory(id, "other", { pageToken: first.nextPageToken }));
});

test("bulk metric intervals sample SQL buckets and preserve the final point", async () => {
  const experiment = await client.createExperiment("metric buckets");
  const first = (await client.createRun(experiment)).info.run_id;
  const second = (await client.createRun(experiment)).info.run_id;
  await client.logBatch(first, {
    metrics: Array.from({ length: 6 }, (_, step) => ({ key: "loss", value: step, timestamp: 100, step })),
  });
  await client.logBatch(second, {
    metrics: Array.from({ length: 8 }, (_, value) => ({ key: "loss", value, timestamp: 100, step: 0 })),
  });
  const sample = await client.getMetricHistoryBulkInterval([first, second], "loss", { maxResults: 4 });
  assert.deepEqual(sample.filter((point) => point.run_id === first).map((point) => point.value), [0, 2, 4, 5]);
  assert.deepEqual(sample.filter((point) => point.run_id === second).map((point) => point.value), [0, 2, 4, 7]);
  assert.deepEqual((await client.getMetricHistoryBulkInterval([first], "loss", { maxResults: 1 })).map((point) => point.value), [5]);
  assert.deepEqual((await client.getMetricHistoryBulkInterval([first], "loss", {
    maxResults: 4, startStep: 2, endStep: 4,
  })).map((point) => point.value), [2, 3, 4]);
  assert.equal((await client.getMetricHistoryBulkInterval([first], "loss")).length, 6);
  assert.equal((await client.getMetricHistoryBulkInterval([first, first], "loss", { maxResults: 1 })).length, 2);
  await assert.rejects(client.getMetricHistoryBulkInterval([first], "loss", { maxResults: 2501 }));
  await assert.rejects(client.getMetricHistoryBulkInterval(Array(101).fill(first), "loss"));
  const invalid = await fetch(`${uri}/ajax-api/2.0/mlflow/metrics/get-history-bulk-interval?run_ids=${first}&metric_key=loss&max_results=2501`);
  assert.equal(invalid.status, 400);
});

test("sampled history retains the selected model, dataset and NaN value for each run", async () => {
  const experiment = await client.createExperiment("sample provenance");
  const ids = [];
  const expected = [];
  for (const split of ["validation", "test"]) {
    const { info: { run_id: id } } = await client.createRun(experiment);
    ids.push(id);
    const metrics = Array.from({ length: 6 }, (_, step) => ({
      key: "loss", timestamp: 100 + step, step, value: step === 2 ? Number.NaN : 1 / (step + 1),
      model_id: `m-${split}-${step}`, dataset_name: split, dataset_digest: `digest-${step}`,
    }));
    await client.logBatch(id, { metrics });
    for (const step of [2, 5]) expected.push({ ...metrics[step], run_id: id });
  }
  const options = { startStep: 2, endStep: 5, maxResults: 2 };
  assert.deepEqual(await client.getMetricHistoryBulkInterval(ids, "loss", options), expected);
});

test("latest run metrics resolve step, timestamp, value and insertion ties within each key", async () => {
  const experiment = await client.createExperiment("latest metric order");
  const { info: { run_id: id } } = await client.createRun(experiment);
  const other = await client.createRun(experiment);
  const latest = { key: "loss", value: 3, timestamp: 100, step: 10, dataset_name: "test" };
  const score = { key: "score", value: 1, timestamp: 1, step: 1 };
  await client.logBatch(id, { metrics: [
    { ...latest, dataset_name: "validation" }, latest,
    { ...latest, value: 9, step: 9, timestamp: 101 },
    { ...latest, value: 8, timestamp: 99 }, { ...latest, value: 2 }, score,
  ] });
  await client.logBatch(other.info.run_id, { metrics: [{ ...latest, step: 11 }] });
  assert.deepEqual((await client.getRun(id)).data.metrics, [latest, score]);
});

test("repeated metric identities are idempotent across and within batches", async () => {
  const experiment = await client.createExperiment("metric identity");
  const { info: { run_id: id } } = await client.createRun(experiment);
  const metric = { key: "loss", value: 0.5, timestamp: 100, step: 1 };
  const nan = { key: "loss", value: Number.NaN, timestamp: 101, step: 2 };
  await client.logBatch(id, { metrics: [metric, metric, nan, nan] });
  await Promise.all([client.logBatch(id, { metrics: [metric] }), client.logBatch(id, { metrics: [nan] })]);
  const history = (await client.getMetricHistory(id, "loss")).items;
  assert.equal(history.length, 2);
  assert.equal(history[0].value, 0.5);
  assert.ok(Number.isNaN(history[1].value));
});

test("large metric batches deduplicate across chunks and retain new points", async () => {
  const experiment = await client.createExperiment("metric chunks");
  const { info: { run_id: id } } = await client.createRun(experiment);
  const metrics = Array.from({ length: 1000 }, (_, step) => ({ key: "loss", value: step, timestamp: 100, step }));
  await client.logBatch(id, { metrics });
  await client.logBatch(id, { metrics: [...metrics.slice(1).reverse(), { key: "loss", value: 1000, timestamp: 100, step: 1000 }] });
  const history = await client.getMetricHistory(id, "loss");
  assert.equal(history.items.length, 1001);
  assert.equal(history.items.at(-1).value, 1000);
});

test("run search respects case, scientific notation and missing values", async () => {
  const experiment = await client.createExperiment("search ordering");
  for (const [name, score, color] of [["alpha", -1, "Blue"], ["beta", 0, "blue"], ["gamma", 2, "red"], ["delta"]]) {
    const { info: { run_id: id } } = await client.createRun(experiment, { runName: name });
    if (score !== undefined) await client.logMetric(id, "score", score);
    if (color !== undefined) await client.logParam(id, "color", color);
  }
  const names = async (options) => (await client.searchRuns({ experimentIds: [experiment], ...options }))
    .items.map((run) => run.info.run_name);
  assert.deepEqual(await names({ filter: "params.color LIKE 'B%'" }), ["alpha"]);
  assert.deepEqual((await names({ filter: "params.color ILIKE 'b%'" })).sort(), ["alpha", "beta"]);
  assert.deepEqual(await names({ filter: "metrics.score >= 1e-3" }), ["gamma"]);
  assert.deepEqual(await names({ orderBy: ["metrics.score ASC"] }), ["alpha", "beta", "gamma", "delta"]);
  assert.deepEqual(await names({ orderBy: ["params.color ASC"] }), ["alpha", "beta", "gamma", "delta"]);
});

test("concurrent parameter writes preserve the first value", async () => {
  const experiment = await client.createExperiment("parameter contention");
  const { info: { run_id: id } } = await client.createRun(experiment);
  const results = await Promise.allSettled(Array.from({ length: 12 }, (_, index) =>
    client.logParam(id, "seed", index),
  ));
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  const value = (await client.getRun(id)).data.params.find((entry) => entry.key === "seed").value;
  assert.equal(results[Number(value)].status, "fulfilled");
});

test("artifacts round trip through the tracking server", async () => {
  const experiment = await client.createExperiment("artifacts");
  const { info: { run_id: id } } = await client.createRun(experiment);
  await client.logText(id, "hello from a run", "reports/summary.txt");
  assert.equal(new TextDecoder().decode(await client.downloadArtifact(id, "reports/summary.txt")), "hello from a run");
  const files = await client.listArtifacts(id, "reports");
  assert.deepEqual(files.items.map((file) => file.path), ["reports/summary.txt"]);
  const run = await client.getRun(id);
  const byUri = await client.listArtifactsByUri(run.info.artifact_uri, "reports");
  assert.deepEqual(byUri.items.map((file) => file.path), ["reports/summary.txt"]);
  const proxyPath = `${run.info.artifact_uri}/reports`;
  const response = await fetch(`${uri}/api/2.0/mlflow-artifacts/artifacts?path=${encodeURIComponent(proxyPath)}`);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).files.map((file) => file.path), ["summary.txt"]);
});

test("multipart uploads accept both MLflow header maps and legacy header arrays", async () => {
  const experiment = await client.createExperiment("multipart headers");
  const { info: { run_id: id } } = await client.createRun(experiment);
  const data = new Blob(["multipart content"]);
  await client.uploadArtifactMultipart(id, "reports/map.txt", data, { partSizeBytes: 3 });
  const legacy = new MlflowClient({
    trackingUri: uri,
    fetchImpl: async (url, options) => {
      const response = await fetch(url, options);
      if (!String(url).includes("/mpu/create/") || !response.ok) return response;
      const body = await response.json();
      for (const credential of body.credentials) {
        credential.headers = Object.entries(credential.headers).map(([key, value]) => ({ key, value }));
      }
      return Response.json(body);
    },
  });
  await legacy.uploadArtifactMultipart(id, "reports/legacy.txt", data, { partSizeBytes: 3 });
  for (const path of ["reports/map.txt", "reports/legacy.txt"]) {
    assert.equal(new TextDecoder().decode(await client.downloadArtifact(id, path)), "multipart content");
  }
});

test("deleted runs can be restored and retain their data", async () => {
  const experiment = await client.createExperiment("lifecycle");
  const { info: { run_id: id } } = await client.createRun(experiment);
  await client.logParam(id, "seed", 42);
  await client.deleteRun(id);
  assert.equal((await client.getRun(id)).info.lifecycle_stage, "deleted");
  await assert.rejects(client.logParam(id, "extra", "value"));
  await client.restoreRun(id);
  const restored = await client.getRun(id);
  assert.equal(restored.info.lifecycle_stage, "active");
  assert.equal(restored.data.params[0].value, "42");
});

test("nested traces retain span and run linkage with assessments", async () => {
  const experiment = await client.createExperiment("tracing");
  let traceId;
  let runId;
  await client.withRun(experiment, { logSystemMetrics: false }, async (run) => {
    runId = run.info.run_id;
    await client.withTrace(experiment, { name: "request", inputs: { question: "hello" }, failOnExportError: true }, async (trace) => {
      traceId = trace.traceId;
      return await trace.span("retrieve", { query: "hello" }, async () => "world", {
        links: [{ traceId: "1234567890abcdef1234567890abcdef", spanId: "1234567890abcdef" }],
      });
    });
  });
  const trace = await client.getTrace(traceId);
  assert.deepEqual(trace.spans.map((span) => span.name).sort(), ["request", "retrieve"]);
  const child = trace.spans.find((span) => span.name === "retrieve");
  assert.equal(child.links[0].traceId, "1234567890abcdef1234567890abcdef");
  assert.equal(child.links[0].spanId, "1234567890abcdef");
  const wire = await (await fetch(`${uri}/api/3.0/mlflow/traces/get?trace_id=${traceId}`)).json();
  const wireChild = wire.trace.spans.find((span) => span.name === "retrieve");
  assert.equal(Buffer.from(wireChild.traceId, "base64").toString("hex"), traceId.slice(3));
  assert.equal(Buffer.from(wireChild.links[0].spanId, "base64").toString("hex"), "1234567890abcdef");
  assert.equal((await client.batchGetTraces([traceId]))[0].spans.find((span) => span.name === "retrieve").links[0].spanId, "1234567890abcdef");
  assert.equal(trace.trace_info.trace_metadata["mlflow.sourceRun"], runId);
  const assessment = await client.createAssessment({
    trace_id: traceId,
    assessment_name: "helpful",
    source: { source_type: "CODE", source_id: "integration" },
    feedback: { value: true },
  });
  assert.equal((await client.getAssessment(traceId, assessment.assessment_id)).feedback.value, true);
  await client.deleteAssessment(traceId, assessment.assessment_id);
});

test("repeated trace creation merges metadata within the same experiment", async () => {
  const experiment = await client.createExperiment("trace retries");
  const other = await client.createExperiment("other trace retries");
  const traceId = `tr-${randomUUID().replaceAll("-", "")}`;
  const options = { traceId, experimentId: experiment, requestTime: "2026-01-01T00:00:00.000Z" };
  await Promise.all([
    client.startTraceV3({ ...options, traceMetadata: { first: "one", "mlflow.traceName": "original" } }),
    client.startTraceV3({ ...options, traceMetadata: { second: "two" } }),
  ]);
  const info = await client.getTraceInfo(traceId);
  assert.equal(info.trace_metadata.first, "one");
  assert.equal(info.trace_metadata.second, "two");
  assert.equal(info.trace_metadata["mlflow.traceName"], "original");
  await assert.rejects(client.startTraceV3({ ...options, experimentId: other }));
  assert.equal((await client.getTraceInfo(traceId)).trace_location.mlflow_experiment.experiment_id, experiment);
});

test("artifact-backed traces can be read individually and in searches", async () => {
  const experiment = await client.createExperiment("artifact traces");
  const traceId = `tr-${randomUUID().replaceAll("-", "")}`;
  const pending = await client.startTraceV3({ traceId, experimentId: experiment, requestTime: new Date().toISOString() });
  assert.deepEqual((await client.getTrace(traceId, { allowPartial: true })).spans, []);
  assert.deepEqual((await client.searchTraces({ experimentIds: [experiment] })).items, []);
  assert.equal((await client.searchTraces({ experimentIds: [experiment], includeSpans: false })).items[0].trace_info.trace_id, traceId);
  const location = pending.trace_info.tags["mlflow.artifactLocation"];
  const url = `${uri}/api/2.0/mlflow-artifacts/artifacts/${location.slice("mlflow-artifacts:/".length)}/traces.json`;
  const span = {
    trace_id: Buffer.from(traceId.slice(3), "hex").toString("base64"),
    span_id: Buffer.from("1234567890abcdef", "hex").toString("base64"),
    parent_span_id: null,
    name: "saved",
    kind: "SPAN_KIND_INTERNAL",
    start_time_unix_nano: "1797354271330000123",
    end_time_unix_nano: "1797354271330000456",
    attributes: { "mlflow.traceRequestId": JSON.stringify(traceId) },
    status: { code: "STATUS_CODE_OK" },
  };
  assert.equal((await fetch(url, {
    method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify({ spans: [span] }).replace(/"(1797354271330000(?:123|456))"/g, "$1"),
  })).status, 200);
  const wire = await (await fetch(`${uri}/api/3.0/mlflow/traces/get?trace_id=${traceId}`)).json();
  assert.equal(wire.trace.spans[0].startTimeUnixNano, "1797354271330000123");
  for (const trace of [await client.getTrace(traceId), ...(await client.batchGetTraces([traceId])),
    ...(await client.searchTraces({ experimentIds: [experiment] })).items]) {
    assert.equal(trace.spans[0].spanId, "1234567890abcdef");
    assert.equal(trace.spans[0].startTimeUnixNano, "1797354271330000123");
  }
});

test("OTLP JSON ingestion preserves numeric nanosecond timestamps", async () => {
  const experiment = await client.createExperiment("nanosecond traces");
  const traceId = randomUUID().replaceAll("-", "");
  const payload = `{"resourceSpans":[{"scopeSpans":[{"spans":[{
    "traceId":"${traceId}","spanId":"1234567890abcdef","name":"precise",
    "startTimeUnixNano":1797354271330000123,"endTimeUnixNano":1797354271330000456
  }]}]}]}`;
  const response = await fetch(`${uri}/v1/traces`, {
    method: "POST", headers: { "content-type": "application/json", "x-mlflow-experiment-id": experiment }, body: payload,
  });
  assert.equal(response.status, 200);
  const span = (await client.getTrace(`tr-${traceId}`)).spans[0];
  assert.equal(span.startTimeUnixNano, "1797354271330000123");
  assert.equal(span.endTimeUnixNano, "1797354271330000456");
});

test("concurrent scoped runs keep their own metrics and finalize on failure", async () => {
  const experiment = await client.createExperiment("scoped runs");
  const ids = [];
  const results = await Promise.allSettled([0, 1, 2].map((index) =>
    client.withRun(experiment, { logSystemMetrics: false }, async (run) => {
      ids[index] = run.info.run_id;
      await client.logMetric("index", index);
      if (index === 1) throw new Error("expected failure");
    }),
  ));
  assert.deepEqual(results.map((result) => result.status), ["fulfilled", "rejected", "fulfilled"]);
  for (const [index, id] of ids.entries()) {
    const run = await client.getRun(id);
    assert.equal(run.info.status, index === 1 ? "FAILED" : "FINISHED");
    assert.equal(run.data.metrics.find((metric) => metric.key === "index").value, index);
  }
});

test("parallel fluent logging shares the implicitly started run", async () => {
  fluent.configureMlflow({ trackingUri: uri });
  const experiment = await fluent.setExperiment("implicit run");
  await Promise.all([fluent.logMetric("a", 1), fluent.logMetric("b", 2), fluent.logMetric("c", 3)]);
  const active = await fluent.activeRun();
  assert.ok(active);
  assert.deepEqual(active.data.metrics.map((metric) => metric.key).sort(), ["a", "b", "c"]);
  await fluent.endRun();
  const runs = await client.searchRuns({ experimentIds: [experiment.experiment_id] });
  assert.equal(runs.items.length, 1);
  assert.equal(runs.items[0].info.status, "FINISHED");
});

test("nested runs restore the parent after ending", async () => {
  const experiment = await client.createExperiment("nested runs");
  const parent = await client.startRun({ experimentId: experiment, logSystemMetrics: false });
  const child = await client.startRun({ experimentId: experiment, nested: true, logSystemMetrics: false });
  assert.equal(client.getActiveRunId(), child.info.run_id);
  assert.equal((await client.getParentRun(child.info.run_id)).info.run_id, parent.info.run_id);
  await client.endRun();
  assert.equal(client.getActiveRunId(), parent.info.run_id);
  await client.endRun();
  assert.equal(client.getActiveRunId(), undefined);
});

test("authenticated servers preserve tracking data across restarts", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "mlflow-restart-test-"));
  const options = {
    port: 0,
    databasePath: join(root, "tracking.db"),
    artifactRoot: join(root, "artifacts"),
    auth: { token: "test-token" },
  };
  let instance;
  context.after(async () => {
    await instance?.close();
    await rm(root, { recursive: true, force: true });
  });
  instance = createMlflowServer(options);
  let address = await instance.listen();
  assert.equal((await fetch(`${address}/health`)).status, 200);
  assert.equal((await fetch(`${address}/api/2.0/mlflow/experiments/get?experiment_id=0`)).status, 401);
  let authenticated = new MlflowClient({ trackingUri: address, token: "test-token" });
  const experiment = await authenticated.createExperiment("persistent");
  const { info: { run_id: id } } = await authenticated.createRun(experiment);
  await authenticated.logText(id, "saved", "report.txt");
  await authenticated.uploadArtifactMultipart(id, "multipart.txt", new Blob(["authenticated"]), { partSizeBytes: 3 });
  assert.equal(new TextDecoder().decode(await authenticated.downloadArtifact(id, "multipart.txt")), "authenticated");
  await instance.close();
  instance = undefined;
  instance = createMlflowServer(options);
  address = await instance.listen();
  authenticated = new MlflowClient({ trackingUri: address, token: "test-token" });
  assert.equal((await authenticated.getRun(id)).info.experiment_id, experiment);
  assert.equal(new TextDecoder().decode(await authenticated.downloadArtifact(id, "report.txt")), "saved");
});

test("the official Python client can track and retrieve a run", {
  skip: process.env.MLFLOW_REFERENCE_PYTHON === undefined,
}, async () => {
  const experiment = await client.createExperiment("cross-language traces");
  let typescriptTraceId;
  await client.withTrace(experiment, { name: "typescript root", failOnExportError: true }, async (trace) => {
    typescriptTraceId = trace.traceId;
    await trace.span("typescript child", {}, async () => "done");
  });
  const { stdout } = await promisify(execFile)(
    process.env.MLFLOW_REFERENCE_PYTHON,
    [fileURLToPath(new URL("./python_interop.py", import.meta.url))],
    {
      env: { ...process.env, MLFLOW_TRACKING_URI: uri, MLFLOW_TS_TRACE_ID: typescriptTraceId },
      timeout: 60_000,
    },
  );
  const runId = stdout.match(/^RUN_ID=(.+)$/m)?.[1];
  assert.ok(runId);
  const run = await client.getRun(runId);
  assert.equal(run.info.status, "FINISHED");
  assert.equal(run.data.metrics.find((metric) => metric.key === "loss").value, 0.2);
  assert.equal(new TextDecoder().decode(await client.downloadArtifact(runId, "reports/result.txt")), "hello");
  const traceId = stdout.match(/^TRACE_ID=(.+)$/m)?.[1];
  assert.ok(traceId);
  const trace = await client.getTrace(traceId);
  assert.deepEqual(trace.spans.map((span) => span.name).sort(), ["answer", "request"]);
  await assert.rejects(client.setTraceTag(traceId, "mlflow.artifactLocation", "file:///tmp/example"));
});

test("registry lifecycle preserves version history and serializes creation", async () => {
  const experiment = await client.createExperiment("registry lifecycle");
  const run = await client.createRun(experiment);
  const runId = run.info.run_id;
  const name = "lifecycle model";
  const source = `runs:/${runId}/model`;
  await client.createRegisteredModel(name);
  const versions = await Promise.all(Array.from({ length: 12 }, (_, index) =>
    client.createModelVersion(name, source, { runId, tags: [{ key: "index", value: String(index) }] }),
  ));
  assert.deepEqual(versions.map((v) => Number(v.version)).sort((a, b) => a - b),
    Array.from({ length: 12 }, (_, index) => index + 1));
  await client.transitionModelVersionStage(name, "1", "production");
  await client.transitionModelVersionStage(name, "2", "PrOdUcTiOn", true);
  assert.equal((await client.getModelVersion(name, "1")).current_stage, "Archived");
  assert.deepEqual((await client.getLatestModelVersions(name, ["pRoDuCtIoN"])).map((v) => v.version), ["2"]);
  await assert.rejects(client.transitionModelVersionStage(name, "2", "unknown"));
  await assert.rejects(client.transitionModelVersionStage(name, "2", "Archived", true));
  await client.setRegisteredModelAlias(name, "champion", "12");
  await client.deleteModelVersion(name, "12");
  await assert.rejects(client.getModelVersion(name, "12"));
  await assert.rejects(client.getModelVersionByAlias(name, "champion"));
  await assert.rejects(client.setRegisteredModelAlias(name, "champion", "12"));
  await client.deleteRegisteredModelAlias(name, "champion");
  await client.deleteRegisteredModelTag(name, "missing");
  await client.deleteModelVersionTag(name, "1", "missing");
  assert.equal((await client.getModelVersionByAlias(name, "latest")).version, "11");
  assert.equal((await client.createModelVersion(name, source, { runId })).version, "13");
  assert.ok(!(await client.searchModelVersions({ filter: `name = '${name}'` })).items.some((v) => v.version === "12"));
  const database = new Database(join(directory, "tracking.db"), { readonly: true });
  try {
    const deleted = database.prepare("SELECT * FROM model_versions WHERE name = ? AND version = 12").get(name);
    assert.equal(deleted.current_stage, "Deleted_Internal");
    assert.equal(deleted.source, "REDACTED-SOURCE-PATH");
    assert.equal(deleted.run_id, "REDACTED-RUN-ID");
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM model_version_tags WHERE version_id = ?")
      .get(deleted.version_id).count, 1);
  } finally {
    database.close();
  }
  await client.deleteRegisteredModel(name);
  await client.createRegisteredModel(name);
  assert.equal((await client.createModelVersion(name, source, { runId })).version, "1");
});

test("copied model versions keep their source and snapshot the download location", async () => {
  const experiment = await client.createExperiment("registry sources");
  const first = (await client.createRun(experiment)).info.run_id;
  const second = (await client.createRun(experiment)).info.run_id;
  await client.logText(first, "first model", "model/data.txt");
  await client.logText(second, "second model", "model/data.txt");
  await client.createRegisteredModel("source model");
  await client.createRegisteredModel("copied model");
  const firstSource = `runs:/${first}/model`;
  await client.createModelVersion("source model", firstSource, { runId: first });
  await client.createModelVersion("source model", `runs:/${second}/model`, { runId: second });
  await client.setRegisteredModelAlias("source model", "champion", "1");
  const source = "models:/source model@champion";
  const copy = await client.createModelVersion("copied model", source, { runId: first });
  assert.equal(copy.source, source);
  assert.equal(await client.getModelVersionDownloadUri("copied model", copy.version), firstSource);
  await client.setRegisteredModelAlias("source model", "champion", "2");
  await client.deleteRegisteredModel("source model");
  assert.equal(new TextDecoder().decode(await client.downloadModelVersionArtifact("copied model", copy.version, "data.txt")), "first model");
});

test("logged model sources retain their URI and resolve artifacts with or without a model ID", async () => {
  const experiment = await client.createExperiment("logged registry sources");
  const logged = await client.createLoggedModel(experiment, { name: "logged source" });
  const modelId = logged.info.model_id;
  await client.uploadLoggedModelArtifact(modelId, "data.txt", new Blob(["logged model"]));
  await client.createRegisteredModel("logged registry model");
  const source = `models:/${modelId}`;
  for (const options of [{}, { modelId }]) {
    const version = await client.createModelVersion("logged registry model", source, options);
    assert.equal(version.source, source);
    assert.equal(await client.getModelVersionDownloadUri(version.name, version.version), logged.info.artifact_uri);
    assert.equal(new TextDecoder().decode(await client.downloadModelVersionArtifact(version.name, version.version, "data.txt")), "logged model");
  }
});

test("tracking and registry behavior match the reference SQLite store", {
  skip: process.env.MLFLOW_REFERENCE_PYTHON === undefined || process.env.MLFLOW_REFERENCE_STORE !== "1",
}, async () => {
  await promisify(execFile)(
    process.env.MLFLOW_REFERENCE_PYTHON,
    [fileURLToPath(new URL("./python_store_compare.py", import.meta.url))],
    {
      env: { ...process.env, MLFLOW_TRACKING_URI: uri },
      timeout: 180_000,
    },
  );
});
