import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { MlflowClient } from "../dist/client.js";
import { serializeMlflowSignature } from "../dist/model-metadata.js";
import { createMlflowModelServer } from "../dist/model-server.js";
import { createMlflowServer } from "../dist/server/app.js";

async function modelFixture(context, signature = false, inputs) {
  const directory = await mkdtemp(join(tmpdir(), "mlflow-model-test-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const params = JSON.stringify(Array.isArray(signature) ? signature : [
    { name: "temperature", type: "double", default: 0.5, shape: null },
  ]);
  const metadata = [
    ...(signature ? [`  params: ${JSON.stringify(params)}`] : []),
    ...(inputs === undefined ? [] : [`  inputs: ${JSON.stringify(JSON.stringify(inputs))}`]),
  ];
  await writeFile(join(directory, "MLmodel"), `flavors:\n  typescript:\n    entry_point: model.mjs\n${metadata.length ? `signature:\n${metadata.join("\n")}\n` : ""}`);
  await writeFile(join(directory, "model.mjs"), `
    import { writeFile } from 'node:fs/promises';
    import { join } from 'node:path';
    export function predict(inputs, context) {
      if (inputs === 'wait') return new Promise((resolve) => {
        context.signal.addEventListener('abort', () => {
          void writeFile(join(context.modelDirectory, 'aborted'), 'yes');
          resolve('aborted');
        }, { once: true });
        void writeFile(join(context.modelDirectory, 'started'), 'yes');
      });
      return { inputs, format: context.inputFormat, params: context.params };
    }
  `);
  return directory;
}

async function post(address, body, contentType = "application/json") {
  return await fetch(`${address}/invocations`, {
    method: "POST", headers: { "content-type": contentType },
    body: contentType === "application/json" ? JSON.stringify(body) : body,
  });
}

async function waitForFile(path) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      return await readFile(path, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  assert.fail(`Timed out waiting for ${path}.`);
}

test("TypeScript serving handles MLflow formats and LLM precedence", async (context) => {
  const directory = await modelFixture(context, true);
  const server = await createMlflowModelServer({ modelDirectory: directory, port: 0 });
  context.after(() => server.close());
  const address = await server.listen();
  for (const route of ["/ping", "/health", "/version"]) assert.equal((await fetch(address + route)).status, 200);
  const wrapped = await post(address, { dataframe_split: { columns: ["x"], data: [[1]] }, params: { temperature: 0.2, ignored: 1 } });
  assert.deepEqual(await wrapped.json(), { predictions: {
    inputs: { columns: ["x"], data: [[1]] }, format: "dataframe_split", params: { temperature: 0.2 },
  } });
  const raw = await post(address, { messages: [{ role: "user", content: "hi" }], inputs: [1], temperature: 0.8, params: { x: 1 } });
  assert.deepEqual(await raw.json(), {
    inputs: { messages: [{ role: "user", content: "hi" }], inputs: [1], params: { x: 1 } },
    format: "raw", params: { temperature: 0.8 },
  });
  const csv = await post(address, 'x,y\r\n"a,b","c""d"\r\n', "text/csv");
  assert.deepEqual(await csv.json(), { predictions: {
    inputs: [["x", "y"], ["a,b", 'c"d']], format: "csv", params: { temperature: 0.5 },
  } });
  assert.deepEqual(await (await post(address, { inputs: [1], params: null })).json(), {
    predictions: { inputs: [1], format: "inputs", params: { temperature: 0.5 } },
  });
  assert.equal((await post(address, { inputs: [1], params: { temperature: "bad" } })).status, 400);
  assert.equal((await post(address, { inputs: [1], params: "bad" })).status, 400);
  assert.equal((await post(address, { inputs: [1], instances: [2] })).status, 400);
  assert.equal((await post(address, 'x,"unfinished', "text/csv")).status, 400);
  assert.equal((await post(address, "anything", "text/plain")).status, 415);
});

