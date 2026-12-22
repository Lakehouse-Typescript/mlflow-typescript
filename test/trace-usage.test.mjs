import assert from "node:assert/strict";
import { test } from "node:test";
import { aggregateTraceCost, aggregateTraceUsage, parseUsage } from "../dist/server/trace-usage.js";
import { telemetrySpanType, telemetryString } from "../dist/server/trace-telemetry.js";

function span(id, parentId, attributes = {}) {
  return { id, ...(parentId === undefined ? {} : { parentId }), attributes: new Map(Object.entries(attributes)) };
}

function usage(input, output, extra = {}) {
  return { "mlflow.chat.tokenUsage": JSON.stringify({ input_tokens: input, output_tokens: output, total_tokens: input + output, ...extra }) };
}

test("trace usage counts the first usage on each branch regardless of span order", () => {
  const spans = [
    span("leaf", "parent", usage(8, 2)), span("sibling", "root", usage(3, 1, { cache_read_input_tokens: 2 })),
    span("parent", "root", usage(10, 4)), span("root"), span("other", undefined, usage(1, 2)),
  ];
  assert.deepEqual(aggregateTraceUsage(spans), { input_tokens: 14, output_tokens: 7, total_tokens: 21, cache_read_input_tokens: 2 });
  assert.deepEqual(aggregateTraceUsage([...spans].reverse()), aggregateTraceUsage(spans));
});

test("trace usage translates supported telemetry conventions and preserves missing fields", () => {
  assert.deepEqual(aggregateTraceUsage([span("a", undefined, {
    "llm.token_count.prompt": "12", "llm.token_count.completion": "3", "llm.token_count.prompt_details.cache_read": "4",
    "gen_ai.usage.input_tokens": "100", "gen_ai.usage.output_tokens": "200",
  })]), { input_tokens: 12, output_tokens: 3, total_tokens: 15, cache_read_input_tokens: 4 });
  assert.deepEqual(aggregateTraceUsage([span("a", undefined, {
    "gen_ai.usage.input_tokens": "7", "gen_ai.usage.cache_creation.input_tokens": "2",
  })]), { input_tokens: 7, output_tokens: 0, total_tokens: 0, cache_creation_input_tokens: 2 });
  assert.deepEqual(aggregateTraceUsage([span("a", undefined, {
    "gen_ai.usage.prompt_tokens": "5", "gen_ai.usage.completion_tokens": "6", "llm.usage.total_tokens": "13",
  })]), { input_tokens: 5, output_tokens: 6, total_tokens: 13 });
  assert.equal(aggregateTraceUsage([span("a", undefined, { "mlflow.chat.tokenUsage": "invalid" })]), undefined);
  assert.equal(aggregateTraceUsage([span("a", undefined, { "mlflow.chat.tokenUsage": "invalid", "gen_ai.usage.input_tokens": "5" })]), undefined);
  assert.deepEqual(parseUsage("{}"), {});
});

test("deep span trees are aggregated without recursion", () => {
  const spans = Array.from({ length: 15000 }, (_, index) => span(String(index), index === 0 ? undefined : String(index - 1), index === 14999 ? usage(2, 3) : {}));
  assert.deepEqual(aggregateTraceUsage(spans), { input_tokens: 2, output_tokens: 3, total_tokens: 5 });
});

test("telemetry types and Claude usage follow their semantic conventions", () => {
  assert.equal(telemetrySpanType(new Map([["mlflow.spanType", "UNKNOWN"], ["gen_ai.operation.name", "chat"]])), "CHAT_MODEL");
  assert.equal(telemetrySpanType(new Map([["gen_ai.agent.name", "gemini-cli"], ["gen_ai.operation.name", "llm_call"]])), "LLM");
  assert.equal(telemetrySpanType(new Map([["mlflow.spanType", '"CHAIN"'], ["gen_ai.operation.name", "chat"]])), "CHAIN");
  assert.equal(telemetrySpanType(new Map([["voltagent.operation_id", "op"], ["span.type", "memory"]])), "MEMORY");
  assert.equal(telemetrySpanType(new Map([["voltagent.conversation_id", "session"], ["entity.type", "agent"]])), "AGENT");
  assert.equal(telemetrySpanType(new Map([["unknown", "value"]])), null);
  assert.equal(telemetryString('"model"'), "model");
  assert.deepEqual(aggregateTraceUsage([span("a", undefined, {
    "span.type": "llm_request", input_tokens: "10", output_tokens: "3", cache_read_tokens: "4", cache_creation_tokens: "2",
  })]), { input_tokens: 16, output_tokens: 3, total_tokens: 19, cache_read_input_tokens: 4, cache_creation_input_tokens: 2 });
  assert.equal(aggregateTraceUsage([span("a", undefined, { "span.type": "tool", input_tokens: "10" })]), undefined);
});

test("cost and usage rollups follow their own span boundaries", () => {
  const cost = (input, output) => ({ "mlflow.llm.cost": JSON.stringify({ input_cost: input, output_cost: output, total_cost: input + output }) });
  const spans = [
    span("root", undefined, usage(10, 4)),
    span("a", "root", { ...usage(5, 2), ...cost(0.1, 0.2) }),
    span("b", "root", cost(0.2, 0.1)),
    span("child", "a", cost(1, 1)),
  ];
  assert.deepEqual(aggregateTraceUsage(spans), { input_tokens: 10, output_tokens: 4, total_tokens: 14 });
  const costs = aggregateTraceCost(spans);
  assert.ok(Math.abs(costs.input_cost - 0.3) < 1e-12);
  assert.ok(Math.abs(costs.output_cost - 0.3) < 1e-12);
  assert.ok(Math.abs(costs.total_cost - 0.6) < 1e-12);
  assert.equal(aggregateTraceCost([span("a", undefined, { "mlflow.llm.cost": "invalid" })]), undefined);
});
