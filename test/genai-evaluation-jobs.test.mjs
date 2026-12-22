import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import Database from "better-sqlite3";
import { MlflowClient } from "../dist/client.js";
import { createMlflowServer } from "../dist/server/app.js";

async function waitForJob(client, id, status = "SUCCEEDED") {
  for (let i = 0; i < 300; i++) {
    const job = await client.getJob(id);
    if (job.status === status) return job;
    await setTimeout(10);
  }
  throw new Error("Job did not reach " + status);
}

test("GenAI evaluation links traces, logs assessments and aggregates registered scorers", async (context) => {
  const dir = await mkdtemp(join(tmpdir(), "mlflow-genai-eval-"));
  let wait = false;
  let started;
  const server = createMlflowServer({ port: 0, databasePath: join(dir, "db"), artifactRoot: join(dir, "artifacts"),
    onlineScorers: [
      { experimentId: "0", name: "quality", score: async ({ traceId, signal }) => {
        if (wait) {
          started();
          await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
        }
        return traceId === firstTrace ? 0.5 : 1;
      } },
      { experimentId: "0", name: "safety", score: () => true },
      { experimentId: "0", name: "failure", score: () => { throw new Error("Unavailable"); } },
    ] });
  context.after(async () => { await server.close(); await rm(dir, { recursive: true, force: true }); });
  const client = new MlflowClient({ trackingUri: await server.listen() });
  const scorers = [];
  for (const name of ["quality", "safety", "failure"]) {
    const serialized = JSON.stringify({ name, aggregations: name === "quality" ? ["mean", "min", "max", "median", "variance", "p90"] : ["mean"] });
    const registered = await client.registerScorer("0", name, serialized);
    scorers.push({ serialized, version: registered.scorer_version });
  }
  const traceIds = [];
  for (let i = 0; i < 2; i++) {
    await client.withTrace("0", { name: "request", failOnExportError: true }, async (trace) => { traceIds.push(trace.traceId); });
  }
  const firstTrace = traceIds[0];
  const options = { experimentId: "0", traceIds: [...traceIds, firstTrace],
    serializedScorers: scorers.map((item) => item.serialized), scorerVersions: scorers.map((item) => item.version) };
  const evaluation = await client.invokeGenaiEvaluation(options);
  const job = await waitForJob(client, evaluation.job_id);
  assert.deepEqual(job.result, { run_id: evaluation.run_id, total_traces: 2, scorer_count: 3 });
  const run = await client.getRun(evaluation.run_id);
  assert.equal(run.info.status, "FINISHED");
  assert.equal(run.data.metrics.find((item) => item.key === "quality/mean").value, 0.75);
  assert.equal(run.data.metrics.find((item) => item.key === "quality/variance").value, 0.0625);
  assert.equal(run.data.metrics.find((item) => item.key === "safety/mean").value, 1);
  assert.equal(run.data.tags.find((item) => item.key === "mlflow.runType").value, "genai_evaluate");
  for (const id of traceIds) {
    const assessments = (await client.getTrace(id)).trace_info.assessments;
    assert.equal(assessments.length, 3);
    assert.equal(assessments.find((item) => item.assessment_name === "failure").feedback.error.error_code, "SCORER_ERROR");
  }
  const db = new Database(join(dir, "db"));
  try {
    const links = db.prepare("SELECT source_id FROM entity_associations WHERE source_type = 'trace' AND destination_type = 'run' AND destination_id = ?").all(evaluation.run_id);
    assert.deepEqual(links.map((row) => row.source_id).sort(), [...traceIds].sort());
  } finally { db.close(); }
  await assert.rejects(client.invokeGenaiEvaluation({ ...options, scorerVersions: [1] }), (error) => error.status === 400);
  await assert.rejects(client.invokeGenaiEvaluation({ ...options, traceIds: ["missing"] }), (error) => error.status === 400);
  await assert.rejects(client.invokeGenaiEvaluation({ ...options, serializedScorers: [scorers[0].serialized, scorers[0].serialized], scorerVersions: [1, 1] }), (error) => error.status === 400);
  wait = true;
  const ready = new Promise((resolve) => { started = resolve; });
  const pending = await client.invokeGenaiEvaluation({ ...options, serializedScorers: [scorers[0].serialized], scorerVersions: [1] });
  await ready;
  assert.equal((await client.cancelJob(pending.job_id)).status, "CANCELED");
  assert.equal((await client.getRun(pending.run_id)).info.status, "KILLED");
  const restarted = new Promise((resolve) => { started = resolve; });
  const interrupted = await client.invokeGenaiEvaluation({ ...options, serializedScorers: [scorers[0].serialized], scorerVersions: [1] });
  await restarted;
  const recoveryDb = new Database(join(dir, "db"));
  try {
    recoveryDb.prepare("UPDATE scorer_invocation_jobs SET lease_until = 0 WHERE job_id = ?").run(interrupted.job_id);
  } finally { recoveryDb.close(); }
  assert.equal((await client.getJob(interrupted.job_id)).status, "NEEDS_RECOVERY");
  assert.equal((await client.getRun(interrupted.run_id)).info.status, "FAILED");
});

test("GenAI evaluation checks run and assessment permissions", async (context) => {
  const dir = await mkdtemp(join(tmpdir(), "mlflow-genai-eval-auth-"));
  const password = "test-password-12345";
  const server = createMlflowServer({ port: 0, databasePath: join(dir, "db"), artifactRoot: join(dir, "artifacts"),
    nativeAuth: { adminPassword: password }, onlineScorers: [{ experimentId: "0", name: "quality", score: () => true }] });
  context.after(async () => { await server.close(); await rm(dir, { recursive: true, force: true }); });
  const uri = await server.listen();
  const admin = new MlflowClient({ trackingUri: uri, username: "admin", password });
  await admin.createAuthUser("reader", password);
  const reader = new MlflowClient({ trackingUri: uri, username: "reader", password });
  const serialized = JSON.stringify({ name: "quality" });
  await admin.registerScorer("0", "quality", serialized);
  let traceId;
  await admin.withTrace("0", { name: "request", failOnExportError: true }, async (trace) => { traceId = trace.traceId; });
  const options = { experimentId: "0", traceIds: [traceId], serializedScorers: [serialized], scorerVersions: [1] };
  const job = await admin.invokeGenaiEvaluation(options);
  await admin.grantAuthUserPermission("reader", "experiment", "0", "DENY");
  await assert.rejects(reader.invokeGenaiEvaluation(options), (error) => error.status === 403);
  await assert.rejects(reader.getJob(job.job_id), (error) => error.status === 403);
  await assert.rejects(reader.cancelJob(job.job_id), (error) => error.status === 403);
});

test("existing scorer job tables gain the evaluation run column on restart", async (context) => {
  const dir = await mkdtemp(join(tmpdir(), "mlflow-genai-migration-"));
  const options = { port: 0, databasePath: join(dir, "db"), artifactRoot: join(dir, "artifacts") };
  let server = createMlflowServer(options);
  context.after(async () => { await server?.close(); await rm(dir, { recursive: true, force: true }); });
  await server.listen();
  await server.close();
  server = undefined;
  const db = new Database(join(dir, "db"));
  try { db.exec("ALTER TABLE scorer_invocation_jobs DROP COLUMN run_id"); }
  finally { db.close(); }
  server = createMlflowServer(options);
  await server.listen();
  const migrated = new Database(join(dir, "db"));
  try {
    assert.ok(migrated.prepare("PRAGMA table_info(scorer_invocation_jobs)").all().some((column) => column.name === "run_id"));
  } finally { migrated.close(); }
});
