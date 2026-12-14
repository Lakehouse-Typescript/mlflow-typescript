import { MlflowError } from "./errors.js";
import { parseMlflowJson, serializeMlflowJson } from "./mlflow-json.js";
import type { MlflowClientOptions } from "./types.js";

export interface JsonRequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  query?: Record<string, string | number | boolean | readonly (string | number | boolean)[] | undefined>;
  body?: unknown;
  headers?: HeadersInit;
  signal?: AbortSignal;
}

export interface RawRequestOptions {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  query?: Record<string, string | number | boolean | readonly (string | number | boolean)[] | undefined>;
  body?: BodyInit;
  headers?: HeadersInit;
  signal?: AbortSignal;
}

export type ExternalRequestOptions = Omit<RawRequestOptions, "query"> & {
  redirect?: RequestInit["redirect"];
  timeoutMs?: number;
};

export class MlflowTransport {
  private readonly baseUrl: URL;
  private readonly defaultHeaders: Headers;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number | undefined;

  constructor(options: MlflowClientOptions) {
    let trackingUrl: URL;
    try {
      trackingUrl = new URL(options.trackingUri);
    } catch {
      throw new TypeError(`Invalid MLflow tracking URI: ${options.trackingUri}`);
    }

    if (trackingUrl.protocol !== "http:" && trackingUrl.protocol !== "https:") {
      throw new TypeError("trackingUri must use HTTP or HTTPS.");
    }

    trackingUrl.search = "";
    trackingUrl.hash = "";
    trackingUrl.pathname = `${trackingUrl.pathname.replace(/\/+$/, "")}/`;
    this.baseUrl = trackingUrl;
    this.defaultHeaders = new Headers(options.headers);
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs;
    const workspace = options.workspace ?? process.env.MLFLOW_WORKSPACE;
    if (workspace !== undefined) {
      if (workspace.trim().length === 0 || workspace !== workspace.trim()) {
        throw new TypeError("workspace must be a non-empty name without surrounding whitespace.");
      }
      this.defaultHeaders.set("x-mlflow-workspace", workspace);
    }

    if (this.timeoutMs !== undefined && (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0)) {
      throw new RangeError("timeoutMs must be a positive finite number.");
    }

    if (options.token !== undefined && (options.username !== undefined || options.password !== undefined)) {
      throw new TypeError("Provide either token authentication or username/password authentication.");
    }

    if ((options.username === undefined) !== (options.password === undefined)) {
      throw new TypeError("Both username and password are required for basic authentication.");
    }

    if (options.token !== undefined) {
      this.defaultHeaders.set("authorization", `Bearer ${options.token}`);
    } else if (options.username !== undefined && options.password !== undefined) {
      this.defaultHeaders.set("authorization", `Basic ${encodeBase64(`${options.username}:${options.password}`)}`);
    }
  }

  async requestJson<T>(path: string, options: JsonRequestOptions = {}): Promise<T> {
    const headers = mergeHeaders(this.defaultHeaders, options.headers);
    if (options.body !== undefined || options.method === "POST") {
      headers.set("content-type", "application/json");
    }

    const rawOptions: RawRequestOptions = { method: options.method ?? "GET", headers };
    if (options.query !== undefined) rawOptions.query = options.query;
    if (options.body !== undefined) rawOptions.body = serializeMlflowJson(options.body);
    if (options.signal !== undefined) rawOptions.signal = options.signal;
    const response = await this.requestRaw(path, rawOptions);

    if (response.status === 204) return undefined as T;
    const text = await response.text();
    if (text.length === 0) return undefined as T;

    try {
      return parseMlflowJson(text) as T;
    } catch {
      throw new MlflowError("MLflow returned a successful response that was not valid JSON.", {
        status: response.status,
        endpoint: response.url,
        responseBody: text,
      });
    }
  }

  async requestFormData<T>(path: string, body: FormData, options: Omit<JsonRequestOptions, "body"> = {}): Promise<T> {
    const headers = mergeHeaders(this.defaultHeaders, options.headers);
    headers.delete("content-type");
    const rawOptions: RawRequestOptions = { method: options.method ?? "POST", headers, body };
    if (options.query !== undefined) rawOptions.query = options.query;
    if (options.signal !== undefined) rawOptions.signal = options.signal;
    const response = await this.requestRaw(path, rawOptions);

    if (response.status === 204) return undefined as T;
    const text = await response.text();
    if (text.length === 0) return undefined as T;
    try {
      return parseMlflowJson(text) as T;
    } catch {
      throw new MlflowError("MLflow returned a successful response that was not valid JSON.", {
        status: response.status,
        endpoint: response.url,
        responseBody: text,
      });
    }
  }

