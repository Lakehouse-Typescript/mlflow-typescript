import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { tracedAnthropic } from "../dist/anthropic.js";
import { tracedOpenAI } from "../dist/openai.js";
import { MlflowClient } from "../dist/client.js";
import { createMlflowServer } from "../dist/server/app.js";

const require = createRequire(import.meta.url);

function collector() {
  const exports = [];
  return {
    exports,
    async exportTraces(_experiment, payload) { exports.push(JSON.parse(payload)); },
  };
}

function attributes(payload) {
  const span = payload.resourceSpans[0].scopeSpans[0].spans[0];
  const entries = span.attributes.map(({ key, value }) => [key, value.stringValue ?? value.intValue ?? value.doubleValue ?? value.boolValue]);
  assert.equal(new Set(entries.map(([key]) => key)).size, entries.length);
  return Object.fromEntries(entries);
}

async function* stream(events) {
  for (const event of events) yield event;
}

test("OpenAI captures cached chat usage and completed Responses stream usage", async () => {
  const sink = collector();
  const api = tracedOpenAI({
    chat: { completions: { async create() { return { model: "chat-model", usage: {
      prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_tokens_details: { cached_tokens: 40 },
    } }; } } },
    responses: { async create() { return stream([
      { type: "response.output_text.delta", delta: "private output" },
      { type: "response.completed", response: { model: "response-model", usage: {
        input_tokens: 70, output_tokens: 10, total_tokens: 80, input_tokens_details: { cached_tokens: 25 },
      } } },
    ]); } },
  }, sink, { experimentId: "1", captureInputs: false, captureOutputs: false, failOnExportError: true });
  await api.chat.completions.create({ model: "chat-model", messages: [{ content: "private input" }] });
  const events = [];
  for await (const event of await api.responses.create({ model: "response-model", stream: true })) events.push(event);
  assert.equal(events.length, 2);
  const chat = attributes(sink.exports[0]);
  assert.deepEqual(JSON.parse(chat["mlflow.chat.tokenUsage"]), {
    input_tokens: 100, output_tokens: 20, total_tokens: 120, cache_read_input_tokens: 40,
  });
  const response = attributes(sink.exports[1]);
  assert.equal(response["gen_ai.response.model"], "response-model");
  assert.deepEqual(JSON.parse(response["mlflow.chat.tokenUsage"]), {
    input_tokens: 70, output_tokens: 10, total_tokens: 80, cache_read_input_tokens: 25,
  });
  assert.equal(response["mlflow.spanOutputs"], undefined);
  assert.equal(JSON.stringify(sink.exports).includes("private output"), false);
  assert.equal(JSON.stringify(sink.exports).includes("private input"), false);
});

test("Anthropic streaming cache usage produces the correct stored cost", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "mlflow-sdk-usage-"));
  const previous = process.env.MLFLOW_MODEL_CATALOG_URI;
  process.env.MLFLOW_MODEL_CATALOG_URI = pathToFileURL(directory).href;
  await writeFile(join(directory, "anthropic.json"), JSON.stringify({ models: { "claude-test": { pricing: {
    input_per_million_tokens: 3, output_per_million_tokens: 15, cache_read_per_million_tokens: 0.3,
    cache_write_per_million_tokens: 3.75, cache_write_1hr_per_million_tokens: 6,
  } } } }));
  const server = createMlflowServer({ port: 0, databasePath: join(directory, "tracking.db"), artifactRoot: join(directory, "artifacts") });
  context.after(async () => {
    await server.close();
    if (previous === undefined) delete process.env.MLFLOW_MODEL_CATALOG_URI; else process.env.MLFLOW_MODEL_CATALOG_URI = previous;
    await rm(directory, { recursive: true, force: true });
  });
  const client = new MlflowClient({ trackingUri: await server.listen() });
  const experiment = await client.createExperiment("SDK usage");
  const api = tracedAnthropic({ messages: { stream() { return stream([
    { type: "message_start", message: { model: "claude-test", usage: { input_tokens: 60, output_tokens: 1,
      cache_read_input_tokens: 30, cache_creation_input_tokens: 10, cache_creation: { ephemeral_1h_input_tokens: 4 } } } },
    { type: "content_block_delta", delta: { type: "text_delta", text: "private output" } },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 20 } },
  ]); } } }, client, { experimentId: experiment, captureInputs: false, captureOutputs: false, failOnExportError: true });
  for await (const _event of api.messages.stream({ model: "claude-test" })) { /* consume */ }
  const traces = (await client.searchTraces({ experimentIds: [experiment] })).items;
  assert.equal(traces.length, 1);
  const info = traces[0].trace_info;
  assert.deepEqual(JSON.parse(info.trace_metadata["mlflow.trace.tokenUsage"]), {
    input_tokens: 100, output_tokens: 20, total_tokens: 120, cache_read_input_tokens: 30,
    cache_creation_input_tokens: 10, cache_creation_input_tokens_above_1hr: 4,
  });
  const cost = JSON.parse(info.trace_metadata["mlflow.trace.cost"]);
  assert.ok(Math.abs(cost.total_cost - 0.0005355) < 1e-12);
  assert.equal(JSON.stringify(traces).includes("private output"), false);
});

