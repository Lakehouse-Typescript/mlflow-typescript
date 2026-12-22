import { fileURLToPath } from "node:url";
import { stat } from "node:fs/promises";
import { parseMlflowJson } from "../mlflow-json.js";
import type { OtlpSpan } from "../types.js";
import { formatMlflowAzureArtifactUri, parseMlflowAzureArtifactUri } from "../azure-artifacts.js";
import type { MlflowArtifactStore } from "./artifact-store.js";
import { FileSystemMlflowArtifactStore, normalizeArtifactPath } from "./artifact-store.js";
import type { S3MlflowArtifactStoreOptions } from "./s3-artifact-store.js";
import { createRemoteArtifactStore } from "./remote-artifact-store.js";
import { missingResource } from "./service-error.js";
import { parseMlflowTraceData } from "./otlp.js";
import { MalformedTraceArtifactError } from '../error-definitions.js';


export const TRACE_ARTIFACT_LOCATION_TAG = "mlflow.artifactLocation";
export const TRACE_DATA_FILE_NAME = "traces.json";

export { MalformedTraceArtifactError } from '../error-definitions.js';

interface TraceArtifactLocation {
  protocol: string;
  parentUri: URL;
  rootKey: string;
}

export async function readTraceArtifactSpans(
  artifactLocation: string,
  traceId: string,
  s3Options?: S3MlflowArtifactStoreOptions,
  internalStore?: MlflowArtifactStore,
): Promise<OtlpSpan[]> {
  const location = parseTraceArtifactLocation(artifactLocation, traceId);
  let repository: MlflowArtifactStore;
  const rootKey = location.rootKey;
  let closeRepository = true;
  if (location.protocol === "mlflow-artifacts:") {
    if (internalStore === undefined) throw new MalformedTraceArtifactError(`Trace '${traceId}' uses an unconfigured artifact location.`);
    repository = internalStore;
    closeRepository = false;
  } else if (location.protocol === "file:") {
    const rootPath = fileURLToPath(location.parentUri);
    try {
      if (!(await stat(rootPath)).isDirectory()) throw missingResource("Artifact directory", rootPath);
    } catch (error) {
      if (isMissingPath(error)) throw missingResource("Artifact", TRACE_DATA_FILE_NAME);
      throw error;
    }
    repository = new FileSystemMlflowArtifactStore(rootPath);
  } else {
    repository = createRemoteArtifactStore(location.parentUri.toString(), s3Options);
  }
  try {
    const payload = await repository.read(rootKey, TRACE_DATA_FILE_NAME);
    let parsed: unknown;
    try {
      parsed = parseMlflowJson(Buffer.from(payload).toString("utf8"));
      return parseMlflowTraceData(parsed, traceId).sort((left, right) => {
        const startDifference = BigInt(left.startTimeUnixNano) - BigInt(right.startTimeUnixNano);
        return startDifference < 0n ? -1 : startDifference > 0n ? 1 : left.spanId.localeCompare(right.spanId);
      });
    } catch {
      throw new MalformedTraceArtifactError(`Trace '${traceId}' contains malformed artifact span data.`);
    }
  } finally {
    if (closeRepository) await repository.close?.();
  }
}

export async function readTraceArtifactFile(
  artifactLocation: string,
  traceId: string,
  artifactPath: string,
  s3Options?: S3MlflowArtifactStoreOptions,
  internalStore?: MlflowArtifactStore,
): Promise<Uint8Array> {
  const location = parseTraceArtifactLocation(artifactLocation, traceId);
  const normalizedPath = normalizeArtifactPath(artifactPath);
  let repository: MlflowArtifactStore;
  let closeRepository = true;
  if (location.protocol === "mlflow-artifacts:") {
    if (internalStore === undefined) throw new MalformedTraceArtifactError(`Trace '${traceId}' uses an unconfigured artifact location.`);
    repository = internalStore;
    closeRepository = false;
  } else if (location.protocol === "file:") {
    const rootPath = fileURLToPath(location.parentUri);
    try {
      if (!(await stat(rootPath)).isDirectory()) throw missingResource("Trace artifact directory", rootPath);
    } catch (error) {
      if (isMissingPath(error)) throw missingResource("Trace artifact", normalizedPath);
      throw error;
    }
    repository = new FileSystemMlflowArtifactStore(rootPath);
  } else {
    repository = createRemoteArtifactStore(location.parentUri.toString(), s3Options);
  }
  try {
    return await repository.read(location.rootKey, normalizedPath);
  } finally {
    if (closeRepository) await repository.close?.();
  }
}

