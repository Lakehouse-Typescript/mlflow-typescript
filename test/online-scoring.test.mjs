import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import { MlflowClient } from "../dist/client.js";
import { createMlflowServer } from "../dist/server/app.js";

test("online scoring persists configs and scores matching traces once across servers", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "mlflow-online-scoring-"));
  const calls = [];
  const options = {
    port: 0,
    databasePath: join(directory, "tracking.db"),
    artifactRoot: join(directory, "artifacts"),
    webhookSecretKeyPath: join(directory, "key"),
    onlineScoringIntervalMs: 600_000,
    onlineScoringCompletionBufferMs: 0,
    onlineScorers: [{
      experimentId: "0",
      name: "quality",
      score: async ({ traceId, trace, scorer, signal }) => {
        assert.equal(trace.trace_info.trace_id, traceId);
        assert.equal(scorer.scorer_name, "quality");
        assert.equal(signal.aborted, false);
        calls.push(traceId);
        await new Promise((resolve) => setTimeout(resolve, 30));
        return { value: true, rationale: "Accepted" };
      },
    }],
  };
  const first = createMlflowServer(options);
  let second;
  context.after(async () => {
    await second?.close();
    await first.close();
    await rm(directory, { recursive: true, force: true });
  });
  const client = new MlflowClient({ trackingUri: await first.listen() });
  const scorer = await client.registerScorer("0", "quality", "{}");
  await assert.rejects(client.upsertOnlineScoringConfig("0", "quality", 1.1));
  await assert.rejects(client.upsertOnlineScoringConfig("0", "quality", 1, "invalid filter"));
  const config = await client.upsertOnlineScoringConfig("0", "quality", 1, "tags.env = 'prod'");
  assert.deepEqual(await client.getOnlineScoringConfigs([scorer.scorer_id]), [config]);
  const ids = [];
  for (const env of ["prod", "dev"]) {
    await client.withTrace("0", { name: env, tags: { env }, failOnExportError: true }, async (trace) => {
      ids.push(trace.traceId);
    });
  }
  second = createMlflowServer(options);
  await second.listen();
  await Promise.all([first.runOnlineScoringOnce(), second.runOnlineScoringOnce()]);
  await first.runOnlineScoringOnce();
  assert.deepEqual(calls, [ids[0]]);
  const trace = await client.getTrace(ids[0]);
  assert.equal(trace.trace_info.assessments.length, 1);
  assert.equal(trace.trace_info.assessments[0].feedback.value, true);
  assert.equal(trace.trace_info.assessments[0].rationale, "Accepted");
  assert.equal((await client.getTrace(ids[1])).trace_info.assessments.length, 0);
  const disabled = await client.upsertOnlineScoringConfig("0", "quality", 0);
  assert.notEqual(disabled.online_scoring_config_id, config.online_scoring_config_id);
  await first.runOnlineScoringOnce();
  assert.equal(calls.length, 1);
  await client.deleteScorer("0", "quality");
  assert.deepEqual(await client.getOnlineScoringConfigs([scorer.scorer_id]), []);
});

test("online scoring retries failures and records the final error", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "mlflow-online-retry-"));
  let attempts = 0;
  const server = createMlflowServer({
    port: 0,
    databasePath: join(directory, "tracking.db"),
    artifactRoot: join(directory, "artifacts"),
    onlineScoringIntervalMs: 600_000,
    onlineScoringCompletionBufferMs: 0,
    onlineScorers: [{
      experimentId: "0",
      name: "failing",
      score: () => { attempts++; throw new Error("Scoring unavailable"); },
    }],
  });
  context.after(async () => {
    await server.close();
    await rm(directory, { recursive: true, force: true });
  });
  const client = new MlflowClient({ trackingUri: await server.listen() });
  await client.registerScorer("0", "failing", "{}");
  await client.upsertOnlineScoringConfig("0", "failing", 1);
  let traceId;
  await client.withTrace("0", { name: "request", failOnExportError: true }, async (trace) => { traceId = trace.traceId; });
  const db = new Database(join(directory, "tracking.db"));
  try {
    for (let i = 0; i < 3; i++) {
      await server.runOnlineScoringOnce();
      db.prepare("UPDATE online_scoring_tasks SET available_at = 0 WHERE state = 'pending'").run();
    }
    assert.equal(attempts, 3);
    const assessment = (await client.getTrace(traceId)).trace_info.assessments[0];
    assert.equal(assessment.feedback.error.error_code, "SCORER_ERROR");
    assert.equal(assessment.feedback.error.error_message, "Scoring unavailable");
    await server.runOnlineScoringOnce();
    assert.equal(attempts, 3);
  } finally {
    db.close();
  }
});

test("online scoring validates unconfigured scorers and permits disabling them", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "mlflow-online-config-"));
  const server = createMlflowServer({ port: 0, databasePath: join(directory, "tracking.db"), artifactRoot: directory });
  context.after(async () => {
    await server.close();
    await rm(directory, { recursive: true, force: true });
  });
  const client = new MlflowClient({ trackingUri: await server.listen() });
  await client.registerScorer("0", "custom", "{}");
  await assert.rejects(client.upsertOnlineScoringConfig("0", "custom", 0.5));
  assert.equal((await client.upsertOnlineScoringConfig("0", "custom", 0)).sample_rate, 0);
  await assert.rejects(client.upsertOnlineScoringConfig("0", "missing", 0));
  await client.registerScorer("0", "gateway", JSON.stringify({
    instructions_judge_pydantic_data: { model: "gateway:/judge" },
  }));
  assert.equal((await client.upsertOnlineScoringConfig("0", "gateway", 0.25)).sample_rate, 0.25);
});

