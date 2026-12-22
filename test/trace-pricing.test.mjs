import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { MlflowClient } from "../dist/client.js";
import { createMlflowServer } from "../dist/server/app.js";
import { calculateTokenCost, ModelPriceCatalog } from "../dist/server/model-pricing.js";
import { gatewayCostBreakdown } from "../dist/server/gateway-budgets.js";

const pricing = { input_per_million_tokens: 3, output_per_million_tokens: 15, cache_read_per_million_tokens: 0.3,
  cache_write_per_million_tokens: 3.75, cache_write_1hr_per_million_tokens: 6 };
const usage = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 10,
  cache_creation_input_tokens_above_1hr: 4 };
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} != ${expected}`);

test("token pricing handles cache tiers, missing rates and disjoint counts", () => {
  const cost = calculateTokenCost([3, 15, 0.3, 3.75, 6], usage);
  close(cost.input_cost, 0.0002355);
  close(cost.output_cost, 0.0003);
  close(cost.total_cost, 0.0005355);
  close(calculateTokenCost([3, 15], { input_tokens: 2, output_tokens: 1, cache_read_input_tokens: 5 }).input_cost, 21e-6);
  assert.equal(calculateTokenCost([3, 15], { input_tokens: -1 }), undefined);
  assert.equal(calculateTokenCost([3, 15], { cache_read_input_tokens: 1 }), undefined);
  close(calculateTokenCost([3, 15, null, 4, 6], { input_tokens: 10, cache_creation_input_tokens: 2,
    cache_creation_input_tokens_above_1hr: 20 }).input_cost, 36e-6);
});

test("configured catalogs price stored spans and preserve supplied costs", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "mlflow-pricing-"));
  const previous = process.env.MLFLOW_MODEL_CATALOG_URI;
  const uri = pathToFileURL(directory).href;
  process.env.MLFLOW_MODEL_CATALOG_URI = uri;
  await writeFile(join(directory, "acme.json"), JSON.stringify({ schema_version: "1", models: { model: { pricing } } }));
  const server = createMlflowServer({ port: 0, databasePath: join(directory, "tracking.db"), artifactRoot: join(directory, "artifacts") });
  context.after(async () => {
    await server.close();
    if (previous === undefined) delete process.env.MLFLOW_MODEL_CATALOG_URI; else process.env.MLFLOW_MODEL_CATALOG_URI = previous;
    await rm(directory, { recursive: true, force: true });
  });
  const catalog = new ModelPriceCatalog();
  close((await catalog.calculate("acme/model", usage, "ACME")).total_cost, 0.0005355);
  assert.equal(await catalog.calculate("gateway:/endpoint", usage, "acme"), undefined);
  assert.equal(await catalog.calculate("missing", usage, "acme"), undefined);
  const client = new MlflowClient({ trackingUri: await server.listen() });
  const experiment = await client.createExperiment("priced traces");
  let traceId;
  await client.withTrace(experiment, { name: "priced", failOnExportError: true }, async (trace) => {
    traceId = trace.traceId;
    const attributes = { "mlflow.llm.model": "model", "mlflow.llm.provider": "acme", "mlflow.chat.tokenUsage": JSON.stringify(usage) };
    await trace.span("priced", {}, async () => "ok", { type: "LLM", attributes });
    await trace.span("provided", {}, async () => "ok", { type: "LLM", attributes: {
      ...attributes, "mlflow.llm.cost": JSON.stringify({ input_cost: 1, output_cost: 2, total_cost: 3 }),
    } });
    await trace.span("rollup", {}, async () => "ok", { type: "AGENT", attributes });
  });
  const trace = await client.getTrace(traceId);
  const total = JSON.parse(trace.trace_info.trace_metadata["mlflow.trace.cost"]).total_cost;
  close(total, 3.0005355);
  const costs = await client.queryTraceMetrics({ experimentIds: [experiment], viewType: "SPANS", metricName: "total_cost",
    aggregations: [{ aggregation_type: "SUM" }], dimensions: ["span_model_name"] });
  close(costs.items[0].values.SUM, 3.0005355);
  const agent = trace.spans.find((span) => span.name === "rollup");
  assert.equal(agent.attributes.some((attribute) => attribute.key === "mlflow.llm.cost"), false);
});

test("remote catalogs are cached and concurrent requests share one fetch", async (context) => {
  let requests = 0;
  const server = createServer((request, response) => {
    requests++;
    response.writeHead(request.url === "/acme.json" ? 200 : 404, { "content-type": "application/json" });
    response.end(JSON.stringify({ models: { model: { pricing } } }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const previous = process.env.MLFLOW_MODEL_CATALOG_URI;
  const previousTtl = process.env.MLFLOW_MODEL_CATALOG_CACHE_TTL;
  process.env.MLFLOW_MODEL_CATALOG_URI = `http://127.0.0.1:${server.address().port}`;
  process.env.MLFLOW_MODEL_CATALOG_CACHE_TTL = "60";
  context.after(async () => {
    if (previous === undefined) delete process.env.MLFLOW_MODEL_CATALOG_URI; else process.env.MLFLOW_MODEL_CATALOG_URI = previous;
    if (previousTtl === undefined) delete process.env.MLFLOW_MODEL_CATALOG_CACHE_TTL; else process.env.MLFLOW_MODEL_CATALOG_CACHE_TTL = previousTtl;
    await new Promise((resolve) => server.close(resolve));
  });
  const catalog = new ModelPriceCatalog();
  const results = await Promise.all(Array.from({ length: 12 }, () => catalog.calculate("model", usage, "acme")));
  assert.equal(requests, 1);
  for (const result of results) close(result.total_cost, 0.0005355);
});