test("declared parameter shapes and objects are validated", async (context) => {
  const directory = await modelFixture(context, [
    { name: "weights", type: "double", default: [0.1, 0.9], shape: [-1] },
    { name: "options", type: "object", default: { mode: "fast" }, properties: {
      mode: { type: "string", required: true }, count: { type: "integer", required: false },
    } },
  ]);
  const server = await createMlflowModelServer({ modelDirectory: directory, port: 0 });
  context.after(() => server.close());
  const address = await server.listen();
  assert.deepEqual(await (await post(address, { inputs: [1] })).json(), {
    predictions: { inputs: [1], format: "inputs", params: { weights: [0.1, 0.9], options: { mode: "fast" } } },
  });
  assert.equal((await post(address, { inputs: [1], params: { weights: [[1]] } })).status, 400);
  assert.equal((await post(address, { inputs: [1], params: { options: { count: 2 } } })).status, 400);
  assert.equal((await post(address, { inputs: [1], params: { options: { mode: "fast", extra: 1 } } })).status, 400);
  const valid = await post(address, { prompt: "hello", weights: [1, 2], options: { mode: "slow", count: 3 } });
  assert.deepEqual(await valid.json(), {
    inputs: { prompt: "hello" }, format: "raw", params: { weights: [1, 2], options: { mode: "slow", count: 3 } },
  });
});

test("declared column inputs are validated across serving formats", async (context) => {
  const directory = await modelFixture(context, false, [
    { name: "amount", type: "double", required: true },
    { name: "label", type: "string", required: false },
  ]);
  const server = await createMlflowModelServer({ modelDirectory: directory, port: 0 });
  context.after(() => server.close());
  const address = await server.listen();
  const split = await post(address, { dataframe_split: { columns: ["extra", "amount"], data: [["ignored", 1], ["ignored", 2]] } });
  assert.deepEqual(await split.json(), { predictions: {
    inputs: { columns: ["amount"], data: [[1], [2]] }, format: "dataframe_split",
  } });
  const records = await post(address, { dataframe_records: [{ amount: 3, label: "a", extra: true }] });
  assert.deepEqual(await records.json(), { predictions: { inputs: [{ amount: 3, label: "a" }], format: "dataframe_records" } });
  const csv = await post(address, "amount,label,extra\n2.5,ok,ignored\n", "text/csv");
  assert.deepEqual(await csv.json(), { predictions: { inputs: [["amount", "label"], [2.5, "ok"]], format: "csv" } });
  assert.deepEqual(await (await post(address, { dataframe_records: [{ amount: "2.5" }] })).json(), {
    predictions: { inputs: [{ amount: 2.5 }], format: "dataframe_records" },
  });
  assert.equal((await post(address, { inputs: { amount: ["bad"] } })).status, 400);
  assert.equal((await post(address, { dataframe_records: [{ label: "missing" }] })).status, 400);
});

test("declared tensor inputs validate shape and dtype", async (context) => {
  const directory = await modelFixture(context, false, [
    { type: "tensor", "tensor-spec": { dtype: "float64", shape: [-1, 2] } },
  ]);
  const server = await createMlflowModelServer({ modelDirectory: directory, port: 0 });
  context.after(() => server.close());
  const address = await server.listen();
  assert.deepEqual(await (await post(address, { inputs: [[1, 2], [3, 4]] })).json(), {
    predictions: { inputs: [[1, 2], [3, 4]], format: "inputs" },
  });
  assert.equal((await post(address, { inputs: [[1, 2], [3]] })).status, 400);
  assert.equal((await post(address, { inputs: [[1, "bad"]] })).status, 400);
});

test("named tensor inputs accept records and preserve their shape", async (context) => {
  const directory = await modelFixture(context, false, [
    { name: "features", type: "tensor", "tensor-spec": { dtype: "float64", shape: [-1, 2] } },
    { name: "count", type: "tensor", "tensor-spec": { dtype: "int64", shape: [-1] } },
  ]);
  const server = await createMlflowModelServer({ modelDirectory: directory, port: 0 });
  context.after(() => server.close());
  const address = await server.listen();
  const instances = [{ features: [1, 2], count: 1, extra: true }, { features: [3, 4], count: 2 }];
  assert.deepEqual(await (await post(address, { instances })).json(), {
    predictions: { inputs: [{ features: [1, 2], count: 1 }, { features: [3, 4], count: 2 }], format: "instances" },
  });
  assert.equal((await post(address, { inputs: { features: [[1, 2]], count: [1.5] } })).status, 400);
});

