import type { MlflowClient } from "./client.js";
import { recordLlmTokenUsage } from "./llm-usage.js";
import { mapSdkPromise } from "./sdk-promise.js";
import { beginMlflowTrace } from "./tracing.js";
import type { MlflowTraceSession } from "./tracing.js";
import type { MlflowTraceOptions } from "./types.js";

export interface AnthropicTracingOptions {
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

export function tracedAnthropic<T extends object>(
  anthropicClient: T,
  mlflowClient: MlflowClient,
  options: AnthropicTracingOptions,
): T {
  if (anthropicClient === null || typeof anthropicClient !== "object") {
    throw new TypeError("anthropicClient must be an object.");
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
        if ((nextPath === "messages.create" || nextPath === "messages.stream") && typeof value === "function") {
          return (...args: unknown[]) => invokeAnthropic(
            mlflowClient,
            current,
            value as (...args: unknown[]) => unknown,
            nextPath,
            args,
            options,
          );
        }
        if (value !== null && typeof value === "object" && nextPath === "messages") return proxyAt(value, nextPath);
        return typeof value === "function" ? value.bind(current) : value;
      },
      set(current, property, value) {
        return Reflect.set(current, property, value, current);
      },
    });
    paths.set(path, proxy);
    return proxy;
  };

  return proxyAt(anthropicClient, "") as T;
}

function invokeAnthropic(
  mlflowClient: MlflowClient,
  receiver: object,
  method: (...args: unknown[]) => unknown,
  operation: string,
  args: unknown[],
  options: AnthropicTracingOptions,
): unknown {
  const request = args[0];
  const traceOptions: MlflowTraceOptions = {
    name: `${options.namePrefix ?? "anthropic"}.${operation}`,
    spanType: "LLM",
    ...(options.captureInputs === false || request === undefined ? {} : { inputs: request }),
    ...(options.runId === undefined ? {} : { runId: options.runId }),
    ...(options.modelId === undefined ? {} : { modelId: options.modelId }),
    ...(options.tags === undefined ? {} : { tags: options.tags }),
    attributes: {
      "gen_ai.system": "anthropic",
      "gen_ai.operation.name": "chat",
      ...(options.attributes ?? {}),
    },
    ...(options.failOnExportError === undefined ? {} : { failOnExportError: options.failOnExportError }),
  };

  let trace: MlflowTraceSession;
  try {
    trace = beginMlflowTrace(mlflowClient, options.experimentId, traceOptions);
  } catch (error) {
    if (options.failOnExportError === true) throw error;
    return Reflect.apply(method, receiver, args);
  }
  setStringAttribute(trace, "gen_ai.request.model", getProperty(request, "model"));

  let response: unknown;
  try {
    response = Reflect.apply(method, receiver, args);
  } catch (error) {
    void trace.fail(error).catch(() => undefined);
    throw error;
  }

  if (isPromiseLike(response)) {
    return mapSdkPromise(response,
      (value) => captureResponse(value, trace, options),
      (error: unknown) => failTrace(trace, error, "The Anthropic request failed and its trace could not be exported."),
      trace,
    );
  }
  return captureResponse(response, trace, options);
}

function captureResponse(response: unknown, trace: MlflowTraceSession, options: AnthropicTracingOptions): unknown {
  if (isAsyncIterable(response)) return wrapMessageStream(response, trace, options);
  recordResponseAttributes(trace, response);
  return trace.finish(options.captureOutputs === false ? undefined : response).then(() => response);
}

