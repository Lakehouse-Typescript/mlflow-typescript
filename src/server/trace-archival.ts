import { fileURLToPath } from "node:url";
import type { MlflowArtifactStore } from "./artifact-store.js";
import { FileSystemMlflowArtifactStore } from "./artifact-store.js";
import type { S3MlflowArtifactStoreOptions } from "./s3-artifact-store.js";
import { createRemoteArtifactStore } from "./remote-artifact-store.js";
import { invalidParameter } from "./service-error.js";
import type { MlflowTraceArchivalServerConfig, MlflowTraceArchivalWorkspaceConfig } from "../types.js";
import { formatMlflowAzureArtifactUri, parseMlflowAzureArtifactUri } from "../azure-artifacts.js";
import {
  MalformedTraceArchiveError,
  UnsupportedTraceArchiveError,
} from '../error-definitions.js';


export const TRACE_ARCHIVE_ROOT_KEY = "mlflow-trace-archive";
export const TRACE_SPANS_LOCATION_TAG = "mlflow.trace.spansLocation";
export const TRACE_ARCHIVE_LOCATION_TAG = "mlflow.trace.archiveLocation";
export const TRACE_ARCHIVAL_FAILURE_TAG = "mlflow.trace.archivalFailure";
export const TRACE_EXPERIMENT_RETENTION_TAG = "mlflow.trace.archivalRetention";
export const TRACE_EXPERIMENT_ARCHIVE_NOW_TAG = "mlflow.trace.archiveNow";

export { MalformedTraceArchiveError } from '../error-definitions.js';

export { UnsupportedTraceArchiveError } from '../error-definitions.js';

export function normalizeTraceArchivalWorkspaceConfig(value: unknown): MlflowTraceArchivalWorkspaceConfig {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw invalidParameter("Workspace trace archival configuration must be an object.");
  }
  const config = value as Record<string, unknown>;
  if (Object.keys(config).some((key) => key !== "location" && key !== "retention")) {
    throw invalidParameter("Workspace trace archival configuration only supports 'location' and 'retention'.");
  }
  const normalized: MlflowTraceArchivalWorkspaceConfig = {};
  if (Object.hasOwn(config, "location")) {
    if (typeof config.location !== "string") throw invalidParameter("Workspace trace archival 'location' must be a string.");
    const location = config.location.trim();
    normalized.location = location.length === 0 ? "" : normalizeTraceArchiveLocation(location);
  }
  if (Object.hasOwn(config, "retention")) {
    if (typeof config.retention !== "string") throw invalidParameter("Workspace trace archival 'retention' must be a string.");
    const retention = config.retention.trim();
    if (retention.length === 0) normalized.retention = "";
    else {
      traceRetentionMilliseconds(retention);
      normalized.retention = retention;
    }
  }
  return normalized;
}

export function mergeTraceArchivalWorkspaceConfig(
  currentJson: string | null,
  patch: MlflowTraceArchivalWorkspaceConfig | undefined,
): string | null {
  if (patch === undefined) return currentJson;
  const current = currentJson === null ? {} : normalizeTraceArchivalWorkspaceConfig(JSON.parse(currentJson));
  const normalizedPatch = normalizeTraceArchivalWorkspaceConfig(patch);
  const next: MlflowTraceArchivalWorkspaceConfig = { ...current };
  for (const key of ["location", "retention"] as const) {
    if (!Object.hasOwn(normalizedPatch, key)) continue;
    const value = normalizedPatch[key];
    if (value === "") delete next[key];
    else if (value !== undefined) next[key] = value;
  }
  return Object.keys(next).length === 0 ? null : JSON.stringify(next);
}

export function readTraceArchivalWorkspaceConfig(value: string | null): MlflowTraceArchivalWorkspaceConfig | undefined {
  if (value === null) return undefined;
  return normalizeTraceArchivalWorkspaceConfig(JSON.parse(value));
}

export function encodeTraceArchivalRetentionTag(retention: string): string {
  const normalized = retention.trim();
  traceRetentionMilliseconds(normalized);
  return JSON.stringify({ type: "duration", value: normalized });
}

