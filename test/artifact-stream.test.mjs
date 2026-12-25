import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { MlflowClient } from "../dist/client.js";
import { createMlflowServer } from "../dist/server/app.js";
import { FileSystemMlflowArtifactStore } from "../dist/server/artifact-store.js";

function artifactUrl(uri, run, path) {
  const root = run.info.artifact_uri.slice("mlflow-artifacts:".length).split("/").filter(Boolean);
  return `${uri}/api/2.0/mlflow-artifacts/artifacts/${[...root, ...path.split("/")].map(encodeURIComponent).join("/")}`;
}

async function withServer(storeFactory, runTest) {
  const directory = await mkdtemp(join(tmpdir(), "mlflow-artifact-stream-"));
  const store = storeFactory?.(join(directory, "objects"));
  const server = createMlflowServer({
    port: 0, databasePath: join(directory, "tracking.db"), artifactRoot: join(directory, "artifacts"),
    bodyLimit: 4096, ...(store === undefined ? {} : { artifactStore: store }),
  });
  try {
    const uri = await server.listen();
    const client = new MlflowClient({ trackingUri: uri });
    const experiment = await client.createExperiment("stream uploads");
    const run = await client.createRun(experiment);
    await runTest({ uri, client, run });
  } finally {
    await server.close();
    await rm(directory, { recursive: true, force: true });
  }
}

test("HEAD preserves artifact bytes and only DELETE removes the file", async () => {
  await withServer(undefined, async ({ uri, client, run }) => {
    const url = artifactUrl(uri, run, "data/file");
    const bytes = Buffer.from([0, 255, 1]);
    await client.uploadArtifact(run.info.run_id, "data/file", bytes);
    const head = await fetch(url, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("content-type"), "application/octet-stream");
    assert.equal((await head.arrayBuffer()).byteLength, 0);
    assert.deepEqual(Buffer.from(await (await fetch(url)).arrayBuffer()), bytes);
    assert.equal((await fetch(url, { method: "DELETE" })).status, 200);
    assert.equal((await fetch(url, { method: "HEAD" })).status, 404);
  });
});

test("artifact uploads preserve arbitrary media bytes and enforce the limit", async () => {
  await withServer(undefined, async ({ uri, client, run }) => {
    const url = artifactUrl(uri, run, "data/file");
    const original = Buffer.from([0, 255, 10, 123, 0]);
    await client.uploadArtifact(run.info.run_id, "data/file", original, "image/png");
    assert.deepEqual(Buffer.from(await (await fetch(url)).arrayBuffer()), original);
    await client.uploadArtifact(run.info.run_id, "data/file", "{unfinished", "application/json");
    assert.equal(await (await fetch(url)).text(), "{unfinished");
    const declared = await fetch(url, { method: "PUT", body: Buffer.alloc(4097), headers: { "content-type": "application/octet-stream" } });
    assert.equal(declared.status, 413);
    const streamed = await fetch(url, {
      method: "PUT", body: Readable.toWeb(Readable.from([Buffer.alloc(3000), Buffer.alloc(2000)])),
      duplex: "half", headers: { "content-type": "application/octet-stream" },
    });
    assert.equal(streamed.status, 413);
    assert.equal(await (await fetch(url)).text(), "{unfinished");
    await client.uploadArtifact(run.info.run_id, "data/file", Buffer.alloc(0));
    assert.equal((await (await fetch(url)).arrayBuffer()).byteLength, 0);
  });
});

test("artifact stores receive a stream before the upload finishes", { timeout: 15000 }, async () => {
  let received;
  const started = new Promise((resolve) => { received = resolve; });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await withServer((root) => {
    const store = new FileSystemMlflowArtifactStore(root);
    const write = store.writeStream.bind(store);
    store.writeStream = async (...args) => { received(); await write(...args); };
    return store;
  }, async ({ uri, run }) => {
    const body = Readable.from((async function* () {
      yield Buffer.from("first");
      await gate;
      yield Buffer.from("second");
    })());
    const upload = fetch(artifactUrl(uri, run, "stream"), {
      method: "PUT", body: Readable.toWeb(body), duplex: "half", headers: { "content-type": "application/octet-stream" },
    });
    try {
      await started;
    } finally {
      release();
    }
    assert.equal((await upload).status, 200);
    assert.equal(await (await fetch(artifactUrl(uri, run, "stream"))).text(), "firstsecond");
  });
});

