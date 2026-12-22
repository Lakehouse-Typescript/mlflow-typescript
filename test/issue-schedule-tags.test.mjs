import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { MlflowClient } from "../dist/client.js";
import { createMlflowServer } from "../dist/server/app.js";
import {
  issueCheckpointTag, issueScheduleFilterTag, issueSchedulePrioritiesTag, issueScheduleStateTag, issueScheduleTag,
  latestTaggedIssueFireTime, nextTaggedIssueFireTime, parseTaggedIssueSchedule,
  parseTaggedIssueScheduleState, syncTaggedIssueScheduleState,
} from "../dist/server/issue-schedule-tags.js";

const schedule = (overrides = {}, filters) => parseTaggedIssueSchedule(JSON.stringify({
  version: 1, cadence: "daily", timezone: "Europe/Berlin", fireTime: "09:00", ...overrides,
}), filters);
const ms = Date.parse;

test("tag schedules parse models and safe trace filters", () => {
  assert.equal(parseTaggedIssueSchedule('{"version":2,"cadence":"daily"}'), undefined);
  const parsed = schedule({ model: { provider: "openai", model: "gpt", secretId: "secret" } },
    JSON.stringify([{ field: "tag", key: "team", value: "blue" },
      { field: "metadata", key: "region", value: "eu" }, { key: "bad", value: "' OR 1=1" }]));
  assert.deepEqual(parsed.model, { provider: "openai", model: "gpt", secretId: "secret" });
  assert.equal(parsed.filter, "tags.`team` = 'blue' AND request_metadata.`region` = 'eu'");
  assert.equal(schedule({ timezone: "Invalid/Zone", fireTime: "25:99" }).timing, "daily|09:00|0|UTC");
  assert.equal(parseTaggedIssueScheduleState('{"version":1,"lastFireTimeMs":true}'), undefined);
});

test("schedule times follow local dates through daylight saving changes", () => {
  const daily = schedule();
  assert.equal(nextTaggedIssueFireTime(daily, ms("2026-03-28T09:00:00Z")), ms("2026-03-29T07:00:00Z"));
  const gap = schedule({ fireTime: "02:30" });
  assert.equal(nextTaggedIssueFireTime(gap, ms("2026-03-28T12:00:00Z")), ms("2026-03-29T01:30:00Z"));
  const overlap = schedule({ fireTime: "02:30" });
  assert.equal(nextTaggedIssueFireTime(overlap, ms("2026-10-24T12:00:00Z")), ms("2026-10-25T00:30:00Z"));
  assert.equal(nextTaggedIssueFireTime(overlap, ms("2026-10-25T00:30:00Z")), ms("2026-10-26T01:30:00Z"));
  const weekly = schedule({ cadence: "weekly", weekday: 0 });
  assert.equal(nextTaggedIssueFireTime(weekly, ms("2026-03-29T12:00:00Z")), ms("2026-03-30T07:00:00Z"));
  const hourly = schedule({ cadence: "hourly", fireTime: "09:15", timezone: "UTC" });
  assert.equal(latestTaggedIssueFireTime(hourly, ms("2026-12-15T12:14:00Z")), ms("2026-12-15T11:15:00Z"));
});

test("schedule state anchors edits and adopts legacy timing", () => {
  const daily = schedule();
  const now = ms("2026-12-15T12:00:00Z");
  const initial = syncTaggedIssueScheduleState(daily, undefined, now);
  assert.equal(initial.lastFireTimeMs, now);
  assert.equal(initial.nextFireTimeMs, ms("2026-12-16T08:00:00Z"));
  const old = { version: 1, lastFireTimeMs: now - 86_400_000, lastRunId: "run" };
  assert.equal(syncTaggedIssueScheduleState(daily, old, now).lastFireTimeMs, old.lastFireTimeMs);
  const changed = syncTaggedIssueScheduleState(schedule({ fireTime: "10:00" }), initial, now + 1000);
  assert.equal(changed.lastFireTimeMs, now + 1000);
});

test("tag schedule times match the Python reference", { skip: !process.env.MLFLOW_REFERENCE_PYTHON }, () => {
  const cases = [];
  for (const timezone of ["UTC", "Europe/Berlin", "America/New_York", "Australia/Lord_Howe", "Pacific/Apia"]) {
    for (const cadence of ["hourly", "daily", "weekly"]) {
      for (const date of ["2026-03-29T00:45:00Z", "2026-03-29T01:45:00Z", "2026-10-25T00:45:00Z",
        "2026-10-25T01:45:00Z", "2026-04-04T15:15:00Z", "2026-11-01T06:15:00Z"]) {
        cases.push({ schedule: { version: 1, cadence, timezone, fireTime: "02:15", weekday: 6 }, at: Date.parse(date) });
      }
    }
  }
  const script = `import json, sys
from mlflow.genai.discovery.schedule import parse_detection_schedule, next_fire_time_ms, _latest_fire_time_ms
cases = json.load(sys.stdin)
print(json.dumps([[next_fire_time_ms(s := parse_detection_schedule(json.dumps(c["schedule"])), c["at"]), _latest_fire_time_ms(s, c["at"])] for c in cases]))
`;
  const expected = JSON.parse(execFileSync(process.env.MLFLOW_REFERENCE_PYTHON, ["-c", script], { input: JSON.stringify(cases), encoding: "utf8" }));
  for (const [index, item] of cases.entries()) {
    const parsed = parseTaggedIssueSchedule(JSON.stringify(item.schedule));
    assert.deepEqual([nextTaggedIssueFireTime(parsed, item.at), latestTaggedIssueFireTime(parsed, item.at)], expected[index],
      JSON.stringify(item));
  }
});

