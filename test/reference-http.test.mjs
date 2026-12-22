import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MlflowClient } from "../dist/client.js";
import { runMlflowProject } from "../dist/projects.js";
import { createMlflowServer } from "../dist/server/app.js";

async function compareTraceFilters(clients) {
  const fixtures = [];
  for (const client of clients) {
    const experiment = await client.createExperiment("Trace filter comparison");
    const names = new Map();
    for (const [name, region, score] of [["alpha", "eu", 0.9], ["beta", "us", 0.4], ["gamma", "us", 0.1]]) {
      let traceId;
      await client.withTrace(experiment, { name, tags: { region, sort: name }, failOnExportError: true }, async (trace) => {
        traceId = trace.traceId;
        if (name !== "gamma") await trace.span("search", {}, async () => "ok", { type: name === "alpha" ? "RETRIEVER" : "LLM", attributes: { "custom.region": region } });
        if (name === "alpha") await trace.span("answer", {}, async () => "ok", { type: "LLM" });
      });
      names.set(traceId, name);
      await client.createAssessment({ trace_id: traceId, assessment_name: "score", source: { source_type: "CODE", source_id: "score" }, feedback: { value: score } });
      if (name === "alpha") await client.createAssessment({ trace_id: traceId, assessment_name: "answer", source: { source_type: "CODE", source_id: "answer" }, expectation: { value: "gold" } });
      if (name === "beta") await client.createAssessment({ trace_id: traceId, assessment_name: "issue-123", source: { source_type: "CODE", source_id: "issue" }, issue: { issue_name: "Failure" } });
    }
    fixtures.push({ experiment, names });
  }
  for (const [filter, orderBy] of [
    ["feedback.score >= 0.8"], ["feedback.score < 0.5"], ["expectation.answer = 'gold'"],
    ["expectation.answer IS NULL"], ["issue.id = 'issue-123'"], ["span.name = 'search' AND span.type = 'LLM'"],
    ["span.name IN ('search', 'answer') AND span.status = 'OK'"], ["trace.status IN ('OK', 'ERROR')"],
    ["span.attributes.`custom.region` LIKE '%eu%'"], ["span.attributes.`custom.region` = 'eu'"],
    ["feedback.score != '0.9'"], ["expectation.answer LIKE '%gold%'"],
    ["tags.region = 'us' AND feedback.score >= 0.3"], ["tags.region IS NOT NULL", ["tags.sort ASC"]],
  ]) {
    const results = [];
    for (let index = 0; index < clients.length; index += 1) {
      const { experiment, names } = fixtures[index];
      const page = await clients[index].searchTraces({ experimentIds: [experiment], filter, includeSpans: false, ...(orderBy ? { orderBy } : {}) });
      const matches = page.items.map((trace) => names.get(trace.trace_info.trace_id));
      results.push(orderBy ? matches : matches.sort());
    }
    if (filter === "span.attributes.`custom.region` = 'eu'") {
      // The reference currently compares a content pattern literally for equality.
      assert.deepEqual(results[1], ["alpha"]);
      assert.ok(results[0].length === 0 || results[0].join() === "alpha");
      continue;
    }
    assert.deepEqual(results[0], results[1], filter);
  }
}

