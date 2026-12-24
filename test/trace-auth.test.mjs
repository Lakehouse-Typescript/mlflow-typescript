import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MlflowClient } from "../dist/client.js";
import { createMlflowServer } from "../dist/server/app.js";

test("trace reads and artifacts respect experiment permissions", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "mlflow-trace-auth-"));
  const password = "test-password-12345";
  const server = createMlflowServer({
    port: 0,
    databasePath: join(directory, "tracking.db"),
    artifactRoot: join(directory, "artifacts"),
    nativeAuth: { adminPassword: password },
  });
  context.after(async () => {
    await server.close();
    await rm(directory, { recursive: true, force: true });
  });
  const uri = await server.listen();
  const admin = new MlflowClient({ trackingUri: uri, username: "admin", password });
  await admin.createAuthUser("reader", password);
  const reader = new MlflowClient({ trackingUri: uri, username: "reader", password });
  const visible = await admin.createExperiment("visible");
  const restricted = await admin.createExperiment("restricted");
  const traceIds = [];
  for (const experiment of [visible, restricted]) {
    await admin.withTrace(experiment, { name: "request", failOnExportError: true }, async (trace) => {
      traceIds.push(trace.traceId);
    });
  }
  await admin.grantAuthUserPermission("reader", "experiment", restricted, "DENY");
  assert.equal((await reader.getTrace(traceIds[0])).spans.length, 1);
  await assert.rejects(reader.getTrace(traceIds[1]), (error) => error.status === 403);
  assert.deepEqual((await reader.batchGetTraces(traceIds)).map((trace) => trace.trace_info.trace_id), [traceIds[0]]);
  assert.deepEqual((await reader.searchTraces({ experimentIds: [visible, restricted] })).items.map((trace) => trace.trace_info.trace_id), [traceIds[0]]);

  const artifactTrace = `tr-${randomUUID().replaceAll("-", "")}`;
  await admin.startTraceV3({ traceId: artifactTrace, experimentId: restricted, requestTime: new Date().toISOString() });
  const restrictedInfo = await admin.getTraceInfo(artifactTrace);
  const location = restrictedInfo.tags["mlflow.artifactLocation"];
  const headers = { authorization: `Basic ${Buffer.from(`reader:${password}`).toString("base64")}` };
  const list = new URL(`${uri}/api/2.0/mlflow-artifacts/artifacts`);
  list.searchParams.set("path", location);
  assert.equal((await fetch(list, { headers })).status, 403);
  const artifact = `${uri}/api/2.0/mlflow-artifacts/artifacts/${location.slice("mlflow-artifacts:/".length)}/span.json`;
  assert.equal((await fetch(artifact, { headers })).status, 403);
  assert.equal((await fetch(artifact, { method: "PUT", headers: { ...headers, "content-type": "application/octet-stream" }, body: "data" })).status, 403);
  assert.equal((await fetch(artifact, { method: "HEAD", headers })).status, 403);
  const adminHeaders = { authorization: `Basic ${Buffer.from(`admin:${password}`).toString("base64")}` };
  const upload = await fetch(artifact, {
    method: "PUT", headers: { ...adminHeaders, "content-type": "application/octet-stream" }, body: "trace data",
  });
  assert.equal(upload.status, 200);
  await admin.revokeAuthUserPermission("reader", "experiment", restricted);
  await admin.grantAuthUserPermission("reader", "experiment", restricted, "READ");
  assert.equal((await fetch(artifact, { method: "HEAD", headers })).status, 200);
  assert.equal(await (await fetch(artifact, { headers })).text(), "trace data");
});
