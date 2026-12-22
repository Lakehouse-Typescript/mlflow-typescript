import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { tracedAnthropic } from "../dist/anthropic.js";
import { tracedOpenAI } from "../dist/openai.js";

const require = createRequire(import.meta.url);

function makeStream(provider, sink) {
  if (provider === "openai") {
    const OpenAI = require("openai").default;
    const chunk = { id: "chat-1", object: "chat.completion.chunk", created: 1, model: "model",
      choices: [{ index: 0, delta: { role: "assistant", content: "hello" }, finish_reason: "stop" }] };
    const body = `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`;
    const fetch = async () => new Response(body, { headers: { "content-type": "text/event-stream" } });
    return tracedOpenAI(new OpenAI({ apiKey: "test", fetch }), sink, { experimentId: "1", failOnExportError: true })
      .chat.completions.stream({ model: "model", messages: [] });
  }
  const Anthropic = require("@anthropic-ai/sdk").default;
  const events = [
    { type: "message_start", message: { id: "msg-1", type: "message", role: "assistant", model: "model", content: [],
      stop_reason: null, stop_sequence: null, usage: { input_tokens: 2, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hello" } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } },
    { type: "message_stop" },
  ];
  const body = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
  const fetch = async () => new Response(body, { headers: { "content-type": "text/event-stream" } });
  return tracedAnthropic(new Anthropic({ apiKey: "test", fetch }), sink, { experimentId: "1", failOnExportError: true })
    .messages.stream({ model: "model", max_tokens: 5, messages: [] });
}

for (const provider of ["openai", "anthropic"]) {
  for (const rejectExport of [false, true]) {
    test(`${provider} chained listeners ${rejectExport ? "propagate export errors" : "await export"}`, async () => {
      let startExport;
      let finishExport;
      const started = new Promise((resolve) => { startExport = resolve; });
      const gate = new Promise((resolve) => { finishExport = resolve; });
      const sink = { async exportTraces() {
        startExport();
        await gate;
        if (rejectExport) throw new Error("export failed");
      } };
      const source = makeStream(provider, sink);
      const listener = () => {};
      const chained = source.on("end", listener).off("end", listener).once("end", listener);
      const final = provider === "openai" ? chained.finalChatCompletion() : chained.finalMessage();
      const outcome = final.then((value) => ({ value }), (error) => ({ error }));
      await started;
      const early = await Promise.race([outcome.then(() => true), setImmediate(false)]);
      finishExport();
      const result = await outcome;
      assert.equal(chained, source);
      assert.equal(early, false);
      if (rejectExport) assert.match(result.error?.message ?? "", /export failed/);
      else assert.ok(result.value);
    });
  }
}
