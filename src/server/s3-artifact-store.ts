import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { createMlflowS3Client } from "../s3-client.js";
import type { MlflowS3ClientOptions } from "../s3-client.js";
import type { FileInfo } from "../types.js";
import { invalidParameter, missingResource } from "./service-error.js";
import { normalizeArtifactPath } from "./artifact-store.js";
import type { MlflowArtifactListOptions, MlflowArtifactListPage, MlflowArtifactStore, MlflowPresignedArtifactUrl } from "./artifact-store.js";

const maximumListResults = 1000;

export interface S3MlflowArtifactStoreOptions extends MlflowS3ClientOptions {}

export class S3MlflowArtifactStore implements MlflowArtifactStore {
  readonly bucket: string;
  readonly prefix: string;
  private readonly client: S3Client;

  constructor(destination: string, options: S3MlflowArtifactStoreOptions = {}) {
    const location = parseS3Destination(destination);
    this.bucket = location.bucket;
    this.prefix = location.prefix;

    this.client = createMlflowS3Client(options);
  }

  async list(
    rootKey: string,
    artifactPath: string,
    options: MlflowArtifactListOptions = {},
  ): Promise<MlflowArtifactListPage> {
    const normalizedRoot = normalizeArtifactPath(rootKey, true);
    const normalizedPath = normalizeArtifactPath(artifactPath, true);
    const rootPrefix = this.objectKey(normalizedRoot, "");
    const rootDirectoryPrefix = rootPrefix.length === 0 ? "" : `${rootPrefix}/`;
    const listingPrefix = `${rootDirectoryPrefix}${normalizedPath.length === 0 ? "" : `${normalizedPath}/`}`;
    const maxResults = validateListLimit(options.maxResults);
    const response = await this.client.send(new ListObjectsV2Command({
      Bucket: this.bucket,
      Prefix: listingPrefix,
      Delimiter: "/",
      MaxKeys: maxResults,
      ...(options.pageToken === undefined ? {} : { ContinuationToken: options.pageToken }),
    }), options.signal ? { abortSignal: options.signal } : {});

    const files: FileInfo[] = [];
    for (const entry of response.CommonPrefixes ?? []) {
      if (entry.Prefix === undefined || !entry.Prefix.startsWith(listingPrefix)) continue;
      const childPath = entry.Prefix.slice(listingPrefix.length).replace(/\/$/, "");
      if (childPath.length === 0 || childPath.includes("/")) continue;
      files.push({
        path: normalizedPath ? `${normalizedPath}/${childPath}` : childPath,
        is_dir: true,
      });
    }
    for (const entry of response.Contents ?? []) {
      if (entry.Key === undefined || entry.Key === listingPrefix || !entry.Key.startsWith(rootDirectoryPrefix)) continue;
      const childPath = entry.Key.slice(rootDirectoryPrefix.length);
      const relativePath = normalizedPath ? childPath.slice(normalizedPath.length + 1) : childPath;
      if (relativePath.length === 0 || relativePath.includes("/")) continue;
      const file: FileInfo = {
        path: childPath,
        is_dir: false,
      };
      if (entry.Size !== undefined) file.file_size = entry.Size;
      if (entry.LastModified !== undefined) file.last_modified = Math.trunc(entry.LastModified.getTime());
      files.push(file);
    }

    const hasDirectoryMarker = (response.Contents ?? []).some((entry) => entry.Key === listingPrefix);
    if (normalizedPath.length > 0 && options.pageToken === undefined && files.length === 0 && !hasDirectoryMarker) {
      throw missingResource("Artifact directory", artifactPath);
    }
    files.sort((left, right) => left.path.localeCompare(right.path));
    const page: MlflowArtifactListPage = { files };
    if (response.NextContinuationToken !== undefined) page.nextPageToken = response.NextContinuationToken;
    return page;
  }

  async read(rootKey: string, artifactPath: string): Promise<Uint8Array> {
    const key = this.objectKey(rootKey, artifactPath);
    const response = await this.getObject(key, artifactPath);
    if (response.Body === undefined) throw missingResource("Artifact", artifactPath);
    return new Uint8Array(await response.Body.transformToByteArray());
  }

  async open(rootKey: string, artifactPath: string): Promise<Readable> {
    const key = this.objectKey(rootKey, artifactPath);
    const response = await this.getObject(key, artifactPath);
    if (response.Body === undefined) throw missingResource("Artifact", artifactPath);
    if (response.Body instanceof Readable) return response.Body;
    return Readable.from(response.Body as AsyncIterable<Uint8Array>);
  }

  async write(rootKey: string, artifactPath: string, bytes: Uint8Array): Promise<void> {
    await this.client.send(new PutObjectCommand({
      Bucket: this.bucket,
      Key: this.objectKey(rootKey, artifactPath),
      Body: bytes,
    }));
  }

  async writeStream(rootKey: string, artifactPath: string, source: Readable): Promise<void> {
    const upload = new Upload({
      client: this.client,
      params: {
        Bucket: this.bucket,
        Key: this.objectKey(rootKey, artifactPath),
        Body: source,
      },
      leavePartsOnError: false,
    });
    await upload.done();
  }

  async writeMultipart(rootKey: string, artifactPath: string, partPaths: string[]): Promise<void> {
    const chunks = async function* (): AsyncGenerator<Buffer> {
      for (const partPath of partPaths) {
        for await (const chunk of createReadStream(partPath)) yield Buffer.from(chunk);
      }
    };
    const body = Readable.from(chunks());
    const upload = new Upload({
      client: this.client,
      params: { Bucket: this.bucket, Key: this.objectKey(rootKey, artifactPath), Body: body },
      leavePartsOnError: false,
    });
    await upload.done();
  }

