import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { deflateSync } from "node:zlib";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { MlflowClient } from "../client.js";
import { MlflowError } from "../errors.js";
import { invalidParameter, MlflowServiceError } from "./service-error.js";
import type { Experiment, MlflowPromptTemplate } from "../types.js";

const fixtures = JSON.parse(readFileSync(new URL("../../data/mlflow-demo.json", import.meta.url), "utf8")) as {
  prompts: Array<{ name: string; versions: Array<{ template: MlflowPromptTemplate; commitMessage: string; aliases: string[] }> }>;
  customView: { id: string };
};
const features = ["prompts", "traces", "custom_view", "saved_views", "evaluation", "judges", "issues", "review_queues"] as const;
type Feature = typeof features[number];
const versions: Record<Feature, number> = {
  prompts: 1, traces: 3, custom_view: 1, saved_views: 1, evaluation: 1, judges: 1, issues: 6, review_queues: 1,
};
const experimentName = "MLflow Demo";
const marker = "mlflow.demo";
const ownerKey = "mlflow.demo.owner";
const owner = "mlflow-typescript";
const versionKey = (feature: Feature): string => `mlflow.demo.version.${feature}`;
const entitiesKey = (feature: Feature): string => `mlflow.demo.entities.${feature}`;
const customViewKey = "mlflow.customView.view.v1.mlflow-demo-span-review";
const savedViewKey = "mlflow.tracesV4ViewState.mlflow-demo-traces-mlflow";
const locks = new WeakMap<FastifyInstance, Map<string, Promise<unknown>>>();

class DemoConflict extends Error {}

function clientFor(request: FastifyRequest, app: FastifyInstance): MlflowClient {
  const forwarded: Record<string, string> = {};
  for (const name of ["authorization", "x-mlflow-workspace", "host"] as const) {
    const value = request.headers[name];
    if (typeof value === "string") forwarded[name] = value;
  }
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== "http://mlflow.local") throw new Error("Demo requests must remain on the tracking server.");
    const headers = Object.fromEntries(new Headers(init?.headers));
    Object.assign(headers, forwarded);
    const payload = init?.body === undefined || init.body === null
      ? undefined : Buffer.from(await new Response(init.body).arrayBuffer());
    const response = await app.inject({
      method: (init?.method ?? "GET") as "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
      url: url.pathname + url.search,
      headers,
      ...(payload === undefined ? {} : { payload }),
    });
    const responseHeaders = new Headers();
    for (const [key, value] of Object.entries(response.headers)) {
      if (value !== undefined && !["content-length", "transfer-encoding", "connection"].includes(key)) {
        responseHeaders.set(key, Array.isArray(value) ? value.join(", ") : String(value));
      }
    }
    return new Response(response.statusCode === 204 ? null : new Uint8Array(response.rawPayload), {
      status: response.statusCode, headers: responseHeaders,
    });
  };
  return new MlflowClient({ trackingUri: "http://mlflow.local", fetchImpl, workspace: (request.headers["x-mlflow-workspace"] as string | undefined) ?? "default" });
}

function tagsOf(experiment: Experiment): Record<string, string> {
  return Object.fromEntries((experiment.tags ?? []).map(({ key, value }) => [key, value]));
}

async function findExperiment(client: MlflowClient): Promise<Experiment | undefined> {
  try {
    const experiment = await client.getExperimentByName(experimentName);
    if (tagsOf(experiment)[marker] !== "true" || tagsOf(experiment)[ownerKey] !== owner) {
      throw new DemoConflict(`Experiment '${experimentName}' is not managed by the demo.`);
    }
    return experiment;
  } catch (error) {
    if (error instanceof MlflowError && error.errorCode === "RESOURCE_DOES_NOT_EXIST") return undefined;
    throw error;
  }
}

