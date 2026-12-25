import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { getActiveModelId } from "./active-model.js";
import { getActiveRunId } from "./active-run.js";
import type { MlflowClient } from "./client.js";
import type {
  MlflowTraceContext,
  MlflowTraceOptions,
  MlflowTraceSpanLink,
  MlflowTraceSpanOptions,
  OtlpKeyValue,
  OtlpSpan,
  OtlpSpanLink,
} from "./types.js";

export interface MlflowTraceSession {
  context: MlflowTraceContext;
  finish(output?: unknown): Promise<void>;
  fail(error: unknown): Promise<void>;
}

interface TraceState {
  client: MlflowClient;
  experimentId: string;
  traceId: string;
  root: OtlpSpan;
  spans: OtlpSpan[];
  runId: string | undefined;
  failOnExportError: boolean;
  finished: boolean;
}

interface TraceContextState {
  trace: TraceState;
  span: OtlpSpan;
  isSpanFinished(): boolean;
}

const activeTraceContext = new AsyncLocalStorage<MlflowTraceContext>();
const traceContextStates = new WeakMap<MlflowTraceContext, TraceContextState>();

export function beginMlflowTrace(
  client: MlflowClient,
  experimentId: string,
  options: MlflowTraceOptions,
): MlflowTraceSession {
  if (experimentId.trim().length === 0) throw new TypeError("experimentId must not be empty.");
  validateSpanName(options.name);
  if (options.modelId !== undefined && options.modelId.trim().length === 0) throw new TypeError("modelId must not be empty.");
  if (options.startTimeMillis !== undefined && (!Number.isFinite(options.startTimeMillis) || options.startTimeMillis < 0 || options.startTimeMillis > Date.now())) {
    throw new TypeError("startTimeMillis must be a non-negative timestamp no later than the current time.");
  }

  const parentContext = activeTraceContext.getStore();
  const parent = parentContext === undefined ? undefined : traceContextStates.get(parentContext);
  const requestedRunId = options.runId ?? getActiveRunId() ?? parent?.trace.runId;
  if (parent !== undefined
    && parent.trace.client === client
    && parent.trace.experimentId === experimentId
    && parent.trace.runId === requestedRunId
    && !parent.trace.finished
    && !parent.isSpanFinished()) {
    const child = createSpan(
      parent.trace.traceId.slice(3),
      options.name,
      options.spanType ?? "LLM",
      options.inputs,
      parent.span.spanId,
      options.startTimeMillis,
    );
    const modelId = options.modelId ?? getActiveModelId();
    if (modelId !== undefined) {
      child.attributes.push({ key: "mlflow.modelId", value: { stringValue: modelId } });
      parent.trace.root.attributes.push({ key: "mlflow.modelId", value: { stringValue: modelId } });
    }
    for (const [key, value] of Object.entries(options.tags ?? {})) {
      if (typeof value !== "string") throw new TypeError(`Trace tag '${key}' must be a string.`);
      parent.trace.root.attributes.push({ key: `mlflow.traceTag.${key}`, value: { stringValue: value } });
    }
    appendAttributes(child, options.attributes);
    appendLinks(child, options.links);
    parent.trace.spans.push(child);
    if (options.failOnExportError === true) parent.trace.failOnExportError = true;
    return createTraceSession(parent.trace, child, false);
  }

  const rawTraceId = randomBytes(16).toString("hex");
  const runId = options.runId ?? getActiveRunId();
  const traceId = `tr-${rawTraceId}`;
  const root = createSpan(rawTraceId, options.name, options.spanType ?? "CHAIN", options.inputs, undefined, options.startTimeMillis);
  root.attributes.push({ key: "mlflow.traceName", value: { stringValue: options.name } });
  root.attributes.push({ key: "mlflow.traceTag.mlflow.traceName", value: { stringValue: options.name } });
  const modelId = options.modelId ?? getActiveModelId();
  if (modelId !== undefined) root.attributes.push({ key: "mlflow.modelId", value: { stringValue: modelId } });
  for (const [key, value] of Object.entries(options.tags ?? {})) {
    if (typeof value !== "string") throw new TypeError(`Trace tag '${key}' must be a string.`);
    root.attributes.push({ key: `mlflow.traceTag.${key}`, value: { stringValue: value } });
  }
  appendAttributes(root, options.attributes);
  appendLinks(root, options.links);
  const trace: TraceState = {
    client,
    experimentId,
    traceId,
    root,
    spans: [root],
    runId,
    failOnExportError: options.failOnExportError === true,
    finished: false,
  };
  return createTraceSession(trace, root, true);
}

