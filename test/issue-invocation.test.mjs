import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import Database from "better-sqlite3";
import { MlflowClient } from "../dist/client.js";
import { createMlflowServer } from "../dist/server/app.js";

async function waitForJob(client, id) {
  for (let i = 0; i < 300; i++) {
    const job = await client.getJob(id);
    if (job.status === "SUCCEEDED") return job;
    if (job.status === "FAILED") throw new Error(job.error_message);
    await setTimeout(10);
  }
  throw new Error("Issue detection did not finish");
}

test("issue invocation uses saved credentials or a Gateway endpoint", async (context) => {
  const dir = await mkdtemp(join(tmpdir(), "mlflow-issue-invoke-"));
  let payload;
  let hold = false;
  let received;
  let disconnected;
  const provider = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    payload = JSON.parse(body);
    if (hold) {
      response.on("close", () => disconnected());
      received();
      return;
    }
    const input = JSON.parse(payload.messages.find((message) => message.role === "user").content);
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
      findings: [{ name: "Slow response", description: "Response exceeded the expected time.",
        severity: "high", categories: ["latency"], traceIds: input.traces.map((trace) => trace.traceId) }],
    }) } }] }));
  });
  await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const server = createMlflowServer({ port: 0, databasePath: join(dir, "db"), artifactRoot: join(dir, "artifacts"),
    allowPrivateGatewayTargets: true, gatewayApiBaseAllowedSchemes: ["http"] });
  context.after(async () => {
    await server.close();
    await new Promise((resolve) => provider.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  const client = new MlflowClient({ trackingUri: await server.listen() });
  const secret = await client.createGatewaySecret({ secret_name: "local", provider: "openai",
    secret_value: { api_key: "test" }, auth_config: { api_base: "http://127.0.0.1:" + provider.address().port + "/v1" } });
  const model = await client.createGatewayModelDefinition({ name: "model", secret_id: secret.secret_id,
    provider: "openai", model_name: "test" });
  await client.createGatewayEndpoint({ name: "judge", model_configs: [
    { model_definition_id: model.model_definition_id, linkage_type: "PRIMARY" },
  ] });
  let traceId;
  await client.withTrace("0", { name: "request", failOnExportError: true }, async (trace) => { traceId = trace.traceId; });
  const options = { experimentId: "0", traceIds: [traceId, traceId], categories: ["latency"],
    instructions: "Focus on response times", provider: "openai", model: "test", secretId: secret.secret_id };
  const direct = await client.invokeIssueDetection(options);
  const result = await waitForJob(client, direct.job_id);
  assert.equal(result.result.total_traces_analyzed, 1);
  assert.equal(result.result.new_issue_count, 1);
  assert.equal((await client.getRun(direct.run_id)).info.status, "FINISHED");
  const input = JSON.parse(payload.messages.find((message) => message.role === "user").content);
  assert.deepEqual(input.categories, ["latency"]);
  assert.equal(input.instructions, options.instructions);
  assert.equal((await client.searchIssues({ experimentId: "0" })).items.length, 1);
  const gateway = await client.invokeIssueDetection({ ...options, endpointName: "judge", secretId: undefined });
  assert.equal((await waitForJob(client, gateway.job_id)).result.issues, 1);
  await assert.rejects(client.invokeIssueDetection({ ...options, traceIds: [] }), (error) => error.status === 400);
  await assert.rejects(client.invokeIssueDetection({ ...options, traceIds: ["missing"] }), (error) => error.status === 400);
  await assert.rejects(client.invokeIssueDetection({ ...options, provider: "anthropic" }), (error) => error.status === 400);
  hold = true;
  const started = new Promise((resolve) => { received = resolve; });
  const closed = new Promise((resolve) => { disconnected = resolve; });
  const pending = await client.invokeIssueDetection(options);
  await started;
  await assert.rejects(client.invokeIssueDetection(options), (error) => error.status === 409);
  assert.equal((await client.cancelJob(pending.job_id)).status, "CANCELED");
  await Promise.race([closed, setTimeout(4000, undefined, { ref: false }).then(() => { throw new Error("Provider request remained open"); })]);
});

test("issue invocation and job access enforce experiment permissions", async (context) => {
  const dir = await mkdtemp(join(tmpdir(), "mlflow-issue-auth-"));
  const password = "test-password-12345";
  const server = createMlflowServer({ port: 0, databasePath: join(dir, "db"), artifactRoot: join(dir, "artifacts"),
    nativeAuth: { adminPassword: password } });
  context.after(async () => { await server.close(); await rm(dir, { recursive: true, force: true }); });
  const uri = await server.listen();
  const admin = new MlflowClient({ trackingUri: uri, username: "admin", password });
  const reader = new MlflowClient({ trackingUri: uri, username: "reader", password });
  await admin.createAuthUser("reader", password);
  await admin.grantAuthUserPermission("reader", "experiment", "0", "DENY");
  await assert.rejects(reader.invokeIssueDetection({ experimentId: "0", traceIds: ["missing"],
    categories: [], provider: "openai", model: "test" }), (error) => error.status === 403);
});

test("starting another server preserves active detection and expired leases recover", async (context) => {
  const dir = await mkdtemp(join(tmpdir(), "mlflow-issue-lease-"));
  let started;
  let aborted;
  const options = { port: 0, databasePath: join(dir, "db"), artifactRoot: join(dir, "artifacts"),
    issueDetector: async ({ signal }) => {
      started();
      await new Promise((resolve) => signal.addEventListener("abort", () => { aborted(); resolve(); }, { once: true }));
      return [];
    } };
  const server = createMlflowServer(options);
  const other = createMlflowServer(options);
  context.after(async () => { await other.close(); await server.close(); await rm(dir, { recursive: true, force: true }); });
  const client = new MlflowClient({ trackingUri: await server.listen() });
  let traceId;
  await client.withTrace("0", { name: "request", failOnExportError: true }, async (trace) => { traceId = trace.traceId; });
  const ready = new Promise((resolve) => { started = resolve; });
  const stopped = new Promise((resolve) => { aborted = resolve; });
  const run = await client.detectIssues({ experimentId: "0", model: "test", traceIds: [traceId] });
  await ready;
  const remote = new MlflowClient({ trackingUri: await other.listen() });
  assert.equal((await remote.getIssueDetectionRun(run.run_id)).status, "running");
  const db = new Database(join(dir, "db"));
  try { db.prepare("UPDATE issue_detection_runs SET lease_until = 0 WHERE run_id = ?").run(run.run_id); }
  finally { db.close(); }
  assert.equal((await remote.getIssueDetectionRun(run.run_id)).status, "failed");
  assert.equal((await remote.getRun(run.run_id)).info.status, "FAILED");
  await Promise.race([stopped, setTimeout(8000, undefined, { ref: false }).then(() => { throw new Error("Expired detection remained active"); })]);
});

test("legacy issue runs gain lease columns and interrupted runs recover", async (context) => {
  const dir = await mkdtemp(join(tmpdir(), "mlflow-issue-migration-"));
  const options = { port: 0, databasePath: join(dir, "db"), artifactRoot: join(dir, "artifacts") };
  let server = createMlflowServer(options);
  context.after(async () => { await server?.close(); await rm(dir, { recursive: true, force: true }); });
  let client = new MlflowClient({ trackingUri: await server.listen() });
  const run = await client.detectIssues({ experimentId: "0", model: "trace-errors" });
  await server.close();
  server = undefined;
  const db = new Database(options.databasePath);
  try {
    db.exec("ALTER TABLE issue_detection_runs DROP COLUMN owner_id; ALTER TABLE issue_detection_runs DROP COLUMN lease_until");
    db.prepare("UPDATE issue_detection_runs SET status = 'running', end_time = NULL WHERE run_id = ?").run(run.run_id);
  } finally { db.close(); }
  server = createMlflowServer(options);
  client = new MlflowClient({ trackingUri: await server.listen() });
  assert.equal((await client.getIssueDetectionRun(run.run_id)).status, "failed");
  assert.equal((await client.getRun(run.run_id)).info.status, "FAILED");
});