test("byte-only custom artifact stores remain supported", async () => {
  await withServer((root) => {
    const store = new FileSystemMlflowArtifactStore(root);
    return Object.fromEntries(["list", "read", "open", "write", "writeMultipart", "delete"].map((key) => [key, store[key].bind(store)]));
  }, async ({ client, run }) => {
    await client.logStream(run.info.run_id, Readable.from([Buffer.from("one"), Buffer.from("two")]), "file");
    assert.equal(Buffer.from(await client.downloadArtifact(run.info.run_id, "file")).toString(), "onetwo");
  });
});

test("multipart parts are streamed and rejected retries preserve the prior part", async () => {
  await withServer(undefined, async ({ uri, client, run }) => {
    const root = run.info.artifact_uri.slice("mlflow-artifacts:".length).split("/").filter(Boolean).map(encodeURIComponent).join("/");
    const endpoint = `${uri}/api/2.0/mlflow-artifacts/mpu`;
    const created = await fetch(`${endpoint}/create/${root}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: "parts", num_parts: 1 }),
    });
    assert.equal(created.status, 200);
    const { upload_id, credentials: [credential] } = await created.json();
    const bytes = Buffer.from("original part");
    const put = (body) => fetch(credential.url, { method: "PUT", body, duplex: "half", headers: credential.headers });
    const uploaded = await put(Readable.toWeb(Readable.from([bytes])));
    assert.equal(uploaded.status, 200);
    const etag = uploaded.headers.get("etag");
    assert.equal(etag, `"${createHash("md5").update(bytes).digest("hex")}"`);
    const rejected = await put(Readable.toWeb(Readable.from([Buffer.alloc(3000), Buffer.alloc(2000)])));
    assert.equal(rejected.status, 413);
    const completed = await fetch(`${endpoint}/complete/${root}`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "parts", upload_id, parts: [{ part_number: 1, etag, url: credential.url }] }),
    });
    assert.equal(completed.status, 200);
    assert.deepEqual(Buffer.from(await client.downloadArtifact(run.info.run_id, "parts")), bytes);
  });
});

test("artifact iteration budgets requests and guards against cycles", async () => {
  const { iterateArtifacts } = await import("../dist/index.js");
  const requests = [];
  const store = { async list(root, path, options) {
    requests.push(options);
    return { files: [{ path: "a" }, { path: "b" }], nextPageToken: "next" };
  } };
  const list = (maxItems) => iterateArtifacts(store, "run", "", { maxItems, maxResults: 2 });
  assert.deepEqual(await Array.fromAsync(list(0)), []);
  await assert.rejects(Array.fromAsync(list(NaN)), RangeError);
  assert.equal(requests.length, 0);
  assert.equal((await Array.fromAsync(list(3))).length, 3);
  assert.deepEqual(requests, [{ maxResults: 2 }, { maxResults: 1, pageToken: "next" }]);
  for await (const file of list(9)) { assert.equal(file.path, "a"); break; }
  assert.equal(requests.length, 3);
  const empty = { list: async () => ({ files: [], nextPageToken: "again" }) };
  await assert.rejects(Array.fromAsync(iterateArtifacts(empty, "run", "", { maxItems: 1 })), /repeated page token/);
});

test("aborting a pending artifact page releases the reader and forwards the reason", async () => {
  const { iterateArtifacts } = await import("../dist/index.js");
  const controller = new AbortController();
  const reason = new Error("done");
  let calls = 0;
  const store = { list(_root, _path, { signal }) {
    calls++;
    assert.equal(signal, controller.signal);
    return new Promise(() => {});
  } };
  const read = () => iterateArtifacts(store, "run", "", { maxItems: 1, signal: controller.signal }).next();
  const pending = read();
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
  await assert.rejects(read(), error => error === reason);
  assert.equal(calls, 1);
});
