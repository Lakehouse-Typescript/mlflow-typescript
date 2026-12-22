import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MlflowClient } from "../dist/client.js";
import { createMlflowServer } from "../dist/server/app.js";

test("GraphQL operations use tracking data and enforce experiment permissions", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "mlflow-graphql-"));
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
  const visible = await admin.createExperiment("visible");
  const restricted = await admin.createExperiment("restricted");
  const first = await admin.createRun(visible, { runName: "visible run", startTime: 1700000000123 });
  const second = await admin.createRun(restricted);
  const runId = first.info.run_id;
  const privateId = second.info.run_id;
  await admin.logMetric(runId, "loss", 0.5, { step: 3, timestamp: 1700000000456 });
  await admin.logText(runId, "hello", "hello.txt");
  await admin.logMetric(privateId, "loss", 0.25, { step: 4, timestamp: 1700000000789 });
  await admin.createRegisteredModel("example");
  await admin.createModelVersion("example", `runs:/${runId}/model`, { runId });
  await admin.grantAuthUserPermission("reader", "experiment", restricted, "DENY");

  const auth = (user) => `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
  async function graphql(query, variables, user = "admin", method = "POST") {
    const headers = { authorization: auth(user), "content-type": "application/json" };
    const url = new URL(`${uri}/graphql`);
    if (method === "GET") {
      url.searchParams.set("query", query);
      if (variables !== undefined) url.searchParams.set("variables", JSON.stringify(variables));
    }
    const response = await fetch(url, {
      method, headers, ...(method === "POST" ? { body: JSON.stringify({ query, variables }) } : {}),
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  const result = await graphql(`query Get($run: String!, $experiment: String!) {
    e: mlflowGetExperiment(input: { experimentId: $experiment }) { experiment { experimentId name creationTime } }
    mlflowGetRun(input: { runId: $run }) {
      run {
        info { runId runUuid runName status startTime }
        data { metrics { key value timestamp step } }
        experiment { experimentId name }
        modelVersions { name version runId }
      }
    }
    mlflowGetMetricHistoryBulkInterval(input: { runIds: [$run], metricKey: "loss" }) {
      metrics { runId key value timestamp step }
    }
    mlflowListArtifacts(input: { runId: $run }) { rootUri files { path isDir fileSize } }
    mlflowSearchModelVersions(input: { filter: "name = 'example'", maxResults: 10 }) {
      modelVersions { name version runId }
    }
    test(inputString: "hello") { output }
  }`, { run: runId, experiment: visible });
  assert.equal(result.errors, null, JSON.stringify(result));
  assert.equal(result.data.e.experiment.experimentId, visible);
  assert.equal(typeof result.data.e.experiment.creationTime, "string");
  const run = result.data.mlflowGetRun.run;
  assert.equal(run.info.runId, runId);
  assert.equal(run.info.runUuid, runId);
  assert.equal(run.info.startTime, "1700000000123");
  assert.equal(run.data.metrics[0].step, "3");
  assert.equal(run.experiment.experimentId, visible);
  assert.deepEqual(run.modelVersions, [{ name: "example", version: "1", runId }]);
  assert.deepEqual(result.data.mlflowGetMetricHistoryBulkInterval.metrics, [
    { runId, key: "loss", value: 0.5, timestamp: "1700000000456", step: "3" },
  ]);
  assert.equal(result.data.test.output, "hello");

  const mutation = await graphql(`mutation {
    mlflowSearchRuns(input: { experimentIds: ["${visible}", "${restricted}"] }) { runs { info { runId } } }
    mlflowSearchDatasets(input: { experimentIds: ["${visible}", "${restricted}"] }) { datasetSummaries { name } }
    testMutation(inputString: "ok") { output }
  }`, undefined, "reader");
  assert.equal(mutation.errors, null, JSON.stringify(mutation));
  assert.deepEqual(mutation.data.mlflowSearchRuns.runs.map((item) => item.info.runId), [runId]);
  assert.equal(mutation.data.testMutation.output, "ok");

  const denied = await graphql(`{
    mlflowGetRun(input: { runId: "${privateId}" }) { run { info { runId } } }
    mlflowGetMetricHistoryBulkInterval(input: { runIds: ["${runId}", "${privateId}"], metricKey: "loss" }) {
      metrics { value }
    }
  }`, undefined, "reader");
  assert.equal(denied.data.mlflowGetRun, null);
  assert.equal(denied.data.mlflowGetMetricHistoryBulkInterval, null);
  assert.equal(denied.errors.length, 2);

  for (const path of [
    "/ajax-api/2.0/mlflow/metrics/get-history-bulk",
    "/ajax-api/2.0/mlflow/metrics/get-history-bulk-interval",
    "/api/2.0/mlflow/metrics/get-history-bulk-interval",
    "/api/2.11/mlflow/metrics/get-history-bulk-interval",
  ]) {
    const url = new URL(path, uri);
    url.searchParams.append("run_ids", runId);
    url.searchParams.append("run_ids", privateId);
    url.searchParams.set("metric_key", "loss");
    assert.equal((await fetch(url, { headers: { authorization: auth("reader") } })).status, 403, path);
  }
  const get = await graphql("query($id: String!) { mlflowGetExperiment(input: { experimentId: $id }) { experiment { name } } }",
    { id: visible }, "reader", "GET");
  assert.equal(get.data.mlflowGetExperiment.experiment.name, "visible");
  const getMutation = await graphql('mutation { testMutation(inputString: "x") { output } }', undefined, "reader", "GET");
  assert.match(getMutation.errors[0], /POST/);
});

test("GraphQL validates queries and bounds aliases, depth and fragments", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "mlflow-graphql-limits-"));
  const server = createMlflowServer({ port: 0, databasePath: join(directory, "db"), artifactRoot: join(directory, "artifacts") });
  context.after(async () => { await server.close(); await rm(directory, { recursive: true, force: true }); });
  const uri = await server.listen();
  async function query(query) {
    const response = await fetch(`${uri}/graphql`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ query }) });
    return response.json();
  }
  const introspection = await query("{ __schema { queryType { name } mutationType { name } } }");
  assert.deepEqual(introspection.data.__schema, { queryType: { name: "Query" }, mutationType: { name: "Mutation" } });
  assert.ok((await query("{ unknownField }")).errors);
  const aliases = Array.from({ length: 11 }, (_, i) => `a${i}: test { output }`).join(" ");
  assert.match((await query(`{ ${aliases} }`)).errors[0], /maximum/);
  assert.match((await query("{ ...A } fragment A on Query { ...B } fragment B on Query { ...A }")).errors[0], /within itself/);
  const depth = "{ __type(name: \"Query\") { " + "ofType { ".repeat(10) + "name " + "} ".repeat(12);
  assert.match((await query(depth)).errors[0], /maximum depth/);
});
