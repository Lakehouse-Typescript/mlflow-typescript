import { telemetryString } from "./trace-telemetry.js";

export interface TraceUsageSpan {
  id: string;
  parentId?: string;
  attributes: ReadonlyMap<string, string>;
}

const usageKeys = ["input_tokens", "output_tokens", "total_tokens"] as const;
const cacheKeys = ["cache_read_input_tokens", "cache_creation_input_tokens", "cache_creation_input_tokens_above_1hr"] as const;
type UsageKey = typeof usageKeys[number] | typeof cacheKeys[number];
type Usage = Partial<Record<UsageKey, number>>;

const schemas: ReadonlyArray<Record<UsageKey, readonly string[]>> = [
  {
    input_tokens: ["llm.token_count.prompt"], output_tokens: ["llm.token_count.completion"],
    total_tokens: ["llm.token_count.total"], cache_read_input_tokens: ["llm.token_count.prompt_details.cache_read"],
    cache_creation_input_tokens: ["llm.token_count.prompt_details.cache_write"], cache_creation_input_tokens_above_1hr: [],
  },
  {
    input_tokens: ["gen_ai.usage.input_tokens"], output_tokens: ["gen_ai.usage.output_tokens"], total_tokens: [],
    cache_read_input_tokens: ["gen_ai.usage.cache_read.input_tokens"],
    cache_creation_input_tokens: ["gen_ai.usage.cache_write.input_tokens", "gen_ai.usage.cache_creation.input_tokens"], cache_creation_input_tokens_above_1hr: [],
  },
  {
    input_tokens: ["gen_ai.usage.prompt_tokens"], output_tokens: ["gen_ai.usage.completion_tokens"],
    total_tokens: ["llm.usage.total_tokens"], cache_read_input_tokens: [], cache_creation_input_tokens: [], cache_creation_input_tokens_above_1hr: [],
  },
];

export const traceUsageAttributeKeys = [...new Set([
  "mlflow.chat.tokenUsage", "mlflow.llm.cost", "span.type", "input_tokens", "output_tokens", "cache_read_tokens", "cache_creation_tokens",
  ...schemas.flatMap((schema) => Object.values(schema).flat()),
])];

export function aggregateTraceUsage(spans: TraceUsageSpan[]): Usage | undefined {
  return aggregateSpanData(spans, extractSpanUsage, (): Usage => ({ input_tokens: 0, output_tokens: 0, total_tokens: 0 }), (totals, usage) => {
    for (const key of usageKeys) totals[key] = (totals[key] ?? 0) + (usage[key] ?? 0);
    for (const key of cacheKeys) {
      if (usage[key] !== undefined) totals[key] = (totals[key] ?? 0) + usage[key]!;
    }
  });
}

export function aggregateTraceCost(spans: TraceUsageSpan[]): Record<string, number> | undefined {
  const keys = ["input_cost", "output_cost", "total_cost"];
  return aggregateSpanData(spans, (attributes) => {
    const raw = attributes.get("mlflow.llm.cost");
    if (raw === undefined) return undefined;
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
    } catch { return undefined; }
  }, () => ({ input_cost: 0, output_cost: 0, total_cost: 0 } as Record<string, number>), (totals, cost) => {
    for (const key of keys) {
      const value = cost[key];
      if (typeof value === "number" && Number.isFinite(value)) totals[key] = (totals[key] ?? 0) + value;
    }
  });
}