test("Anthropic non-streaming usage includes cache tokens once", async () => {
  const sink = collector();
  const api = tracedAnthropic({ messages: { async create() { return { model: "claude-test", usage: {
    input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4,
  } }; } } }, sink, { experimentId: "1", failOnExportError: true });
  await api.messages.create({ model: "claude-test" });
  assert.deepEqual(JSON.parse(attributes(sink.exports[0])["mlflow.chat.tokenUsage"]), {
    input_tokens: 12, output_tokens: 2, total_tokens: 14, cache_read_input_tokens: 3, cache_creation_input_tokens: 4,
  });
});

test("final-message helpers do not create an unused stream iterator", async () => {
  let iterators = 0;
  const sink = collector();
  const source = {
    [Symbol.asyncIterator]() { iterators++; return stream([]); },
    async finalMessage() { return { model: "model", usage: { input_tokens: 3, output_tokens: 2 } }; },
  };
  const api = tracedAnthropic({ messages: { stream: () => source } }, sink, { experimentId: "1", failOnExportError: true });
  const result = await api.messages.stream({}).finalMessage();
  assert.equal(result.model, "model");
  assert.equal(iterators, 0);
  assert.equal(sink.exports.length, 1);
});

test("SDK response helpers preserve raw bodies and traced data", async () => {
  for (const provider of ["openai", "anthropic"]) {
    const sink = collector();
    const create = () => {
      const response = new Response(JSON.stringify({ model: "model", usage: { input_tokens: 5, output_tokens: 2 } }),
        { headers: { "content-type": "application/json", "x-request-id": "req-1" } });
      const data = { model: "model", usage: { input_tokens: 5, output_tokens: 2 } };
      return { then: (resolve, reject) => Promise.resolve(data).then(resolve, reject),
        asResponse: async () => response,
        withResponse: async () => ({ data, response, request_id: "req-1" }) };
    };
    const api = provider === "openai"
      ? tracedOpenAI({ chat: { completions: { create } } }, sink, { experimentId: "1", failOnExportError: true })
      : tracedAnthropic({ messages: { create } }, sink, { experimentId: "1", failOnExportError: true });
    const call = () => provider === "openai" ? api.chat.completions.create({}) : api.messages.create({});
    const result = await call().withResponse();
    assert.equal(result.request_id, "req-1");
    assert.equal(result.data.model, "model");
    assert.equal(JSON.parse(attributes(sink.exports[0])["mlflow.chat.tokenUsage"]).output_tokens, 2);
    const raw = await call().asResponse();
    assert.equal(raw.bodyUsed, false);
    assert.equal((await raw.json()).model, "model");
    assert.equal(sink.exports.length, 2);
    assert.equal(attributes(sink.exports[1])["http.response.status_code"], "200");
  }
});

test("raw SDK failures are traced once and preserve the original error", async () => {
  const sink = collector();
  const failure = new Error("provider failed");
  const create = () => ({ then: (_resolve, reject) => Promise.reject(failure).then(undefined, reject),
    asResponse: async () => { throw failure; }, withResponse: async () => { throw failure; } });
  const api = tracedOpenAI({ chat: { completions: { create } } }, sink, { experimentId: "1", failOnExportError: true });
  await assert.rejects(api.chat.completions.create({}).asResponse(), (error) => error === failure);
  assert.equal(sink.exports.length, 1);
  assert.equal(sink.exports[0].resourceSpans[0].scopeSpans[0].spans[0].status.code, 2);
});