async function waitForRun(client, runId) {
  for (let i = 0; i < 300; i++) {
    const run = await client.getIssueDetectionRun(runId);
    if (run.status === "succeeded") return run;
    if (run.status !== "running") throw new Error(run.error_message ?? run.status);
    await setTimeout(10);
  }
  throw new Error("Scheduled detection did not finish");
}

test("tag schedules claim once across servers and advance the unfiltered checkpoint", async (context) => {
  const dir = await mkdtemp(join(tmpdir(), "mlflow-tag-schedule-"));
  const calls = [];
  const options = { port: 0, databasePath: join(dir, "db"), artifactRoot: join(dir, "artifacts"),
    issueDetector: async (request) => { calls.push(request); return []; } };
  const first = createMlflowServer(options);
  const second = createMlflowServer(options);
  context.after(async () => { await first.close(); await second.close(); await rm(dir, { recursive: true, force: true }); });
  const client = new MlflowClient({ trackingUri: await first.listen() });
  await second.listen();
  await Promise.all([first.runTaggedIssueSchedulesOnce(), second.runTaggedIssueSchedulesOnce()]);
  const experimentId = await client.createExperiment("scheduled");
  assert.equal(await client.syncIssueDetectionScheduleState(experimentId), null);
  let selected;
  await client.withTrace(experimentId, { name: "selected", failOnExportError: true }, async (trace) => { selected = trace.traceId; });
  await client.setTraceTag(selected, "team", "blue");
  let excluded;
  await client.withTrace(experimentId, { name: "excluded", failOnExportError: true }, async (trace) => { excluded = trace.traceId; });
  const raw = JSON.stringify({ version: 1, cadence: "hourly", timezone: "UTC", fireTime: "00:00" });
  const parsed = parseTaggedIssueSchedule(raw);
  const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  await client.setExperimentTag(experimentId, issueScheduleFilterTag, JSON.stringify([{ field: "tag", key: "team", value: "blue" }]));
  await client.setExperimentTag(experimentId, issueSchedulePrioritiesTag, JSON.stringify({ categories: { latency: true }, instructions: "Review latency" }));
  await client.setExperimentTag(experimentId, issueScheduleTag, raw);
  assert.equal(typeof await client.syncIssueDetectionScheduleState(experimentId), "number");
  await client.setExperimentTag(experimentId, issueScheduleStateTag, JSON.stringify({
    version: 1, lastFireTimeMs: hour - 3_600_000, timing: parsed.timing,
  }));
  await Promise.all([first.runTaggedIssueSchedulesOnce("default", hour + 3_600_000 + 1000),
    second.runTaggedIssueSchedulesOnce("default", hour + 3_600_000 + 1000)]);
  const experiment = await client.getExperiment(experimentId);
  const state = JSON.parse(experiment.tags.find((tag) => tag.key === issueScheduleStateTag).value);
  assert.ok(state.lastRunId);
  await waitForRun(client, state.lastRunId);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].traces.map((trace) => trace.trace_info.trace_id), [selected]);
  assert.deepEqual(calls[0].categories, ["latency"]);
  assert.equal(calls[0].instructions, "Review latency");
  let checkpointTag;
  for (let attempt = 0; attempt < 300 && checkpointTag === undefined; attempt++) {
    checkpointTag = (await client.getExperiment(experimentId)).tags.find((tag) => tag.key === issueCheckpointTag);
    if (checkpointTag === undefined) await setTimeout(10);
  }
  assert.ok(checkpointTag);
  const checkpoint = JSON.parse(checkpointTag.value);
  assert.equal(checkpoint.lastRunUuid, state.lastRunId);
  assert.equal(checkpoint.lastScannedTraceId, excluded);
});