export function decodeTraceArchivalRetentionTag(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      if (record.type === "duration" && typeof record.value === "string") {
        const normalized = record.value.trim();
        traceRetentionMilliseconds(normalized);
        return normalized;
      }
    }
  } catch {
    // Accept plain duration strings for the TypeScript client convenience API.
  }
  const normalized = value.trim();
  traceRetentionMilliseconds(normalized);
  return normalized;
}

export function encodeTraceArchiveNowTag(olderThan?: string): string {
  if (olderThan === undefined) return JSON.stringify({});
  const normalized = olderThan.trim();
  traceRetentionMilliseconds(normalized);
  return JSON.stringify({ older_than: normalized });
}

export function decodeTraceArchiveNowTag(value: string | undefined): { requested: boolean; olderThan?: string } {
  if (value === undefined) return { requested: false };
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { requested: false };
    const record = parsed as Record<string, unknown>;
    if (Object.keys(record).some((key) => key !== "older_than")) return { requested: false };
    const olderThan = record.older_than;
    if (olderThan === undefined) return { requested: true };
    if (typeof olderThan !== "string") return { requested: false };
    const normalized = olderThan.trim();
    traceRetentionMilliseconds(normalized);
    return { requested: true, olderThan: normalized };
  } catch {
    return { requested: false };
  }
}

export function validateTraceArchivalExperimentTag(key: string, value: string): void {
  if (key === TRACE_EXPERIMENT_RETENTION_TAG) {
    decodeTraceArchivalRetentionTag(value);
    return;
  }
  if (key === TRACE_EXPERIMENT_ARCHIVE_NOW_TAG && !decodeTraceArchiveNowTag(value).requested) {
    throw invalidParameter("The trace archive-now tag must be an object with an optional 'older_than' duration.");
  }
}

export interface NormalizedTraceArchivalServerConfig {
  enabled: boolean;
  location: string;
  retention: string;
  retentionMs: number;
  intervalSeconds: number;
  maxTracesPerPass?: number;
  longRetentionAllowlist: Set<string>;
}

export function normalizeTraceArchivalServerConfig(value: unknown): NormalizedTraceArchivalServerConfig | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw invalidParameter("Trace archival configuration must be an object.");
  }
  const config = value as Partial<MlflowTraceArchivalServerConfig>;
  if (Object.keys(config).some((key) =>
    !["enabled", "location", "retention", "interval_seconds", "max_traces_per_pass", "long_retention_allowlist"].includes(key)
  )) {
    throw invalidParameter("Trace archival configuration contains an unsupported field.");
  }
  if (typeof config.enabled !== "boolean") throw invalidParameter("Trace archival configuration requires a boolean 'enabled' field.");
  if (!config.enabled) return undefined;
  if (typeof config.location !== "string") throw invalidParameter("Enabled trace archival requires a 'location' URI.");
  if (typeof config.retention !== "string") throw invalidParameter("Enabled trace archival requires a 'retention' duration.");
  const location = normalizeTraceArchiveLocation(config.location.trim());
  const retention = config.retention.trim();
  const retentionMs = traceRetentionMilliseconds(retention);
  const intervalSeconds = config.interval_seconds ?? 300;
  if (!Number.isSafeInteger(intervalSeconds) || intervalSeconds < 1) {
    throw invalidParameter("Trace archival 'interval_seconds' must be a positive integer.");
  }
  const maxTracesPerPass = config.max_traces_per_pass;
  if (maxTracesPerPass !== undefined && (!Number.isSafeInteger(maxTracesPerPass) || maxTracesPerPass < 1)) {
    throw invalidParameter("Trace archival 'max_traces_per_pass' must be a positive integer.");
  }
  const allowlist = config.long_retention_allowlist ?? [];
  if (!Array.isArray(allowlist) || allowlist.some((item) =>
    (typeof item !== "string" && typeof item !== "number")
    || String(item).length === 0
    || (typeof item === "number" && (!Number.isSafeInteger(item) || item < 0))
  )) {
    throw invalidParameter("Trace archival 'long_retention_allowlist' must contain experiment IDs.");
  }
  return {
    enabled: true,
    location,
    retention,
    retentionMs,
    intervalSeconds,
    ...(maxTracesPerPass === undefined ? {} : { maxTracesPerPass }),
    longRetentionAllowlist: new Set(allowlist.map(String)),
  };
}