test("official JavaScript SDKs retain their response helpers", async () => {
  const OpenAI = require("openai").default;
  const Anthropic = require("@anthropic-ai/sdk").default;
  for (const provider of ["openai", "anthropic"]) {
    const sink = collector();
    const fetch = async () => new Response(JSON.stringify({ id: "test", model: "model", choices: [], content: [],
      usage: provider === "openai" ? { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } : { input_tokens: 5, output_tokens: 2 } }),
    { headers: { "content-type": "application/json", "x-request-id": "req-1" } });
    const raw = provider === "openai" ? new OpenAI({ apiKey: "test", fetch }) : new Anthropic({ apiKey: "test", fetch });
    const api = provider === "openai" ? tracedOpenAI(raw, sink, { experimentId: "1", failOnExportError: true })
      : tracedAnthropic(raw, sink, { experimentId: "1", failOnExportError: true });
    const call = () => provider === "openai" ? api.chat.completions.create({ model: "model", messages: [] })
      : api.messages.create({ model: "model", max_tokens: 1, messages: [] });
    const result = await call().withResponse();
    assert.equal(result.data.model, "model");
    assert.equal(result.response.headers.get("x-request-id"), "req-1");
    assert.equal((await call()).model, "model");
    const response = await call().asResponse();
    assert.equal(response.bodyUsed, false);
    assert.equal((await response.json()).model, "model");
    assert.equal(sink.exports.length, 3);
  }
});

test("official SDK streams retain response helpers and usage", async () => {
  const OpenAI = require("openai").default;
  const Anthropic = require("@anthropic-ai/sdk").default;
  const cases = [
    ["openai", [
      { choices: [{ delta: { content: "hello" } }] },
      { model: "model", choices: [], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12,
        prompt_tokens_details: { cached_tokens: 4 } } },
    ]],
    ["anthropic", [
      { type: "message_start", message: { model: "model", usage: { input_tokens: 6, output_tokens: 1, cache_read_input_tokens: 4 } } },
      { type: "content_block_delta", delta: { type: "text_delta", text: "hello" } },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } },
      { type: "message_stop" },
    ]],
  ];
  for (const [provider, events] of cases) {
    const sink = collector();
    const body = events.map((event) => `${provider === "anthropic" ? `event: ${event.type}\n` : ""}data: ${JSON.stringify(event)}\n\n`).join("")
      + (provider === "openai" ? "data: [DONE]\n\n" : "");
    const fetch = async () => new Response(body, { headers: { "content-type": "text/event-stream", "x-request-id": "req-stream" } });
    const api = provider === "openai"
      ? tracedOpenAI(new OpenAI({ apiKey: "test", fetch }), sink, { experimentId: "1", failOnExportError: true })
      : tracedAnthropic(new Anthropic({ apiKey: "test", fetch }), sink, { experimentId: "1", failOnExportError: true });
    const result = await (provider === "openai"
      ? api.chat.completions.create({ model: "model", messages: [], stream: true })
      : api.messages.create({ model: "model", messages: [], max_tokens: 5, stream: true })).withResponse();
    let count = 0;
    for await (const _event of result.data) count++;
    assert.equal(count, events.length);
    assert.equal(result.response.headers.get("x-request-id"), "req-stream");
    const usage = JSON.parse(attributes(sink.exports[0])["mlflow.chat.tokenUsage"]);
    assert.equal(usage.input_tokens, 10);
    assert.equal(usage.output_tokens, 2);
    assert.equal(usage.cache_read_input_tokens, 4);
  }
});