  async delete(rootKey: string, artifactPath: string): Promise<void> {
    const key = this.objectKey(rootKey, artifactPath);
    let keys = [key];
    let continuationToken: string | undefined;
    do {
      const response = await this.client.send(new ListObjectsV2Command({
        Bucket: this.bucket,
        Prefix: `${key}/`,
        MaxKeys: maximumListResults,
        ...(continuationToken === undefined ? {} : { ContinuationToken: continuationToken }),
      }));
      for (const entry of response.Contents ?? []) {
        if (entry.Key !== undefined) keys.push(entry.Key);
      }
      continuationToken = response.NextContinuationToken;
      while (keys.length >= maximumListResults) {
        await this.deleteKeys(keys.splice(0, maximumListResults));
      }
    } while (continuationToken !== undefined);
    if (keys.length > 0) await this.deleteKeys(keys);
  }

  async deleteAll(): Promise<void> {
    const prefix = this.prefix.length === 0 ? "" : `${this.prefix}/`;
    let continuationToken: string | undefined;
    do {
      const response = await this.client.send(new ListObjectsV2Command({
        Bucket: this.bucket,
        Prefix: prefix,
        MaxKeys: maximumListResults,
        ...(continuationToken === undefined ? {} : { ContinuationToken: continuationToken }),
      }));
      const keys = (response.Contents ?? []).flatMap((entry) => entry.Key === undefined ? [] : [entry.Key]);
      if (keys.length > 0) await this.deleteKeys(keys);
      continuationToken = response.NextContinuationToken;
    } while (continuationToken !== undefined);
  }

  async presignUpload(
    rootKey: string,
    artifactPath: string,
    expiresInSeconds: number,
    contentType?: string,
  ): Promise<MlflowPresignedArtifactUrl> {
    validateExpiration(expiresInSeconds);
    const url = await getSignedUrl(
      this.client,
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: this.objectKey(rootKey, artifactPath),
        ...(contentType === undefined ? {} : { ContentType: contentType }),
      }),
      {
        expiresIn: expiresInSeconds,
        ...(contentType === undefined ? {} : { unhoistableHeaders: new Set(["content-type"]) }),
      },
    );
    return {
      url,
      headers: contentType === undefined ? [] : [{ key: "Content-Type", value: contentType }],
    };
  }

  async presignDownload(
    rootKey: string,
    artifactPath: string,
    expiresInSeconds: number,
  ): Promise<MlflowPresignedArtifactUrl> {
    validateExpiration(expiresInSeconds);
    const key = this.objectKey(rootKey, artifactPath);
    let fileSize: number | undefined;
    try {
      const metadata = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      fileSize = metadata.ContentLength;
    } catch (error) {
      if (isMissingObject(error)) throw missingResource("Artifact", artifactPath);
      throw error;
    }
    const url = await getSignedUrl(
      this.client,
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      { expiresIn: expiresInSeconds },
    );
    return { url, headers: [], ...(fileSize === undefined ? {} : { fileSize }) };
  }

  async close(): Promise<void> {
    this.client.destroy();
  }

  private objectKey(rootKey: string, artifactPath: string): string {
    const normalizedRoot = normalizeArtifactPath(rootKey, true);
    const normalizedPath = normalizeArtifactPath(artifactPath, true);
    return [this.prefix, normalizedRoot, normalizedPath].filter((segment) => segment.length > 0).join("/");
  }

  private async getObject(key: string, artifactPath: string) {
    try {
      return await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    } catch (error) {
      if (isMissingObject(error)) throw missingResource("Artifact", artifactPath);
      throw error;
    }
  }

  private async deleteKeys(keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    const result = await this.client.send(new DeleteObjectsCommand({
      Bucket: this.bucket,
      Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true },
    }));
    if (result.Errors?.length) {
      const failures = result.Errors.map((failure) => `${failure.Key ?? "unknown key"}: ${failure.Message ?? failure.Code ?? "delete failed"}`);
      throw new Error(`Some artifacts could not be deleted from S3: ${failures.join("; ")}`);
    }
  }
}

function parseS3Destination(destination: string): { bucket: string; prefix: string } {
  let uri: URL;
  try {
    uri = new URL(destination);
  } catch {
    throw invalidParameter("Artifact destination must be an S3 URI such as s3://bucket/path.");
  }
  const bucket = uri.hostname;
  if (
    uri.protocol !== "s3:" ||
    bucket.length < 3 ||
    bucket.length > 63 ||
    !/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/.test(bucket) ||
    bucket.includes("..") ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(bucket) ||
    uri.username.length > 0 ||
    uri.password.length > 0 ||
    uri.port.length > 0 ||
    uri.search.length > 0 ||
    uri.hash.length > 0
  ) {
    throw invalidParameter("Artifact destination must use a valid s3://bucket/path URI without query parameters.");
  }
  let prefix: string;
  try {
    prefix = normalizeArtifactPath(decodeURIComponent(uri.pathname), true);
  } catch (error) {
    if (error instanceof URIError) throw invalidParameter("Artifact destination contains invalid URI encoding.");
    throw error;
  }
  return { bucket, prefix };
}

function validateListLimit(value: number | undefined): number {
  const limit = value ?? maximumListResults;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > maximumListResults) {
    throw invalidParameter(`Artifact list maxResults must be an integer from 1 to ${maximumListResults}.`);
  }
  return limit;
}

function validateExpiration(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > 604_800) {
    throw invalidParameter("Presigned URL expiration must be an integer from 1 to 604800 seconds.");
  }
}

function isMissingObject(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const fields = error as { name?: unknown; Code?: unknown; code?: unknown };
  return [fields.name, fields.Code, fields.code].some((value) => value === "NoSuchKey" || value === "NoSuchObject" || value === "NotFound");
}