test("the default catalog can price providers added after the snapshot", async (context) => {
  const previous = process.env.MLFLOW_MODEL_CATALOG_URI;
  delete process.env.MLFLOW_MODEL_CATALOG_URI;
  context.after(() => { if (previous === undefined) delete process.env.MLFLOW_MODEL_CATALOG_URI; else process.env.MLFLOW_MODEL_CATALOG_URI = previous; });
  let requested;
  context.mock.method(globalThis, "fetch", async (url) => {
    requested = url;
    return new Response(JSON.stringify({ models: { model: { pricing } } }));
  });
  const cost = await new ModelPriceCatalog().calculate("model", usage, "new-provider");
  assert.match(requested, /model-catalog%2Flatest\/new-provider\.json$/);
  close(cost.total_cost, 0.0005355);
});

test("catalog failures fall back to the snapshot and respect cache settings", async (context) => {
  const previous = process.env.MLFLOW_MODEL_CATALOG_URI;
  const previousTtl = process.env.MLFLOW_MODEL_CATALOG_CACHE_TTL;
  context.after(() => {
    if (previous === undefined) delete process.env.MLFLOW_MODEL_CATALOG_URI; else process.env.MLFLOW_MODEL_CATALOG_URI = previous;
    if (previousTtl === undefined) delete process.env.MLFLOW_MODEL_CATALOG_CACHE_TTL; else process.env.MLFLOW_MODEL_CATALOG_CACHE_TTL = previousTtl;
  });
  process.env.MLFLOW_MODEL_CATALOG_URI = "";
  const expected = await new ModelPriceCatalog().calculate("gpt-4o", usage, "openai");
  process.env.MLFLOW_MODEL_CATALOG_URI = "https://catalog.example";
  process.env.MLFLOW_MODEL_CATALOG_CACHE_TTL = "60";
  let requests = 0;
  let response = () => { throw new Error("Unavailable"); };
  context.mock.method(globalThis, "fetch", async () => { requests++; return response(); });
  const cached = new ModelPriceCatalog();
  assert.deepEqual(await cached.calculate("gpt-4o", usage, "openai"), expected);
  assert.deepEqual(await cached.calculate("gpt-4o", usage, "openai"), expected);
  assert.equal(requests, 1);
  process.env.MLFLOW_MODEL_CATALOG_CACHE_TTL = "0";
  for (const makeResponse of [() => new Response("missing", { status: 404 }), () => new Response("{invalid"),
    () => new Response(new Uint8Array(16 * 1024 * 1024 + 1))]) {
    response = makeResponse;
    assert.deepEqual(await new ModelPriceCatalog().calculate("gpt-4o", usage, "openai"), expected);
  }
  const uncached = new ModelPriceCatalog();
  await uncached.calculate("gpt-4o", usage, "openai");
  await uncached.calculate("gpt-4o", usage, "openai");
  assert.equal(requests, 6);
  response = () => new Response(JSON.stringify({ models: {} }));
  const emptyProvider = await new ModelPriceCatalog().calculate("codestral-2405", usage, "codestral");
  assert.deepEqual(emptyProvider, calculateTokenCost([0, 0], usage));
  for (const uri of ["invalid", "ftp://catalog.example"]) {
    process.env.MLFLOW_MODEL_CATALOG_URI = uri;
    assert.deepEqual(await new ModelPriceCatalog().calculate("gpt-4o", usage, "openai"), expected);
  }
});

