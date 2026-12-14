import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { Buffer } from "node:buffer";
import { Readable } from "node:stream";
import type { FileInfo, MlflowPresignedArtifactUrlResponse, MultipartArtifactUploadOptions, Page } from "./types.js";
import { MlflowError } from "./errors.js";
import { createMlflowS3Client } from "./s3-client.js";

const maximumPageSize = 1000;
const maximumDeleteBatchSize = 1000;
const minimumMultipartPartSize = 5 * 1024 * 1024;
const defaultMultipartPartSize = 8 * 1024 * 1024;

export interface MlflowS3ArtifactLocation {
  bucket: string;
  prefix: string;
}

export function parseMlflowS3ArtifactUri(uri: string): MlflowS3ArtifactLocation {
  let location: URL;
  try {
    location = new URL(uri);
  } catch {
    throw new MlflowError(`Artifact URI '${uri}' is not a valid S3 URI.`);
  }
  const bucket = location.hostname;
  if (
    location.protocol !== "s3:" ||
    bucket.length < 3 ||
    bucket.length > 63 ||
    !/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/.test(bucket) ||
    bucket.includes("..") ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(bucket) ||
    location.username.length > 0 ||
    location.password.length > 0 ||
    location.port.length > 0 ||
    location.search.length > 0 ||
    location.hash.length > 0
  ) {
    throw new MlflowError(`Artifact URI '${uri}' must use a valid s3://bucket/path URI without query parameters.`);
  }
  let prefix: string;
  try {
    prefix = normalizeS3ArtifactPath(decodeURIComponent(location.pathname), true);
  } catch (error) {
    if (error instanceof URIError) throw new MlflowError(`Artifact URI '${uri}' contains invalid S3 URI encoding.`);
    throw error;
  }
  return { bucket, prefix };
}

export class MlflowS3ArtifactRepository {
  readonly bucket: string;
  readonly prefix: string;
  private readonly client: S3Client;

  constructor(artifactUri: string) {
    const location = parseMlflowS3ArtifactUri(artifactUri);
    this.bucket = location.bucket;
    this.prefix = location.prefix;
    this.client = createMlflowS3Client();
  }