test("timestamp and duration tensors accept their JSON representations", async (context) => {
  const directory = await modelFixture(context, false, [
    { name: "time", type: "tensor", "tensor-spec": { dtype: "datetime64[ns]", shape: [-1] } },
    { name: "elapsed", type: "tensor", "tensor-spec": { dtype: "timedelta64[ns]", shape: [-1] } },
  ]);
  const server = await createMlflowModelServer({ modelDirectory: directory, port: 0 });
  context.after(() => server.close());
  const address = await server.listen();
  const inputs = { time: ["2026-01-01T12:00:00Z", "NaT"], elapsed: [1, 2] };
  assert.deepEqual(await (await post(address, { inputs })).json(), { predictions: { inputs, format: "inputs" } });
  assert.equal((await post(address, { inputs: { ...inputs, time: ["not-a-date"] } })).status, 400);
});

test("structured input signatures serialize using MLflow's schema format", async () => {
  const signature = serializeMlflowSignature({ inputs: [{ name: "messages", type: {
    type: "array", items: { type: "object", properties: { content: { type: "string" } } },
  } }] });
  assert.deepEqual(JSON.parse(signature.inputs), [{
    type: "array", items: { type: "object", properties: { content: { type: "string", required: true } } },
    name: "messages", required: true,
  }]);
  if (process.env.MLFLOW_REFERENCE_MODEL === "1" && process.env.MLFLOW_REFERENCE_PYTHON) {
    await promisify(execFile)(process.env.MLFLOW_REFERENCE_PYTHON, ["-c",
      "import sys; from mlflow.types import Schema; Schema.from_json(sys.argv[1])", signature.inputs,
    ]);
  }
});

test("inference deadlines abort the predictor", async (context) => {
  const directory = await modelFixture(context);
  const server = await createMlflowModelServer({ modelDirectory: directory, port: 0, timeoutSeconds: 1 });
  context.after(() => server.close());
  const address = await server.listen();
  const response = await post(address, { inputs: "wait" });
  assert.equal(response.status, 504);
  assert.equal(await waitForFile(join(directory, "aborted")), "yes");
});

test("disconnecting clients cancel in-flight predictions", async (context) => {
  const directory = await modelFixture(context);
  const server = await createMlflowModelServer({ modelDirectory: directory, port: 0 });
  context.after(() => server.close());
  const address = await server.listen();
  const controller = new AbortController();
  const request = fetch(`${address}/invocations`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ inputs: "wait" }), signal: controller.signal,
  });
  const rejected = assert.rejects(request, { name: "AbortError" });
  assert.equal(await waitForFile(join(directory, "started")), "yes");
  controller.abort();
  await rejected;
  assert.equal(await waitForFile(join(directory, "aborted")), "yes");
});

test("a logged TypeScript model can be served by its model URI", async (context) => {
  const directory = await modelFixture(context, true);
  const tracking = createMlflowServer({ port: 0, databasePath: join(directory, "tracking.db"), artifactRoot: join(directory, "artifacts") });
  context.after(() => tracking.close());
  const trackingUri = await tracking.listen();
  const client = new MlflowClient({ trackingUri });
  const experiment = await client.createExperiment("serving");
  // Keep tracking files outside the packaged model directory.
  const modelDirectory = await mkdtemp(join(tmpdir(), "mlflow-model-package-"));
  context.after(() => rm(modelDirectory, { recursive: true, force: true }));
  for (const file of ["MLmodel", "model.mjs"]) await writeFile(join(modelDirectory, file), await readFile(join(directory, file)));
  const model = await client.logTypeScriptModel(experiment, { modelDirectory });
  const server = await createMlflowModelServer({ modelUri: `models:/${model.info.model_id}`, trackingUri, port: 0 });
  context.after(() => server.close());
  const address = await server.listen();
  assert.deepEqual(await (await post(address, { prompt: "hello", temperature: 0.3 })).json(), {
    inputs: { prompt: "hello" }, format: "raw", params: { temperature: 0.3 },
  });
});

