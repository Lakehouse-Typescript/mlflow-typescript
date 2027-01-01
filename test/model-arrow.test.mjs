import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Table, tableFromArrays, tableFromIPC, tableToIPC, vectorFromArray } from "arrow-typescript";
import { invokeArrow } from "mlflow-typescript/arrow";
import { MlflowError } from "../dist/errors.js";
import { createMlflowModelServer } from "../dist/model-server.js";

async function serve(t, inputs, prediction = "return input", options = {}) {
  const modelDirectory = await mkdtemp(join(tmpdir(), "mlflow-arrow-"));
  t.after(() => rm(modelDirectory, { recursive: true, force: true }));
  await writeFile(join(modelDirectory, "MLmodel"), JSON.stringify({
    flavors: { typescript: { entry_point: "model.mjs" } },
    signature: { inputs, params: [{ name: "scale", type: "double", default: 0.5, shape: null }] },
  }));
  await writeFile(join(modelDirectory, "model.mjs"), `export function predict(input, context) { ${prediction} }`);
  const server = await createMlflowModelServer({ modelDirectory, port: 0, ...options });
  t.after(() => server.close());
  const address = await server.listen();
  const endpoint = new URL("/invocations", address);
  const post = (body, format = "stream") => fetch(endpoint, {
    method: "POST", body,
    headers: { "content-type": format === "json" ? "application/json" : `application/vnd.apache.arrow.${format}` },
  });
  post.endpoint = endpoint;
  return post;
}

const columns = [
  { type: "long", name: "id" },
  { type: "double", name: "value" },
  { type: "string", name: "city", required: false },
];
const id = 9007199254740993n;

