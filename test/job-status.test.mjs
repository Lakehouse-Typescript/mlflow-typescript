import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { MlflowClient } from "../dist/client.js";
import { createMlflowServer } from "../dist/server/app.js";

async function waitForStatus(client, id, status) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const job = await client.getJob(id);
    if (job.status === status) return job;
    await setTimeout(10);
  }
  throw new Error(`Job did not reach ${status}`);
}

test("generic jobs expose prompt progress, results, failures and cancellation", async (context) => {
  const dir = await mkdtemp(join(tmpdir(), "mlflow-jobs-"));
  let mode = "success";
  let release;
  let started;
  const options = {
    port: 0, databasePath: join(dir, "db"), artifactRoot: join(dir, "artifacts"),
    promptOptimizer: async ({ reportProgress, signal }) => {
      await reportProgress({ phase: "scoring", completed: 1, total: 2, unit: "scorer" }, "Scoring");
      started?.();
      if (mode === "failure") throw new Error("optimizer failed");
      if (mode === "cancel") {
        await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
        throw new Error("canceled");
      }
      await new Promise((resolve) => { release = resolve; });
      return { template: "Improved {{input}}", initialEvalScores: { aggregate: 0.4 }, finalEvalScores: { aggregate: 0.9 } };
    },
  };
  const server = createMlflowServer(options);
  context.after(async () => { release?.(); await server.close(); await rm(dir, { recursive: true, force: true }); });
  const client = new MlflowClient({ trackingUri: await server.listen() });
  const experimentId = await client.createExperiment("optimization");
  const dataset = await client.createDataset({ name: "examples", experimentIds: [experimentId] });
  await client.registerPrompt("answer", "Answer {{input}}");
  const optionsForJob = { experimentId, sourcePromptUri: "prompts:/answer/1", config: {
    optimizer_type: "OPTIMIZER_TYPE_GEPA", dataset_id: dataset.dataset_id, scorers: ["quality"], optimizer_config_json: "{}",
  } };
  let ready = new Promise((resolve) => { started = resolve; });
  const success = await client.createPromptOptimizationJob(optionsForJob);
  await ready;
  const running = await client.getJob(success.job_id);
  assert.equal(running.status, "RUNNING");
  assert.deepEqual(running.progress, { phase: "scoring", completed: 1, total: 2, unit: "scorer" });
  assert.equal(running.status_message, "Scoring");
  release();
  const completed = await waitForStatus(client, success.job_id, "SUCCEEDED");
  assert.equal(completed.result.run_id, success.job_id);
  assert.equal(completed.result.optimized_prompt_uri, "prompts:/answer/2");
  assert.equal(completed.result.initial_eval_score, 0.4);
  assert.equal(completed.result.final_eval_score, 0.9);
  assert.equal((await client.cancelJob(success.job_id)).status, "SUCCEEDED");

  mode = "failure";
  const failed = await client.createPromptOptimizationJob(optionsForJob);
  assert.equal((await waitForStatus(client, failed.job_id, "FAILED")).error_message, "optimizer failed");

  mode = "cancel";
  ready = new Promise((resolve) => { started = resolve; });
  const canceled = await client.createPromptOptimizationJob(optionsForJob);
  await ready;
  assert.equal((await client.cancelJob(canceled.job_id)).status, "CANCELED");
  assert.equal((await client.getRun(canceled.job_id)).info.status, "KILLED");
  await assert.rejects(client.getJob("missing"), (error) => error.status === 404);
});

test("generic job access respects experiment permissions before cancellation", async (context) => {
  const dir = await mkdtemp(join(tmpdir(), "mlflow-jobs-auth-"));
  const password = "test-password-12345";
  let release;
  const server = createMlflowServer({ port: 0, databasePath: join(dir, "db"), artifactRoot: join(dir, "artifacts"),
    nativeAuth: { adminPassword: password }, promptOptimizer: async () => {
      await new Promise((resolve) => { release = resolve; });
      return { template: "updated" };
    } });
  context.after(async () => { release?.(); await server.close(); await rm(dir, { recursive: true, force: true }); });
  const uri = await server.listen();
  const admin = new MlflowClient({ trackingUri: uri, username: "admin", password });
  await admin.createAuthUser("reader", password);
  const reader = new MlflowClient({ trackingUri: uri, username: "reader", password });
  const experimentId = await admin.createExperiment("private optimization");
  const dataset = await admin.createDataset({ name: "private examples", experimentIds: [experimentId] });
  await admin.registerPrompt("private-answer", "original");
  const job = await admin.createPromptOptimizationJob({ experimentId, sourcePromptUri: "prompts:/private-answer/1", config: {
    optimizer_type: "OPTIMIZER_TYPE_GEPA", dataset_id: dataset.dataset_id, scorers: ["quality"], optimizer_config_json: "{}",
  } });
  await admin.grantAuthUserPermission("reader", "experiment", experimentId, "DENY");
  await assert.rejects(reader.getJob(job.job_id), (error) => error.status === 403);
  await assert.rejects(reader.cancelJob(job.job_id), (error) => error.status === 403);
  assert.notEqual((await admin.getJob(job.job_id)).status, "CANCELED");
});
