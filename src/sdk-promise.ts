import type { MlflowTraceSession } from "./tracing.js";
import { property } from "./llm-usage.js";

export function mapSdkPromise(
  source: PromiseLike<unknown>,
  onValue: (value: unknown) => unknown,
  onError: (error: unknown) => unknown,
  trace: MlflowTraceSession,
): unknown {
  const withResponse = property(source, "withResponse");
  const asResponse = property(source, "asResponse");
  if (typeof withResponse !== "function" || typeof asResponse !== "function") {
    return Promise.resolve(source).then(onValue, onError);
  }

  let processed: Promise<unknown> | undefined;
  let rawFinished: Promise<void> | undefined;
  const process = (): Promise<unknown> => {
    if (processed === undefined) {
      processed = rawFinished === undefined ? Promise.resolve(source).then(onValue, onError) : Promise.resolve(source);
    }
    return processed;
  };
  const raw = async (): Promise<unknown> => {
    let response: unknown;
    try { response = await Reflect.apply(asResponse, source, []); }
    catch (error) {
      if (processed === undefined) await onError(error);
      throw error;
    }
    if (processed === undefined) {
      if (rawFinished === undefined) {
        const status = property(response, "status");
        if (typeof status === "number") trace.context.setAttribute("http.response.status_code", status);
        rawFinished = trace.finish();
      }
      await rawFinished;
    }
    return response;
  };

  return new Proxy(source as object, {
    get(target, key) {
      if (key === "then") return (...args: Parameters<Promise<unknown>["then"]>) => process().then(...args);
      if (key === "catch") return (...args: Parameters<Promise<unknown>["catch"]>) => process().catch(...args);
      if (key === "finally") return (...args: Parameters<Promise<unknown>["finally"]>) => process().finally(...args);
      if (key === "parse") return process;
      if (key === "asResponse") return raw;
      if (key === "withResponse") return async () => {
        const [data, result] = await Promise.all([process(), Reflect.apply(withResponse, source, [])]);
        return { ...result as object, data };
      };
      const value = Reflect.get(target, key, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