test("model loading reports unsupported flavors and malformed signatures", async (context) => {
  const directory = await modelFixture(context);
  await writeFile(join(directory, "MLmodel"), "flavors:\n  unknown: {}\n");
  await assert.rejects(createMlflowModelServer({ modelDirectory: directory, port: 0 }), /supported model flavor|must contain python_function/);
  await writeFile(join(directory, "MLmodel"), "flavors:\n  typescript:\n    entry_point: model.mjs\nsignature:\n  params: invalid\n");
  await assert.rejects(createMlflowModelServer({ modelDirectory: directory, port: 0 }), /signature.params/);
});

test("Python pyfunc models serve through the MLflow scoring runtime", {
  skip: process.env.MLFLOW_REFERENCE_MODEL !== "1" || process.env.MLFLOW_REFERENCE_PYTHON === undefined,
  timeout: 240_000,
}, async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "mlflow-python-model-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const modelDirectory = join(directory, "model");
  await promisify(execFile)(process.env.MLFLOW_REFERENCE_PYTHON, [
    fileURLToPath(new URL("./python_model_fixture.py", import.meta.url)), modelDirectory,
  ], { timeout: 120_000 });
  const server = await createMlflowModelServer({
    modelDirectory, port: 0, envManager: "local", pythonExecutable: process.env.MLFLOW_REFERENCE_PYTHON,
  });
  context.after(() => server.close());
  const address = await server.listen();
  assert.equal((await fetch(`${address}/ping`)).status, 200);
  assert.deepEqual(await (await post(address, { dataframe_split: { columns: ["x"], data: [[1]] } })).json(), {
    predictions: { kind: "DataFrame", params: { temperature: 0.5 } },
  });
  assert.deepEqual(await (await post(address, {
    messages: [{ role: "user", content: "hi" }], inputs: [1], temperature: 0.2,
  })).json(), {
    kind: "dict", params: { temperature: 0.2 },
  });
  assert.equal((await post(address, { inputs: [1], params: { temperature: "bad" } })).status, 400);
});

test("registered models can resolve application dependencies in an isolated download directory", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "mlflow-app-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const tracking = createMlflowServer({ port: 0, databasePath: join(root, "tracking.db"), artifactRoot: join(root, "artifacts") });
  context.after(() => tracking.close());
  const trackingUri = await tracking.listen();
  const client = new MlflowClient({ trackingUri });
  const experiment = await client.createExperiment("dependencies");
  const modelDirectory = await modelFixture(context);
  await writeFile(join(modelDirectory, "model.mjs"), `
    import { score } from "local-estimator";
    export function predict(input) { return score(input); }
  `);
  const logged = await client.logTypeScriptModel(experiment, { modelDirectory });
  const options = { modelUri: `models:/${logged.info.model_id}`, trackingUri, modelDownloadRoot: root, port: 0 };
  const downloads = async () => (await readdir(root)).filter((name) => name.startsWith("mlflow-ts-model-"));
  await assert.rejects(createMlflowModelServer(options), /local-estimator/);
  assert.deepEqual(await downloads(), []);
  const dependency = join(root, "node_modules", "local-estimator");
  await mkdir(dependency, { recursive: true });
  await writeFile(join(dependency, "package.json"), '{"type":"module","exports":"./index.js"}');
  await writeFile(join(dependency, "index.js"), 'export function score(x) { return x * 2; }');
  const server = await createMlflowModelServer(options);
  try {
    const address = await server.listen();
    assert.deepEqual(await (await post(address, { inputs: 21 })).json(), { predictions: 42 });
    assert.equal((await downloads()).length, 1);
  } finally {
    await server.close();
  }
  assert.deepEqual(await downloads(), []);
  assert.ok((await readdir(root)).includes("node_modules"));
});
