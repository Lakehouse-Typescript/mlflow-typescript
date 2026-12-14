import type { MlflowClient } from "./client.js";
import { beginMlflowTrace } from "./tracing.js";
import type { MlflowTraceOptions } from "./types.js";

export interface OpenAITracingOptions {
  experimentId: string;
  runId?: string;
  modelId?: string;
  namePrefix?: string;
  tags?: Record<string, string>;
  attributes?: Record<string, unknown>;
  captureInputs?: boolean;
  captureOutputs?: boolean;
  maxStreamEvents?: number;
  failOnExportError?: boolean;
}

const ENDPOINTS: Readonly<Record<string, string>> = {
  "chat.completions.create": "chat.completions",
  "completions.create": "completions",
  "responses.create": "responses",
  "embeddings.create": "embeddings",
  "decisions.create": "decisions",
};

const PROXIED_PATHS = new Set([
  "chat",
  "chat.completions",
  "completions",
  "responses",
  "embeddings",
  "decisions",
]);

export function tracedOpenAI<T extends object>(
  openAiClient: T,
  mlflowClient: MlflowClient,
  options: OpenAITracingOptions,
): T {
  if (openAiClient === null || typeof openAiClient !== "object") {
    throw new TypeError("openAiClient must be an object.");
  }
  if (options.experimentId.trim().length === 0) throw new TypeError("experimentId must not be empty.");
  if (options.namePrefix !== undefined && options.namePrefix.trim().length === 0) throw new TypeError("namePrefix must not be empty.");
  if (options.maxStreamEvents !== undefined && (!Number.isSafeInteger(options.maxStreamEvents) || options.maxStreamEvents < 0)) {
    throw new TypeError("maxStreamEvents must be a non-negative safe integer.");
  }

  const proxyCache = new WeakMap<object, Map<string, object>>();
  const proxyAt = (target: object, path: string): object => {
    let paths = proxyCache.get(target);
    if (paths === undefined) {
      paths = new Map();
      proxyCache.set(target, paths);
    }
    const cached = paths.get(path);
    if (cached !== undefined) return cached;

    const proxy = new Proxy(target, {
      get(current, property) {
        const value = Reflect.get(current, property, current) as unknown;
        const nextPath = path === "" ? String(property) : `${path}.${String(property)}`;
        const operation = ENDPOINTS[nextPath];
        if (operation !== undefined && typeof value === "function") {
          return (...args: unknown[]) => invokeOpenAI(
            mlflowClient,
            current,
            value as (...args: unknown[]) => unknown,
            operation,
            args,
            options,
          );
        }
        if (value !== null && typeof value === "object" && PROXIED_PATHS.has(nextPath)) {
          return proxyAt(value, nextPath);
        }
        return typeof value === "function" ? value.bind(current) : value;
      },
      set(current, property, value) {
        return Reflect.set(current, property, value, current);
      },
    });
    paths.set(path, proxy);
    return proxy;
  };

  return proxyAt(openAiClient, "") as T;
}

async function invokeOpenAI(
  mlflowClient: MlflowClient,
  receiver: object,
  method: (...args: unknown[]) => unknown,
  operation: string,
  args: unknown[],
  options: OpenAITracingOptions,
): Promise<unknown> {
  const request = args[0];
  const traceOptions: MlflowTraceOptions = {
    name: `${options.namePrefix ?? "openai"}.${operation}`,
    spanType: "LLM",
    startTimeMillis: Date.now(),
    ...(options.captureInputs === false || request === undefined ? {} : { inputs: request }),
    ...(options.runId === undefined ? {} : { runId: options.runId }),
    ...(options.modelId === undefined ? {} : { modelId: options.modelId }),
    ...(options.tags === undefined ? {} : { tags: options.tags }),
    attributes: {
      "gen_ai.system": "openai",
      "gen_ai.operation.name": operation,
      ...(options.attributes ?? {}),
    },
    ...(options.failOnExportError === undefined ? {} : { failOnExportError: options.failOnExportError }),
  };
  let trace: ReturnType<typeof beginMlflowTrace>;
  try {
    trace = beginMlflowTrace(mlflowClient, options.experimentId, traceOptions);
  } catch (error) {
    if (options.failOnExportError === true) throw error;
    return await Reflect.apply(method, receiver, args);
  }
  setStringAttribute(trace, "gen_ai.request.model", getProperty(request, "model"));

  let response: unknown;
  try {
    response = await Reflect.apply(method, receiver, args);
  } catch (error) {
    try {
      await trace.fail(error);
    } catch (exportError) {
      throw new AggregateError([error, exportError], "The OpenAI request failed and its trace could not be exported.");
    }
    throw error;
  }

  recordResponseAttributes(trace, response);
  if (isAsyncIterable(response)) {
    return wrapStream(response, trace, options);
  }
  await trace.finish(options.captureOutputs === false ? undefined : response);
  return response;
}