  async requestRaw(path: string, options: RawRequestOptions): Promise<Response> {
    const url = this.buildUrl(path, options.query);
    const headers = mergeHeaders(this.defaultHeaders, options.headers);
    const signals = [options.signal, this.timeoutMs === undefined ? undefined : AbortSignal.timeout(this.timeoutMs)]
      .filter((signal): signal is AbortSignal => signal !== undefined);
    const signal = signals.length === 0 ? undefined : signals.length === 1 ? signals[0] : AbortSignal.any(signals);

    const init: RequestInit = { method: options.method, headers };
    if (options.body !== undefined) setRequestBody(init, options.body);
    if (signal !== undefined) init.signal = signal;
    const response = await this.fetchImpl(url, init);

    if (!response.ok) throw await makeHttpError(response, url.toString());
    return response;
  }

  async requestCredentialRaw(url: string, options: RawRequestOptions): Promise<Response> {
    const target = new URL(url, this.baseUrl);
    const headers = new Headers(options.headers);
    const signals = [options.signal, this.timeoutMs === undefined ? undefined : AbortSignal.timeout(this.timeoutMs)]
      .filter((signal): signal is AbortSignal => signal !== undefined);
    const signal = signals.length === 0 ? undefined : signals.length === 1 ? signals[0] : AbortSignal.any(signals);

    const init: RequestInit = { method: options.method, headers };
    if (options.body !== undefined) setRequestBody(init, options.body);
    if (signal !== undefined) init.signal = signal;
    const response = await this.fetchImpl(target, init);
    if (!response.ok) throw await makeHttpError(response, target.toString());
    return response;
  }

  async requestExternalRaw(url: string, options: ExternalRequestOptions): Promise<Response> {
    const target = new URL(url);
    const timeoutValues = [this.timeoutMs, options.timeoutMs].filter((value): value is number => value !== undefined);
    const timeoutMs = timeoutValues.length === 0 ? undefined : Math.min(...timeoutValues);
    const signals = [options.signal, timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs)]
      .filter((signal): signal is AbortSignal => signal !== undefined);
    const signal = signals.length === 0 ? undefined : signals.length === 1 ? signals[0] : AbortSignal.any(signals);

    const init: RequestInit = { method: options.method, headers: new Headers(options.headers) };
    if (options.body !== undefined) setRequestBody(init, options.body);
    if (options.redirect !== undefined) init.redirect = options.redirect;
    if (signal !== undefined) init.signal = signal;
    return await this.fetchImpl(target, init);
  }

  buildUrl(
    path: string,
    query?: Record<string, string | number | boolean | readonly (string | number | boolean)[] | undefined>,
  ): URL {
    const url = new URL(path.replace(/^\/+/, ""), this.baseUrl);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (Array.isArray(value)) {
        for (const item of value) url.searchParams.append(key, String(item));
      } else if (value !== undefined) {
        url.searchParams.set(key, String(value));
      }
    }
    return url;
  }
}

function setRequestBody(init: RequestInit, body: BodyInit): void {
  init.body = body;
  if (isReadableStreamBody(body)) {
    (init as RequestInit & { duplex?: "half" }).duplex = "half";
  }
}

function isReadableStreamBody(body: BodyInit): boolean {
  return typeof body === "object" && body !== null &&
    typeof (body as ReadableStream<Uint8Array>).getReader === "function";
}

function mergeHeaders(base: HeadersInit, override?: HeadersInit): Headers {
  const headers = new Headers(base);
  if (override !== undefined) {
    new Headers(override).forEach((value, key) => headers.set(key, value));
  }
  return headers;
}

function encodeBase64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function makeHttpError(response: Response, endpoint: string): Promise<MlflowError> {
  const text = await response.text().catch(() => "");
  let responseBody: unknown = text;
  if (text.length > 0) {
    try {
      responseBody = JSON.parse(text) as unknown;
    } catch {
      responseBody = text;
    }
  }

  const body = asRecord(responseBody);
  const errorCode = stringField(body, "error_code");
  const message = stringField(body, "message") ?? `${response.status} ${response.statusText}`.trim();
  const errorOptions = {
    status: response.status,
    endpoint,
    responseBody,
    ...(errorCode === undefined ? {} : { errorCode }),
  };
  return new MlflowError(errorCode === undefined ? message : `${errorCode}: ${message}`, errorOptions);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function stringField(record: Record<string, unknown> | undefined, field: string): string | undefined {
  const value = record?.[field];
  return typeof value === "string" ? value : undefined;
}
