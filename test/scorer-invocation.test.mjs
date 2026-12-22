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

async function waitForJob(client, id, status = "SUCCEEDED") {
  for (let i = 0; i < 300; i++) {
    const job = await client.getJob(id);
    if (job.status === status) return job;
    await setTimeout(10);
  }
  throw new Error("Job did not reach " + status);
}

test("configured scorer jobs log results, expose failures and cancel across servers", async (context) => {
  const dir = await mkdtemp(join(tmpdir(), "mlflow-scorer-job-"));
  let mode = "success";
  let started;
  let stopped;
  const options = { port: 0, databasePath: join(dir, "db"), artifactRoot: join(dir, "artifacts"),
    onlineScorers: [{ experimentId: "0", name: "quality", score: async ({ signal }) => {
      if (mode === "failure") throw new Error("Scoring failed");
      if (mode === "wait") {
        started();
        await new Promise((resolve) => signal.addEventListener("abort", () => { stopped(); resolve(); }, { once: true }));
      }
      return { value: true, rationale: "Accepted" };
    } }] };
  const server = createMlflowServer(options);
  const other = createMlflowServer(options);
  context.after(async () => { await other.close(); await server.close(); await rm(dir, { recursive: true, force: true }); });
  const client = new MlflowClient({ trackingUri: await server.listen() });
  const otherClient = new MlflowClient({ trackingUri: await other.listen() });
  const scorer = await client.registerScorer("0", "quality", "{}");
  let traceId;
  await client.withTrace("0", { name: "request", failOnExportError: true }, async (trace) => { traceId = trace.traceId; });
  const request = { experimentId: "0", serializedScorer: "{}", scorerName: "quality", scorerVersion: scorer.scorer_version, traceIds: [traceId, traceId] };
  const [first] = await client.invokeScorer({ ...request, logAssessments: true });
  assert.deepEqual(first.trace_ids, [traceId]);
  const completed = await waitForJob(client, first.job_id);
  assert.equal(completed.result[traceId].assessments[0].feedback.value, true);
  assert.equal((await client.getTrace(traceId)).trace_info.assessments[0].rationale, "Accepted");
  mode = "failure";
  const [failed] = await client.invokeScorer(request);
  assert.equal((await waitForJob(client, failed.job_id)).result[traceId].failures[0].error_message, "Scoring failed");
  mode = "wait";
  const ready = new Promise((resolve) => { started = resolve; });
  const aborted = new Promise((resolve) => { stopped = resolve; });
  const [waiting] = await client.invokeScorer({ ...request, logAssessments: true });
  await ready;
  assert.equal((await otherClient.cancelJob(waiting.job_id)).status, "CANCELED");
  await Promise.race([aborted, setTimeout(4000, undefined, { ref: false }).then(() => { throw new Error("Remote cancellation did not reach the scorer"); })]);
  assert.equal((await client.getJob(waiting.job_id)).status, "CANCELED");
  assert.equal((await client.getTrace(traceId)).trace_info.assessments.length, 1);
  const db = new Database(join(dir, "db"));
  try {
    db.prepare("UPDATE scorer_invocation_jobs SET status = 'RUNNING', lease_until = 0 WHERE job_id = ?").run(failed.job_id);
    assert.equal((await client.getJob(failed.job_id)).status, "NEEDS_RECOVERY");
  } finally { db.close(); }
  await assert.rejects(client.invokeScorer({ ...request, traceIds: ["missing"] }), (error) => error.status === 400);
  await assert.rejects(client.invokeScorer({ ...request, scorerVersion: undefined }), (error) => error.status === 400);
  await assert.rejects(client.invokeScorer({ experimentId: "0", traceIds: [traceId],
    serializedScorer: JSON.stringify({ name: "session", is_session_level_scorer: true }) }), (error) => error.status === 400);
});