function createTraceSession(trace: TraceState, span: OtlpSpan, isRoot: boolean): MlflowTraceSession {
  let spanFinished = false;
  let finishPromise: Promise<void> | undefined;
  const context = createTraceContext(trace, span, () => spanFinished);
  const finalize = (output: unknown, error?: unknown, failed = false): Promise<void> => {
    if (finishPromise !== undefined) return finishPromise;
    spanFinished = true;
    if (failed) markSpanError(span, error);
    else appendOutput(span, output);
    span.endTimeUnixNano = unixTimeNanos();
    if (!isRoot) {
      finishPromise = Promise.resolve();
      return finishPromise;
    }
    finishPromise = exportTrace(trace);
    return finishPromise;
  };
  return {
    context,
    finish: (output) => finalize(output),
    fail: (error) => finalize(undefined, error, true),
  };
}

function createTraceContext(
  trace: TraceState,
  currentSpan: OtlpSpan,
  isSpanFinished: () => boolean,
): MlflowTraceContext {
  const assertActive = (): void => {
    if (trace.finished) throw new Error("The trace has already finished.");
    if (isSpanFinished()) throw new Error("The span has already finished.");
  };
  const context: MlflowTraceContext = {
    traceId: trace.traceId,
    setAttribute: (key, value) => {
      assertActive();
      if (key.trim().length === 0) throw new TypeError("Trace attribute names must not be empty.");
      const attribute = { key, value: otlpValue(value) };
      const index = currentSpan.attributes.findIndex((entry) => entry.key === key);
      if (index === -1) currentSpan.attributes.push(attribute);
      else currentSpan.attributes[index] = attribute;
    },
    addLink: (link) => {
      assertActive();
      appendLinks(currentSpan, [link]);
    },
    span: <R>(name: string, inputs: unknown, spanWork: (context: MlflowTraceContext) => R | Promise<R>, spanOptions: MlflowTraceSpanOptions = {}) => {
      assertActive();
      return recordTraceSpan(trace, currentSpan.spanId, name, inputs, spanWork, spanOptions);
    },
  };
  traceContextStates.set(context, { trace, span: currentSpan, isSpanFinished });
  return context;
}

async function recordTraceSpan<R>(
  trace: TraceState,
  parentSpanId: string,
  name: string,
  inputs: unknown,
  spanWork: (context: MlflowTraceContext) => R | Promise<R>,
  spanOptions: MlflowTraceSpanOptions,
): Promise<R> {
  validateSpanName(name);
  const span = createSpan(trace.traceId.slice(3), name, spanOptions.type ?? "CHAIN", inputs, parentSpanId);
  appendAttributes(span, spanOptions.attributes);
  appendLinks(span, spanOptions.links);
  trace.spans.push(span);
  let spanFinished = false;
  const context = createTraceContext(trace, span, () => spanFinished);
  try {
    const result = await activeTraceContext.run(context, () => spanWork(context));
    appendOutput(span, result);
    return result;
  } catch (error) {
    markSpanError(span, error);
    throw error;
  } finally {
    spanFinished = true;
    span.endTimeUnixNano = unixTimeNanos();
  }
}

async function exportTrace(trace: TraceState): Promise<void> {
  trace.finished = true;
  const payload = JSON.stringify({
    resourceSpans: [{
      resource: {
        attributes: [{ key: "service.name", value: { stringValue: "mlflow-typescript" } }],
      },
      scopeSpans: [{
        scope: { name: "mlflow-typescript", version: "0.2.0" },
        spans: trace.spans,
      }],
    }],
  });
  try {
    await trace.client.exportTraces(trace.experimentId, payload, {
      contentType: "application/json",
      ...(trace.runId === undefined ? {} : { runId: trace.runId }),
    });
  } catch (error) {
    if (trace.failOnExportError) throw error;
  }
}

