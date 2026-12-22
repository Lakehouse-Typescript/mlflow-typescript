import type { MlflowClient } from "./client.js";
import { recordLlmTokenUsage } from "./llm-usage.js";
import { mapSdkPromise } from "./sdk-promise.js";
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
  "chat.completions.parse": "chat.completions",
  "chat.completions.stream": "chat.completions",
  "completions.create": "completions",
  "responses.create": "responses",
  "responses.parse": "responses",
  "responses.stream": "responses",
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

function invokeOpenAI(
  mlflowClient: MlflowClient,
  receiver: object,
  method: (...args: unknown[]) => unknown,
  operation: string,
  args: unknown[],
  options: OpenAITracingOptions,
): unknown {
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
    if (options.failOnExportError === true) return Promise.reject(error);
    return Reflect.apply(method, receiver, args);
  }
  setStringAttribute(trace, "gen_ai.request.model", getProperty(request, "model"));

  let response: unknown;
  try {
    response = Reflect.apply(method, receiver, args);
  } catch (error) {
    return failOpenAI(trace, error);
  }
  const onValue = async (value: unknown): Promise<unknown> => {
    recordResponseAttributes(trace, value);
    if (isAsyncIterable(value)) return wrapStream(value, trace, options);
    await trace.finish(options.captureOutputs === false ? undefined : value);
    return value;
  };
  return isPromiseLike(response)
    ? mapSdkPromise(response, onValue, (error) => failOpenAI(trace, error), trace)
    : isAsyncIterable(response) ? wrapStream(response, trace, options) : onValue(response);
}

async function failOpenAI(trace: ReturnType<typeof beginMlflowTrace>, error: unknown): Promise<never> {
  try { await trace.fail(error); }
  catch (exportError) { throw new AggregateError([error, exportError], "The OpenAI request failed and its trace could not be exported."); }
  throw error;
}

function wrapStream(
  source: AsyncIterable<unknown>,
  trace: ReturnType<typeof beginMlflowTrace>,
  options: OpenAITracingOptions,
): AsyncIterable<unknown> {
  const capture = createStreamCapture(options.maxStreamEvents ?? 10_000, options.captureOutputs !== false);
  let iterator: AsyncIterator<unknown> | undefined;
  const getIterator = (): AsyncIterator<unknown> => iterator ??= source[Symbol.asyncIterator]();
  let settled = false;
  let finishPromise: Promise<void> | undefined;
  let failPromise: Promise<void> | undefined;

  const finish = (cancelled = false): Promise<void> => {
    if (finishPromise !== undefined) return finishPromise;
    if (settled) return Promise.resolve();
    settled = true;
    if (capture.truncated) trace.context.setAttribute("mlflow.openai.streamTruncated", true);
    if (cancelled) trace.context.setAttribute("mlflow.openai.streamCancelled", true);
    finishPromise = trace.finish(options.captureOutputs === false ? undefined : capture.result());
    return finishPromise;
  };

  const fail = (error: unknown): Promise<void> => {
    if (failPromise !== undefined) return failPromise;
    if (settled) return Promise.resolve();
    settled = true;
    failPromise = trace.fail(error).catch((exportError: unknown) => {
      throw new AggregateError([error, exportError], "The OpenAI stream failed and its trace could not be exported.");
    });
    return failPromise;
  };

  const recordEvent = (value: unknown): void => {
    if (settled) return;
    capture.add(value);
    recordResponseAttributes(trace, value);
  };

  const wrappedIterator: AsyncIterableIterator<unknown> = {
    [Symbol.asyncIterator]() {
      return this;
    },
    async next() {
      let result: IteratorResult<unknown>;
      try {
        result = await getIterator().next();
      } catch (error) {
        await fail(error);
        throw error;
      }
      if (result.done) {
        await finish();
      } else {
        recordEvent(result.value);
      }
      return result;
    },
    async return(value?: unknown) {
      let result: IteratorResult<unknown>;
      try {
        const current = getIterator();
        result = current.return === undefined
          ? { done: true, value }
          : await current.return(value);
      } catch (error) {
        await fail(error);
        throw error;
      }
      await finish(true);
      return result;
    },
    async throw(error?: unknown) {
      const current = getIterator();
      if (current.throw === undefined) {
        await fail(error);
        throw error;
      }
      let result: IteratorResult<unknown>;
      try {
        result = await current.throw(error);
      } catch (streamError) {
        await fail(streamError);
        throw streamError;
      }
      if (result.done) await finish();
      else {
        recordEvent(result.value);
      }
      return result;
    },
  };

  const on = getProperty(source, "on");
  if (typeof on === "function") {
    for (const event of ["chunk", "event"]) Reflect.apply(on, source, [event, recordEvent]);
    Reflect.apply(on, source, ["error", (error: unknown) => { void fail(error).catch(() => undefined); }]);
    Reflect.apply(on, source, ["abort", () => { void finish(true).catch(() => undefined); }]);
    Reflect.apply(on, source, ["end", () => { void finish().catch(() => undefined); }]);
  }

  const streamProxy = new Proxy(source as object, {
    get(target, property) {
      if (property === Symbol.asyncIterator) return () => wrappedIterator;
      if (property === "toReadableStream") {
        return () => readableStreamFrom(wrappedIterator);
      }
      const value = Reflect.get(target, property, target) as unknown;
      if (["finalChatCompletion", "finalResponse", "finalContent", "done"].includes(String(property)) && typeof value === "function") {
        return (...args: unknown[]) => Promise.resolve(Reflect.apply(value, target, args)).then(
          async (result: unknown) => { await finish(); return result; },
          async (error: unknown) => { await fail(error); throw error; },
        );
      }
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        const result: unknown = Reflect.apply(value, target, args);
        return result === target ? streamProxy : result;
      };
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

function createStreamCapture(maxEvents: number, captureOutputs: boolean): OpenAIStreamCapture {
  const events: unknown[] = [];
  const outputText: string[] = [];
  const seen = new WeakSet<object>();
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
      if (value !== null && typeof value === "object") {
        if (seen.has(value)) return;
        seen.add(value);
      }
      if (!captureOutputs) return;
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
  const nested = getProperty(response, "response");
  setStringAttribute(trace, "gen_ai.response.model", getProperty(nested, "model") ?? getProperty(response, "model"));
  recordLlmTokenUsage(trace, getProperty(nested, "usage") ?? getProperty(response, "usage"), "openai");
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

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return value !== null && (typeof value === "object" || typeof value === "function")
    && typeof getProperty(value, "then") === "function";
}