test("catalog requests leave database writes available", { timeout: 15000 }, async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "mlflow-pricing-lock-"));
  const previous = process.env.MLFLOW_MODEL_CATALOG_URI;
  let received;
  let release;
  const requestReceived = new Promise((resolve) => { received = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const catalogServer = createServer(async (_request, response) => {
    received();
    await gate;
    response.end(JSON.stringify({ models: { model: { pricing } } }));
  });
  await new Promise((resolve) => catalogServer.listen(0, "127.0.0.1", resolve));
  process.env.MLFLOW_MODEL_CATALOG_URI = `http://127.0.0.1:${catalogServer.address().port}`;
  const server = createMlflowServer({ port: 0, databasePath: join(directory, "tracking.db"), artifactRoot: join(directory, "artifacts") });
  context.after(async () => {
    release();
    await server.close();
    await new Promise((resolve) => catalogServer.close(resolve));
    if (previous === undefined) delete process.env.MLFLOW_MODEL_CATALOG_URI; else process.env.MLFLOW_MODEL_CATALOG_URI = previous;
    await rm(directory, { recursive: true, force: true });
  });
  const client = new MlflowClient({ trackingUri: await server.listen() });
  const experiment = await client.createExperiment("pricing lock");
  const exporting = client.withTrace(experiment, { name: "pending", failOnExportError: true }, async (trace) => {
    await trace.span("priced", {}, async () => "ok", { type: "LLM", attributes: {
      "mlflow.llm.model": "model", "mlflow.llm.provider": "acme", "mlflow.chat.tokenUsage": JSON.stringify(usage),
    } });
  });
  try {
    await requestReceived;
    const run = await Promise.race([
      client.createRun(experiment),
      new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error("Database write waited for the catalog")), 3000); timer.unref(); }),
    ]);
    assert.ok(run.info.run_id);
  } finally {
    release();
    await exporting;
  }
});

test("Gateway costs use configured rates for inclusive and disjoint cache usage", () => {
  const model = { provider: "openai", input_cost_per_token: 3e-6, output_cost_per_token: 15e-6,
    cache_read_input_token_cost: 0.3e-6, cache_creation_input_token_cost: 4e-6 };
  const tokens = { inputTokens: 100, outputTokens: 20, cacheReadInputTokens: 30, cacheCreationInputTokens: 10 };
  const inclusive = gatewayCostBreakdown(model, tokens);
  close(inclusive.input_cost, (60 * 3 + 30 * 0.3 + 10 * 4) / 1e6);
  close(inclusive.output_cost, 300 / 1e6);
  const disjoint = gatewayCostBreakdown({ ...model, provider: "anthropic" }, tokens);
  close(disjoint.input_cost, (100 * 3 + 30 * 0.3 + 10 * 4) / 1e6);
  assert.equal(gatewayCostBreakdown({ ...model, output_cost_per_token: undefined }, tokens), undefined);
  assert.equal(gatewayCostBreakdown(model, { ...tokens, cacheReadInputTokens: -1 }), undefined);
});