test("scheduled provider access is rechecked after permission changes", async (context) => {
  const dir = await mkdtemp(join(tmpdir(), "mlflow-tag-auth-"));
  let requests = 0;
  const provider = createServer(async (request, response) => {
    for await (const _ of request) { /* Consume the request. */ }
    requests++;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ choices: [{ message: { content: '{"findings":[]}' } }] }));
  });
  await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const password = "test-password-12345";
  const server = createMlflowServer({ port: 0, databasePath: join(dir, "db"), artifactRoot: join(dir, "artifacts"),
    nativeAuth: { adminPassword: password }, allowPrivateGatewayTargets: true, gatewayApiBaseAllowedSchemes: ["http"] });
  context.after(async () => { await server.close(); await new Promise((resolve) => provider.close(resolve)); await rm(dir, { recursive: true, force: true }); });
  const uri = await server.listen();
  const admin = new MlflowClient({ trackingUri: uri, username: "admin", password });
  await admin.createAuthUser("editor", password);
  const editor = new MlflowClient({ trackingUri: uri, username: "editor", password });
  const secret = await admin.createGatewaySecret({ secret_name: "local", provider: "openai",
    secret_value: { api_key: "test" }, auth_config: { api_base: "http://127.0.0.1:" + provider.address().port + "/v1" } });
  await admin.grantAuthUserPermission("editor", "experiment", "0", "EDIT");
  const raw = JSON.stringify({ version: 1, cadence: "hourly", timezone: "UTC", fireTime: "00:00",
    model: { provider: "openai", model: "test", secretId: secret.secret_id } });
  await assert.rejects(editor.setExperimentTag("0", issueScheduleTag, raw), (error) => error.status === 403);
  await admin.grantAuthUserPermission("editor", "gateway_secret", secret.secret_id, "USE");
  await editor.setExperimentTag("0", issueScheduleTag, raw);
  let traceId;
  await admin.withTrace("0", { name: "request", failOnExportError: true }, async (trace) => { traceId = trace.traceId; });
  const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  const state = JSON.stringify({ version: 1, lastFireTimeMs: hour - 3_600_000, timing: parseTaggedIssueSchedule(raw).timing });
  await admin.setExperimentTag("0", issueScheduleStateTag, state);
  await admin.revokeAuthUserPermission("editor", "gateway_secret", secret.secret_id);
  await admin.grantAuthUserPermission("editor", "gateway_secret", secret.secret_id, "DENY");
  await assert.rejects(editor.setExperimentTag("0", issueScheduleFilterTag, "[]"), (error) => error.status === 403);
  await assert.rejects(editor.setExperimentTag("0", issueScheduleStateTag, state), (error) => error.status === 403);
  await assert.rejects(editor.syncIssueDetectionScheduleState("0"), (error) => error.status === 403);
  await server.runTaggedIssueSchedulesOnce("default", hour + 3_600_000 + 1000);
  assert.equal(requests, 0);
  assert.equal((await admin.getExperiment("0")).tags.find((tag) => tag.key === issueScheduleStateTag).value, state);
  await admin.revokeAuthUserPermission("editor", "gateway_secret", secret.secret_id);
  await admin.grantAuthUserPermission("editor", "gateway_secret", secret.secret_id, "USE");
  await server.runTaggedIssueSchedulesOnce("default", hour + 3_600_000 + 1000);
  const runId = JSON.parse((await admin.getExperiment("0")).tags.find((tag) => tag.key === issueScheduleStateTag).value).lastRunId;
  await waitForRun(admin, runId);
  assert.equal(requests, 1);
});

test("workspace schedules resume after restart without a workspace request", async (context) => {
  const dir = await mkdtemp(join(tmpdir(), "mlflow-tag-workspace-"));
  let calls = 0;
  const options = { port: 0, databasePath: join(dir, "db"), artifactRoot: join(dir, "artifacts"), enableWorkspaces: true,
    issueDetector: () => { calls++; return []; } };
  let server = createMlflowServer(options);
  context.after(async () => { await server.close(); await rm(dir, { recursive: true, force: true }); });
  let uri = await server.listen();
  const catalog = new MlflowClient({ trackingUri: uri });
  await catalog.createWorkspace({ name: "team", defaultArtifactRoot: join(dir, "team-artifacts") });
  let client = new MlflowClient({ trackingUri: uri, workspace: "team" });
  let traceId;
  await client.withTrace("0", { name: "request", failOnExportError: true }, async (trace) => { traceId = trace.traceId; });
  const raw = JSON.stringify({ version: 1, cadence: "hourly", timezone: "UTC", fireTime: "00:00" });
  const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  await client.setExperimentTag("0", issueScheduleTag, raw);
  await client.setExperimentTag("0", issueScheduleStateTag, JSON.stringify({
    version: 1, lastFireTimeMs: hour, timing: parseTaggedIssueSchedule(raw).timing,
  }));
  await server.close();
  server = createMlflowServer(options);
  uri = await server.listen();
  await server.runTaggedIssueSchedulesOnce("team", hour + 3_600_000 + 1000);
  client = new MlflowClient({ trackingUri: uri, workspace: "team" });
  const state = JSON.parse((await client.getExperiment("0")).tags.find((tag) => tag.key === issueScheduleStateTag).value);
  await waitForRun(client, state.lastRunId);
  assert.equal(calls, 1);
  assert.ok(traceId);
});
