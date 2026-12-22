export function telemetryString(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "string" ? parsed : undefined;
  } catch {
    return value;
  }
}

export function telemetrySpanType(attributes: ReadonlyMap<string, string>): string | null {
  const explicit = telemetryString(attributes.get("mlflow.spanType"));
  if (explicit !== undefined && explicit !== "UNKNOWN") return explicit;
  const mappings: Array<[string, Record<string, string>]> = [
    ["openinference.span.kind", {
      TOOL: "TOOL", CHAIN: "CHAIN", LLM: "LLM", RETRIEVER: "RETRIEVER", EMBEDDING: "EMBEDDING",
      AGENT: "AGENT", RERANKER: "RERANKER", UNKNOWN: "UNKNOWN", GUARDRAIL: "GUARDRAIL", EVALUATOR: "EVALUATOR",
    }],
    ["gen_ai.operation.name", { ...(telemetryString(attributes.get("gen_ai.agent.name")) === "gemini-cli"
      ? { llm_call: "LLM", tool_call: "TOOL", agent_call: "AGENT" } : {}) }],
    ["span.type", { "claude_code.interaction": "AGENT", "claude_code.llm_request": "LLM", "claude_code.tool": "TOOL" }],
    ["gen_ai.operation.name", {
      chat: "CHAT_MODEL", create_agent: "AGENT", embeddings: "EMBEDDING", execute_tool: "TOOL",
      generate_content: "LLM", invoke_agent: "AGENT", text_completion: "LLM", response: "LLM",
    }],
    ["traceloop.span.kind", { workflow: "WORKFLOW", task: "TASK", agent: "AGENT", tool: "TOOL", unknown: "UNKNOWN" }],
    ["ai.operationId", {
      "ai.generateText": "LLM", "ai.generateText.doGenerate": "LLM", "ai.toolCall": "TOOL", "ai.streamText": "LLM",
      "ai.streamText.doStream": "LLM", "ai.generateObject": "LLM", "ai.generateObject.doGenerate": "LLM",
      "ai.streamObject": "LLM", "ai.streamObject.doStream": "LLM", "ai.embed": "EMBEDDING",
      "ai.embed.doEmbed": "EMBEDDING", "ai.embedMany": "EMBEDDING",
    }],
    ["lmnr.span.type", { LLM: "LLM", TOOL: "TOOL", DEFAULT: "CHAIN", PIPELINE: "CHAIN", EXECUTOR: "AGENT", EVALUATOR: "EVALUATOR", HUMAN_EVALUATOR: "EVALUATOR", EVALUATION: "EVALUATOR", CACHED: "LLM" }],
    ["langfuse.observation.type", { generation: "LLM", embedding: "EMBEDDING", tool: "TOOL", retriever: "RETRIEVER", agent: "AGENT", chain: "CHAIN", evaluator: "EVALUATOR", guardrail: "GUARDRAIL", span: "UNKNOWN" }],
  ];
  for (const [key, mapping] of mappings) {
    let value = telemetryString(attributes.get(key));
    if (key === "span.type" && value !== undefined && !value.startsWith("claude_code.")) value = `claude_code.${value}`;
    if (value !== undefined && Object.hasOwn(mapping, value)) return mapping[value]!;
  }
  if (attributes.has("voltagent.operation_id") || attributes.has("voltagent.conversation_id")) {
    const mapping: Record<string, string> = { agent: "AGENT", llm: "LLM", tool: "TOOL", memory: "MEMORY" };
    for (const key of ["span.type", "entity.type"]) {
      const value = telemetryString(attributes.get(key));
      if (value !== undefined && Object.hasOwn(mapping, value)) return mapping[value]!;
    }
  }
  return explicit ?? null;
}
