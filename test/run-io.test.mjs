import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MlflowStore } from "../dist/server/store.js";

for (const [backend, uri] of [
  ["SQLite", undefined],
  ["PostgreSQL", process.env.MLFLOW_TEST_POSTGRES_URI],
  ["MySQL", process.env.MLFLOW_TEST_MYSQL_URI],
  ["SQL Server", process.env.MLFLOW_TEST_MSSQL_URI],
]) {
  test(`${backend} retains concurrent run inputs and outputs across retries and restart`, {
    skip: backend !== "SQLite" && !uri,
  }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "mlflow-run-io-"));
    const stores = [];
    t.after(async () => {
      await Promise.all(stores.map((store) => store.close()));
      await rm(directory, { recursive: true, force: true });
    });
    async function open() {
      const store = new MlflowStore({
        backendStoreUri: uri ?? join(directory, "runs.db"),
        artifactRoot: join(directory, "artifacts"),
        webhookSecretKeyPath: join(directory, "key"),
      });
      stores.push(store);
      await store.ready;
      return store;
    }
    const first = await open();
    const second = await open();
    const experiment = await first.createExperiment(`lineage-${randomUUID()}`);
    const { info: { run_id: id } } = await first.createRun(experiment);
    const steps = Array.from({ length: 8 }, (_, step) => step);
    const datasets = steps.map((step) => ({
      dataset: { name: "features", digest: `v${step}`, source_type: "local", source: `part-${step}` },
      tags: [{ key: "mlflow.data.context", value: "training" }],
    }));
    const models = steps.map((step) => ({ model_id: `input-${step}` }));
    const outputs = steps.map((step) => ({ model_id: "checkpoint", step }));
    const write = (step) => {
      const writer = step % 2 ? first : second;
      return [
        writer.logInputs(id, [datasets[step]], [models[step]]),
        writer.logOutputs(id, [outputs[step]]),
      ];
    };
    // Race both the initial row creation and additions to a populated row.
    await Promise.all(steps.slice(0, 4).flatMap(write));
    await Promise.all(steps.slice(3).flatMap(write));
    await Promise.all(stores.splice(0).map((store) => store.close()));

    const reopened = await open();
    const { inputs, outputs: saved } = await reopened.getRun(id);
    assert.deepEqual(new Set(inputs.dataset_inputs), new Set(datasets));
    assert.deepEqual(new Set(inputs.model_inputs), new Set(models));
    assert.deepEqual(new Set(saved.model_outputs), new Set(outputs));
    const summaries = await reopened.searchDatasets([experiment]);
    assert.deepEqual(summaries.map((row) => row.digest).sort(), datasets.map((row) => row.dataset.digest));
  });
}

test("invalid batches and deleted runs preserve earlier lineage", async (t) => {
  const store = new MlflowStore({ backendStoreUri: ":memory:", artifactStore: {} });
  t.after(() => store.close());
  await store.ready;
  const { info: { run_id: id } } = await store.createRun("0");
  const model = { model_id: "saved" };
  await store.logInputs(id, [], [model]);
  await store.logOutputs(id, [{ ...model, step: 0 }]);
  const before = await store.getRun(id);
  await assert.rejects(store.logInputs(id, [], [{ model_id: "partial" }, { model_id: "" }]), /model_id/);
  await assert.rejects(store.logOutputs(id, [{ ...model, step: 1 }, { ...model, step: 1.5 }]), /integer step/);
  await store.deleteRun(id);
  await assert.rejects(store.logInputs(id, [], [{ model_id: "late" }]), /deleted/);
  await assert.rejects(store.logOutputs(id, [{ ...model, step: 2 }]), /deleted/);
  const after = await store.getRun(id);
  assert.deepEqual(after.inputs, before.inputs);
  assert.deepEqual(after.outputs, before.outputs);
});