for (const providerKind of ["openai", "anthropic"]) test("Gateway instruction judges use " + providerKind, async (context) => {
  const dir = await mkdtemp(join(tmpdir(), "mlflow-judge-job-"));
  let payload;
  let hold = false;
  let reached;
  let disconnected;
  const provider = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    payload = JSON.parse(body);
    if (hold) {
      response.on("close", () => disconnected());
      reached();
      return;
    }
    response.setHeader("content-type", "application/json");
    const content = JSON.stringify({ value: true, rationale: "Good" });
    response.end(JSON.stringify(providerKind === "anthropic"
      ? { id: "msg", model: "test", content: [{ type: "text", text: content }], stop_reason: "end_turn" }
      : { choices: [{ message: { content } }] }));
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
  const secret = await client.createGatewaySecret({ secret_name: "local", provider: providerKind, secret_value: { api_key: "test" },
    auth_config: { api_base: "http://127.0.0.1:" + provider.address().port + "/v1" } });
  const model = await client.createGatewayModelDefinition({ name: "model", secret_id: secret.secret_id, provider: providerKind, model_name: "test" });
  await client.createGatewayEndpoint({ name: "judge", model_configs: [{ model_definition_id: model.model_definition_id, linkage_type: "PRIMARY" }] });
  let traceId;
  await client.withTrace("0", { name: "request", inputs: { question: "hello" }, failOnExportError: true }, async (trace) => { traceId = trace.traceId; });
  const serializedScorer = JSON.stringify({ name: "judge", instructions_judge_pydantic_data: {
    model: "gateway:/judge", instructions: "Evaluate {{ inputs }} and {{ trace }}", feedback_value_type: { type: "boolean" },
  } });
  const [job] = await client.invokeScorer({ experimentId: "0", serializedScorer, traceIds: [traceId] });
  const result = await waitForJob(client, job.job_id);
  assert.equal(result.result[traceId].assessments[0].feedback.value, true);
  assert.equal(result.result[traceId].assessments[0].source.source_type, "LLM_JUDGE");
  assert.match(JSON.stringify(payload), /hello/);
  assert.equal((await client.getTrace(traceId)).trace_info.assessments.length, 0);
  const evaluation = await client.invokeGenaiEvaluation({
    experimentId: "0", traceIds: [traceId], serializedScorers: [serializedScorer],
  });
  assert.equal((await waitForJob(client, evaluation.job_id)).result.scorer_count, 1);
  assert.equal((await client.getRun(evaluation.run_id)).data.metrics.find((metric) => metric.key === "judge/mean").value, 1);
  assert.equal((await client.getTrace(traceId)).trace_info.assessments[0].source.source_type, "LLM_JUDGE");
  hold = true;
  const received = new Promise((resolve) => { reached = resolve; });
  const closed = new Promise((resolve) => { disconnected = resolve; });
  const [pending] = await client.invokeScorer({ experimentId: "0", serializedScorer, traceIds: [traceId] });
  await received;
  assert.equal((await client.cancelJob(pending.job_id)).status, "CANCELED");
  await Promise.race([closed, setTimeout(4000, undefined, { ref: false }).then(() => { throw new Error("Gateway request remained open"); })]);
});

test("scorer invocation and job access respect experiment permissions", async (context) => {
  const dir = await mkdtemp(join(tmpdir(), "mlflow-scorer-auth-"));
  const password = "test-password-12345";
  const server = createMlflowServer({ port: 0, databasePath: join(dir, "db"), artifactRoot: join(dir, "artifacts"),
    nativeAuth: { adminPassword: password }, onlineScorers: [{ experimentId: "0", name: "quality", score: () => true }] });
  context.after(async () => { await server.close(); await rm(dir, { recursive: true, force: true }); });
  const uri = await server.listen();
  const admin = new MlflowClient({ trackingUri: uri, username: "admin", password });
  await admin.createAuthUser("reader", password);
  const reader = new MlflowClient({ trackingUri: uri, username: "reader", password });
  const scorer = await admin.registerScorer("0", "quality", "{}");
  let traceId;
  await admin.withTrace("0", { name: "private", failOnExportError: true }, async (trace) => { traceId = trace.traceId; });
  const request = { experimentId: "0", serializedScorer: "{}", scorerName: "quality", scorerVersion: scorer.scorer_version, traceIds: [traceId] };
  const [job] = await admin.invokeScorer(request);
  await admin.grantAuthUserPermission("reader", "experiment", "0", "DENY");
  await assert.rejects(reader.invokeScorer(request), (error) => error.status === 403);
  await assert.rejects(reader.getJob(job.job_id), (error) => error.status === 403);
  await assert.rejects(reader.cancelJob(job.job_id), (error) => error.status === 403);
});