function aggregateSpanData<Data, Totals>(
  spans: TraceUsageSpan[],
  read: (attributes: ReadonlyMap<string, string>) => Data | undefined,
  initial: () => Totals,
  merge: (totals: Totals, data: Data) => void,
): Totals | undefined {
  const ids = new Set(spans.map((span) => span.id));
  const children = new Map<string, TraceUsageSpan[]>();
  const roots: TraceUsageSpan[] = [];
  for (const span of spans) {
    if (span.parentId === undefined || !ids.has(span.parentId)) roots.push(span);
    else {
      const siblings = children.get(span.parentId) ?? [];
      siblings.push(span);
      children.set(span.parentId, siblings);
    }
  }
  const totals = initial();
  let found = false;
  const stack = roots.map((span) => ({ span, ancestorHasUsage: false }));
  while (stack.length > 0) {
    const { span, ancestorHasUsage } = stack.pop()!;
    const usage = read(span.attributes);
    if (usage !== undefined && !ancestorHasUsage) {
      found = true;
      merge(totals, usage);
    }
    for (const child of children.get(span.id) ?? []) {
      stack.push({ span: child, ancestorHasUsage: ancestorHasUsage || usage !== undefined });
    }
  }
  return found ? totals : undefined;
}

export function extractSpanUsage(attributes: ReadonlyMap<string, string>): Usage | undefined {
  if (attributes.has("mlflow.chat.tokenUsage")) return parseUsage(attributes.get("mlflow.chat.tokenUsage"));
  for (const [index, schema] of schemas.entries()) {
    if (index === 1) {
      const type = telemetryString(attributes.get("span.type"));
      if (type === "claude_code.llm_request" || type === "llm_request") {
        const number = (key: string): number | undefined => {
          const value = attributes.get(key);
          if (value === undefined || value.trim() === "") return undefined;
          const parsed = Number(value);
          return Number.isFinite(parsed) ? Math.trunc(parsed) : undefined;
        };
        const input = number("input_tokens");
        const output = number("output_tokens");
        const read = number("cache_read_tokens");
        const creation = number("cache_creation_tokens");
        if (input !== undefined || output !== undefined) {
          const usage: Usage = {};
          if (input !== undefined) usage.input_tokens = input + (read ?? 0) + (creation ?? 0);
          if (output !== undefined) usage.output_tokens = output;
          if (read !== undefined) usage.cache_read_input_tokens = read;
          if (creation !== undefined) usage.cache_creation_input_tokens = creation;
          if (usage.input_tokens !== undefined && output !== undefined) usage.total_tokens = usage.input_tokens + output;
          return usage;
        }
      }
    }
    const usage: Usage = {};
    for (const key of [...usageKeys, ...cacheKeys]) {
      for (const attribute of schema[key]) {
        const value = attributes.get(attribute);
        if (value === undefined || value.trim() === "") continue;
        const number = Number(value);
        if (Number.isFinite(number)) {
          usage[key] = Math.trunc(number);
          break;
        }
      }
    }
    if (usage.total_tokens === undefined && usage.input_tokens !== undefined && usage.output_tokens !== undefined) {
      usage.total_tokens = usage.input_tokens + usage.output_tokens;
    }
    if (usageKeys.some((key) => usage[key] !== undefined)) return usage;
  }
  return undefined;
}

export function parseUsage(value: string | undefined): Usage | undefined {
  if (value === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const record = parsed as Record<string, unknown>;
    const usage: Usage = {};
    const aliases: Record<UsageKey, readonly string[]> = {
      input_tokens: ["input_tokens", "inputTokens", "prompt_tokens", "promptTokens"],
      output_tokens: ["output_tokens", "outputTokens", "completion_tokens", "completionTokens"],
      total_tokens: ["total_tokens", "totalTokens"],
      cache_read_input_tokens: ["cache_read_input_tokens", "cacheReadInputTokens", "cached_input_tokens"],
      cache_creation_input_tokens: ["cache_creation_input_tokens", "cacheCreationInputTokens"],
      cache_creation_input_tokens_above_1hr: ["cache_creation_input_tokens_above_1hr"],
    };
    for (const key of [...usageKeys, ...cacheKeys]) {
      for (const alias of aliases[key]) {
        const value = record[alias];
        if (typeof value === "number" && Number.isFinite(value)) {
          usage[key] = value;
          break;
        }
      }
    }
    return usage;
  } catch {
    return undefined;
  }
}