test("official Anthropic message streams export through finalMessage", async () => {
  const Anthropic = require("@anthropic-ai/sdk").default;
  const events = [
    { type: "message_start", message: { id: "msg-1", type: "message", role: "assistant", model: "model", content: [],
      stop_reason: null, stop_sequence: null, usage: { input_tokens: 6, output_tokens: 1, cache_read_input_tokens: 4 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hello" } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } },
    { type: "message_stop" },
  ];
  const body = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
  const fetch = async () => new Response(body, { headers: { "content-type": "text/event-stream", "request-id": "req-1" } });
  const sink = collector();
  const api = tracedAnthropic(new Anthropic({ apiKey: "test", fetch }), sink, { experimentId: "1", failOnExportError: true });
  const { data, request_id } = await api.messages.stream({ model: "model", max_tokens: 5, messages: [] }).withResponse();
  assert.equal(request_id, "req-1");
  assert.equal((await data.finalMessage()).content[0].text, "hello");
  assert.equal(sink.exports.length, 1);
  const usage = JSON.parse(attributes(sink.exports[0])["mlflow.chat.tokenUsage"]);
  assert.equal(usage.input_tokens, 10);
  assert.equal(usage.output_tokens, 2);
});

test("OpenAI parse helpers export their parsed results", async () => {
  const OpenAI = require("openai").default;
  const fetch = async (url) => {
    const body = String(url).includes("/responses")
      ? { id: "resp-1", object: "response", status: "completed", model: "model", output: [],
        usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } }
      : { id: "chat-1", object: "chat.completion", created: 1, model: "model", choices: [{ index: 0,
        message: { role: "assistant", content: "hello", refusal: null }, finish_reason: "stop", logprobs: null }],
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } };
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  };
  const sink = collector();
  const api = tracedOpenAI(new OpenAI({ apiKey: "test", fetch }), sink, { experimentId: "1", failOnExportError: true });
  assert.equal((await api.chat.completions.parse({ model: "model", messages: [] })).id, "chat-1");
  assert.equal((await api.responses.parse({ model: "model", input: "hello" })).id, "resp-1");
  assert.equal(sink.exports.length, 2);
  for (const payload of sink.exports) assert.equal(JSON.parse(attributes(payload)["mlflow.chat.tokenUsage"]).total_tokens, 12);
});

test("OpenAI helper streams export once through final methods and iteration", async () => {
  const OpenAI = require("openai").default;
  const chunks = [
    { id: "chat-1", object: "chat.completion.chunk", created: 1, model: "model", choices: [{ index: 0,
      delta: { role: "assistant", content: "hello" }, finish_reason: null }] },
    { id: "chat-1", object: "chat.completion.chunk", created: 1, model: "model", choices: [{ index: 0,
      delta: {}, finish_reason: "stop" }] },
    { id: "chat-1", object: "chat.completion.chunk", created: 1, model: "model", choices: [],
      usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, prompt_tokens_details: { cached_tokens: 4 } } },
  ];
  const body = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n";
  const fetch = async () => new Response(body, { headers: { "content-type": "text/event-stream" } });
  const sink = collector();
  const api = tracedOpenAI(new OpenAI({ apiKey: "test", fetch }), sink, { experimentId: "1", failOnExportError: true });
  const first = api.chat.completions.stream({ model: "model", messages: [] });
  assert.equal((await first.finalChatCompletion()).choices[0].message.content, "hello");
  assert.equal(sink.exports.length, 1);
  const second = api.chat.completions.stream({ model: "model", messages: [] });
  let count = 0;
  for await (const _chunk of second) count++;
  await second.done();
  assert.equal(count, 3);
  assert.equal(sink.exports.length, 2);
  for (const payload of sink.exports) {
    assert.deepEqual(JSON.parse(attributes(payload)["mlflow.chat.tokenUsage"]), {
      input_tokens: 10, output_tokens: 2, total_tokens: 12, cache_read_input_tokens: 4,
    });
  }
});

test("OpenAI Responses helper streams export completed usage", async () => {
  const OpenAI = require("openai").default;
  const response = { id: "resp-1", object: "response", model: "model", status: "completed", output: [],
    usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12, input_tokens_details: { cached_tokens: 4 } } };
  const events = [
    { type: "response.created", sequence_number: 0, response: { ...response, status: "in_progress", usage: null } },
    { type: "response.completed", sequence_number: 1, response },
  ];
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
  const fetch = async () => new Response(body, { headers: { "content-type": "text/event-stream" } });
  const sink = collector();
  const api = tracedOpenAI(new OpenAI({ apiKey: "test", fetch }), sink, { experimentId: "1", failOnExportError: true });
  const result = await api.responses.stream({ model: "model", input: "hello" }).finalResponse();
  assert.equal(result.id, "resp-1");
  assert.equal(sink.exports.length, 1);
  assert.deepEqual(JSON.parse(attributes(sink.exports[0])["mlflow.chat.tokenUsage"]), {
    input_tokens: 10, output_tokens: 2, total_tokens: 12, cache_read_input_tokens: 4,
  });
});