function wrapMessageStream(
  source: AsyncIterable<unknown>,
  trace: MlflowTraceSession,
  options: AnthropicTracingOptions,
): AsyncIterable<unknown> {
  const capture = createStreamCapture(options.maxStreamEvents ?? 10_000, options.captureOutputs !== false);
  let iterator: AsyncIterator<unknown> | undefined;
  const getIterator = (): AsyncIterator<unknown> => iterator ??= source[Symbol.asyncIterator]();
  let settled = false;
  let finishPromise: Promise<void> | undefined;
  let failPromise: Promise<void> | undefined;

  const finish = (output: unknown, cancelled = false): Promise<void> => {
    if (finishPromise !== undefined) return finishPromise;
    if (settled) return Promise.resolve();
    settled = true;
    if (capture.truncated) trace.context.setAttribute("mlflow.anthropic.streamTruncated", true);
    if (cancelled) trace.context.setAttribute("mlflow.anthropic.streamCancelled", true);
    recordResponseAttributes(trace, output);
    finishPromise = trace.finish(options.captureOutputs === false ? undefined : output);
    return finishPromise;
  };

  const fail = (error: unknown): Promise<void> => {
    if (failPromise !== undefined) return failPromise;
    if (settled) return Promise.resolve();
    settled = true;
    failPromise = trace.fail(error).catch((exportError: unknown) => {
      throw new AggregateError([error, exportError], "The Anthropic stream failed and its trace could not be exported.");
    });
    return failPromise;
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
        await finish(capture.result());
      } else {
        if (capture.add(result.value) && !settled) recordStreamAttributes(trace, result.value);
      }
      return result;
    },
    async return(value?: unknown) {
      let result: IteratorResult<unknown>;
      try {
        const current = getIterator();
        result = current.return === undefined ? { done: true, value } : await current.return(value);
      } catch (error) {
        await fail(error);
        throw error;
      }
      await finish(capture.result(), true);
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
      if (result.done) await finish(capture.result());
      else {
        if (capture.add(result.value) && !settled) recordStreamAttributes(trace, result.value);
      }
      return result;
    },
  };

  const eventHandler = (event: unknown): void => {
    if (settled) return;
    if (capture.add(event)) recordStreamAttributes(trace, event);
  };
  const on = getProperty(source, "on");
  if (typeof on === "function") {
    Reflect.apply(on, source, ["streamEvent", eventHandler]);
    Reflect.apply(on, source, ["error", (error: unknown) => { void fail(error).catch(() => undefined); }]);
    Reflect.apply(on, source, ["end", () => { void finish(capture.result()).catch(() => undefined); }]);
  }

  const streamProxy = new Proxy(source as object, {
    get(target, property) {
      if (property === Symbol.asyncIterator) return () => wrappedIterator;
      if (property === "toReadableStream") return () => readableStreamFrom(wrappedIterator);
      const value = Reflect.get(target, property, target) as unknown;
      if (property === "finalMessage" && typeof value === "function") {
        return (...args: unknown[]) => Promise.resolve(Reflect.apply(value, target, args)).then(
          async (message: unknown) => {
            if (!settled) recordResponseAttributes(trace, message);
            await finish(message);
            return message;
          },
          (error: unknown) => failTrace(trace, error, "The Anthropic stream failed and its trace could not be exported."),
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

interface AnthropicStreamCapture {
  events: unknown[];
  outputText: string[];
  truncated: boolean;
  add(value: unknown): boolean;
  result(): unknown;
}

function createStreamCapture(maxEvents: number, captureOutputs: boolean): AnthropicStreamCapture {
  const events: unknown[] = [];
  const outputText: string[] = [];
  const seen = new WeakSet<object>();
  let truncated = false;
  return {
    events,
    outputText,
    get truncated() { return truncated; },
    set truncated(value: boolean) { truncated = value; },
    add(value) {
      if (value !== null && (typeof value === "object" || typeof value === "function")) {
        if (seen.has(value)) return false;
        seen.add(value);
      }
      if (!captureOutputs) return true;
      if (events.length < maxEvents) events.push(value);
      else truncated = true;
      if (getProperty(value, "type") !== "content_block_delta") return true;
      const delta = getProperty(value, "delta");
      if (getProperty(delta, "type") !== "text_delta") return true;
      const text = getProperty(delta, "text");
      if (typeof text === "string") outputText.push(text);
      return true;
    },
    result() {
      return { output_text: outputText.join(""), events, truncated };
    },
  };
}

function recordStreamAttributes(trace: MlflowTraceSession, event: unknown): void {
  const type = getProperty(event, "type");
  if (type === "message_start") {
    const message = getProperty(event, "message");
    setStringAttribute(trace, "gen_ai.response.model", getProperty(message, "model"));
    recordLlmTokenUsage(trace, getProperty(message, "usage"), "anthropic");
  } else if (type === "message_delta") {
    const delta = getProperty(event, "delta");
    setStringAttribute(trace, "gen_ai.response.finish_reasons", getProperty(delta, "stop_reason"));
    recordLlmTokenUsage(trace, getProperty(event, "usage"), "anthropic");
  }
}

function recordResponseAttributes(trace: MlflowTraceSession, response: unknown): void {
  setStringAttribute(trace, "gen_ai.response.model", getProperty(response, "model"));
  setStringAttribute(trace, "gen_ai.response.finish_reasons", getProperty(response, "stop_reason"));
  recordLlmTokenUsage(trace, getProperty(response, "usage"), "anthropic");
}

function setStringAttribute(trace: MlflowTraceSession, name: string, value: unknown): void {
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
  return value !== null
    && (typeof value === "object" || typeof value === "function")
    && typeof Reflect.get(value, "then") === "function";
}

async function failTrace(trace: MlflowTraceSession, error: unknown, message: string): Promise<never> {
  try {
    await trace.fail(error);
  } catch (exportError) {
    throw new AggregateError([error, exportError], message);
  }
  throw error;
}