test("Arrow files and streams round trip exact keys, nullable data and batch boundaries in signature order", async (t) => {
  const post = await serve(t, columns);
  const input = tableFromArrays({
    extra: [true, false], city: ["München", "Paris"],
    value: vectorFromArray([1.5, null], "float64"), id: new BigInt64Array([id, -id]),
  });
  const table = input.slice(0, 1).concat(input.slice(1));
  for (const format of ["file", "stream"]) {
    const response = await post(tableToIPC(table, format, { dictionaryColumns: ["city"] }), format);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), `application/vnd.apache.arrow.${format}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.subarray(0, 6).toString() === "ARROW1", format === "file");
    const output = tableFromIPC(bytes);
    assert.equal(output.batches.length, 2);
    assert.deepEqual(output.schema.fields.map(({ name }) => name), ["id", "value", "city"]);
    assert.deepEqual(output.toArray(), [
      { id, value: 1.5, city: "München" }, { id: -id, value: null, city: "Paris" },
    ]);
  }
});

test("Arrow requests retain parameter defaults, optional fields, empty schemas and JSON predictions", async (t) => {
  const post = await serve(t, columns, `return [context.inputFormat, context.params.scale,
    input.numRows, input.numCols, context.signal.aborted, input.getChild("id").get(0)?.toString()]`);
  const input = tableFromArrays({ id: new BigInt64Array([id]), value: new Float32Array([4]) });
  assert.deepEqual(await (await post(tableToIPC(input))).json(), { predictions: ["arrow", 0.5, 1, 2, false, String(id)] });
  assert.deepEqual(await (await post(tableToIPC(new Table(input.schema, [])))).json(),
    { predictions: ["arrow", 0.5, 0, 2, false, null] });
});

test("Arrow positional signatures support a RecordBatch response and scalar layouts", async (t) => {
  const post = await serve(t, ["integer", "boolean", "datetime", "binary"].map((type) => ({ type })), "return input.batches[0]");
  const input = tableFromArrays({
    a: new Int32Array([19]), b: [true], c: vectorFromArray([123], "date32"),
    d: vectorFromArray([new Uint8Array([12])], "binary"), drop: [false],
  });
  const response = await post(tableToIPC(input));
  assert.equal(response.status, 200);
  assert.deepEqual(tableFromIPC(await response.arrayBuffer()).toArray(), input.select(["a", "b", "c", "d"]).toArray());
});

test("Arrow validation rejects incompatible columns before running the predictor", async (t) => {
  const post = await serve(t, columns, 'throw new Error("predict called")');
  for (const [input, pattern] of [
    [{ id: [1n] }, /value.*missing/],
    [{ id: [1n], value: ["2"] }, /value.*utf8.*double/],
    [{ id: new BigUint64Array([2n ** 63n]), value: [1] }, /signed 64-bit/],
    [{ id: [1n], value: [NaN] }, /finite/],
    [{ id: [1n], value: [Infinity] }, /finite/],
  ]) {
    const response = await post(tableToIPC(tableFromArrays(input)));
    assert.equal(response.status, 400);
    const error = await response.json();
    assert.equal(error.error_code, "INVALID_PARAMETER_VALUE");
    assert.match(error.message, pattern);
  }
  const tensor = await serve(t, [{ type: "tensor", "tensor-spec": { dtype: "float64", shape: [-1] } }]);
  assert.equal((await tensor(tableToIPC(tableFromArrays({ x: [1] })))).status, 400);
});

test("Arrow transport checks media type, malformed data, framing and configured limits", async (t) => {
  const post = await serve(t);
  const data = tableFromArrays({ x: new Int32Array([1, 2]) });
  const stream = tableToIPC(data);
  const file = tableToIPC(data, "file");
  for (const [body, format] of [[file, "stream"], [stream, "file"], [file.slice(0, -1), "file"],
    [stream.slice(0, 23), "stream"], [new Uint8Array(), "stream"]]) {
    assert.equal((await post(body, format)).status, 400);
  }
  assert.equal((await post(stream, "stream; charset=utf-8")).status, 415);
  const limited = await serve(t, undefined, "return input", { bodyLimit: stream.length - 1 });
  assert.equal((await limited(stream)).status, 413);
  assert.deepEqual(tableFromIPC(await (await post(stream)).arrayBuffer()).toArray(), data.toArray());
});

test("JSON projection keeps sparse and special keys, validates shape, and casts only selected cells", async (t) => {
  const post = await serve(t, [
    { name: "__proto__", type: "integer" }, { name: "x", type: "integer", required: false },
  ]);
  const request = (payload) => post(JSON.stringify(payload), "json");
  const first = { ["__proto__"]: "42", skip: "x" };
  const records = await request({ dataframe_records: [first, { x: "5" }] });
  assert.deepEqual(await records.json(), { predictions: [{ ["__proto__"]: 42, x: null }, { ["__proto__"]: null, x: 5 }] });
  const columnar = await request({ inputs: { skip: [1, 2], ["__proto__"]: ["42", "41"] } });
  assert.deepEqual(await columnar.json(), { predictions: { ["__proto__"]: [42, 41] } });
  assert.equal((await request({ inputs: { skip: [1], ["__proto__"]: ["42", "41"] } })).status, 400);
  assert.equal((await request({ dataframe_split: { columns: ["__proto__", "__proto__"], data: [[1, 2]] } })).status, 400);
});

test("the Arrow client accepts a batch or table, decodes JSON, and retains prediction errors", async (t) => {
  const { endpoint } = await serve(t, columns);
  const input = tableFromArrays({ id: [id], value: [1.5] });
  const stream = await invokeArrow(endpoint, input.batches[0]);
  assert.equal(stream.format, "stream");
  assert.deepEqual(stream.predictions.toArray(), input.toArray());
  const file = await invokeArrow(endpoint.href, input, { format: "file", ipc: { compression: "lz4" } });
  assert.equal(file.format, "file");
  assert.deepEqual(file.predictions.toArray(), input.toArray());
  const json = await serve(t, columns, "return [42]");
  assert.deepEqual(await invokeArrow(json.endpoint, input), { format: "json", predictions: [42] });
  await assert.rejects(invokeArrow(endpoint, input.select(["id"])), (error) => {
    assert.ok(error instanceof MlflowError);
    assert.equal(error.errorCode, "INVALID_PARAMETER_VALUE");
    assert.equal(error.status, 400);
    assert.equal(error.endpoint, endpoint.href);
    assert.match(error.message, /value.*missing/);
    return true;
  });
  await assert.rejects(invokeArrow(endpoint, input, { signal: AbortSignal.abort() }), { name: "AbortError" });
});

test("model serving checks the value type of Arrow runs", async t => {
  const arrow = await import("arrow-typescript");
  if (!("runEndEncoded" in arrow)) return t.skip("Requires Arrow run-end encoding");
  const post = await serve(t, [{ name: "id", type: "long" }]);
  const values = [id, id, null, id + 1n];
  const runs = type => arrow.runEndEncoded("int32", type);
  const table = tableFromArrays({ id: vectorFromArray(values, runs("int64")) });
  const response = await post(tableToIPC(table, "stream"));
  assert.equal(response.status, 200);
  assert.deepEqual(tableFromIPC(new Uint8Array(await response.arrayBuffer())).getChild("id").toArray(), values);
  const wrong = tableFromArrays({ id: vectorFromArray(["1", "1"], runs("utf8")) });
  assert.equal((await post(tableToIPC(wrong, "file"), "file")).status, 400);
});