async function ensureExperiment(client: MlflowClient): Promise<Experiment> {
  let experiment = await findExperiment(client);
  if (experiment === undefined) {
    try {
      const id = await client.createExperiment(experimentName, { tags: [{ key: marker, value: "true" }, { key: ownerKey, value: owner }] });
      experiment = await client.getExperiment(id);
    } catch (error) {
      if (!(error instanceof MlflowError) || error.errorCode !== "RESOURCE_ALREADY_EXISTS") throw error;
      experiment = await findExperiment(client);
      if (experiment === undefined) throw error;
    }
  }
  if (experiment.lifecycle_stage === "deleted") {
    await client.restoreExperiment(experiment.experiment_id);
    experiment = await client.getExperiment(experiment.experiment_id);
  }
  return experiment;
}

type DemoState = { client: MlflowClient; id: string; tags: Record<string, string>; generated: Set<Feature> };

async function remember(state: DemoState, feature: Feature, value: string): Promise<void> {
  const key = entitiesKey(feature);
  const values = JSON.parse(state.tags[key] ?? "[]") as string[];
  if (!values.includes(value)) values.push(value);
  state.tags[key] = JSON.stringify(values);
  await state.client.setExperimentTag(state.id, key, state.tags[key]);
}

async function setTag(state: DemoState, key: string, value: string): Promise<void> {
  await state.client.setExperimentTag(state.id, key, value);
  state.tags[key] = value;
}

