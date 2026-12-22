import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { MlflowClient } from "../dist/client.js";
import { MlflowProjectCancelledError, runMlflowProject } from "../dist/projects.js";
import { createMlflowServer } from "../dist/server/app.js";

async function fixture(context, script) {
  const root = await mkdtemp(join(tmpdir(), "mlflow-project-test-"));
  const project = join(root, "project");
  await mkdir(project);
  await writeFile(join(project, "MLproject"), 'name: example\nentry_points:\n  main:\n    command: "node task.mjs"\n');
  await writeFile(join(project, "task.mjs"), script);
  const server = createMlflowServer({ port: 0, databasePath: join(root, "tracking.db"), artifactRoot: join(root, "artifacts") });
  const trackingUri = await server.listen();
  context.after(async () => {
    await server.close();
    await rm(root, { recursive: true, force: true });
  });
  return { project, trackingUri, client: new MlflowClient({ trackingUri }) };
}

async function waitForFile(path, child, diagnostics = () => "") {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try { return await readFile(path, "utf8"); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    if (child && (child.exitCode !== null || child.signalCode !== null)) {
      assert.fail(`Process exited before writing ${path}: ${diagnostics()}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`Timed out waiting for ${path}.`);
}

const waitingProject = `
  import { spawn } from 'node:child_process';
  import { writeFileSync } from 'node:fs';
  spawn(process.execPath, ['-e', \`
    const fs = require('node:fs');
    process.on('SIGTERM', () => { fs.writeFileSync('descendant-stopped', 'yes'); process.exit(0); });
    fs.writeFileSync('descendant-ready', 'yes');
    setInterval(() => {}, 1000);
  \`], { stdio: 'inherit' });
  process.on('SIGTERM', () => process.exit(0));
  writeFileSync('started', process.env.MLFLOW_RUN_ID);
  setInterval(() => {}, 1000);
`;

test("project cancellation terminates the process tree and records KILLED", { skip: process.platform === "win32", timeout: 60_000 }, async (context) => {
  const { project, trackingUri, client } = await fixture(context, waitingProject);
  const controller = new AbortController();
  const outcome = runMlflowProject({ projectUri: project, trackingUri, signal: controller.signal })
    .then((value) => ({ value }), (error) => ({ error }));
  try {
    const runId = await waitForFile(join(project, "started"));
    await waitForFile(join(project, "descendant-ready"));
    controller.abort("stop");
    const result = await outcome;
    assert.ok(result.error instanceof MlflowProjectCancelledError);
    assert.equal(result.error.runId, runId);
    assert.equal(await waitForFile(join(project, "descendant-stopped")), "yes");
    assert.equal((await client.getRun(runId)).info.status, "KILLED");
  } finally {
    controller.abort();
    await outcome;
  }
});

test("cancellation stops a project that ignores SIGTERM", { skip: process.platform !== "linux", timeout: 30_000 }, async (context) => {
  const script = `
    import { writeFileSync } from 'node:fs';
    process.on('SIGTERM', () => writeFileSync('term-received', 'yes'));
    writeFileSync('started', JSON.stringify({ pid: process.pid, runId: process.env.MLFLOW_RUN_ID }));
    setInterval(() => {}, 1000);
  `;
  const { project, trackingUri, client } = await fixture(context, script);
  const controller = new AbortController();
  const outcome = runMlflowProject({ projectUri: project, trackingUri, signal: controller.signal })
    .then((value) => ({ value }), (error) => ({ error }));
  try {
    const { pid, runId } = JSON.parse(await waitForFile(join(project, "started")));
    controller.abort();
    const result = await outcome;
    assert.ok(result.error instanceof MlflowProjectCancelledError);
    assert.equal(await waitForFile(join(project, "term-received")), "yes");
    const deadline = Date.now() + 5_000;
    let stopped = false;
    while (Date.now() < deadline) {
      try { stopped = /\) Z /.test(await readFile(`/proc/${pid}/stat`, "utf8")); }
      catch (error) { if (error.code !== "ENOENT") throw error; stopped = true; }
      if (stopped) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(stopped, "Project process is still running.");
    assert.equal((await client.getRun(runId)).info.status, "KILLED");
  } finally {
    controller.abort();
    await outcome;
  }
});

test("an already cancelled project does not create a run", async (context) => {
  const { project, trackingUri, client } = await fixture(context, "");
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(runMlflowProject({ projectUri: project, trackingUri, signal: controller.signal }), MlflowProjectCancelledError);
  assert.equal((await client.searchRuns({ experimentIds: ["0"] })).items.length, 0);
});

test("cancellation interrupts artifact preparation before creating a run", { timeout: 10_000 }, async (context) => {
  const project = await mkdtemp(join(tmpdir(), "mlflow-project-preparation-"));
  await writeFile(join(project, "MLproject"), 'entry_points:\n  main:\n    parameters:\n      input: path\n    command: "node task.mjs {input}"\n');
  let requestStarted;
  const request = new Promise((resolve) => { requestStarted = resolve; });
  const server = createServer((incoming) => requestStarted(incoming.url));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const controller = new AbortController();
  context.after(async () => {
    controller.abort();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(project, { recursive: true, force: true });
  });
  const outcome = runMlflowProject({
    projectUri: project, trackingUri: `http://127.0.0.1:${server.address().port}`,
    parameters: { input: "runs:/example/data" }, signal: controller.signal,
  }).then((value) => ({ value }), (error) => ({ error }));
  const first = await Promise.race([request, outcome]);
  assert.match(first, /\/runs\/get\?/);
  controller.abort("stop preparation");
  const result = await outcome;
  assert.ok(result.error instanceof MlflowProjectCancelledError);
  assert.equal(result.error.runId, undefined);
  assert.equal(result.error.cause, "stop preparation");
});

test("project finalization preserves a terminal status set by the command", async (context) => {
  const script = `
    import { writeFileSync } from 'node:fs';
    const id = process.env.MLFLOW_RUN_ID;
    writeFileSync('run-id', id);
    const response = await fetch(process.env.MLFLOW_TRACKING_URI + '/api/2.0/mlflow/runs/update', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ run_id: id, status: 'FINISHED', end_time: 1234 }),
    });
    if (!response.ok) throw new Error(await response.text());
    process.exitCode = 1;
  `;
  const { project, trackingUri, client } = await fixture(context, script);
  await assert.rejects(runMlflowProject({ projectUri: project, trackingUri }), /exited with 1/);
  const run = await client.getRun(await waitForFile(join(project, "run-id")));
  assert.equal(run.info.status, "FINISHED");
  assert.equal(run.info.end_time, 1234);
});

test("undeclared project parameters are passed as arguments and logged", async (context) => {
  const script = `
    import { writeFileSync } from 'node:fs';
    writeFileSync('args.json', JSON.stringify(process.argv.slice(2)));
  `;
  const { project, trackingUri, client } = await fixture(context, script);
  await writeFile(join(project, "MLproject"), 'entry_points:\n  main:\n    parameters:\n      declared: string\n    command: "node task.mjs {declared}"\n');
  const extra = "a 'quoted' value; $(touch unexpected)";
  const result = await runMlflowProject({
    projectUri: project, trackingUri, parameters: { declared: "two words", "extra-key": extra, empty: "" },
  });
  assert.deepEqual(JSON.parse(await readFile(join(project, "args.json"), "utf8")), ["two words", "--extra-key", extra, "--empty", ""]);
  assert.deepEqual(Object.fromEntries((await client.getRun(result.runId)).data.params.map(({ key, value }) => [key, value])), {
    declared: "two words", "extra-key": extra, empty: "",
  });
  await assert.rejects(readFile(join(project, "unexpected")), { code: "ENOENT" });
});

test("project argument expansion matches the Python reference", {
  skip: process.env.MLFLOW_REFERENCE_PROJECT !== "1" || process.env.MLFLOW_REFERENCE_PYTHON === undefined || process.platform === "win32",
  timeout: 60_000,
}, async (context) => {
  const script = `
    import { writeFileSync } from 'node:fs';
    writeFileSync('args.json', JSON.stringify(process.argv.slice(2)));
  `;
  const { project, trackingUri } = await fixture(context, script);
  await writeFile(join(project, "MLproject"), 'entry_points:\n  main:\n    parameters:\n      declared: string\n    command: "node task.mjs {declared}"\n');
  const parameters = { declared: "two words", extra: "a 'quoted' value; $(touch unexpected)", empty: "" };
  await runMlflowProject({ projectUri: project, trackingUri, parameters });
  const reference = spawnSync(process.env.MLFLOW_REFERENCE_PYTHON, ["-c", `
import json, shlex, sys
from mlflow.projects._project_spec import EntryPoint
entry = EntryPoint("main", {"declared": "string"}, "node task.mjs {declared}")
print(json.dumps(shlex.split(entry.compute_command(json.load(sys.stdin), None))[2:]))
`], { input: JSON.stringify(parameters), encoding: "utf8", timeout: 45_000 });
  assert.equal(reference.status, 0, reference.stderr);
  assert.deepEqual(JSON.parse(await readFile(join(project, "args.json"), "utf8")), JSON.parse(reference.stdout));
});

test("explicit shell script entry points work alongside named entries", { skip: process.platform === "win32" }, async (context) => {
  const { project, trackingUri } = await fixture(context, "");
  await mkdir(join(project, "nested scripts"));
  await writeFile(join(project, "nested scripts", "task.sh"), 'printf "%s\\n" "$@" > script-args\n');
  const result = await runMlflowProject({ projectUri: project, trackingUri, entryPoint: "nested scripts/task.sh", parameters: { count: "two words" } });
  assert.equal(result.entryPoint, "nested scripts/task.sh");
  assert.equal(await readFile(join(project, "script-args"), "utf8"), "--count\ntwo words\n");
});

test("explicit Python scripts work without an MLproject", { skip: process.platform === "win32" || spawnSync("python3", ["--version"]).status !== 0 }, async (context) => {
  const { project, trackingUri } = await fixture(context, "");
  await rm(join(project, "MLproject"));
  await rm(join(project, "task.mjs"));
  await mkdir(join(project, "nested"));
  await writeFile(join(project, "nested", "task.py"), 'import json, sys\nwith open("script-args.json", "w") as output:\n    json.dump(sys.argv[1:], output)\n');
  await runMlflowProject({ projectUri: project, trackingUri, entryPoint: "nested/task.py", parameters: { count: "3" } });
  assert.deepEqual(JSON.parse(await readFile(join(project, "script-args.json"), "utf8")), ["--count", "3"]);
});

test("project files are recognized regardless of filename case", async (context) => {
  const { project, trackingUri } = await fixture(context, "");
  await rm(join(project, "MLproject"));
  await writeFile(join(project, "mlproject"), 'name: lowercase\nentry_points:\n  train:\n    command: "node task.mjs"\n');
  const result = await runMlflowProject({ projectUri: project, trackingUri, entryPoint: "train" });
  assert.equal(result.projectName, "lowercase");
  assert.equal(result.status, "FINISHED");
});

test("local Git revisions run in a clone and preserve the working tree", {
  skip: spawnSync("git", ["--version"]).status !== 0,
}, async (context) => {
  const { project, trackingUri, client } = await fixture(context, "");
  const nested = join(project, "nested");
  await mkdir(nested);
  await writeFile(join(nested, "MLproject"), 'entry_points:\n  main:\n    command: "node task.mjs"\n');
  await writeFile(join(nested, "task.mjs"), `
    import { readFileSync, writeFileSync } from 'node:fs';
    writeFileSync(process.argv[3], readFileSync('version.txt', 'utf8') + readFileSync('deps/value.txt', 'utf8'));
  `);
  const gitAt = (cwd, ...args) => {
    const result = spawnSync("git", ["-c", "user.name=Project Test", "-c", "user.email=project@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const git = (...args) => gitAt(project, ...args);
  const dependency = join(project, "..", "dependency");
  await mkdir(dependency);
  gitAt(dependency, "init", "--quiet");
  await writeFile(join(dependency, "value.txt"), "-dependency");
  gitAt(dependency, "add", ".");
  gitAt(dependency, "commit", "--quiet", "-m", "dependency");
  git("init", "--quiet");
  git("-c", "protocol.file.allow=always", "submodule", "add", "--quiet", dependency, "nested/deps");
  await writeFile(join(nested, "version.txt"), "first");
  git("add", ".");
  git("commit", "--quiet", "-m", "first");
  const firstCommit = git("rev-parse", "HEAD");
  git("tag", "release-v1");
  git("branch", "release-branch");
  await writeFile(join(nested, "version.txt"), "second");
  git("add", ".");
  git("commit", "--quiet", "-m", "second");
  const currentCommit = git("rev-parse", "HEAD");
  await writeFile(join(nested, "version.txt"), "uncommitted");
  const originalStatus = git("status", "--porcelain");
  const output = join(project, "..", "output.txt");
  const previousProtocol = process.env.GIT_ALLOW_PROTOCOL;
  process.env.GIT_ALLOW_PROTOCOL = "file";
  try {
    for (const [projectUri, version] of [[project, firstCommit], [pathToFileURL(project).href, "release-v1"], [project, "release-branch"]]) {
      const result = await runMlflowProject({ projectUri, version, subdirectory: "nested", trackingUri, parameters: { output } });
      assert.equal(await readFile(output, "utf8"), "first-dependency");
      assert.equal((await client.getRun(result.runId)).data.tags.find((tag) => tag.key === "mlflow.source.git.commit").value, firstCommit);
      assert.equal(git("rev-parse", "HEAD"), currentCommit);
      assert.equal(git("status", "--porcelain"), originalStatus);
      assert.equal(await readFile(join(nested, "version.txt"), "utf8"), "uncommitted");
    }
  } finally {
    if (previousProtocol === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
    else process.env.GIT_ALLOW_PROTOCOL = previousProtocol;
  }
});

test("explicit project runs reuse the existing run and its experiment", async (context) => {
  const script = `
    import { writeFileSync } from 'node:fs';
    const id = process.env.MLFLOW_RUN_ID;
    const response = await fetch(process.env.MLFLOW_TRACKING_URI + '/api/2.0/mlflow/runs/get?run_id=' + id);
    const { run } = await response.json();
    writeFileSync('run.json', JSON.stringify({ id, experiment: process.env.MLFLOW_EXPERIMENT_ID, status: run.info.status }));
  `;
  const { project, trackingUri, client } = await fixture(context, script);
  await writeFile(join(project, "MLproject"), 'entry_points:\n  main:\n    parameters:\n      seed: string\n    command: "node task.mjs {seed}"\n');
  const experimentId = await client.createExperiment("project resume");
  const original = await client.createRun(experimentId);
  const runId = original.info.run_id;
  await client.logParam(runId, "seed", "42");
  await client.updateRun(runId, { status: "FINISHED", endTime: 1234 });
  const result = await runMlflowProject({ projectUri: project, trackingUri, runId, parameters: { seed: "42", region: "west" } });
  assert.equal(result.runId, runId);
  assert.deepEqual(JSON.parse(await readFile(join(project, "run.json"), "utf8")), { id: runId, experiment: experimentId, status: "RUNNING" });
  const resumed = await client.getRun(runId);
  assert.equal(resumed.info.start_time, original.info.start_time);
  assert.equal(resumed.info.status, "FINISHED");
  assert.deepEqual(Object.fromEntries(resumed.data.params.map(({ key, value }) => [key, value])), { seed: "42", region: "west" });
  assert.equal((await client.searchRuns({ experimentIds: [experimentId] })).items.length, 1);

  const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  await promisify(execFile)(process.execPath, [cli, "run", project, "--tracking-uri", trackingUri, "--run-id", runId, "--run-name", "continued", "-P", "seed=42"]);
  assert.equal((await client.getRun(runId)).info.run_name, "continued");
  await writeFile(join(project, "task.mjs"), "process.exitCode = 1;\n");
  await assert.rejects(runMlflowProject({ projectUri: project, trackingUri, runId, parameters: { seed: "42" } }), /exited with 1/);
  assert.equal((await client.getRun(runId)).info.status, "FAILED");
});

test("project resume rejects conflicts and deleted runs before changing status", async (context) => {
  const { project, trackingUri, client } = await fixture(context, "");
  const experimentId = await client.createExperiment("resume conflicts");
  const { info: { run_id: runId } } = await client.createRun(experimentId);
  await client.logParam(runId, "seed", "42");
  await client.updateRun(runId, { status: "FINISHED", endTime: 1234 });
  await writeFile(join(project, "MLproject"), 'entry_points:\n  main:\n    parameters:\n      seed: string\n    command: "node task.mjs {seed}"\n');
  const options = { projectUri: project, trackingUri, runId, parameters: { seed: "42" } };
  await assert.rejects(runMlflowProject({ ...options, experimentId: "0" }), /does not belong/);
  await assert.rejects(runMlflowProject({ ...options, parameters: { seed: "43" } }), /different value/);
  assert.equal((await client.getRun(runId)).info.status, "FINISHED");
  assert.equal((await client.getRun(runId)).info.end_time, 1234);
  await client.deleteRun(runId);
  await assert.rejects(runMlflowProject(options), /deleted/);
  await assert.rejects(runMlflowProject({ ...options, runId: " " }), /runId must not be empty/);
});

test("CLI interrupts clean up and report the signal exit code", { skip: process.platform === "win32", timeout: 60_000 }, async (context) => {
  const { project, trackingUri, client } = await fixture(context, waitingProject);
  const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  const child = spawn(process.execPath, [cli, "run", project, "--tracking-uri", trackingUri], { stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const exited = once(child, "close");
  try {
    const runId = await waitForFile(join(project, "started"), child, () => stderr);
    await waitForFile(join(project, "descendant-ready"), child, () => stderr);
    child.kill("SIGINT");
    const [code, signal] = await exited;
    assert.equal(code, 130);
    assert.equal(signal, null);
    assert.equal((await client.getRun(runId)).info.status, "KILLED");
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    await exited;
  }
});