export function traceRetentionMilliseconds(value: string): number {
  const match = /^(\d+)(s|m|h|d|w)$/i.exec(value.trim());
  if (match === null) throw invalidParameter("Trace archival retention must use a duration such as 12h, 7d, or 4w.");
  const amount = Number(match[1]);
  const unit = match[2]!.toLowerCase();
  const multiplier = unit === "s" ? 1_000
    : unit === "m" ? 60_000
      : unit === "h" ? 3_600_000
        : unit === "d" ? 86_400_000
          : 604_800_000;
  const milliseconds = amount * multiplier;
  if (!Number.isSafeInteger(milliseconds) || milliseconds < 1) {
    throw invalidParameter("Trace archival retention must be a positive safe duration.");
  }
  return milliseconds;
}

export function normalizeTraceArchiveLocation(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalidParameter("Trace archival location must be an absolute file://, s3://, gs://, or wasbs:// URI.");
  }
  if (url.protocol === "wasbs:") {
    try {
      return formatMlflowAzureArtifactUri(parseMlflowAzureArtifactUri(value));
    } catch {
      throw invalidParameter("Trace archival Azure locations must use wasbs://container@account.blob.core.windows.net/path.");
    }
  }
  if (url.protocol !== "file:" && url.protocol !== "s3:" && url.protocol !== "gs:") {
    throw invalidParameter("Trace archival location must use file://, s3://, gs://, or wasbs://.");
  }
  if (url.username.length > 0 || url.password.length > 0 || url.search.length > 0 || url.hash.length > 0) {
    throw invalidParameter("Trace archival location cannot contain credentials, a query, or a fragment.");
  }
  if (url.protocol === "file:" && url.hostname.length > 0) {
    throw invalidParameter("Trace archival file locations must be local file:// URIs.");
  }
  if ((url.protocol === "s3:" || url.protocol === "gs:") && url.hostname.length === 0) {
    throw invalidParameter("Trace archival object storage locations must include a bucket name.");
  }
  url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString().replace(/\/$/, "");
}

export function traceArchiveArtifactPath(workspaceName: string, experimentId: string, traceId: string): string {
  return `${workspaceName}/${experimentId}/${traceId}.json`;
}

export function traceArchiveUri(location: string, workspaceName: string, experimentId: string, traceId: string): string {
  const root = normalizeTraceArchiveLocation(location);
  const url = new URL(`${TRACE_ARCHIVE_ROOT_KEY}/${traceArchiveArtifactPath(workspaceName, experimentId, traceId)}`, `${root}/`);
  return url.toString();
}

export function resolveTraceArchiveUri(
  archiveUri: string,
  workspaceName: string,
  experimentId: string,
  traceId: string,
): { location: string; artifactPath: string } {
  let url: URL;
  try {
    url = new URL(archiveUri);
  } catch {
    throw new MalformedTraceArchiveError("The archived trace location is not a valid URI.");
  }
  const artifactPath = traceArchiveArtifactPath(workspaceName, experimentId, traceId);
  const expectedSuffix = `/${TRACE_ARCHIVE_ROOT_KEY}/${artifactPath}`;
  if (!url.pathname.endsWith(expectedSuffix)) {
    throw new MalformedTraceArchiveError("The archived trace location does not match its stored identity.");
  }
  url.pathname = url.pathname.slice(0, -expectedSuffix.length);
  if (url.pathname.length === 0) url.pathname = "/";
  url.search = "";
  url.hash = "";
  return { location: normalizeTraceArchiveLocation(url.toString()), artifactPath };
}

export function createTraceArchiveArtifactStore(
  location: string,
  s3Options?: S3MlflowArtifactStoreOptions,
): MlflowArtifactStore {
  const normalized = normalizeTraceArchiveLocation(location);
  if (normalized.startsWith("file:")) {
    return new FileSystemMlflowArtifactStore(fileURLToPath(normalized));
  }
  if (normalized.startsWith("s3:") || normalized.startsWith("gs:") || normalized.startsWith("wasbs:")) {
    return createRemoteArtifactStore(normalized, s3Options);
  }
  throw new UnsupportedTraceArchiveError(`Trace archival does not support repository '${normalized}'.`);
}
