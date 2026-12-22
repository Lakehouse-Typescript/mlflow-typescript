import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { MlflowClient } from "../dist/client.js";
import { MlflowProjectCancelledError, runMlflowProject } from "../dist/projects.js";
import { createMlflowServer } from "../dist/server/app.js";

async function fixture(context, script = "") {
  const root = await mkdtemp(join(tmpdir(), "mlflow-docker-test-"));
  const project = join(root, "project");
  const bin = join(root, "bin");
  await mkdir(project);
  await mkdir(bin);
  await writeFile(join(project, "MLproject"), `name: docker-example
docker_env:
  image: example/base:1
  volumes: ["/host/data:/data:ro"]
  environment: [HOME, [CUSTOM_VALUE, "two words"]]
entry_points:
  main:
    parameters:
      value: {type: string, default: hello}
    command: "node task.mjs {value}"
`);
  await writeFile(join(project, "task.mjs"), script);
  const log = join(root, "docker.jsonl");
  const state = join(root, "image-present");
  const executable = join(bin, "docker");
  await writeFile(executable, `#!/usr/bin/env node
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
const entry = { args, config: process.env.DOCKER_CONFIG };
if (args[0] === 'login') entry.inputLength = fs.readFileSync(0, 'utf8').length;
if (args[0] === 'build') entry.dockerfile = fs.readFileSync(args[args.indexOf('--file') + 1], 'utf8');
fs.appendFileSync(process.env.MLFLOW_TEST_DOCKER_LOG, JSON.stringify(entry) + '\\n');
if (args[0] === 'info') process.exit(process.env.MLFLOW_TEST_DOCKER_FAIL === 'info' ? 1 : 0);
if (args[0] === 'image') {
  if (!fs.existsSync(process.env.MLFLOW_TEST_DOCKER_STATE)) process.exit(1);
  console.log('sha256:example');
} else if (args[0] === 'pull' || args[0] === 'build') {
  fs.writeFileSync(process.env.MLFLOW_TEST_DOCKER_STATE, 'yes');
} else if (args[0] === 'run') {
  const shell = args.indexOf('/bin/sh');
  const env = { ...process.env };
  if (args.includes('--env-file')) {
    for (const line of fs.readFileSync(args[args.indexOf('--env-file') + 1], 'utf8').trimEnd().split('\\n')) {
      const separator = line.indexOf('=');
      env[line.slice(0, separator)] = line.slice(separator + 1);
    }
  }
  const result = spawnSync('/bin/sh', args.slice(shell + 1), { stdio: 'inherit', env });
  process.exit(result.status ?? 1);
}
`);
  await chmod(executable, 0o755);
  const previous = Object.fromEntries(["PATH", "MLFLOW_TEST_DOCKER_LOG", "MLFLOW_TEST_DOCKER_STATE", "MLFLOW_TEST_DOCKER_FAIL"].map((key) => [key, process.env[key]]));
  process.env.PATH = `${bin}:${process.env.PATH}`;
  process.env.MLFLOW_TEST_DOCKER_LOG = log;
  process.env.MLFLOW_TEST_DOCKER_STATE = state;
  delete process.env.MLFLOW_TEST_DOCKER_FAIL;
  const server = createMlflowServer({ port: 0, databasePath: join(root, "tracking.db"), artifactRoot: join(root, "artifacts") });
  const trackingUri = await server.listen();
  context.after(async () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await server.close();
    await rm(root, { recursive: true, force: true });
  });
  const commands = async () => (await readFile(log, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  return { project, trackingUri, client: new MlflowClient({ trackingUri }), commands };
}

test("Docker projects pull images, forward configuration and record image tags", { skip: process.platform === "win32" }, async (context) => {
  const { project, trackingUri, client, commands } = await fixture(context, `
    import { writeFileSync } from 'node:fs';
    writeFileSync('result.json', JSON.stringify({ args: process.argv.slice(2), custom: process.env.CUSTOM_VALUE, id: process.env.MLFLOW_RUN_ID, path: process.env.PATH, host: process.env.DOCKER_HOST }));
  `);
  const manifest = (await readFile(join(project, "MLproject"), "utf8"))
    .replace('environment: [HOME,', 'environment: [[PATH, "/container-only"], [DOCKER_HOST, "container-host"], HOME,')
    .replace('node task.mjs', `${process.execPath} task.mjs`);
  await writeFile(join(project, "MLproject"), manifest);
  const result = await runMlflowProject({ projectUri: project, trackingUri, parameters: { value: "a 'quoted' value" }, dockerArgs: { gpus: "all", t: true } });
  assert.deepEqual(JSON.parse(await readFile(join(project, "result.json"), "utf8")), {
    args: ["a 'quoted' value"], custom: "two words", id: result.runId, path: "/container-only", host: "container-host",
  });
  const calls = await commands();
  assert.ok(calls.some(({ args }) => args[0] === "pull" && args[1] === "example/base:1"));
  const run = calls.find(({ args }) => args[0] === "run").args;
  assert.ok(run.includes("--rm") && run.includes("--gpus") && run.includes("all") && run.includes("-t"));
  assert.ok(run.includes("/host/data:/data:ro") && run.includes("CUSTOM_VALUE"));
  const tags = Object.fromEntries((await client.getRun(result.runId)).data.tags.map(({ key, value }) => [key, value]));
  assert.equal(tags["mlflow.project.env"], "docker");
  assert.equal(tags["mlflow.docker.image.uri"], "example/base:1");
  assert.equal(tags["mlflow.docker.image.id"], "sha256:example");
});

test("Docker project builds use an isolated login configuration", { skip: process.platform === "win32" }, async (context) => {
  const { project, trackingUri, commands } = await fixture(context);
  const result = await runMlflowProject({ projectUri: project, trackingUri, buildImage: true,
    dockerAuth: { username: "user", password: "secret-value", registry: "registry.example.com" } });
  assert.equal(result.status, "FINISHED");
  const calls = await commands();
  const login = calls.find(({ args }) => args[0] === "login");
  assert.equal(login.inputLength, "secret-value\n".length);
  assert.ok(!JSON.stringify(calls).includes("secret-value"));
  assert.ok(calls.find(({ args }) => args[0] === "build").dockerfile.includes("FROM example/base:1\nCOPY . /mlflow/projects/code/"));
  await assert.rejects(readFile(join(login.config, "config.json")), { code: "ENOENT" });
});

test("Docker project CLI accepts build and run options", { skip: process.platform === "win32" }, async (context) => {
  const { project, trackingUri, commands } = await fixture(context);
  const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  await promisify(execFile)(process.execPath, [cli, "run", project, "--tracking-uri", trackingUri, "--build-image", "-A", "gpus=all", "-A", "t"]);
  const calls = await commands();
  assert.ok(calls.some(({ args }) => args[0] === "build"));
  const run = calls.find(({ args }) => args[0] === "run").args;
  assert.ok(run.includes("--gpus") && run.includes("all") && run.includes("-t"));
});

test("Docker errors finalize the run and local overrides remain available", { skip: process.platform === "win32" }, async (context) => {
  const { project, trackingUri, client, commands } = await fixture(context);
  process.env.MLFLOW_TEST_DOCKER_FAIL = "info";
  await assert.rejects(runMlflowProject({ projectUri: project, trackingUri }), /Docker daemon is unavailable/);
  assert.equal((await client.searchRuns({ experimentIds: ["0"] })).items[0].info.status, "FAILED");
  const count = (await commands()).length;
  await assert.rejects(runMlflowProject({ projectUri: project, trackingUri, dockerArgs: { detach: true } }), /reserved or invalid/);
  const result = await runMlflowProject({ projectUri: project, trackingUri, envManager: "local" });
  assert.equal(result.status, "FINISHED");
  assert.equal((await commands()).length, count);
});

test("cancelling a Docker project removes its named container", { skip: process.platform !== "linux", timeout: 30_000 }, async (context) => {
  const { project, trackingUri, client, commands } = await fixture(context, `
    import { writeFileSync } from 'node:fs';
    writeFileSync('started', process.env.MLFLOW_RUN_ID);
    setInterval(() => {}, 1000);
  `);
  const controller = new AbortController();
  const outcome = runMlflowProject({ projectUri: project, trackingUri, signal: controller.signal })
    .then((value) => ({ value }), (error) => ({ error }));
  try {
    let runId;
    for (let i = 0; i < 400 && !runId; i++) {
      try { runId = await readFile(join(project, "started"), "utf8"); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
      if (!runId) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(runId);
    controller.abort();
    assert.ok((await outcome).error instanceof MlflowProjectCancelledError);
    const calls = await commands();
    const run = calls.find(({ args }) => args[0] === "run").args;
    const name = run[run.indexOf("--name") + 1];
    assert.ok(calls.some(({ args }) => args[0] === "rm" && args[1] === "--force" && args[2] === name));
    assert.equal((await client.getRun(runId)).info.status, "KILLED");
  } finally {
    controller.abort();
    await outcome;
  }
});

test("Docker builds and runs a project against the tracking server", {
  skip: process.platform !== "linux" || process.env.MLFLOW_DOCKER_INTEGRATION !== "1", timeout: 300_000,
}, async (context) => {
  const root = await mkdtemp(join(tmpdir(), "mlflow-docker-integration-"));
  const project = join(root, "project");
  const imageName = `mlflow-project-test-${randomUUID()}`;
  await mkdir(project);
  await writeFile(join(project, "MLproject"), `name: ${imageName}\ndocker_env:\n  image: ${process.env.MLFLOW_DOCKER_TEST_IMAGE ?? "node:24-slim"}\nentry_points:\n  main:\n    command: "node task.mjs"\n`);
  await writeFile(join(project, "task.mjs"), `
    const response = await fetch(process.env.MLFLOW_TRACKING_URI + '/api/2.0/mlflow/runs/log-metric', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ run_id: process.env.MLFLOW_RUN_ID, key: 'container', value: 1, timestamp: Date.now(), step: 0 }),
    });
    if (!response.ok) throw new Error(await response.text());
  `);
  const server = createMlflowServer({ port: 0, databasePath: join(root, "tracking.db"), artifactRoot: join(root, "artifacts") });
  const trackingUri = await server.listen();
  context.after(async () => {
    await promisify(execFile)("docker", ["image", "rm", "--force", imageName]).catch(() => undefined);
    await server.close();
    await rm(root, { recursive: true, force: true });
  });
  const result = await runMlflowProject({ projectUri: project, trackingUri, buildImage: true, dockerArgs: { network: "host" } });
  const run = await new MlflowClient({ trackingUri }).getRun(result.runId);
  assert.equal(run.info.status, "FINISHED");
  assert.equal(run.data.metrics.find((metric) => metric.key === "container").value, 1);
});
