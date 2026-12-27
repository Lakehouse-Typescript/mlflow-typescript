import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { MlflowClient } from "../dist/client.js";
import { createMlflowServer } from "../dist/server/app.js";
import { assertGatewayProviderAllowed, listGatewayModels } from "../dist/server/gateway-catalog.js";

function setEnvironment(context, values) {
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  context.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

const fixture = { schema_version: "1", models: {
  "openai/example": { mode: "chat", capabilities: { function_calling: true, vision: true },
    context_window: { max_input: 100, max_output: 20 }, pricing: { input_per_million_tokens: 2, output_per_million_tokens: 8 },
    last_updated_at: "2026-01-01" },
  image: { mode: "image_generation" },
  invalid: { mode: 7 },
  "ft:example": { mode: "chat" },
  embedding: { mode: "embedding" },
} };

test("Gateway discovery exposes catalog and authentication forms through the client", async (context) => {
  setEnvironment(context, { MLFLOW_MODEL_CATALOG_URI: "", MLFLOW_GATEWAY_ALLOWED_PROVIDERS: undefined, OPENAI_API_KEY: "test" });
  const dir = await mkdtemp(join(tmpdir(), "mlflow-gateway-catalog-"));
  const server = createMlflowServer({ port: 0, databasePath: join(dir, "db"), artifactRoot: join(dir, "artifacts") });
  context.after(async () => { await server.close(); await rm(dir, { recursive: true, force: true }); });
  const client = new MlflowClient({ trackingUri: await server.listen() });
  const providers = await client.listGatewaySupportedProviders();
  assert.ok(providers.includes("openai") && providers.includes("anthropic") && providers.includes("gemini"));
  assert.deepEqual(providers, [...providers].sort());
  const models = await client.listGatewaySupportedModels("openai");
  assert.ok(models.length > 0 && models.every((model) => model.provider === "openai"));
  assert.ok(models.some((model) => model.supports_function_calling));
  assert.deepEqual(await client.listGatewaySupportedModels("unknown-provider"), []);
  const config = await client.getGatewayProviderConfig("openai");
  assert.equal(config.default_mode, "api_key");
  assert.equal(config.auth_modes[0].secret_fields[0].name, "api_key");
  assert.equal(config.env_credentials_available, true);
  const bedrock = await client.getGatewayProviderConfig("bedrock");
  assert.ok(bedrock.auth_modes.length > 1);
  assert.deepEqual(await client.getGatewaySecretsConfig(), { secrets_available: true, using_default_passphrase: false });
  assert.equal((await server.app.inject({ method: "GET", url: "/api/3.0/mlflow/gateway/provider-config" })).statusCode, 400);
});

test("Gateway provider policy filters discovery and blocks invocation", async (context) => {
  setEnvironment(context, { MLFLOW_MODEL_CATALOG_URI: "", MLFLOW_GATEWAY_ALLOWED_PROVIDERS: "openai, amazon-bedrock" });
  assertGatewayProviderAllowed("bedrock");
  assert.throws(() => assertGatewayProviderAllowed("anthropic"), /not allowed/);
  assert.deepEqual(await listGatewayModels("anthropic"), []);
  assert.ok((await listGatewayModels("openai")).length > 0);
  const { invokeMlflowGateway } = await import("../dist/server/gateway-providers.js");
  await assert.rejects(invokeMlflowGateway({ models: [{ definition: { provider: "anthropic" }, mapping: { linkage_type: "PRIMARY", weight: 1 } }],
    endpoint: { routing_strategy: "TRAFFIC_SPLIT" } }, { kind: "chat", style: "openai", payload: {}, headers: {} }), /not allowed/);
});

test("Configured catalogs are converted, cached and fall back to the snapshot", async (context) => {
  const dir = await mkdtemp(join(tmpdir(), "mlflow-gateway-remote-"));
  context.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "openai.json"), JSON.stringify(fixture));
  setEnvironment(context, { MLFLOW_MODEL_CATALOG_URI: pathToFileURL(dir).href, MLFLOW_MODEL_CATALOG_CACHE_TTL: "0",
    MLFLOW_GATEWAY_ALLOWED_PROVIDERS: undefined });
  const models = await listGatewayModels("openai");
  assert.deepEqual(models.map((model) => model.model), ["example", "embedding"]);
  assert.equal(models[0].input_cost_per_token, 0.000002);
  assert.equal(models[0].supports_vision, true);
  assert.equal(models[0].max_output_tokens, 20);
  await writeFile(join(dir, "openai.json"), JSON.stringify({ models: { changed: { mode: "responses" } } }));
  assert.equal((await listGatewayModels("openai"))[0].model, "changed");
  await writeFile(join(dir, "openai.json"), "invalid JSON");
  assert.ok((await listGatewayModels("openai")).length > 2);
});

test("HTTP catalog requests share in-flight work and cache results", async (context) => {
  let requests = 0;
  const server = createServer((_request, response) => {
    requests++;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(fixture));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context.after(() => new Promise((resolve) => server.close(resolve)));
  setEnvironment(context, { MLFLOW_MODEL_CATALOG_URI: `http://127.0.0.1:${server.address().port}`,
    MLFLOW_MODEL_CATALOG_CACHE_TTL: "60", MLFLOW_GATEWAY_ALLOWED_PROVIDERS: undefined });
  const [first, second] = await Promise.all([listGatewayModels("openai"), listGatewayModels("openai")]);
  assert.deepEqual(first, second);
  await listGatewayModels("openai");
  assert.equal(requests, 1);
});

test("Catalog conversion matches the Python reference", { skip: !process.env.MLFLOW_REFERENCE_PYTHON }, async (context) => {
  const dir = await mkdtemp(join(tmpdir(), "mlflow-gateway-reference-"));
  context.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "openai.json");
  await writeFile(file, JSON.stringify(fixture));
  setEnvironment(context, { MLFLOW_MODEL_CATALOG_URI: pathToFileURL(dir).href, MLFLOW_GATEWAY_ALLOWED_PROVIDERS: undefined });
  const script = "import json,sys; from mlflow.utils.providers import _parse_catalog_models,_extract_models; "
    + "models=_parse_catalog_models(json.load(open(sys.argv[1]))); "
    + "print(json.dumps(_extract_models(((name,'openai',info) for name,info in models.items()))))";
  const { stdout } = await promisify(execFile)(process.env.MLFLOW_REFERENCE_PYTHON, ["-c", script, file],
    { env: { ...process.env, MLFLOW_DISABLE_AGENT_HINT: "1" } });
  assert.deepEqual(await listGatewayModels("openai"), JSON.parse(stdout.trim().split("\n").at(-1)));
});

test("catalog reads release response bodies on success and failed downloads", async (context) => {
  const { readCatalogFile } = await import("../dist/server/catalog-file.js");
  let canceled = 0;
  const ok = Response.json(fixture);
  const failed = new Response(new ReadableStream({ cancel() { canceled++; } }), { status: 503 });
  const response = [ok, failed];
  context.mock.method(globalThis, "fetch", async () => response.shift());
  assert.deepEqual(await readCatalogFile("https://catalog.example", "openai"), fixture);
  assert.equal(ok.body.locked, false);
  assert.equal(await readCatalogFile("https://catalog.example", "openai"), undefined);
  assert.equal(canceled, 1);
});