  async list(path = "", pageToken?: string): Promise<Page<FileInfo>> {
    const relativePath = normalizeS3ArtifactPath(path, true);
    const rootKey = joinS3ArtifactPath(this.prefix, relativePath);
    const listingPrefix = rootKey.length === 0 ? "" : `${rootKey}/`;
    const response = await this.client.send(new ListObjectsV2Command({
      Bucket: this.bucket,
      Prefix: listingPrefix,
      Delimiter: "/",
      MaxKeys: maximumPageSize,
      ...(pageToken === undefined ? {} : { ContinuationToken: pageToken }),
    }));
    const items: FileInfo[] = [];
    for (const entry of response.CommonPrefixes ?? []) {
      if (entry.Prefix === undefined || !entry.Prefix.startsWith(listingPrefix)) continue;
      const childPath = entry.Prefix.slice(listingPrefix.length).replace(/\/$/, "");
      if (childPath.length === 0) continue;
      items.push({
        path: joinS3ArtifactPath(relativePath, childPath),
        is_dir: true,
      });
    }
    for (const entry of response.Contents ?? []) {
      if (entry.Key === undefined || entry.Key === listingPrefix || !entry.Key.startsWith(listingPrefix)) continue;
      const childPath = entry.Key.slice(listingPrefix.length);
      if (childPath.length === 0) continue;
      const file: FileInfo = {
        path: joinS3ArtifactPath(relativePath, childPath),
        is_dir: false,
      };
      if (entry.Size !== undefined) file.file_size = entry.Size;
      if (entry.LastModified !== undefined) file.last_modified = Math.trunc(entry.LastModified.getTime());
      items.push(file);
    }
    const hasDirectoryMarker = (response.Contents ?? []).some((entry) => entry.Key === listingPrefix);
    if (relativePath.length > 0 && pageToken === undefined && items.length === 0 && !hasDirectoryMarker) {
      try {
        await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: rootKey }));
      } catch (error) {
        if (isMissingObject(error)) throw missingArtifact(`S3 artifact path '${path}' does not exist.`);
        throw error;
      }
    }
    return {
      items,
      ...(response.NextContinuationToken === undefined ? {} : { nextPageToken: response.NextContinuationToken }),
    };
  }

  async open(path: string): Promise<Readable> {
    const response = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: this.objectKey(path) }));
    if (response.Body === undefined) throw missingArtifact(`S3 artifact '${path}' has no response body.`);
    return response.Body instanceof Readable
      ? response.Body
      : Readable.from(response.Body as AsyncIterable<Uint8Array>);
  }

  async read(path: string): Promise<Uint8Array> {
    const stream = await this.open(path);
    const chunks: Buffer[] = [];
    try {
      for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    } finally {
      stream.destroy();
    }
    return new Uint8Array(Buffer.concat(chunks));
  }

  async write(path: string, body: BodyInit, contentType = "application/octet-stream"): Promise<void> {
    const stream = new Response(body).body;
    if (stream === null) {
      await this.client.send(new PutObjectCommand({
        Bucket: this.bucket,
        Key: this.objectKey(path),
        Body: new Uint8Array(),
        ContentType: contentType,
      }));
      return;
    }
    await this.uploadStream(path, Readable.from(stream as AsyncIterable<Uint8Array>), contentType);
  }

  async uploadBlob(path: string, body: Blob, options: MultipartArtifactUploadOptions = {}): Promise<void> {
    const requestedPartSize = options.partSizeBytes ?? defaultMultipartPartSize;
    if (!Number.isSafeInteger(requestedPartSize) || requestedPartSize < 1) {
      throw new RangeError("partSizeBytes must be a positive safe integer.");
    }
    const partSize = Math.max(
      minimumMultipartPartSize,
      requestedPartSize,
      Math.ceil(body.size / 10_000),
    );
    await this.uploadStream(
      path,
      Readable.from(body.stream() as AsyncIterable<Uint8Array>),
      "application/octet-stream",
      partSize,
    );
  }

  async presignUpload(
    path: string,
    expiration: number,
    contentType = "application/octet-stream",
  ): Promise<MlflowPresignedArtifactUrlResponse> {
    validateExpiration(expiration);
    const url = await getSignedUrl(
      this.client,
      new PutObjectCommand({ Bucket: this.bucket, Key: this.objectKey(path), ContentType: contentType }),
      { expiresIn: expiration, unhoistableHeaders: new Set(["content-type"]) },
    );
    return { presigned_url: url, headers: [{ key: "Content-Type", value: contentType }] };
  }

  async presignDownload(path: string, expiration: number): Promise<MlflowPresignedArtifactUrlResponse> {
    validateExpiration(expiration);
    const key = this.objectKey(path);
    const metadata = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
    const url = await getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.bucket, Key: key }), { expiresIn: expiration });
    return {
      presigned_url: url,
      headers: [],
      ...(metadata.ContentLength === undefined ? {} : { file_size: metadata.ContentLength }),
    };
  }

  async delete(path: string): Promise<void> {
    const key = this.objectKey(path);
    let keys = [key];
    let continuationToken: string | undefined;
    do {
      const response = await this.client.send(new ListObjectsV2Command({
        Bucket: this.bucket,
        Prefix: `${key}/`,
        MaxKeys: maximumDeleteBatchSize,
        ...(continuationToken === undefined ? {} : { ContinuationToken: continuationToken }),
      }));
      for (const entry of response.Contents ?? []) {
        if (entry.Key !== undefined) keys.push(entry.Key);
      }
      continuationToken = response.NextContinuationToken;
      while (keys.length >= maximumDeleteBatchSize) {
        await this.deleteKeys(keys.splice(0, maximumDeleteBatchSize));
      }
    } while (continuationToken !== undefined);
    if (keys.length > 0) await this.deleteKeys(keys);
  }

  close(): void {
    this.client.destroy();
  }

  private async uploadStream(path: string, body: Readable, contentType: string, partSize?: number): Promise<void> {
    const upload = new Upload({
      client: this.client,
      params: {
        Bucket: this.bucket,
        Key: this.objectKey(path),
        Body: body,
        ContentType: contentType,
      },
      leavePartsOnError: false,
      ...(partSize === undefined ? {} : { partSize }),
    });
    await upload.done();
  }

  private objectKey(path: string): string {
    const relativePath = normalizeS3ArtifactPath(path, false);
    return joinS3ArtifactPath(this.prefix, relativePath);
  }

  private async deleteKeys(keys: string[]): Promise<void> {
    const result = await this.client.send(new DeleteObjectsCommand({
      Bucket: this.bucket,
      Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true },
    }));
    if (result.Errors?.length) {
      const failures = result.Errors.map((failure) => `${failure.Key ?? "unknown key"}: ${failure.Message ?? failure.Code ?? "delete failed"}`);
      throw new MlflowError(`Some S3 artifacts could not be deleted: ${failures.join("; ")}`);
    }
  }
}

function normalizeS3ArtifactPath(value: string, allowRoot: boolean): string {
  if (value.includes("\0")) throw new TypeError("Artifact path contains an invalid character.");
  const segments = value.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
  if ((!allowRoot && segments.length === 0) || segments.some((segment) => segment === "." || segment === "..")) {
    throw new TypeError("Artifact paths must be relative paths without dot segments.");
  }
  return segments.join("/");
}

function joinS3ArtifactPath(...parts: string[]): string {
  return parts.filter((part) => part.length > 0).join("/");
}

function validateExpiration(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > 604_800) {
    throw new RangeError("Presigned URL expiration must be an integer from 1 to 604800 seconds.");
  }
}

function isMissingObject(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const fields = error as { name?: unknown; Code?: unknown; code?: unknown; $metadata?: { httpStatusCode?: unknown } };
  return [fields.name, fields.Code, fields.code].some((value) => value === "NoSuchKey" || value === "NoSuchObject" || value === "NotFound")
    || fields.$metadata?.httpStatusCode === 404;
}

function missingArtifact(message: string): MlflowError {
  return new MlflowError(message, { status: 404, errorCode: "RESOURCE_DOES_NOT_EXIST" });
}
