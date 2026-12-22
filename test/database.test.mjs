import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import Database from "better-sqlite3";
import { MlflowClient } from "../dist/client.js";
import { createMlflowServer } from "../dist/server/app.js";

test("a failed database initialization rejects server startup cleanly", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "mlflow-init-test-"));
  const databasePath = join(directory, "tracking.db");
  const database = new Database(databasePath);
  database.exec("CREATE TABLE runs (unexpected TEXT)");
  database.close();
  const server = createMlflowServer({ port: 0, databasePath, artifactRoot: join(directory, "artifacts") });
  context.after(async () => {
    await server.close().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  });
  await assert.rejects(server.listen());
});

test("remote database schemes use a persistent webhook key file", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "mlflow-key-test-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const script = `
    import assert from 'node:assert/strict';
    import { readdirSync } from 'node:fs';
    import { WebhookSecretVault } from ${JSON.stringify(new URL("../dist/server/webhooks.js", import.meta.url).href)};
    const schemes = ['postgres', 'postgresql', 'mysql', 'mssql', 'mssql+tedious'];
    const encrypted = new WebhookSecretVault('postgres://host/db').encrypt('example');
    for (const scheme of schemes) {
      assert.equal(new WebhookSecretVault(scheme + '://host/db').decrypt(encrypted), 'example');
    }
    assert.deepEqual(readdirSync('.'), ['mlflow-webhook-key']);
  `;
  await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], { cwd: directory });
});

test("existing registries gain download locations on restart", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "mlflow-registry-migration-"));
  const options = { port: 0, databasePath: join(directory, "tracking.db"), artifactRoot: join(directory, "artifacts") };
  let server = createMlflowServer(options);
  context.after(async () => {
    await server?.close();
    await rm(directory, { recursive: true, force: true });
  });
  let client = new MlflowClient({ trackingUri: await server.listen() });
  await client.createRegisteredModel("legacy");
  const source = "s3://example-bucket/model";
  await client.createModelVersion("legacy", source);
  await server.close();
  server = undefined;
  const database = new Database(options.databasePath);
  try {
    database.exec("ALTER TABLE model_versions DROP COLUMN storage_location");
  } finally {
    database.close();
  }
  server = createMlflowServer(options);
  client = new MlflowClient({ trackingUri: await server.listen() });
  assert.equal(await client.getModelVersionDownloadUri("legacy", "1"), source);
  assert.equal((await client.createModelVersion("legacy", "models:/legacy/1")).source, "models:/legacy/1");
  assert.equal(await client.getModelVersionDownloadUri("legacy", "2"), source);
});

for (const [name, variable] of [
  ["PostgreSQL", "MLFLOW_TEST_POSTGRES_URI"],
  ["MySQL", "MLFLOW_TEST_MYSQL_URI"],
  ["SQL Server", "MLFLOW_TEST_MSSQL_URI"],
]) {
  test(`${name} tracking and restart`, { skip: process.env[variable] === undefined }, async (context) => {
    const directory = await mkdtemp(join(tmpdir(), "mlflow-backend-test-"));
    const scorerName = `online-${randomUUID()}`;
    const options = {
      port: 0,
      backendStoreUri: process.env[variable],
      artifactRoot: join(directory, "artifacts"),
      webhookSecretKeyPath: join(directory, "webhook-key"),
      onlineScoringIntervalMs: 600_000,
      onlineScoringCompletionBufferMs: 0,
      issueDetector: () => [],
      onlineScorers: [{ experimentId: "0", name: scorerName, score: () => 0.75 }],
    };
    let server;
    context.after(async () => {
      await server?.close();
      await rm(directory, { recursive: true, force: true });
    });
    server = createMlflowServer(options);
    let client = new MlflowClient({ trackingUri: await server.listen() });
    assert.equal((await client.getExperiment("0")).name, "Default");
    const experiment = await client.createExperiment(`backend check ${randomUUID()}`);
    const { info: { run_id: id } } = await client.createRun(experiment);
    const metric = { key: "score", value: 2, timestamp: 100, step: 1 };
    await client.logBatch(id, {
      metrics: [metric, metric],
      params: [{ key: "group", value: "Blue" }],
      tags: [{ key: "color", value: "Blue" }],
    });
    assert.equal((await client.getMetricHistory(id, "score")).items.length, 1);
    assert.equal((await client.searchRuns({
      experimentIds: [experiment],
      filter: "params.group LIKE 'B%'",
      orderBy: ["metrics.score ASC"],
    })).items.length, 1);
    assert.equal((await client.searchRuns({
      experimentIds: [experiment],
      filter: "params.group LIKE 'b%'",
    })).items.length, 0);
    assert.equal((await client.searchRuns({
      experimentIds: [experiment],
      filter: "params.group ILIKE 'b%'",
    })).items.length, 1);
    await Promise.all(Array.from({ length: 6 }, () => client.logBatch(id, { metrics: [metric] })));
    assert.equal((await client.getMetricHistory(id, "score")).items.length, 1);
    await client.logBatch(id, {
      metrics: Array.from({ length: 6 }, (_, step) => ({ key: "chart", value: step, timestamp: 100, step })),
    });
    assert.deepEqual((await client.getMetricHistoryBulkInterval([id], "chart", { maxResults: 4 }))
      .map((point) => point.value), [0, 2, 4, 5]);
    assert.deepEqual((await client.getMetricHistoryBulkInterval([id], "chart", {
      maxResults: 2, startStep: 1, endStep: 4,
    })).map((point) => point.value), [1, 4]);
    const points = Array.from({ length: 165 }, (_, step) => ({ key: "chunks", value: step, timestamp: 100, step }));
    await client.logBatch(id, { metrics: points });
    await client.logBatch(id, { metrics: points.slice().reverse() });
    assert.equal((await client.getMetricHistory(id, "chunks")).items.length, points.length);
    const writes = await Promise.allSettled(Array.from({ length: 6 }, (_, index) =>
      client.logParam(id, "contended", String(index)),
    ));
    assert.equal(writes.filter((result) => result.status === "fulfilled").length, 1);
    await assert.rejects(client.logParam(id, "group", "red"));
    await client.logText(id, "saved", "reports/result.txt");
    let traceId;
    await client.withTrace(experiment, { name: "database trace", failOnExportError: true }, async (trace) => {
      traceId = trace.traceId;
      return "done";
    });
    await client.setTraceTag(traceId, "notes", "x".repeat(1000));
    assert.equal((await client.getTrace(traceId)).trace_info.tags.notes.length, 1000);
    await client.createAssessment({ trace_id: traceId, assessment_name: "quality", source: { source_type: "CODE", source_id: "quality" }, feedback: { value: 0.75 } });
    let indexedTraceId;
    await client.withTrace(experiment, { name: "indexed trace", failOnExportError: true }, async (trace) => {
      indexedTraceId = trace.traceId;
      await trace.span("search", {}, async () => "done", { type: "RETRIEVER", attributes: {
        "custom.region": "eu", "session.id": "shared-session",
        "mlflow.chat.tokenUsage": JSON.stringify({ input_tokens: 8, output_tokens: 2, total_tokens: 10 }),
      } });
    });
    assert.equal((await client.searchTraces({ experimentIds: [experiment], filter: "feedback.quality > 0.5", includeSpans: false })).items[0].trace_info.trace_id, traceId);
    assert.equal((await client.searchTraces({ experimentIds: [experiment], filter: "span.attributes.`custom.region` = 'eu' AND span.type = 'RETRIEVER'", orderBy: ["tags.notes ASC"], includeSpans: false })).items.length, 1);
    const usage = await client.queryTraceMetrics({ experimentIds: [experiment], viewType: "TRACES", metricName: "total_tokens", aggregations: [{ aggregation_type: "SUM" }] });
    assert.equal(usage.items[0].values.SUM, 10);
    assert.deepEqual(JSON.parse((await client.getTraceInfo(indexedTraceId)).trace_metadata["mlflow.trace.tokenUsage"]), {
      input_tokens: 8, output_tokens: 2, total_tokens: 10,
    });
    const sessions = await client.queryTraceMetrics({ experimentIds: [experiment], viewType: "TRACES", metricName: "session_count", aggregations: [{ aggregation_type: "COUNT" }] });
    assert.equal(sessions.items[0].values.COUNT, 1);
    const scorer = await client.registerScorer("0", scorerName, "{}");
    const config = await client.upsertOnlineScoringConfig("0", scorerName, 1);
    assert.deepEqual(await client.getOnlineScoringConfigs([scorer.scorer_id]), [config]);
    let scoredTrace;
    await client.withTrace("0", { name: "online score", failOnExportError: true }, async (trace) => {
      scoredTrace = trace.traceId;
    });
    await server.runOnlineScoringOnce();
    assert.equal((await client.getTrace(scoredTrace)).trace_info.assessments[0].feedback.value, 0.75);
    const [invocation] = await client.invokeScorer({
      experimentId: "0", serializedScorer: "{}", scorerName, scorerVersion: scorer.scorer_version, traceIds: [scoredTrace],
    });
    let invocationJob;
    for (let attempt = 0; attempt < 200; attempt++) {
      invocationJob = await client.getJob(invocation.job_id);
      if (invocationJob.status === "SUCCEEDED") break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(invocationJob.status, "SUCCEEDED");
    assert.equal(invocationJob.result[scoredTrace].assessments[0].feedback.value, 0.75);
    const evaluation = await client.invokeGenaiEvaluation({
      experimentId: "0", traceIds: [scoredTrace], serializedScorers: [JSON.stringify({ name: scorerName })], scorerVersions: [scorer.scorer_version],
    });
    let evaluationJob;
    for (let attempt = 0; attempt < 200; attempt++) {
      evaluationJob = await client.getJob(evaluation.job_id);
      if (evaluationJob.status === "SUCCEEDED" || evaluationJob.status === "FAILED") break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(evaluationJob.status, "SUCCEEDED", evaluationJob.error_message ?? undefined);
    assert.equal((await client.getRun(evaluation.run_id)).data.metrics.find((item) => item.key === scorerName + "/mean").value, 0.75);
    const detection = await client.detectIssues({ experimentId: "0", model: "trace-errors", traceIds: [scoredTrace] });
    let detectionRun;
    for (let attempt = 0; attempt < 200; attempt++) {
      detectionRun = await client.getIssueDetectionRun(detection.run_id);
      if (detectionRun.status !== "running") break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(detectionRun.status, "succeeded", detectionRun.error_message);
    const scheduleKey = "mlflow.issueDetection.schedule";
    const stateKey = "mlflow.issueDetection.scheduleState";
    await server.store.setIssueScheduleAuthorization(experiment, "first", '{"kind":"server"}');
    await server.store.setIssueScheduleAuthorization(experiment, "second", '{"kind":"native-user","username":"editor"}');
    assert.equal(await server.store.getIssueScheduleAuthorization(experiment, "first"), undefined);
    assert.equal(await server.store.getIssueScheduleAuthorization(experiment, "second"), '{"kind":"native-user","username":"editor"}');
    const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    await client.setExperimentTag(experiment, scheduleKey, JSON.stringify({ version: 1, cadence: "hourly", timezone: "UTC", fireTime: "00:00" }));
    await client.setExperimentTag(experiment, stateKey, JSON.stringify({ version: 1, lastFireTimeMs: hour - 3_600_000, timing: "hourly|00:00|0|UTC" }));
    await server.runTaggedIssueSchedulesOnce("default", hour + 3_600_000 + 1000);
    const scheduleState = JSON.parse((await client.getExperiment(experiment)).tags.find((tag) => tag.key === stateKey).value);
    assert.ok(scheduleState.lastRunId);
    for (let attempt = 0; attempt < 200; attempt++) {
      const scheduled = await client.getIssueDetectionRun(scheduleState.lastRunId);
      if (scheduled.status === "succeeded") break;
      assert.equal(scheduled.status, "running");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await server.runTaggedIssueSchedulesOnce("default", hour + 3_600_000 + 1000);
    assert.ok((await client.getExperiment(experiment)).tags.some((tag) => tag.key === "mlflow.issueDetection.checkpoint"));
    const model = `backend registry ${randomUUID()}`;
    await client.createRegisteredModel(model);
    const versions = await Promise.all(Array.from({ length: 6 }, () =>
      client.createModelVersion(model, `runs:/${id}/model`, { runId: id, tags: [{ key: "team", value: "research" }] }),
    ));
    assert.deepEqual(versions.map((version) => Number(version.version)).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6]);
    await client.setRegisteredModelAlias(model, "champion", "6");
    await client.deleteModelVersion(model, "6");
    await assert.rejects(client.getModelVersionByAlias(model, "champion"));
    assert.equal((await client.createModelVersion(model, `runs:/${id}/model`, { runId: id })).version, "7");
    await client.deleteRegisteredModel(model);
    await server.close();
    server = undefined;
    server = createMlflowServer(options);
    client = new MlflowClient({ trackingUri: await server.listen() });
    assert.equal((await client.getRun(id)).info.experiment_id, experiment);
    assert.equal(new TextDecoder().decode(await client.downloadArtifact(id, "reports/result.txt")), "saved");
  });
}