async function compareTraceMetrics(clients) {
  const experiments = [];
  const traceMetadata = [];
  for (const client of clients) {
    const experiment = await client.createExperiment("Trace metrics comparison");
    experiments.push(experiment);
    for (const [name, input, output] of [["alpha", 10, 4], ["beta", 5, 2]]) {
      let traceId;
      const usage = (i, o) => JSON.stringify({ input_tokens: i, output_tokens: o, total_tokens: i + o, cache_read_input_tokens: 1 });
      await client.withTrace(experiment, {
        name, failOnExportError: true, tags: { region: name === "alpha" ? "eu" : "us" },
        attributes: { "mlflow.chat.tokenUsage": usage(input, output) },
      }, async (trace) => {
        traceId = trace.traceId;
        await trace.span("model", {}, async () => "ok", {
          type: "LLM", attributes: {
            "mlflow.chat.tokenUsage": usage(input, output),
            "mlflow.llm.model": "example", "mlflow.llm.provider": "provider",
            "mlflow.llm.cost": JSON.stringify({ input_cost: 0.1, output_cost: 0.2, total_cost: 0.3 }),
            "session.id": "shared-session",
          },
        });
        await trace.span("telemetry", {}, async () => "ok", {
          type: "UNKNOWN", attributes: { "gen_ai.operation.name": "chat", "gen_ai.response.model": "resolved", "gen_ai.request.model": "requested" },
        });
      });
      for (const [assessmentName, value] of [["score", input / 10], ["pass", true], ["answer", "yes"]]) {
        await client.createAssessment({ trace_id: traceId, assessment_name: assessmentName, source: { source_type: "CODE", source_id: "metrics" }, feedback: { value } });
      }
      await client.createAssessment({ trace_id: traceId, assessment_name: "expected", source: { source_type: "CODE", source_id: "metrics" }, expectation: { value: 0.5 } });
      if (name === "alpha") await client.createAssessment({ trace_id: traceId, assessment_name: "issue-123", source: { source_type: "CODE", source_id: "metrics" }, issue: { issue_name: "Failure" } });
      const metadata = (await client.getTraceInfo(traceId)).trace_metadata;
      traceMetadata.push({
        usage: JSON.parse(metadata["mlflow.trace.tokenUsage"] ?? "null"),
        cost: JSON.parse(metadata["mlflow.trace.cost"] ?? "null"),
        session: metadata["mlflow.trace.session"],
      });
    }
    let telemetryTrace;
    await client.withTrace(experiment, { name: "gamma", failOnExportError: true }, async (trace) => {
      telemetryTrace = trace.traceId;
      await trace.span("genai", {}, async () => "ok", { type: "UNKNOWN", attributes: {
        "gen_ai.operation.name": "chat", "gen_ai.response.model": "resolved", "gen_ai.provider.name": "provider",
        "gen_ai.usage.input_tokens": 7, "gen_ai.usage.output_tokens": 3, "gen_ai.usage.cache_read.input_tokens": 2,
        "mlflow.llm.cost": JSON.stringify({ input_cost: 0.1, output_cost: 0.2, total_cost: 0.3 }),
      } });
      await trace.span("openinference", {}, async () => "ok", { type: "UNKNOWN", attributes: {
        "openinference.span.kind": "LLM", "llm.token_count.prompt": 4, "llm.token_count.completion": 2,
      } });
    });
    const metadata = (await client.getTraceInfo(telemetryTrace)).trace_metadata;
    traceMetadata.push({
      usage: JSON.parse(metadata["mlflow.trace.tokenUsage"] ?? "null"),
      cost: JSON.parse(metadata["mlflow.trace.cost"] ?? "null"),
      session: metadata["mlflow.trace.session"],
    });
    let pricedTrace;
    await client.withTrace(experiment, { name: "priced", failOnExportError: true }, async (trace) => {
      pricedTrace = trace.traceId;
      await trace.span("priced model", {}, async () => "ok", { type: "LLM", attributes: {
        "gen_ai.response.model": "model", "gen_ai.provider.name": "acme", "gen_ai.usage.input_tokens": 100,
        "gen_ai.usage.output_tokens": 20, "gen_ai.usage.cache_read.input_tokens": 30,
        "gen_ai.usage.cache_write.input_tokens": 10,
      } });
    });
    const pricedMetadata = (await client.getTraceInfo(pricedTrace)).trace_metadata;
    traceMetadata.push({
      usage: JSON.parse(pricedMetadata["mlflow.trace.tokenUsage"] ?? "null"),
      cost: JSON.parse(pricedMetadata["mlflow.trace.cost"] ?? "null"),
      session: pricedMetadata["mlflow.trace.session"],
    });
  }
  assert.deepEqual(traceMetadata.slice(0, 4), traceMetadata.slice(4, 8));
  const queries = [
    ["TRACES", "trace_count", ["COUNT"], ["trace_name", "trace_status"]],
    ["TRACES", "session_count", ["COUNT"], []],
    ["TRACES", "input_tokens", ["SUM", "AVG"], ["trace_name"]],
    ["TRACES", "total_tokens", ["SUM"], []],
    ["TRACES", "cache_read_input_tokens", ["SUM"], []],
    ["TRACES", "total_tokens", ["SUM", { aggregation_type: "PERCENTILE", percentile_value: 50 }], [], ["trace.tag.region = 'eu'"]],
    ["SPANS", "span_count", ["COUNT"], ["span_type", "span_status"]],
    ["SPANS", "span_count", ["COUNT"], ["span_name"], ["span.type = 'LLM'"]],
    ["SPANS", "total_cost", ["SUM"], ["span_model_name", "span_model_provider"]],
    ["ASSESSMENTS", "assessment_count", ["COUNT"], ["assessment_name", "assessment_value"]],
    ["ASSESSMENTS", "assessment_value", ["AVG"], ["assessment_name"]],
    ["ASSESSMENTS", "assessment_count", ["COUNT"], ["assessment_name"], ["assessment.type = 'feedback'", "trace.status = 'OK'"]],
  ];
  const differences = [];
  for (const [viewType, metricName, aggregations, dimensions, filters] of queries) {
    const results = [];
    for (let index = 0; index < clients.length; index += 1) {
      const page = await clients[index].queryTraceMetrics({
        experimentIds: [experiments[index]], viewType, metricName, dimensions,
        ...(filters === undefined ? {} : { filters }),
        aggregations: aggregations.map((aggregation) => typeof aggregation === "string" ? { aggregation_type: aggregation } : aggregation),
      });
      results.push(page.items.map((point) => JSON.stringify({
        dimensions: Object.fromEntries(Object.entries(point.dimensions ?? {}).sort()),
        values: Object.fromEntries(Object.entries(point.values ?? {}).sort()),
      })).sort());
    }
    if (JSON.stringify(results[0]) !== JSON.stringify(results[1])) differences.push({ metricName, reference: results[0], local: results[1] });
  }
  assert.deepEqual(differences, []);
}