export async function deleteTraceArtifactContents(
  artifactLocation: string,
  traceId: string,
  s3Options?: S3MlflowArtifactStoreOptions,
  internalStore?: MlflowArtifactStore,
): Promise<void> {
  const location = parseTraceArtifactLocation(artifactLocation, traceId);
  let repository: MlflowArtifactStore;
  let closeRepository = true;
  let rootKey = location.rootKey;
  if (location.protocol === "mlflow-artifacts:") {
    if (internalStore === undefined) throw new MalformedTraceArtifactError(`Trace '${traceId}' uses an unconfigured artifact location.`);
    repository = internalStore;
    closeRepository = false;
  } else if (location.protocol === "file:") {
    repository = new FileSystemMlflowArtifactStore(fileURLToPath(location.parentUri));
  } else {
    repository = createRemoteArtifactStore(location.parentUri.toString(), s3Options);
  }

  try {
    if (location.protocol === "mlflow-artifacts:") {
      const segments = rootKey.split("/").filter(Boolean);
      const leaf = segments.pop();
      if (leaf !== "artifacts") throw new MalformedTraceArtifactError(`Trace '${traceId}' artifact location does not match its identity.`);
      rootKey = segments.join("/");
      await repository.delete(rootKey, leaf);
    } else {
      await repository.delete("", "artifacts");
    }
  } finally {
    if (closeRepository) await repository.close?.();
  }
}

function parseTraceArtifactLocation(artifactLocation: string, traceId: string): TraceArtifactLocation {
  let location: URL;
  try {
    location = new URL(artifactLocation);
    if (location.protocol === "wasbs:") {
      location = new URL(formatMlflowAzureArtifactUri(parseMlflowAzureArtifactUri(artifactLocation)));
    }
  } catch {
    throw new MalformedTraceArtifactError(`Trace '${traceId}' has an invalid artifact location.`);
  }
  if (!["file:", "s3:", "gs:", "wasbs:", "mlflow-artifacts:"].includes(location.protocol)
    || (location.protocol !== "wasbs:" && location.username.length > 0)
    || location.password.length > 0
    || location.search.length > 0
    || location.hash.length > 0
    || (location.protocol === "file:" && location.hostname.length > 0)
    || ((location.protocol === "s3:" || location.protocol === "gs:") && location.hostname.length === 0)) {
    throw new MalformedTraceArtifactError(`Trace '${traceId}' has an unsupported artifact location.`);
  }

  let segments: string[];
  try {
    segments = location.pathname.split("/").filter((segment) => segment.length > 0).map(decodeURIComponent);
  } catch {
    throw new MalformedTraceArtifactError(`Trace '${traceId}' has an invalid artifact path.`);
  }
  if (segments.some((segment) => segment === "." || segment === ".." || segment.includes("/") || segment.includes("\\") || segment.includes("\0"))) {
    throw new MalformedTraceArtifactError(`Trace '${traceId}' has an invalid artifact path.`);
  }
  const traceIndex = segments.length - 3;
  if (traceIndex < 0 || segments[traceIndex] !== "traces" || segments[traceIndex + 1] !== traceId || segments[traceIndex + 2] !== "artifacts") {
    throw new MalformedTraceArtifactError(`Trace '${traceId}' artifact location does not match its identity.`);
  }

  if (location.protocol === "mlflow-artifacts:") {
    if (location.hostname.length > 0 || location.port.length > 0) {
      throw new MalformedTraceArtifactError(`Trace '${traceId}' has an invalid proxied artifact location.`);
    }
    return { protocol: location.protocol, parentUri: location, rootKey: segments.join("/") };
  }

  const parentUri = new URL(location.toString());
  parentUri.pathname = `/${segments.slice(0, -1).map(encodeURIComponent).join("/")}`;
  return { protocol: location.protocol, parentUri, rootKey: "artifacts" };
}

function isMissingPath(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code: unknown }).code === "ENOENT";
}
