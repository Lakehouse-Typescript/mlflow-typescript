import { tableFromIPC, tableToIPC, type IPCWriteOptions, type RecordBatch, Table } from "arrow-typescript";
import { arrowFile, arrowStream, localTable } from "./arrow-media.js";
import { MlflowError } from "./errors.js";

export interface InvokeArrowOptions {
  format?: "stream" | "file";
  ipc?: IPCWriteOptions;
  headers?: HeadersInit;
  signal?: AbortSignal;
}

export type ArrowPrediction =
  | { format: "stream" | "file"; predictions: Table }
  | { format: "json"; predictions: unknown };

/** Post a table or a single batch to a model's /invocations URL. */
export async function invokeArrow(
  endpoint: string | URL, input: Table | RecordBatch, options: InvokeArrowOptions = {},
): Promise<ArrowPrediction> {
  options.signal?.throwIfAborted();
  const format = options.format ?? "stream";
  const headers = new Headers(options.headers);
  headers.set("Content-Type", format === "file" ? arrowFile : arrowStream);
  const response = await fetch(endpoint, {
    method: "POST", headers, signal: options.signal ?? null,
    body: tableToIPC(localTable(input, Table), format, options.ipc) as Uint8Array<ArrayBuffer>,
  });
  const media = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (response.ok && (media === arrowStream || media === arrowFile)) {
    return { format: media === arrowFile ? "file" : "stream", predictions: tableFromIPC(await response.arrayBuffer()) };
  }

  const text = await response.text();
  let body: unknown = text;
  if (media === "application/json") {
    try { body = JSON.parse(text); } catch { /* Preserve the original body for diagnostics. */ }
  }
  const record = body !== null && typeof body === "object" ? body as Record<string, unknown> : undefined;
  if (response.ok && record && Object.hasOwn(record, "predictions")) {
    return { format: "json", predictions: record.predictions };
  }
  const fallback = response.ok ? "Expected an Arrow IPC response or JSON predictions." : `Model request failed with HTTP ${response.status}.`;
  throw new MlflowError(typeof record?.message === "string" ? record.message : fallback, {
    status: response.status, endpoint: String(endpoint), responseBody: body,
    ...(typeof record?.error_code === "string" ? { errorCode: record.error_code } : {}),
  });
}
