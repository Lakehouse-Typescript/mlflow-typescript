import type { MlflowTraceSession } from "./tracing.js";

interface UsageCounts {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_creation_input_tokens_above_1hr?: number;
}

const countsByTrace = new WeakMap<MlflowTraceSession, UsageCounts>();

export function property(value: unknown, key: string): unknown {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return undefined;
  try { return Reflect.get(value, key); } catch { return undefined; }
}

export function recordLlmTokenUsage(trace: MlflowTraceSession, usage: unknown, provider: "openai" | "anthropic"): void {
  if (usage === null || typeof usage !== "object") return;
  const counts = countsByTrace.get(trace) ?? {};
  const read = (...values: unknown[]): number | undefined => values.find(
    (value): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0,
  );
  const input = read(property(usage, "input_tokens"), property(usage, "prompt_tokens"));
  const output = read(property(usage, "output_tokens"), property(usage, "completion_tokens"));
  const total = read(property(usage, "total_tokens"));
  const details = property(usage, "input_tokens_details") ?? property(usage, "prompt_tokens_details");
  const cached = read(property(usage, "cache_read_input_tokens"), property(details, "cached_tokens"));
  const created = read(property(usage, "cache_creation_input_tokens"), property(details, "cache_write_tokens"));
  const hour = read(property(property(usage, "cache_creation"), "ephemeral_1h_input_tokens"));
  if ([input, output, total, cached, created, hour].every((value) => value === undefined)) return;
  if (input !== undefined) counts.input_tokens = input;
  if (output !== undefined) counts.output_tokens = output;
  if (total !== undefined) counts.total_tokens = total;
  if (cached !== undefined) counts.cache_read_input_tokens = cached;
  if (created !== undefined) counts.cache_creation_input_tokens = created;
  if (hour !== undefined) counts.cache_creation_input_tokens_above_1hr = hour;
  countsByTrace.set(trace, counts);

  const cache = provider === "anthropic" ? (counts.cache_read_input_tokens ?? 0) + (counts.cache_creation_input_tokens ?? 0) : 0;
  const normalized: UsageCounts = { ...counts };
  if (counts.input_tokens !== undefined) normalized.input_tokens = counts.input_tokens + cache;
  if (normalized.input_tokens !== undefined && normalized.output_tokens !== undefined) {
    normalized.total_tokens = normalized.input_tokens + normalized.output_tokens;
  } else if (counts.total_tokens !== undefined) normalized.total_tokens = counts.total_tokens + cache;
  trace.context.setAttribute("mlflow.chat.tokenUsage", JSON.stringify(normalized));
  if (normalized.input_tokens !== undefined) trace.context.setAttribute("gen_ai.usage.input_tokens", normalized.input_tokens);
  if (normalized.output_tokens !== undefined) trace.context.setAttribute("gen_ai.usage.output_tokens", normalized.output_tokens);
}