test("the TypeScript client works with the MLflow HTTP server", {
  skip: process.env.MLFLOW_REFERENCE_HTTP !== "1" || process.env.MLFLOW_REFERENCE_PYTHON === undefined,
  timeout: 300_000,
}, async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "mlflow-reference-http-"));
  const catalogDirectory = join(directory, "catalog");
  await mkdir(catalogDirectory);
  await writeFile(join(catalogDirectory, "acme.json"), JSON.stringify({ schema_version: "1", models: { model: { pricing: {
    input_per_million_tokens: 3, output_per_million_tokens: 15, cache_read_per_million_tokens: 0.3, cache_write_per_million_tokens: 3.75,
  } } } }));
  const previousCatalog = process.env.MLFLOW_MODEL_CATALOG_URI;
  process.env.MLFLOW_MODEL_CATALOG_URI = pathToFileURL(catalogDirectory).href;
  context.after(() => {
    if (previousCatalog === undefined) delete process.env.MLFLOW_MODEL_CATALOG_URI;
    else process.env.MLFLOW_MODEL_CATALOG_URI = previousCatalog;
  });
  const child = spawn(process.env.MLFLOW_REFERENCE_PYTHON, [
    fileURLToPath(new URL("./reference_http_server.py", import.meta.url)),
  ], {
    env: {
      ...process.env,
      MLFLOW_ENABLE_WORKSPACES: "false",
      _MLFLOW_SERVER_FILE_STORE: `sqlite:///${join(directory, "tracking.db")}`,
      _MLFLOW_SERVER_ARTIFACT_ROOT: "mlflow-artifacts:/",
      _MLFLOW_SERVER_ARTIFACT_DESTINATION: join(directory, "artifacts"),
      _MLFLOW_SERVER_SERVE_ARTIFACTS: "true",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (data) => { stderr = (stderr + data).slice(-8000); });
  const exited = once(child, "exit");
  context.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
    await rm(directory, { recursive: true, force: true });
  });
  const lines = createInterface({ input: child.stdout });
  const uri = await new Promise((resolve, reject) => {
    lines.on("line", (line) => {
      if (line.startsWith("REFERENCE_URI=")) resolve(line.slice("REFERENCE_URI=".length));
    });
    child.once("error", reject);
    child.once("exit", () => reject(new Error(`Reference server exited: ${stderr}`)));
  });
  for (let attempt = 0; ; attempt += 1) {
    try {
      if ((await fetch(`${uri}/health`)).ok) break;
    } catch { /* The listener may still be starting. */ }
    if (attempt >= 100) throw new Error(`Reference server did not start: ${stderr}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const client = new MlflowClient({ trackingUri: uri });
  const local = createMlflowServer({ port: 0, databasePath: join(directory, "local.db"), artifactRoot: join(directory, "local-artifacts") });
  try {
    const clients = [client, new MlflowClient({ trackingUri: await local.listen() })];
    await compareTraceFilters(clients);
    await compareTraceMetrics(clients);
  } finally {
    await local.close();
  }
  const experiment = await client.createExperiment("HTTP compatibility");
  assert.deepEqual((await client.searchTraces({ experimentIds: [experiment] })).items, []);
  assert.deepEqual((await client.searchRuns({ experimentIds: [experiment] })).items, []);
  const before = Date.now();
  const { info: { run_id: runId, start_time: startTime } } = await client.createRun(experiment, { runName: "reference" });
  assert.ok(startTime >= before && startTime <= Date.now());
  await client.logBatch(runId, {
    metrics: [{ key: "loss", value: 0.3, timestamp: 100, step: 1 }],
    params: [{ key: "seed", value: "42" }],
    tags: [{ key: "env", value: "dev" }],
  });
  assert.equal((await client.searchRuns({ experimentIds: [experiment], filter: "params.seed = '42'" })).items[0].info.run_id, runId);
  assert.equal((await client.getMetricHistory(runId, "loss")).items[0].value, 0.3);
  await client.logText(runId, "hello", "reports/result.txt");
  assert.equal(new TextDecoder().decode(await client.downloadArtifact(runId, "reports/result.txt")), "hello");
  let traceId;
  await client.withTrace(experiment, { name: "root", runId, failOnExportError: true }, async (trace) => {
    traceId = trace.traceId;
    await trace.span("child", { question: "hello" }, async () => "world");
  });
  for (const trace of [
    await client.getTrace(traceId),
    ...(await client.batchGetTraces([traceId])),
    ...(await client.searchTraces({ experimentIds: [experiment] })).items,
  ]) {
    const root = trace.spans.find((span) => span.name === "root");
    const child = trace.spans.find((span) => span.name === "child");
    assert.equal(root.traceId, traceId.slice(3));
    assert.equal(child.parentSpanId, root.spanId);
    assert.equal(typeof root.startTimeUnixNano, "string");
    assert.equal(root.status.code, 1);
  }
  const pendingId = `tr-${randomUUID().replaceAll("-", "")}`;
  const pending = await client.startTraceV3({
    traceId: pendingId,
    experimentId: experiment,
    requestTime: new Date().toISOString(),
    traceMetadata: { stage: "pending" },
  });
  assert.equal(pending.trace_info.trace_id, pendingId);
  assert.deepEqual(pending.spans, []);
  assert.equal((await client.getTraceInfo(pendingId)).trace_metadata.stage, "pending");
  assert.deepEqual((await client.getTrace(pendingId, { allowPartial: true })).spans, []);
  assert.ok(!(await client.searchTraces({ experimentIds: [experiment] })).items.some((trace) => trace.trace_info.trace_id === pendingId));
  const artifactLocation = pending.trace_info.tags["mlflow.artifactLocation"];
  const artifact = {
    spans: [{
      trace_id: Buffer.from(pendingId.slice(3), "hex").toString("base64"),
      span_id: Buffer.from("1234567890abcdef", "hex").toString("base64"),
      parent_span_id: null,
      name: "artifact span",
      kind: "SPAN_KIND_INTERNAL",
      start_time_unix_nano: "1797354271330000123",
      end_time_unix_nano: "1797354271330000456",
      attributes: { "mlflow.traceRequestId": JSON.stringify(pendingId) },
      status: { code: "STATUS_CODE_OK" },
    }],
  };
  const artifactUrl = `${uri}/api/2.0/mlflow-artifacts/artifacts/${artifactLocation.slice("mlflow-artifacts:/".length)}/traces.json`;
  assert.equal((await fetch(artifactUrl, {
    method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(artifact),
  })).status, 200);
  for (const trace of [await client.getTrace(pendingId), ...(await client.batchGetTraces([pendingId]))]) {
    assert.equal(trace.spans[0].name, "artifact span");
    assert.equal(trace.spans[0].spanId, "1234567890abcdef");
    assert.equal(trace.spans[0].startTimeUnixNano, "1797354271330000123");
  }
  assert.ok((await client.searchTraces({ experimentIds: [experiment] })).items.some((trace) =>
    trace.trace_info.trace_id === pendingId && trace.spans[0]?.name === "artifact span"));
  const model = await client.createRegisteredModel("reference model");
  const version = await client.createModelVersion(model.name, `runs:/${runId}/model`, { runId });
  await client.setRegisteredModelAlias(model.name, "champion", version.version);
  assert.equal((await client.getModelVersionByAlias(model.name, "champion")).version, version.version);

  const project = join(directory, "project");
  await mkdir(project);
  await writeFile(join(project, "MLproject"), 'entry_points:\n  main:\n    parameters:\n      seed: string\n    command: "node task.mjs {seed}"\n');
  await writeFile(join(project, "task.mjs"), `
    import { writeFileSync } from 'node:fs';
    writeFileSync('run-id', process.env.MLFLOW_RUN_ID);
  `);
  const resumedId = (await client.createRun(experiment)).info.run_id;
  await client.logParam(resumedId, "seed", "42");
  await client.updateRun(resumedId, { status: "FINISHED", endTime: Date.now() });
  const resumed = await runMlflowProject({ projectUri: project, trackingUri: uri, runId: resumedId, parameters: { seed: "42", extra: "yes" } });
  assert.equal(resumed.runId, resumedId);
  assert.equal(await readFile(join(project, "run-id"), "utf8"), resumedId);
  const resumedRun = await client.getRun(resumedId);
  assert.equal(resumedRun.info.status, "FINISHED");
  assert.equal(resumedRun.data.params.find((param) => param.key === "extra").value, "yes");

  const batchRunId = (await client.createRun(experiment)).info.run_id;
  await client.logBatch(batchRunId, {
    metrics: Array.from({ length: 1001 }, (_, step) => ({ key: "bulk", value: step, timestamp: 100, step })),
    params: Array.from({ length: 101 }, (_, i) => ({ key: `param-${i}`, value: String(i) })),
    tags: Array.from({ length: 101 }, (_, i) => ({ key: `tag-${i}`, value: String(i) })),
  });
  const batchRun = await client.getRun(batchRunId);
  assert.equal(batchRun.data.params.length, 101);
  assert.equal(batchRun.data.tags.filter(({ key }) => key.startsWith("tag-")).length, 101);
  assert.equal((await client.getMetricHistory(batchRunId, "bulk")).items.length, 1001);
});
