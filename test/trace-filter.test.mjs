import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import { MlflowClient } from "../dist/client.js";
import { createMlflowServer } from "../dist/server/app.js";

test("trace search indexes span attributes and assessment values across restarts", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "mlflow-trace-search-"));
  const databasePath = join(directory, "tracking.db");
  const options = { port: 0, databasePath, artifactRoot: join(directory, "artifacts") };
  let server = createMlflowServer(options);
  context.after(async () => { await server.close(); await rm(directory, { recursive: true, force: true }); });
  let client = new MlflowClient({ trackingUri: await server.listen() });
  const experiment = await client.createExperiment("trace filters");
  const ids = [];
  for (const [name, region, score] of [["alpha", "eu", 0.9], ["beta", "us", 0.4], ["gamma", "us", 0.1]]) {
    await client.withTrace(experiment, { name, tags: { region }, failOnExportError: true }, async (trace) => {
      ids.push(trace.traceId);
      if (name !== "gamma") {
        await trace.span("search", {}, async () => "ok", {
          type: name === "alpha" ? "RETRIEVER" : "LLM", attributes: { "custom.region": region },
        });
      }
      if (name === "alpha") await trace.span("answer", {}, async () => "ok", { type: "LLM" });
    });
    await client.createAssessment({ trace_id: ids.at(-1), assessment_name: "score", source: { source_type: "CODE", source_id: "score" }, feedback: { value: score } });
  }
  await client.createAssessment({ trace_id: ids[0], assessment_name: "answer", source: { source_type: "CODE", source_id: "expected" }, expectation: { value: "gold" } });
  await client.createAssessment({ trace_id: ids[1], assessment_name: "issue-123", source: { source_type: "CODE", source_id: "issue" }, issue: { issue_name: "Failure" } });
  const search = async (filter, orderBy) => (await client.searchTraces({
    experimentIds: [experiment], filter, includeSpans: false, ...(orderBy === undefined ? {} : { orderBy }),
  })).items.map((trace) => trace.trace_info.trace_id);
  const matches = async (filter, expected) => assert.deepEqual(new Set(await search(filter)), new Set(expected), filter);
  const verify = async () => {
    await matches("feedback.score >= 0.8", [ids[0]]);
    await matches("feedback.score < 0.5", [ids[1], ids[2]]);
    await matches("expectation.answer = 'gold'", [ids[0]]);
    await matches("expectation.answer IS NULL", [ids[1], ids[2]]);
    await matches("issue.id = 'issue-123'", [ids[1]]);
    await matches("span.name = 'search' AND span.type = 'LLM'", [ids[1]]);
    await matches("span.attributes.`custom.region` = 'eu'", [ids[0]]);
    await matches("span.name IN ('search', 'answer') AND span.status = 'OK'", [ids[0], ids[1]]);
    await matches("trace.status IN ('OK', 'ERROR')", ids);
    await assert.rejects(search("trace.name IN ('alpha', 'gamma')"));
    await matches("tags.region = 'us' AND feedback.score >= 0.3", [ids[1]]);
    assert.deepEqual(await search("tags.region IS NOT NULL", ["tags.region ASC", "trace.name ASC"]), ids);
  };
  await verify();
  await server.close();
  const db = new Database(databasePath);
  try {
    db.exec("DROP TABLE trace_span_search_attributes; ALTER TABLE trace_spans DROP COLUMN search_index_version; ALTER TABLE trace_assessments DROP COLUMN search_type; ALTER TABLE trace_assessments DROP COLUMN search_value_json; ALTER TABLE trace_assessments DROP COLUMN search_numeric_value;");
  } finally { db.close(); }
  server = createMlflowServer(options);
  client = new MlflowClient({ trackingUri: await server.listen() });
  await verify();

  const otherExperiment = await client.createExperiment("other sessions");
  const sessionTraces = [];
  for (const experimentId of [experiment, experiment, otherExperiment]) {
    const traceId = `tr-${randomUUID().replaceAll("-", "")}`;
    sessionTraces.push(traceId);
    await client.startTraceV3({ traceId, experimentId, traceMetadata: { "mlflow.trace.session": "session-one" } });
  }
  await client.createAssessment({
    trace_id: sessionTraces[2], assessment_name: "session_score", source: { source_type: "CODE", source_id: "session" },
    feedback: { value: 0.9 }, metadata: { "mlflow.trace.session": "session-one" },
  });
  assert.deepEqual(await search("feedback.session_score > 0.8"), []);
  await client.createAssessment({
    trace_id: sessionTraces[0], assessment_name: "session_score", source: { source_type: "CODE", source_id: "session" },
    feedback: { value: 0.9 }, metadata: { "mlflow.trace.session": "session-one" },
  });
  assert.deepEqual(new Set(await search("feedback.session_score > 0.8")), new Set(sessionTraces.slice(0, 2)));
});