test("a failing configuration does not prevent other scorers from running", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "mlflow-online-isolation-"));
  const server = createMlflowServer({
    port: 0,
    databasePath: join(directory, "tracking.db"),
    artifactRoot: join(directory, "artifacts"),
    onlineScoringIntervalMs: 600_000,
    onlineScoringCompletionBufferMs: 0,
    onlineScorers: [
      { experimentId: "0", name: "broken", score: () => false },
      { experimentId: "0", name: "working", score: () => true },
    ],
  });
  context.after(async () => {
    await server.close();
    await rm(directory, { recursive: true, force: true });
  });
  const client = new MlflowClient({ trackingUri: await server.listen() });
  await client.registerScorer("0", "broken", "{}");
  await client.registerScorer("0", "working", "{}");
  const broken = await client.upsertOnlineScoringConfig("0", "broken", 1);
  await client.upsertOnlineScoringConfig("0", "working", 1);
  let traceId;
  await client.withTrace("0", { name: "request", failOnExportError: true }, async (trace) => { traceId = trace.traceId; });
  const db = new Database(join(directory, "tracking.db"));
  try {
    db.prepare("UPDATE online_scoring_configs SET filter_string = ? WHERE config_id = ?")
      .run("invalid filter", broken.online_scoring_config_id);
  } finally {
    db.close();
  }
  await assert.rejects(server.runOnlineScoringOnce(), AggregateError);
  const assessments = (await client.getTrace(traceId)).trace_info.assessments;
  assert.equal(assessments.length, 1);
  assert.equal(assessments[0].assessment_name, "working");
});

test("completion buffering excludes recent and run-linked traces", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "mlflow-online-buffer-"));
  const server = createMlflowServer({
    port: 0,
    databasePath: join(directory, "tracking.db"),
    artifactRoot: join(directory, "artifacts"),
    onlineScoringIntervalMs: 600_000,
    onlineScoringCompletionBufferMs: 60_000,
    onlineScorers: [{ experimentId: "0", name: "quality", score: () => true }],
  });
  context.after(async () => {
    await server.close();
    await rm(directory, { recursive: true, force: true });
  });
  const client = new MlflowClient({ trackingUri: await server.listen() });
  await client.registerScorer("0", "quality", "{}");
  await client.upsertOnlineScoringConfig("0", "quality", 1);
  const run = await client.createRun("0");
  const ids = [];
  for (const options of [
    { name: "recent" },
    { name: "older", startTimeMillis: Date.now() - 120_000 },
    { name: "linked", startTimeMillis: Date.now() - 120_000, runId: run.info.run_id },
  ]) {
    await client.withTrace("0", { ...options, failOnExportError: true }, async (trace) => { ids.push(trace.traceId); });
  }
  await server.runOnlineScoringOnce();
  assert.deepEqual(await Promise.all(ids.map(async (id) => (await client.getTrace(id)).trace_info.assessments.length)), [0, 1, 0]);
});

test("shutdown releases an in-flight score for a restarted server", { timeout: 30_000 }, async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "mlflow-online-restart-"));
  let started;
  const running = new Promise((resolve) => { started = resolve; });
  const options = {
    port: 0,
    databasePath: join(directory, "tracking.db"),
    artifactRoot: join(directory, "artifacts"),
    onlineScoringIntervalMs: 600_000,
    onlineScoringCompletionBufferMs: 0,
  };
  let server = createMlflowServer({
    ...options,
    onlineScorers: [{ experimentId: "0", name: "quality", score: () => {
      started();
      return new Promise(() => {});
    } }],
  });
  context.after(async () => {
    await server?.close();
    await rm(directory, { recursive: true, force: true });
  });
  let client = new MlflowClient({ trackingUri: await server.listen() });
  await client.registerScorer("0", "quality", "{}");
  await client.upsertOnlineScoringConfig("0", "quality", 1);
  let traceId;
  await client.withTrace("0", { name: "request", failOnExportError: true }, async (trace) => { traceId = trace.traceId; });
  const scoring = server.runOnlineScoringOnce();
  await running;
  await server.close();
  server = undefined;
  await scoring;
  server = createMlflowServer({
    ...options,
    onlineScorers: [{ experimentId: "0", name: "quality", score: () => 1 }],
  });
  client = new MlflowClient({ trackingUri: await server.listen() });
  await server.runOnlineScoringOnce();
  assert.equal((await client.getTrace(traceId)).trace_info.assessments[0].feedback.value, 1);
});

test("sampling is deterministic across repeated passes", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "mlflow-online-sample-"));
  const calls = [];
  const server = createMlflowServer({
    port: 0,
    databasePath: join(directory, "tracking.db"),
    artifactRoot: join(directory, "artifacts"),
    onlineScoringIntervalMs: 600_000,
    onlineScoringCompletionBufferMs: 0,
    onlineScorers: [{ experimentId: "0", name: "sampled", score: ({ traceId }) => {
      calls.push(traceId);
      return true;
    } }],
  });
  context.after(async () => {
    await server.close();
    await rm(directory, { recursive: true, force: true });
  });
  const client = new MlflowClient({ trackingUri: await server.listen() });
  const scorer = await client.registerScorer("0", "sampled", "{}");
  await client.upsertOnlineScoringConfig("0", "sampled", 0.5);
  const ids = [];
  for (let i = 0; i < 20; i++) {
    await client.withTrace("0", { name: "request", failOnExportError: true }, async (trace) => { ids.push(trace.traceId); });
  }
  const expected = ids.filter((id) =>
    createHash("sha256").update(`${id}:${scorer.scorer_id}`).digest().readUInt32BE(0) / 2 ** 32 < 0.5,
  );
  await server.runOnlineScoringOnce();
  await server.runOnlineScoringOnce();
  assert.deepEqual(calls.sort(), expected.sort());
});