function wrapStream(
  source: AsyncIterable<unknown>,
  trace: ReturnType<typeof beginMlflowTrace>,
  options: OpenAITracingOptions,
): AsyncIterable<unknown> {
  const capture = createStreamCapture(options.maxStreamEvents ?? 10_000);
  const iterator = source[Symbol.asyncIterator]();
  let settled = false;

  const finish = async (cancelled = false): Promise<void> => {
    if (settled) return;
    settled = true;
    if (capture.truncated) trace.context.setAttribute("mlflow.openai.streamTruncated", true);
    if (cancelled) trace.context.setAttribute("mlflow.openai.streamCancelled", true);
    await trace.finish(options.captureOutputs === false ? undefined : capture.result());
  };

  const fail = async (error: unknown): Promise<void> => {
    if (settled) return;
    settled = true;
    try {
      await trace.fail(error);
    } catch (exportError) {
      throw new AggregateError([error, exportError], "The OpenAI stream failed and its trace could not be exported.");
    }
  };

  const wrappedIterator: AsyncIterableIterator<unknown> = {
    [Symbol.asyncIterator]() {
      return this;
    },
    async next() {
      let result: IteratorResult<unknown>;
      try {
        result = await iterator.next();
      } catch (error) {
        await fail(error);
        throw error;
      }
      if (result.done) {
        await finish();
      } else {
        capture.add(result.value);
        recordResponseAttributes(trace, result.value);
      }
      return result;
    },
    async return(value?: unknown) {
      let result: IteratorResult<unknown>;
      try {
        result = iterator.return === undefined
          ? { done: true, value }
          : await iterator.return(value);
      } catch (error) {
        await fail(error);
        throw error;
      }
      await finish(true);
      return result;
    },
    async throw(error?: unknown) {
      if (iterator.throw === undefined) {
        await fail(error);
        throw error;
      }
      let result: IteratorResult<unknown>;
      try {
        result = await iterator.throw(error);
      } catch (streamError) {
        await fail(streamError);
        throw streamError;
      }
      if (result.done) await finish();
      else {
        capture.add(result.value);
        recordResponseAttributes(trace, result.value);
      }
      return result;
    },
  };

  const streamProxy = new Proxy(source as object, {
    get(target, property) {
      if (property === Symbol.asyncIterator) return () => wrappedIterator;
      if (property === "toReadableStream") {
        return () => readableStreamFrom(wrappedIterator);
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return streamProxy as AsyncIterable<unknown>;
}

function readableStreamFrom(source: AsyncIterableIterator<unknown>): ReadableStream<unknown> {
  const iterator = source[Symbol.asyncIterator]();
  return new ReadableStream<unknown>({
    async pull(controller) {
      try {
        const result = await iterator.next();
        if (result.done) controller.close();
        else controller.enqueue(result.value);
      } catch (error) {
        controller.error(error);
      }
    },
    async cancel(reason) {
      await iterator.return?.(reason);
    },
  });
}

interface OpenAIStreamCapture {
  events: unknown[];
  outputText: string[];
  completedResponse?: unknown;
  truncated: boolean;
  add(value: unknown): void;
  result(): unknown;
}

function createStreamCapture(maxEvents: number): OpenAIStreamCapture {
  const events: unknown[] = [];
  const outputText: string[] = [];
  let completedResponse: unknown;
  let truncated = false;
  return {
    events,
    outputText,
    get completedResponse() { return completedResponse; },
    set completedResponse(value: unknown) { completedResponse = value; },
    get truncated() { return truncated; },
    set truncated(value: boolean) { truncated = value; },
    add(value) {
      if (events.length < maxEvents) events.push(value);
      else truncated = true;
      const type = getProperty(value, "type");
      if (type === "response.output_text.delta") {
        const delta = getProperty(value, "delta");
        if (typeof delta === "string") outputText.push(delta);
      }
      const response = getProperty(value, "response");
      if (typeof type === "string" && type.startsWith("response.") && type.endsWith(".completed") && response !== undefined) {
        completedResponse = response;
      }
      const choices = getProperty(value, "choices");
      if (Array.isArray(choices)) {
        for (const choice of choices) {
          const delta = getProperty(choice, "delta");
          const content = getProperty(delta, "content");
          if (typeof content === "string") outputText.push(content);
          else if (Array.isArray(content)) {
            for (const part of content) {
              const text = getProperty(part, "text");
              if (typeof text === "string") outputText.push(text);
            }
          }
        }
      }
    },
    result() {
      return {
        ...(completedResponse === undefined ? {} : { response: completedResponse }),
        output_text: outputText.join(""),
        events,
        truncated,
      };
    },
  };
}

function recordResponseAttributes(trace: ReturnType<typeof beginMlflowTrace>, response: unknown): void {
  setStringAttribute(trace, "gen_ai.response.model", getProperty(response, "model"));
  const usage = getProperty(response, "usage");
  for (const [sourceName, attributeName] of [
    ["prompt_tokens", "gen_ai.usage.input_tokens"],
    ["input_tokens", "gen_ai.usage.input_tokens"],
    ["completion_tokens", "gen_ai.usage.output_tokens"],
    ["output_tokens", "gen_ai.usage.output_tokens"],
  ]) {
    const value = getProperty(usage, sourceName);
    if (typeof value === "number" && Number.isFinite(value)) trace.context.setAttribute(attributeName, value);
  }
}

function setStringAttribute(trace: ReturnType<typeof beginMlflowTrace>, name: string, value: unknown): void {
  if (typeof value === "string") trace.context.setAttribute(name, value);
}

function getProperty(value: unknown, name: string): unknown {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return undefined;
  try {
    return Reflect.get(value, name);
  } catch {
    return undefined;
  }
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return value !== null
    && typeof value === "object"
    && typeof Reflect.get(value, Symbol.asyncIterator) === "function";
}