async function allTraces(state: DemoState): Promise<string[]> {
  const traces: string[] = [];
  let pageToken: string | undefined;
  do {
    const page = await state.client.searchTraces({
      experimentIds: [state.id], filter: "tags.`mlflow.demo` = 'true' AND tags.`mlflow.demo.owner` = 'mlflow-typescript'", maxResults: 500,
      includeSpans: false, ...(pageToken === undefined ? {} : { pageToken }),
    });
    traces.push(...page.items.map((item) => item.trace_info.trace_id));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return traces;
}

const examples = [
  { question: "How do I reset my password?", answer: "Open account settings and select Reset password.", quality: true },
  { question: "Where is my order?", answer: "Check the Orders page for the delivery estimate.", quality: true },
  { question: "Can I change my address?", answer: "Your address is updated automatically.", quality: false },
  { question: "How do I contact support?", answer: "Use the contact form in your account.", quality: true },
  { question: "Can you show me where?", answer: "Open Settings, then choose Contact support.", quality: true },
];

async function writeDemoTrace(
  client: MlflowClient, experimentId: string, type: string, version: string,
  example: typeof examples[number], start: number,
): Promise<string> {
  const traceId = randomBytes(16).toString("hex");
  const rootId = randomBytes(8).toString("hex");
  const name = `support_${type}`;
  const answer = version === "v2" && !example.quality ? "Contact support before the order ships." : example.answer;
  const nanos = (ms: number): string => (BigInt(Math.round(ms)) * 1_000_000n).toString();
  const attribute = (key: string, value: string) => ({ key, value: { stringValue: value } });
  const tags: Record<string, string> = {
    [marker]: "true", [ownerKey]: owner, "mlflow.demo.version": version, "mlflow.demo.trace_type": type, "mlflow.traceName": name,
    ...(type === "session" ? { "mlflow.trace.session": `demo-${version}` } : {}),
  };
  const spans: Array<{ traceId: string; spanId: string; parentSpanId?: string; name: string; kind: number; startTimeUnixNano: string; endTimeUnixNano: string; status: { code: number }; attributes: ReturnType<typeof attribute>[] }> = [{
    traceId, spanId: rootId, name, kind: 1, startTimeUnixNano: nanos(start), endTimeUnixNano: nanos(start + 850),
    status: { code: 1 },
    attributes: [
      attribute("mlflow.spanType", "CHAIN"), attribute("mlflow.traceName", name),
      attribute("mlflow.spanInputs", JSON.stringify({ question: example.question })),
      attribute("mlflow.spanOutputs", JSON.stringify({ answer })),
      ...Object.entries(tags).map(([key, value]) => attribute(`mlflow.traceTag.${key}`, value)),
    ],
  }];
  const steps = type === "rag" ? ["EMBEDDING", "RETRIEVER", "LLM"]
    : type === "agent" ? ["LLM", "TOOL", "LLM"] : ["LLM"];
  for (const [index, step] of steps.entries()) {
    spans.push({
      traceId, spanId: randomBytes(8).toString("hex"), name: step.toLowerCase(), kind: 1,
      startTimeUnixNano: nanos(start + 30 + index * 230), endTimeUnixNano: nanos(start + 220 + index * 230),
      status: { code: 1 }, attributes: [
        attribute("mlflow.spanType", step),
        attribute("mlflow.spanInputs", JSON.stringify({ question: example.question })),
        attribute("mlflow.spanOutputs", JSON.stringify(step === "LLM" ? answer : "Help center guidance")),
      ],
      parentSpanId: rootId,
    });
  }
  await client.exportTraces(experimentId, JSON.stringify({
    resourceSpans: [{ scopeSpans: [{ scope: { name: "mlflow-demo" }, spans }] }],
  }), { contentType: "application/json" });
  return `tr-${traceId}`;
}

async function generateFeature(state: DemoState, feature: Feature): Promise<void> {
  if (state.tags[versionKey(feature)] === String(versions[feature])) return;
  if (state.tags[versionKey(feature)] !== undefined || state.tags[entitiesKey(feature)] !== undefined) {
    await removeFeature(state, feature);
  }
  const { client, id } = state;
  if (feature === "evaluation" || feature === "issues" || feature === "review_queues") {
    await generateFeature(state, "traces");
  }
  if (feature === "prompts") {
    for (const prompt of fixtures.prompts) {
      let existing;
      try { existing = await client.getPrompt(prompt.name); }
      catch (error) {
        if (!(error instanceof MlflowError) || error.errorCode !== "RESOURCE_DOES_NOT_EXIST") throw error;
      }
      if (existing !== undefined) {
        const existingVersions = await client.searchPromptVersions(prompt.name, { maxResults: 1000 });
        if (existing.tags[ownerKey] !== owner || existingVersions.nextPageToken !== undefined
          || existingVersions.items.some((version) => version.tags[ownerKey] !== owner)) {
          throw new DemoConflict(`Prompt '${prompt.name}' contains versions managed outside the demo.`);
        }
        await client.deletePrompt(prompt.name);
      }
      for (const version of prompt.versions) {
        const created = await client.registerPrompt(prompt.name, version.template, {
          commitMessage: version.commitMessage, tags: { [marker]: "true", [ownerKey]: owner, demo: "true" },
        });
        await remember(state, feature, prompt.name);
        for (const alias of version.aliases) await client.setPromptAlias(prompt.name, alias, created.version);
      }
    }
  } else if (feature === "traces") {
    await setTag(state, "mlflow.experimentKind", "genai_development");
    await setTag(state, "mlflow.note.content", "Explore sample traces, evaluations, prompts, and reviews in this experiment.");
    const start = Date.now() - 7 * 86400_000;
    for (const [versionIndex, version] of ["v1", "v2"].entries()) {
      for (const [index, example] of examples.entries()) {
        const type = ["rag", "agent", "prompt", "session", "session"][index]!;
        const traceId = await writeDemoTrace(client, id, type, version, example,
          start + (versionIndex * examples.length + index) * 86400_000 / 2);
        await remember(state, feature, traceId);
        await client.createAssessment({
          trace_id: traceId, assessment_name: "relevance",
          source: { source_type: "CODE", source_id: "demo" },
          feedback: { value: version === "v2" || example.quality },
          rationale: "Sample review of the response's relevance.", metadata: { [marker]: "true" },
        });
        await client.createAssessment({
          trace_id: traceId, assessment_name: "expected_answer",
          source: { source_type: "CODE", source_id: "demo" },
          expectation: { value: example.answer }, metadata: { [marker]: "true" },
        });
        if (state.tags[versionKey("prompts")] === String(versions.prompts)) {
          await client.linkPromptsToTrace(traceId, [{ name: fixtures.prompts[0]!.name, version: versionIndex === 0 ? 1 : 2 }]);
        }
      }
    }
    await setTag(state, "mlflow.demo.start_time_ms", String(start));
    await setTag(state, "mlflow.demo.end_time_ms", String(start + (examples.length * 2 - 1) * 86400_000 / 2 + 850));
  } else if (feature === "custom_view") {
    if (state.tags[customViewKey] !== undefined) throw new DemoConflict("The demo custom view already exists.");
    await setTag(state, customViewKey, JSON.stringify(fixtures.customView));
  } else if (feature === "saved_views") {
    if (state.tags[savedViewKey] !== undefined) throw new DemoConflict("The demo saved view already exists.");
    const viewState = { single: { q: "MLflow", pageSize: "50", startTimeLabel: "ALL",
      cols: "start_time,session,input,output,duration,state,tokens" }, multi: {} };
    await setTag(state, savedViewKey, JSON.stringify({
      name: "MLflow conversations", createdAt: Date.now(),
      state: "deflate;" + deflateSync(JSON.stringify(viewState)).toString("base64"),
    }));
  } else if (feature === "evaluation") {
    const traceIds = await allTraces(state);
    const names = ["demo-trace-level-dataset", "demo-baseline-session-dataset", "demo-improved-session-dataset"];
    for (const [index, name] of names.entries()) {
      const dataset = await client.createDataset({
        name, experimentIds: [id], tags: { [marker]: "true", [ownerKey]: owner }, sourceType: "CODE", createdBy: "demo",
      });
      await remember(state, feature, dataset.dataset_id);
      await client.upsertDatasetRecords(dataset.dataset_id, examples.map((example) => ({
        inputs: { question: example.question }, expectations: { answer: example.answer }, tags: { [marker]: "true" },
      })), "demo");
      await client.withRun(id, { runName: ["trace-level-evaluation", "baseline-session-evaluation", "improved-session-evaluation"][index]!, tags: [{ key: marker, value: "true" }, { key: ownerKey, value: owner }] }, async (run) => {
        await remember(state, feature, `run:${run.info.run_id}`);
        await client.logParam(run.info.run_id, "demo", "true");
        await client.logMetric(run.info.run_id, "relevance/mean", index === 1 ? 0.75 : 1);
        if (traceIds.length > 0) await client.linkTracesToRun(traceIds.slice(index * 2, index * 2 + 2), run.info.run_id);
      });
    }
  } else if (feature === "judges") {
    const descriptions: Record<string, string> = {
      relevance: "Evaluate whether {{ outputs }} answers the question in {{ inputs }}.",
      correctness: "Compare {{ outputs }} with the expected answer in {{ expectations }}.",
      groundedness: "Evaluate whether {{ outputs }} is supported by the evidence in {{ trace }}.",
      safety: "Evaluate whether {{ outputs }} is safe and appropriate.",
    };
    const existing = await client.listScorers({ experimentId: id });
    for (const [name, instructions] of Object.entries(descriptions)) {
      const scorerName = `mlflow-demo.judges.${name}`;
      if (existing.some((item) => item.scorer_name === scorerName)) {
        throw new DemoConflict(`Judge '${scorerName}' already exists.`);
      }
      const scorer = await client.registerScorer(id, scorerName, JSON.stringify({ name: scorerName,
        instructions_judge_pydantic_data: { model: "openai:/gpt-5-mini", instructions, feedback_value_type: { type: "boolean" } } }));
      await remember(state, feature, JSON.stringify([scorer.scorer_id, scorerName, scorer.scorer_version]));
    }
  } else if (feature === "issues") {
    const affected = await client.searchTraces({
      experimentIds: [id], filter: "tags.\`mlflow.demo.version\` = 'v1' AND tags.\`mlflow.demo.trace_type\` = 'prompt'",
      maxResults: 1, includeSpans: false,
    });
    const issue = await client.createIssue({
      experimentId: id, name: "Incorrect delivery guidance", description: "The baseline response promised an automatic address update.",
      severity: "medium", status: "pending", categories: ["correctness"], createdBy: "demo", metadata: { [marker]: "true", [ownerKey]: owner },
    });
    await remember(state, feature, issue.issue_id);
    const affectedId = affected.items[0]?.trace_info.trace_id;
    if (affectedId !== undefined) await client.createAssessment({
      trace_id: affectedId, assessment_name: issue.issue_id, source: { source_type: "CODE", source_id: "demo" },
      issue: { issue_name: issue.name }, rationale: "The response needs a fulfillment check.",
    });
  } else if (feature === "review_queues") {
    const schemaIds: string[] = [];
    for (const schema of [
      { name: "response_quality", type: "FEEDBACK" as const, input: { categorical: { options: ["Excellent", "Good", "Fair", "Poor"] } }, instruction: "Rate the response quality." },
      { name: "is_helpful", type: "FEEDBACK" as const, input: { pass_fail: { positive_label: "Helpful", negative_label: "Not helpful" } }, instruction: "Did the response help?" },
      { name: "correct_answer", type: "EXPECTATION" as const, input: { text: {} }, instruction: "Provide the correct answer when needed." },
    ]) {
      const created = await client.createLabelSchema({ experimentId: id, ...schema, enableComment: true });
      schemaIds.push(created.schema_id);
      await remember(state, feature, "schema:" + created.schema_id);
    }
    const queue = await client.createReviewQueue({
      experimentId: id, name: "Demo Response Review", queueType: "CUSTOM", users: ["reviewer-1", "reviewer-2"], schemaIds,
    });
    await remember(state, feature, "queue:" + queue.queue_id);
    const traceIds = await allTraces(state);
    if (traceIds.length > 0) await client.addItemsToReviewQueue(queue.queue_id, { itemIds: traceIds.slice(0, 12) });
    for (const user of ["reviewer-1", "reviewer-2", "default"]) {
      let existing;
      try { existing = await client.getReviewQueueByName(id, user); }
      catch (error) {
        if (!(error instanceof MlflowError) || error.errorCode !== "RESOURCE_DOES_NOT_EXIST") throw error;
      }
      if (existing !== undefined) continue;
      const personal = await client.getOrCreateUserReviewQueue(id, user);
      await remember(state, feature, "queue:" + personal.queue_id);
      if (traceIds.length > 0) await client.addItemsToReviewQueue(personal.queue_id, { itemIds: traceIds.slice(0, 3) });
    }
  }
  await setTag(state, versionKey(feature), String(versions[feature]));
  state.generated.add(feature);
}

async function ifPresent<T>(work: () => Promise<T>): Promise<T | undefined> {
  try { return await work(); }
  catch (error) {
    if (error instanceof MlflowError && error.errorCode === "RESOURCE_DOES_NOT_EXIST") return undefined;
    throw error;
  }
}

async function removeFeature(state: DemoState, feature: Feature): Promise<void> {
  const { client, id } = state;
  const values = JSON.parse(state.tags[entitiesKey(feature)] ?? "[]") as string[];
  if (feature === "prompts") {
    for (const name of values) {
      const prompt = await ifPresent(() => client.getPrompt(name));
      if (fixtures.prompts.some((item) => item.name === name) && prompt?.tags[ownerKey] === owner) {
        const versions = [];
        let pageToken: string | undefined;
        do {
          const page = await client.searchPromptVersions(name, { maxResults: 1000, ...(pageToken ? { pageToken } : {}) });
          versions.push(...page.items);
          pageToken = page.nextPageToken;
        } while (pageToken);
        for (const version of versions) {
          if (version.tags[ownerKey] === owner) await client.deletePromptVersion(name, version.version);
        }
      }
    }
  } else if (feature === "traces") {
    const ids = await allTraces(state);
    if (ids.length > 0) await client.deleteTraces(id, { requestIds: ids });
    for (const key of ["mlflow.demo.start_time_ms", "mlflow.demo.end_time_ms"]) {
      if (state.tags[key] !== undefined) {
        await client.deleteExperimentTag(id, key);
        delete state.tags[key];
      }
    }
    if (state.tags["mlflow.experimentKind"] === "genai_development") {
      await client.deleteExperimentTag(id, "mlflow.experimentKind");
      delete state.tags["mlflow.experimentKind"];
    }
    if (state.tags["mlflow.note.content"] === "Explore sample traces, evaluations, prompts, and reviews in this experiment.") {
      await client.deleteExperimentTag(id, "mlflow.note.content");
      delete state.tags["mlflow.note.content"];
    }
  } else if (feature === "custom_view" || feature === "saved_views") {
    const key = feature === "custom_view" ? customViewKey : savedViewKey;
    if (state.tags[key] !== undefined) await client.deleteExperimentTag(id, key);
    delete state.tags[key];
  } else if (feature === "evaluation") {
    for (const value of values) {
      if (value.startsWith("run:")) {
        const run = await ifPresent(() => client.getRun(value.slice(4)));
        if (run?.info.experiment_id === id && run.info.lifecycle_stage === "active"
          && run.data.tags?.some((tag) => tag.key === ownerKey && tag.value === owner)) {
          await client.deleteRun(run.info.run_id);
        }
      } else {
        const dataset = await ifPresent(() => client.getDataset(value));
        if (dataset?.tags[ownerKey] === owner && dataset.experiment_ids.includes(id)) await client.deleteDataset(value);
      }
    }
  } else if (feature === "judges") {
    for (const value of values) {
      const [scorerId, name, version] = JSON.parse(value) as [string, string, number];
      if (!name.startsWith("mlflow-demo.judges.")) continue;
      const versions = await client.listScorerVersions(id, name);
      if (versions.some((item) => item.scorer_id === scorerId && item.scorer_version === version)) {
        await client.deleteScorer(id, name, version);
      }
    }
  } else if (feature === "issues") {
    for (const issueId of values) {
      const issue = await ifPresent(() => client.getIssue(issueId));
      if (issue?.experiment_id === id && issue.created_by === "demo" && issue.metadata?.[ownerKey] === owner) {
        await client.updateIssue(issueId, { status: "rejected" });
      }
    }
  } else if (feature === "review_queues") {
    for (const value of values.filter((item) => item.startsWith("queue:"))) {
      const queue = await ifPresent(() => client.getReviewQueue(value.slice(6)));
      if (queue?.experiment_id === id && ["Demo Response Review", "reviewer-1", "reviewer-2", "default", "alice", "bob"].includes(queue.name)) {
        await client.deleteReviewQueue(queue.queue_id);
      }
    }
    for (const value of values.filter((item) => item.startsWith("schema:"))) {
      const schema = await ifPresent(() => client.getLabelSchema(value.slice(7)));
      if (schema?.experiment_id === id && !schema.is_default && ["response_quality", "is_helpful", "correct_answer"].includes(schema.name)) {
        await client.deleteLabelSchema(schema.schema_id);
      }
    }
  }
  for (const key of [versionKey(feature), entitiesKey(feature)]) {
    if (state.tags[key] !== undefined) await client.deleteExperimentTag(id, key);
    delete state.tags[key];
  }
}

async function runDemo(request: FastifyRequest, app: FastifyInstance, action: "generate" | "delete"): Promise<unknown> {
  const client = clientFor(request, app);
  try {
    if (action === "generate") {
      if (request.body !== undefined && request.body !== null
        && (typeof request.body !== "object" || Array.isArray(request.body))) {
        throw invalidParameter("The demo request must be an object.");
      }
      const body = (request.body ?? {}) as { features?: unknown };
      if (body.features !== undefined && !Array.isArray(body.features)) throw invalidParameter("features must be a list.");
      const selected = features.filter((feature) => body.features === undefined || (body.features as unknown[]).includes(feature));
      if (selected.length === 0) {
        const experiment = await findExperiment(client);
        const active = experiment?.lifecycle_stage === "active";
        return { status: active ? "exists" : "created", experiment_id: experiment?.experiment_id ?? null,
          features_generated: [], navigation_url: experiment === undefined ? "/experiments" : `/experiments/${experiment.experiment_id}` };
      }
      const experiment = await ensureExperiment(client);
      const state: DemoState = { client, id: experiment.experiment_id, tags: tagsOf(experiment), generated: new Set() };
      for (const feature of selected) await generateFeature(state, feature);
      const generated = selected.filter((feature) => state.generated.has(feature));
      return { status: state.generated.size === 0 ? "exists" : "created", experiment_id: state.id,
        features_generated: generated, navigation_url: `/experiments/${state.id}` };
    }
    const experiment = await findExperiment(client);
    if (experiment === undefined || experiment.lifecycle_stage === "deleted") return { status: "deleted", features_deleted: [] };
    const state: DemoState = { client, id: experiment.experiment_id, tags: tagsOf(experiment), generated: new Set() };
    const deleted = features.filter((feature) => state.tags[versionKey(feature)] !== undefined || state.tags[entitiesKey(feature)] !== undefined);
    for (const feature of [...deleted].reverse()) await removeFeature(state, feature);
    const [runs, traces, queues, schemas, scorers, datasets] = await Promise.all([
      client.searchRuns({ experimentIds: [state.id], maxResults: 1 }),
      client.searchTraces({ experimentIds: [state.id], maxResults: 1, includeSpans: false }),
      client.listReviewQueues({ experimentId: state.id, maxResults: 1 }),
      client.listLabelSchemas(state.id, { maxResults: 50000 }),
      client.listScorers({ experimentId: state.id }),
      client.searchEvaluationDatasets({ experimentIds: [state.id], maxResults: 1 }),
    ]);
    const issues = await client.searchIssues({ experimentId: state.id, maxResults: 1000 });
    const remainingSchemas = schemas.items.some((schema) => !schema.is_default);
    const remainingIssues = issues.items.some((issue) => issue.created_by !== "demo" || issue.metadata?.[ownerKey] !== owner);
    const remainingTags = Object.keys(state.tags).some((key) =>
      ![marker, ownerKey, "mlflow.experimentKind", "mlflow.note.content", "mlflow.demo.start_time_ms", "mlflow.demo.end_time_ms"].includes(key));
    if (runs.items.length + traces.items.length + queues.items.length + scorers.length + datasets.items.length === 0
      && !remainingSchemas && !remainingIssues && !remainingTags
      && schemas.nextPageToken === undefined && issues.nextPageToken === undefined) {
      await client.deleteExperiment(state.id);
    }
    return { status: "deleted", features_deleted: deleted };
  } catch (error) {
    if (error instanceof DemoConflict) throw new MlflowServiceError("RESOURCE_CONFLICT", 409, error.message);
    if (error instanceof MlflowError && error.status !== undefined) {
      const body = error.responseBody as { message?: string } | undefined;
      throw new MlflowServiceError(error.errorCode ?? "INTERNAL_ERROR", error.status, body?.message ?? error.message);
    }
    throw error;
  }
}

export async function handleMlflowDemo(request: FastifyRequest, app: FastifyInstance, action: "generate" | "delete"): Promise<unknown> {
  let workspaceLocks = locks.get(app);
  if (workspaceLocks === undefined) { workspaceLocks = new Map(); locks.set(app, workspaceLocks); }
  const workspace = String(request.headers["x-mlflow-workspace"] ?? "default");
  const previous = workspaceLocks.get(workspace) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(() => runDemo(request, app, action));
  workspaceLocks.set(workspace, current);
  try { return await current; }
  finally { if (workspaceLocks.get(workspace) === current) workspaceLocks.delete(workspace); }
}
