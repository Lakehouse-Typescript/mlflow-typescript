import { createRequire } from "node:module";
import type { Storage, Bucket, File } from "@google-cloud/storage";
import { PassThrough, Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { FileInfo, MlflowPresignedArtifactUrlResponse, MultipartArtifactUploadOptions, Page } from "./types.js";
import { MlflowError } from "./errors.js";

const maximumPageSize = 1000;
const maximumDeleteBatchSize = 1000;
const minimumUploadChunkSize = 256 * 1024;
const defaultUploadChunkSize = 8 * 1024 * 1024;

export interface MlflowGcsArtifactLocation {
  bucket: string;
  prefix: string;
}

export function parseMlflowGcsArtifactUri(uri: string): MlflowGcsArtifactLocation {
  let location: URL;
  try {
    location = new URL(uri);
  } catch {
    throw new MlflowError(`Artifact URI '${uri}' is not a valid Google Cloud Storage URI.`);
  }
  const bucket = location.hostname;
  const bucketComponents = bucket.split(".");
  if (
    location.protocol !== "gs:" ||
    bucket.length < 3 ||
    bucket.length > (bucket.includes(".") ? 222 : 63) ||
    bucketComponents.some((component) => component.length === 0 || component.length > 63) ||
    !/^[a-z0-9][a-z0-9._-]*[a-z0-9]$/.test(bucket) ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(bucket) ||
    location.username.length > 0 ||
    location.password.length > 0 ||
    location.port.length > 0 ||
    location.search.length > 0 ||
    location.hash.length > 0
  ) {
    throw new MlflowError(`Artifact URI '${uri}' must use a valid gs://bucket/path URI without query parameters.`);
  }
  let prefix: string;
  try {
    prefix = normalizeGcsArtifactPath(decodeURIComponent(location.pathname), true);
  } catch (error) {
    if (error instanceof URIError) throw new MlflowError(`Artifact URI '${uri}' contains invalid GCS URI encoding.`);
    throw error;
  }
  return { bucket, prefix };
}

export class MlflowGcsArtifactRepository {
  readonly bucketName: string;
  readonly prefix: string;
  private readonly storage: Storage;
  private readonly bucket: Bucket;

  constructor(artifactUri: string) {
    const location = parseMlflowGcsArtifactUri(artifactUri);
    this.bucketName = location.bucket;
    this.prefix = location.prefix;
    const { Storage }: typeof import("@google-cloud/storage") = createRequire(import.meta.url)("@google-cloud/storage");
    this.storage = new Storage();
    this.bucket = this.storage.bucket(this.bucketName);
  }

  async list(path = "", pageToken?: string, maxResults = maximumPageSize): Promise<Page<FileInfo>> {
    if (!Number.isSafeInteger(maxResults) || maxResults < 1 || maxResults > maximumPageSize) {
      throw new RangeError(`Artifact list maxResults must be an integer from 1 to ${maximumPageSize}.`);
    }
    const relativePath = normalizeGcsArtifactPath(path, true);
    const rootKey = joinGcsArtifactPath(this.prefix, relativePath);
    const listingPrefix = rootKey.length === 0 ? "" : `${rootKey}/`;
    const [files, nextQuery, apiResponse] = await this.bucket.getFiles({
      prefix: listingPrefix,
      delimiter: "/",
      maxResults,
      autoPaginate: false,
      ...(pageToken === undefined ? {} : { pageToken }),
    });
    const response = typeof apiResponse === "object" && apiResponse !== null
      ? apiResponse as { data?: { prefixes?: string[] }; prefixes?: string[] }
      : {};
    const items: FileInfo[] = [];
    for (const prefix of response.data?.prefixes ?? response.prefixes ?? []) {
      if (!prefix.startsWith(listingPrefix)) continue;
      const childPath = prefix.slice(listingPrefix.length).replace(/\/$/, "");
      if (childPath.length === 0) continue;
      items.push({ path: joinGcsArtifactPath(relativePath, childPath), is_dir: true });
    }
    for (const file of files) {
      if (!file.name.startsWith(listingPrefix) || file.name === listingPrefix || file.name.endsWith("/")) continue;
      const childPath = file.name.slice(listingPrefix.length);
      if (childPath.length === 0 || childPath.includes("/")) continue;
      const entry: FileInfo = {
        path: joinGcsArtifactPath(relativePath, childPath),
        is_dir: false,
      };
      const size = file.metadata?.size;
      const numericSize = typeof size === "number" ? size : typeof size === "string" ? Number(size) : NaN;
      if (Number.isSafeInteger(numericSize) && numericSize >= 0) entry.file_size = numericSize;
      const updated = file.metadata?.updated;
      if (typeof updated === "string") {
        const timestamp = Date.parse(updated);
        if (Number.isFinite(timestamp)) entry.last_modified = Math.trunc(timestamp);
      }
      items.push(entry);
    }
    if (relativePath.length > 0 && items.length === 0 && pageToken === undefined) {
      const markerKeys = [rootKey, `${rootKey}/`];
      const exists = await Promise.all(markerKeys.map(async (key) => await this.bucket.file(key).exists()));
      if (!exists.some(([found]) => found)) throw missingArtifact(`GCS artifact path '${path}' does not exist.`);
    }
    const continuation = (nextQuery as { pageToken?: string } | undefined)?.pageToken;
    return { items, ...(continuation === undefined ? {} : { nextPageToken: continuation }) };
  }

  async open(path: string): Promise<Readable> {
    const source = this.objectFile(path).createReadStream();
    const output = new PassThrough();
    source.once("error", (error: unknown) => {
      output.destroy(isMissingObject(error) ? missingArtifact(`GCS artifact '${path}' does not exist.`) : error as Error);
    });
    source.pipe(output);
    return output;
  }

  async read(path: string): Promise<Uint8Array> {
    try {
      const [contents] = await this.objectFile(path).download();
      return new Uint8Array(contents);
    } catch (error) {
      if (isMissingObject(error)) throw missingArtifact(`GCS artifact '${path}' does not exist.`);
      throw error;
    }
  }

  async write(path: string, body: BodyInit | Uint8Array, contentType = "application/octet-stream"): Promise<void> {
    if (body instanceof Uint8Array) {
      await this.writeStream(path, Readable.from([body]), contentType);
      return;
    }
    const stream = new Response(body).body;
    if (stream === null) {
      await this.objectFile(path).save(new Uint8Array(), { resumable: false, metadata: { contentType } });
      return;
    }
    await this.writeStream(path, Readable.from(stream as AsyncIterable<Uint8Array>), contentType);
  }

  async writeStream(path: string, source: Readable, contentType = "application/octet-stream", chunkSize = defaultUploadChunkSize): Promise<void> {
    const normalizedChunkSize = normalizeUploadChunkSize(chunkSize);
    await pipeline(source, this.objectFile(path).createWriteStream({
      resumable: true,
      chunkSize: normalizedChunkSize,
      metadata: { contentType },
    }));
  }

  async uploadBlob(path: string, body: Blob, options: MultipartArtifactUploadOptions = {}): Promise<void> {
    const requestedChunkSize = options.partSizeBytes ?? defaultUploadChunkSize;
    if (!Number.isSafeInteger(requestedChunkSize) || requestedChunkSize < 1) {
      throw new RangeError("partSizeBytes must be a positive safe integer.");
    }
    const chunkSize = normalizeUploadChunkSize(Math.max(requestedChunkSize, Math.ceil(body.size / 10_000)));
    await this.writeStream(path, Readable.from(body.stream() as AsyncIterable<Uint8Array>), "application/octet-stream", chunkSize);
  }

  async presignUpload(
    path: string,
    expiration: number,
    contentType = "application/octet-stream",
  ): Promise<MlflowPresignedArtifactUrlResponse> {
    validateExpiration(expiration);
    const [url] = await this.objectFile(path).getSignedUrl({
      version: "v4",
      action: "write",
      expires: Date.now() + expiration * 1000,
      contentType,
    });
    return { presigned_url: url, headers: [{ key: "Content-Type", value: contentType }] };
  }

  async presignDownload(path: string, expiration: number): Promise<MlflowPresignedArtifactUrlResponse> {
    validateExpiration(expiration);
    const file = this.objectFile(path);
    let metadata: { size?: string | number };
    try {
      [metadata] = await file.getMetadata();
    } catch (error) {
      if (isMissingObject(error)) throw missingArtifact(`GCS artifact '${path}' does not exist.`);
      throw error;
    }
    const [url] = await file.getSignedUrl({
      version: "v4",
      action: "read",
      expires: Date.now() + expiration * 1000,
    });
    const size = typeof metadata.size === "number" ? metadata.size : Number(metadata.size);
    return {
      presigned_url: url,
      headers: [],
      ...(Number.isSafeInteger(size) && size >= 0 ? { file_size: size } : {}),
    };
  }

  async delete(path: string): Promise<void> {
    const key = this.objectKey(path);
    await this.deleteObject(key);
    await this.deletePrefix(`${key}/`);
  }

  async deleteAll(): Promise<void> {
    await this.deletePrefix(this.prefix.length === 0 ? "" : `${this.prefix}/`);
  }

  close(): void {
    // Storage instances use shared HTTP agents and expose no close method.
  }

  private objectFile(path: string): File {
    return this.bucket.file(this.objectKey(path));
  }

  private objectKey(path: string): string {
    const relativePath = normalizeGcsArtifactPath(path, false);
    return joinGcsArtifactPath(this.prefix, relativePath);
  }

  private async deleteObject(key: string): Promise<void> {
    try {
      await this.bucket.file(key).delete({ ignoreNotFound: true });
    } catch (error) {
      if (!isMissingObject(error)) throw error;
    }
  }

  private async deletePrefix(prefix: string): Promise<void> {
    let pageToken: string | undefined;
    const keys: string[] = [];
    do {
      const [files, nextQuery] = await this.bucket.getFiles({
        prefix,
        maxResults: maximumDeleteBatchSize,
        autoPaginate: false,
        ...(pageToken === undefined ? {} : { pageToken }),
      });
      keys.push(...files.map((file) => file.name));
      pageToken = (nextQuery as { pageToken?: string } | undefined)?.pageToken;
    } while (pageToken !== undefined);
    for (let start = 0; start < keys.length; start += 64) {
      await Promise.all(keys.slice(start, start + 64).map(async (key) => await this.deleteObject(key)));
    }
  }
}

function normalizeGcsArtifactPath(value: string, allowRoot: boolean): string {
  if (value.includes("\0")) throw new TypeError("Artifact path contains an invalid character.");
  const segments = value.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
  if ((!allowRoot && segments.length === 0) || segments.some((segment) => segment === "." || segment === "..")) {
    throw new TypeError("Artifact paths must be relative paths without dot segments.");
  }
  return segments.join("/");
}

function joinGcsArtifactPath(...parts: string[]): string {
  return parts.filter((part) => part.length > 0).join("/");
}

function normalizeUploadChunkSize(value: number): number {
  return Math.max(minimumUploadChunkSize, Math.ceil(value / minimumUploadChunkSize) * minimumUploadChunkSize);
}

function validateExpiration(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > 604_800) {
    throw new RangeError("Presigned artifact URL expiration must be from 1 to 604800 seconds.");
  }
}

function isMissingObject(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const record = error as { code?: unknown; status?: unknown; response?: { status?: unknown } };
  return record.code === 404 || record.code === "404" || record.status === 404 || record.response?.status === 404;
}

function missingArtifact(message: string): MlflowError {
  return new MlflowError(message);
}