export async function traceMlflow<T>(
  client: MlflowClient,
  experimentId: string,
  options: MlflowTraceOptions,
  work: (context: MlflowTraceContext) => T | Promise<T>,
): Promise<T> {
  const trace = beginMlflowTrace(client, experimentId, options);
  let result: T;
  try {
    result = await activeTraceContext.run(trace.context, () => work(trace.context));
  } catch (error) {
    try {
      await trace.fail(error);
    } catch (exportError) {
      throw new AggregateError([error, exportError], "The traced operation failed and its trace could not be exported.");
    }
    throw error;
  }
  if (isAsyncIterable(result)) return wrapTraceResult(result, trace) as T;
  await trace.finish(result);
  return result;
}

function wrapTraceResult<T>(source: AsyncIterable<unknown>, trace: MlflowTraceSession): T {
  const iterator = source[Symbol.asyncIterator]();
  let settled = false;
  let finishPromise: Promise<void> | undefined;
  let failPromise: Promise<void> | undefined;
  const finish = (cancelled = false): Promise<void> => {
    if (finishPromise !== undefined) return finishPromise;
    if (settled) return Promise.resolve();
    settled = true;
    if (cancelled) trace.context.setAttribute("mlflow.trace.streamCancelled", true);
    finishPromise = trace.finish();
    return finishPromise;
  };
  const fail = (error: unknown): Promise<void> => {
    if (failPromise !== undefined) return failPromise;
    if (settled) return Promise.resolve();
    settled = true;
    failPromise = trace.fail(error).catch((exportError: unknown) => {
      throw new AggregateError([error, exportError], "The traced stream failed and its trace could not be exported.");
    });
    return failPromise;
  };
  const wrappedIterator: AsyncIterableIterator<unknown> = {
    [Symbol.asyncIterator]() {
      return this;
    },
    async next() {
      try {
        const result = await iterator.next();
        if (result.done) await finish();
        return result;
      } catch (error) {
        await fail(error);
        throw error;
      }
    },
    async return(value?: unknown) {
      try {
        const result = iterator.return === undefined ? { done: true, value } : await iterator.return(value);
        await finish(true);
        return result;
      } catch (error) {
        await fail(error);
        throw error;
      }
    },
    async throw(error?: unknown) {
      if (iterator.throw === undefined) {
        await fail(error);
        throw error;
      }
      try {
        const result = await iterator.throw(error);
        if (result.done) await finish();
        return result;
      } catch (streamError) {
        await fail(streamError);
        throw streamError;
      }
    },
  };
  return new Proxy(source as object, {
    get(target, property) {
      if (property === Symbol.asyncIterator) return () => wrappedIterator;
      if (property === "toReadableStream") return () => readableStreamFrom(wrappedIterator);
      const value = Reflect.get(target, property, target) as unknown;
      if (property === "getReader" && typeof value === "function") {
        return (...args: unknown[]) => {
          const toReadableStream = Reflect.get(target, "toReadableStream", target) as unknown;
          const stream = typeof toReadableStream === "function"
            ? Reflect.apply(toReadableStream, target, []) as ReadableStream<unknown>
            : undefined;
          const reader = stream === undefined
            ? Reflect.apply(value, target, args) as object
            : stream.getReader(args[0] as ReadableStreamGetReaderOptions | undefined);
          return wrapTraceReader(reader, finish, fail);
        };
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as T;
}

function wrapTraceReader(
  reader: object,
  finish: (cancelled?: boolean) => Promise<void>,
  fail: (error: unknown) => Promise<void>,
): object {
  return new Proxy(reader, {
    get(target, property) {
      const value = Reflect.get(target, property, target) as unknown;
      if (property === "read" && typeof value === "function") {
        return async (...args: unknown[]) => {
          try {
            const result = await Reflect.apply(value, target, args) as { done?: boolean };
            if (result.done === true) await finish();
            return result;
          } catch (error) {
            await fail(error);
            throw error;
          }
        };
      }
      if (property === "cancel" && typeof value === "function") {
        return async (...args: unknown[]) => {
          try {
            const result = await Reflect.apply(value, target, args);
            await finish(true);
            return result;
          } catch (error) {
            await fail(error);
            throw error;
          }
        };
      }
      if (property === "closed" && value instanceof Promise) {
        return value.then(
          async (result) => {
            await finish();
            return result;
          },
          async (error: unknown) => {
            await fail(error);
            throw error;
          },
        );
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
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

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return value !== null
    && (typeof value === "object" || typeof value === "function")
    && typeof Reflect.get(value, Symbol.asyncIterator) === "function";
}

function createSpan(
  traceId: string,
  name: string,
  type: string,
  inputs: unknown,
  parentSpanId?: string,
  startTimeMillis?: number,
): OtlpSpan {
  const attributes: OtlpKeyValue[] = [{ key: "mlflow.spanType", value: { stringValue: type } }];
  if (inputs !== undefined) attributes.push({ key: "mlflow.spanInputs", value: { stringValue: serializeTraceValue(inputs) } });
  const span: OtlpSpan = {
    traceId,
    spanId: randomBytes(8).toString("hex"),
    name,
    kind: 1,
    startTimeUnixNano: unixTimeNanos(startTimeMillis),
    endTimeUnixNano: "0",
    attributes,
    status: { code: 1 },
  };
  if (parentSpanId !== undefined) span.parentSpanId = parentSpanId;
  return span;
}

function appendAttributes(span: OtlpSpan, attributes: Record<string, unknown> | undefined): void {
  if (attributes === undefined) return;
  for (const [key, value] of Object.entries(attributes)) {
    span.attributes.push({ key, value: otlpValue(value) });
  }
}

function appendLinks(span: OtlpSpan, links: MlflowTraceSpanLink[] | undefined): void {
  if (links === undefined || links.length === 0) return;
  span.links ??= [];
  for (const link of links) span.links.push(toOtlpSpanLink(link));
}

function toOtlpSpanLink(link: MlflowTraceSpanLink): OtlpSpanLink {
  if (typeof link !== "object" || link === null) throw new TypeError("Span links must be objects.");
  if (link.attributes !== undefined
    && (typeof link.attributes !== "object" || link.attributes === null || Array.isArray(link.attributes))) {
    throw new TypeError("Span link attributes must be an object.");
  }
  return {
    traceId: normalizeLinkId(link.traceId, 32, "traceId"),
    spanId: normalizeLinkId(link.spanId, 16, "spanId"),
    attributes: Object.entries(link.attributes ?? {}).map(([key, value]) => ({ key, value: otlpValue(value) })),
  };
}

function normalizeLinkId(value: string, length: number, name: string): string {
  if (typeof value !== "string") throw new TypeError(`Span link ${name} must be a hexadecimal ID.`);
  let normalized = value.trim();
  if (name === "traceId" && normalized.toLowerCase().startsWith("tr-")) normalized = normalized.slice(3);
  if (normalized.toLowerCase().startsWith("0x")) normalized = normalized.slice(2);
  if (normalized.length !== length || !/^[a-f\d]+$/i.test(normalized) || /^0+$/.test(normalized)) {
    throw new TypeError(`Span link ${name} must be a non-zero ${length}-character hexadecimal ID.`);
  }
  return normalized.toLowerCase();
}

function appendOutput(span: OtlpSpan, output: unknown): void {
  if (output === undefined) return;
  try {
    span.attributes.push({ key: "mlflow.spanOutputs", value: { stringValue: serializeTraceValue(output) } });
  } catch (error) {
    markSpanError(span, error);
  }
}

function markSpanError(span: OtlpSpan, error: unknown): void {
  const errorType = error instanceof Error ? error.constructor.name : typeof error;
  const message = error instanceof Error ? error.message : String(error);
  span.attributes.push(
    { key: "error.type", value: { stringValue: errorType } },
    { key: "error.message", value: { stringValue: message } },
  );
  span.status = { code: 2, message };
}

function otlpValue(value: unknown): Record<string, unknown> {
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { boolValue: value };
  if (typeof value === "number" && Number.isFinite(value)) {
    return Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value };
  }
  if (value === null) return { stringValue: "null" };
  return { stringValue: serializeTraceValue(value) };
}

function serializeTraceValue(value: unknown): string {
  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) throw new TypeError("Value is not JSON serializable.");
    return serialized;
  } catch {
    throw new TypeError("Trace inputs, outputs, and attributes must be JSON serializable.");
  }
}

function validateSpanName(value: string): void {
  if (typeof value !== "string" || value.trim().length === 0) throw new TypeError("Span names must not be empty.");
}

function unixTimeNanos(timeMillis = Date.now()): string {
  return (BigInt(Math.floor(timeMillis)) * 1_000_000n).toString();
}