test("Gateway traces retain configured costs and cache usage", { timeout: 20000 }, async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "mlflow-gateway-pricing-"));
  const provider = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20,
      total_tokens: 120, prompt_tokens_details: { cached_tokens: 30, cache_creation_input_tokens: 10 } } }));
  });
  await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const server = createMlflowServer({ port: 0, databasePath: join(directory, "tracking.db"), artifactRoot: join(directory, "artifacts"),
    allowPrivateGatewayTargets: true, gatewayApiBaseAllowedSchemes: ["http"] });
  context.after(async () => {
    await server.close();
    await new Promise((resolve) => provider.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const client = new MlflowClient({ trackingUri: await server.listen() });
  const experiment = await client.createExperiment("gateway pricing");
  const secret = await client.createGatewaySecret({ secret_name: "local", provider: "openai", secret_value: { api_key: "test" },
    auth_config: { api_base: `http://127.0.0.1:${provider.address().port}/v1` } });
  const model = await client.createGatewayModelDefinition({ name: "configured", secret_id: secret.secret_id, provider: "openai",
    model_name: "gpt-4o", input_cost_per_token: 3e-6, output_cost_per_token: 15e-6,
    cache_read_input_token_cost: 0.3e-6, cache_creation_input_token_cost: 4e-6 });
  const endpoint = await client.createGatewayEndpoint({ name: "priced", experiment_id: experiment, usage_tracking: true,
    model_configs: [{ model_definition_id: model.model_definition_id, linkage_type: "PRIMARY" }] });
  await client.createGatewayBudgetPolicy({ budget_amount: 1, duration: { unit: "MONTHS", value: 1 },
    target_scope: "ENDPOINT", target_value: endpoint.endpoint_id, budget_action: "REJECT" });
  await client.invokeGateway("priced", { messages: [{ role: "user", content: "Hello" }] });
  let traces = [];
  for (let attempt = 0; attempt < 50 && traces.length === 0; attempt++) {
    traces = (await client.searchTraces({ experimentIds: [experiment] })).items;
    if (traces.length === 0) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(traces.length, 1);
  const cost = JSON.parse(traces[0].trace_info.trace_metadata["mlflow.trace.cost"]);
  close(cost.input_cost, (60 * 3 + 30 * 0.3 + 10 * 4) / 1e6);
  close(cost.output_cost, 300 / 1e6);
  const windows = await client.listGatewayBudgetWindows();
  close(windows[0].current_spend, cost.total_cost);
  const spanUsage = JSON.parse(traces[0].trace_info.trace_metadata["mlflow.trace.tokenUsage"]);
  assert.equal(spanUsage.cache_read_input_tokens, 30);
  assert.equal(spanUsage.cache_creation_input_tokens, 10);
});

test("bundled prices work offline and match the published catalog", async (context) => {
  const previous = process.env.MLFLOW_MODEL_CATALOG_URI;
  process.env.MLFLOW_MODEL_CATALOG_URI = "";
  context.after(() => { if (previous === undefined) delete process.env.MLFLOW_MODEL_CATALOG_URI; else process.env.MLFLOW_MODEL_CATALOG_URI = previous; });
  const catalog = new ModelPriceCatalog();
  const cost = await catalog.calculate("gpt-4o", { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 200 }, "openai");
  close(cost.input_cost, 0.00225);
  close(cost.output_cost, 0.001);
  const ambiguous = await catalog.calculate("codestral-2405", usage);
  assert.deepEqual(ambiguous, calculateTokenCost([1, 3], usage));
  const outputOnly = await catalog.calculate("eu.twelvelabs.pegasus-1-2-v1:0", usage);
  assert.deepEqual(outputOnly, calculateTokenCost([null, 7.5], usage));
  assert.equal(await catalog.calculate("unknown-model", usage), undefined);
});

test("custom catalog pricing matches the Python reference", {
  skip: !process.env.MLFLOW_REFERENCE_PYTHON || process.env.MLFLOW_REFERENCE_HTTP !== "1",
}, async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "mlflow-pricing-reference-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, "acme.json"), JSON.stringify({ schema_version: "1", models: { model: { pricing } } }));
  const uri = pathToFileURL(directory).href;
  const script = `import json\nfrom mlflow.tracing.utils import calculate_cost_by_model_and_token_usage\nprint(json.dumps(calculate_cost_by_model_and_token_usage('model', json.loads(${JSON.stringify(JSON.stringify(usage))}), 'acme'))) `;
  const { stdout } = await promisify(execFile)(process.env.MLFLOW_REFERENCE_PYTHON, ["-c", script], {
    env: { ...process.env, MLFLOW_MODEL_CATALOG_URI: uri },
  });
  const expected = JSON.parse(stdout.trim().split("\n").at(-1));
  const actual = calculateTokenCost([3, 15, 0.3, 3.75, 6], usage);
  for (const key of Object.keys(expected)) close(actual[key], expected[key]);
});
