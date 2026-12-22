import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MlflowClient } from "../dist/client.js";
import { createMlflowServer } from "../dist/server/app.js";

async function setup(context, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), "mlflow-demo-api-"));
  const server = createMlflowServer({ port: 0, databasePath: join(dir, "db"), artifactRoot: join(dir, "artifacts"), ...options });
  context.after(async () => { await server.close(); await rm(dir, { recursive: true, force: true }); });
  return { server, uri: await server.listen() };
}

async function post(uri, action, body = {}, authorization) {
  const response = await fetch(`${uri}/api/3.0/mlflow/demo/${action}`, {
    method: "POST", headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

test("demo features create real data, repeat safely, and can be regenerated", async (context) => {
  const { uri } = await setup(context);
  const client = new MlflowClient({ trackingUri: uri });
  const empty = await post(uri, "generate", { features: [] });
  assert.equal(empty.body.experiment_id, null);
  await assert.rejects(client.getExperimentByName("MLflow Demo"), (error) => error.errorCode === "RESOURCE_DOES_NOT_EXIST");
  assert.equal((await post(uri, "generate", [])).status, 400);
  const generated = await post(uri, "generate");
  assert.equal(generated.status, 200, JSON.stringify(generated));
  const features = ["prompts", "traces", "custom_view", "saved_views", "evaluation", "judges", "issues", "review_queues"];
  assert.deepEqual(generated.body.features_generated, features);
  const id = generated.body.experiment_id;
  const experiment = await client.getExperiment(id);
  const tags = Object.fromEntries(experiment.tags.map(({ key, value }) => [key, value]));
  assert.ok(JSON.parse(tags["mlflow.customView.view.v1.mlflow-demo-span-review"]).template.length);
  assert.match(JSON.parse(tags["mlflow.tracesV4ViewState.mlflow-demo-traces-mlflow"]).state, /^deflate;/);
  const traces = (await client.searchTraces({ experimentIds: [id], maxResults: 500 })).items;
  assert.equal(traces.length, 10);
  assert.ok(traces.some((trace) => trace.spans.some((span) => span.name === "tool")));
  assert.ok(traces.every((trace) => trace.trace_info.assessments.length >= 2));
  assert.equal((await client.getPrompt("mlflow-demo.prompts.customer-support")).latest_version, 4);
  assert.equal((await client.listScorers({ experimentId: id })).length, 4);
  assert.equal((await client.searchEvaluationDatasets({ experimentIds: [id] })).items.length, 3);
  assert.equal((await client.searchRuns({ experimentIds: [id] })).items.length, 3);
  const issues = (await client.searchIssues({ experimentId: id, includeTraceCount: true })).items;
  assert.equal(issues[0].trace_count, 1);
  const queues = (await client.listReviewQueues({ experimentId: id })).items;
  assert.equal(queues.length, 4);
  assert.equal((await client.listReviewQueueItems(queues.find((queue) => queue.queue_type === "CUSTOM").queue_id)).items.length, 10);
  assert.equal((await post(uri, "generate")).body.status, "exists");
  assert.deepEqual((await post(uri, "delete")).body.features_deleted, features);
  assert.equal((await client.getExperiment(id)).lifecycle_stage, "deleted");
  assert.equal((await post(uri, "generate", { features: ["traces"] })).body.status, "created");
  assert.equal((await client.searchTraces({ experimentIds: [id], maxResults: 500, includeSpans: false })).items.length, 10);
});

test("demo cleanup preserves user data and rejects a conflicting experiment", async (context) => {
  const { uri } = await setup(context);
  const client = new MlflowClient({ trackingUri: uri });
  const result = await post(uri, "generate", { features: ["custom_view"] });
  const id = result.body.experiment_id;
  const run = await client.createRun(id, { runName: "user run" });
  await client.setExperimentTag(id, "user.note", "Keep this");
  assert.equal((await post(uri, "delete")).status, 200);
  assert.equal((await client.getExperiment(id)).lifecycle_stage, "active");
  assert.equal((await client.getRun(run.info.run_id)).info.lifecycle_stage, "active");
  assert.equal((await post(uri, "generate", { features: "traces" })).status, 400);

  const other = await setup(context);
  const otherClient = new MlflowClient({ trackingUri: other.uri });
  const existing = await otherClient.createExperiment("MLflow Demo", { tags: [{ key: "mlflow.demo", value: "true" }] });
  assert.equal((await post(other.uri, "generate")).status, 409);
  assert.equal((await post(other.uri, "delete")).status, 409);
  assert.equal((await otherClient.getExperiment(existing)).lifecycle_stage, "active");
});

test("demo endpoints enforce workspace permissions", async (context) => {
  const password = "test-password-12345";
  const { uri } = await setup(context, { nativeAuth: { adminPassword: password } });
  const admin = new MlflowClient({ trackingUri: uri, username: "admin", password });
  await admin.createAuthUser("reader", password);
  const auth = `Basic ${Buffer.from(`reader:${password}`).toString("base64")}`;
  assert.equal((await post(uri, "generate", { features: ["traces"] }, auth)).status, 403);
  assert.equal((await post(uri, "delete", {}, auth)).status, 403);
  await admin.grantAuthUserPermission("reader", "workspace", "*", "USE");
  await admin.grantAuthUserPermission("reader", "experiment", "*", "EDIT");
  assert.equal((await post(uri, "generate", { features: ["custom_view"] }, auth)).status, 200);
  assert.equal((await post(uri, "delete", {}, auth)).status, 403);
});

test("demo cleanup keeps user versions and tolerates removed resources", async (context) => {
  const { uri } = await setup(context);
  const client = new MlflowClient({ trackingUri: uri });
  const generated = await post(uri, "generate", { features: ["prompts", "judges", "review_queues"] });
  assert.equal(generated.status, 200, JSON.stringify(generated));
  const id = generated.body.experiment_id;
  const prompt = "mlflow-demo.prompts.customer-support";
  const userVersion = await client.registerPrompt(prompt, "A user-owned prompt.");
  const scorer = await client.registerScorer(id, "mlflow-demo.judges.relevance", "{}");
  const queue = (await client.listReviewQueues({ experimentId: id })).items.find((item) => item.queue_type === "CUSTOM");
  await client.deleteReviewQueue(queue.queue_id);
  assert.equal((await post(uri, "delete")).status, 200);
  assert.equal((await client.getPromptVersion(prompt, userVersion.version)).template, "A user-owned prompt.");
  assert.equal((await client.getScorer(id, "mlflow-demo.judges.relevance")).scorer_version, scorer.scorer_version);
  assert.equal((await client.getExperiment(id)).lifecycle_stage, "active");
});
