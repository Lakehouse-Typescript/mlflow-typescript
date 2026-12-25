import { createRequire } from "node:module";
import type { BlobServiceClient, StorageSharedKeyCredential, UserDelegationKey } from "@azure/storage-blob";
import { Buffer } from "node:buffer";
import { Readable } from "node:stream";
import type { FileInfo, MlflowPresignedArtifactUrlResponse, MultipartArtifactUploadOptions, Page } from "./types.js";
import { MlflowError } from "./errors.js";

const require = createRequire(import.meta.url);
function blobSdk(): typeof import("@azure/storage-blob") {
  return require("@azure/storage-blob");
}

const maximumPageSize = 1000;
const maximumDeleteBatchSize = 64;
const defaultUploadChunkSize = 8 * 1024 * 1024;
const maximumSignedUrlExpirationSeconds = 604_800;
const azureRestApiVersion = "2023-11-03";

export interface MlflowAzureArtifactLocation {
  account: string;
  container: string;
  prefix: string;
}

export function parseMlflowAzureArtifactUri(uri: string): MlflowAzureArtifactLocation {
  let location: URL;
  try {
    location = new URL(uri);
  } catch {
    throw new MlflowError(`Artifact URI '${uri}' is not a valid Azure Blob Storage URI.`);
  }
  let container: string;
  try {
    container = decodeURIComponent(location.username);
  } catch {
    throw new MlflowError(`Artifact URI '${uri}' contains invalid Azure URI encoding.`);
  }
  const hostname = location.hostname.toLowerCase();
  const account = hostname.endsWith(".blob.core.windows.net")
    ? hostname.slice(0, -".blob.core.windows.net".length)
    : "";
  if (
    location.protocol !== "wasbs:" ||
    !/^[a-z0-9]{3,24}$/.test(account) ||
    !/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/.test(container) ||
    container.includes("--") ||
    location.password.length > 0 ||
    location.port.length > 0 ||
    location.search.length > 0 ||
    location.hash.length > 0
  ) {
    throw new MlflowError(`Artifact URI '${uri}' must use wasbs://container@account.blob.core.windows.net/path without query parameters.`);
  }
  let prefix: string;
  try {
    prefix = normalizeAzureArtifactPath(decodeURIComponent(location.pathname), true);
  } catch (error) {
    if (error instanceof URIError) throw new MlflowError(`Artifact URI '${uri}' contains invalid Azure URI encoding.`);
    throw error;
  }
  return { account, container, prefix };
}

export function formatMlflowAzureArtifactUri(location: MlflowAzureArtifactLocation): string {
  const prefix = normalizeAzureArtifactPath(location.prefix, true);
  const encodedPrefix = prefix.split("/").map(encodeURIComponent).join("/");
  return `wasbs://${encodeURIComponent(location.container)}@${location.account}.blob.core.windows.net${encodedPrefix.length === 0 ? "" : `/${encodedPrefix}`}`;
}

export class MlflowAzureArtifactRepository {
  readonly account: string;
  readonly containerName: string;
  readonly prefix: string;
  private readonly service: BlobServiceClient;
  private readonly container: ReturnType<BlobServiceClient["getContainerClient"]>;
  private readonly sharedKeyCredential: StorageSharedKeyCredential | undefined;
  private readonly canRequestUserDelegationKey: boolean;
  private delegationKey: UserDelegationKey | undefined;
  private delegationKeyExpiresAt = 0;

  constructor(artifactUri: string) {
    const { BlobServiceClient, StorageSharedKeyCredential } = blobSdk();
    const location = parseMlflowAzureArtifactUri(artifactUri);
    this.account = location.account;
    this.containerName = location.container;
    this.prefix = location.prefix;

    const connectionString = process.env.AZURE_STORAGE_CONNECTION_STRING;
    const accountKey = process.env.AZURE_STORAGE_ACCESS_KEY;
    if (connectionString !== undefined && connectionString.length > 0) {
      const values = parseConnectionString(connectionString);
      const connectionAccount = values.AccountName;
      if (connectionAccount !== undefined && connectionAccount.toLowerCase() !== this.account) {
        throw new MlflowError(`Azure connection string account '${connectionAccount}' does not match artifact URI account '${this.account}'.`);
      }
      this.service = BlobServiceClient.fromConnectionString(connectionString);
      const key = values.AccountKey;
      const keyAccount = connectionAccount ?? this.account;
      this.sharedKeyCredential = key === undefined ? undefined : new StorageSharedKeyCredential(keyAccount, key);
      this.canRequestUserDelegationKey = false;
    } else if (accountKey !== undefined && accountKey.length > 0) {
      this.sharedKeyCredential = new StorageSharedKeyCredential(this.account, accountKey);
      this.service = new BlobServiceClient(`https://${this.account}.blob.core.windows.net`, this.sharedKeyCredential);
      this.canRequestUserDelegationKey = false;
    } else {
      this.sharedKeyCredential = undefined;
      const { DefaultAzureCredential }: typeof import("@azure/identity") = require("@azure/identity");
      this.service = new BlobServiceClient(`https://${this.account}.blob.core.windows.net`, new DefaultAzureCredential());
      this.canRequestUserDelegationKey = true;
    }
    this.container = this.service.getContainerClient(this.containerName);
  }

  get supportsSignedUrls(): boolean {
    return this.sharedKeyCredential !== undefined || this.canRequestUserDelegationKey;
  }

  async list(path = "", pageToken?: string, maxResults = maximumPageSize, signal?: AbortSignal): Promise<Page<FileInfo>> {
    if (!Number.isSafeInteger(maxResults) || maxResults < 1 || maxResults > maximumPageSize) {
      throw new RangeError(`Artifact list maxResults must be an integer from 1 to ${maximumPageSize}.`);
    }
    const relativePath = normalizeAzureArtifactPath(path, true);
    const rootKey = joinAzureArtifactPath(this.prefix, relativePath);
    const listingPrefix = rootKey.length === 0 ? "" : `${rootKey}/`;
    const iterator = this.container.listBlobsByHierarchy("/", { prefix: listingPrefix, ...(signal ? { abortSignal: signal } : {}) }).byPage({
      maxPageSize: maxResults,
      ...(pageToken === undefined ? {} : { continuationToken: pageToken }),
    });
    const response = await iterator.next();
    const segment = response.value?.segment;
    const items: FileInfo[] = [];
    for (const directory of segment?.blobPrefixes ?? []) {
      if (!directory.name.startsWith(listingPrefix)) continue;
      const childPath = directory.name.slice(listingPrefix.length).replace(/\/$/, "");
      if (childPath.length > 0) items.push({ path: joinAzureArtifactPath(relativePath, childPath), is_dir: true });
    }
    for (const blob of segment?.blobItems ?? []) {
      if (!blob.name.startsWith(listingPrefix) || blob.name === listingPrefix || blob.name.endsWith("/")) continue;
      const childPath = blob.name.slice(listingPrefix.length);
      if (childPath.length === 0 || childPath.includes("/")) continue;
      const entry: FileInfo = { path: joinAzureArtifactPath(relativePath, childPath), is_dir: false };
      const size = blob.properties.contentLength;
      if (size !== undefined) entry.file_size = size;
      const modified = blob.properties.lastModified;
      if (modified !== undefined) entry.last_modified = Math.trunc(modified.getTime());
      items.push(entry);
    }
    if (relativePath.length > 0 && items.length === 0 && pageToken === undefined) {
      const markers = [rootKey, `${rootKey}/`];
      const exists = await Promise.all(markers.map(async (key) => await this.container.getBlobClient(key).exists()));
      if (!exists.some(Boolean)) throw missingArtifact(`Azure artifact path '${path}' does not exist.`);
    }
    const continuation = response.value?.continuationToken;
    return { items, ...(continuation === undefined ? {} : { nextPageToken: continuation }) };
  }

  async open(path: string): Promise<Readable> {
    try {
      const response = await this.blobClient(path).download();
      if (response.readableStreamBody === undefined) throw missingArtifact(`Azure artifact '${path}' has no response body.`);
      return Readable.from(response.readableStreamBody as unknown as AsyncIterable<Uint8Array>);
    } catch (error) {
      if (isMissingObject(error)) throw missingArtifact(`Azure artifact '${path}' does not exist.`);
      throw error;
    }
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

  async write(path: string, body: BodyInit | Uint8Array, contentType = "application/octet-stream"): Promise<void> {
    if (body instanceof Uint8Array) {
      if (body.byteLength === 0) {
        await this.blockBlobClient(path).uploadData(body, { blobHTTPHeaders: { blobContentType: contentType } });
        return;
      }
      await this.writeStream(path, Readable.from([body]), contentType);
      return;
    }
    const stream = new Response(body).body;
    if (stream === null || (body instanceof Blob && body.size === 0)) {
      await this.blockBlobClient(path).uploadData(new Uint8Array(), { blobHTTPHeaders: { blobContentType: contentType } });
      return;
    }
    await this.writeStream(path, Readable.from(stream as AsyncIterable<Uint8Array>), contentType);
  }

  async writeStream(path: string, source: Readable, contentType = "application/octet-stream", chunkSize = defaultUploadChunkSize): Promise<void> {
    if (!Number.isSafeInteger(chunkSize) || chunkSize < 1) throw new RangeError("chunkSize must be a positive safe integer.");
    await this.blockBlobClient(path).uploadStream(source, chunkSize, 5, {
      blobHTTPHeaders: { blobContentType: contentType },
    });
  }

  async uploadBlob(path: string, body: Blob, options: MultipartArtifactUploadOptions = {}): Promise<void> {
    if (body.size === 0) {
      await this.blockBlobClient(path).uploadData(new Uint8Array());
      return;
    }
    const requestedChunkSize = options.partSizeBytes ?? defaultUploadChunkSize;
    if (!Number.isSafeInteger(requestedChunkSize) || requestedChunkSize < 1) {
      throw new RangeError("partSizeBytes must be a positive safe integer.");
    }
    const chunkSize = Math.max(requestedChunkSize, Math.ceil(body.size / 50_000));
    await this.writeStream(path, Readable.from(body.stream() as AsyncIterable<Uint8Array>), "application/octet-stream", chunkSize);
  }

  async presignUpload(
    path: string,
    expiration: number,
    contentType = "application/octet-stream",
  ): Promise<MlflowPresignedArtifactUrlResponse> {
    const blobClient = this.blobClient(path);
    const signature = await this.blobSas(blobClient.name, "cw", expiration);
    const url = new URL(blobClient.url);
    url.search = signature;
    return {
      presigned_url: url.toString(),
      headers: [
        { key: "Content-Type", value: contentType },
        { key: "x-ms-blob-type", value: "BlockBlob" },
        { key: "x-ms-version", value: azureRestApiVersion },
      ],
    };
  }

  async presignDownload(path: string, expiration: number): Promise<MlflowPresignedArtifactUrlResponse> {
    validateExpiration(expiration);
    const blobClient = this.blobClient(path);
    let size: number | undefined;
    try {
      const properties = await blobClient.getProperties();
      if (properties.contentLength !== undefined) size = properties.contentLength;
    } catch (error) {
      if (isMissingObject(error)) throw missingArtifact(`Azure artifact '${path}' does not exist.`);
      throw error;
    }
    const signature = await this.blobSas(blobClient.name, "r", expiration);
    const url = new URL(blobClient.url);
    url.search = signature;
    return {
      presigned_url: url.toString(),
      headers: [{ key: "x-ms-version", value: azureRestApiVersion }],
      ...(size === undefined ? {} : { file_size: size }),
    };
  }

  async delete(path: string): Promise<void> {
    const key = this.objectKey(path);
    await this.deleteBlob(key);
    await this.deletePrefix(`${key}/`);
  }

  async deleteAll(): Promise<void> {
    await this.deletePrefix(this.prefix.length === 0 ? "" : `${this.prefix}/`);
  }

  close(): void {
  }

  private blobClient(path: string) {
    return this.container.getBlobClient(this.objectKey(path));
  }

  private blockBlobClient(path: string) {
    return this.container.getBlockBlobClient(this.objectKey(path));
  }

  private objectKey(path: string): string {
    const relativePath = normalizeAzureArtifactPath(path, false);
    return joinAzureArtifactPath(this.prefix, relativePath);
  }

  private async blobSas(blobName: string, permissions: string, expiration: number): Promise<string> {
    validateExpiration(expiration);
    const now = Date.now();
    const startsOn = new Date(now - 60_000);
    const maximumExpiry = startsOn.getTime() + maximumSignedUrlExpirationSeconds * 1000;
    const expiresOn = new Date(Math.min(now + expiration * 1000, maximumExpiry));
    const { BlobSASPermissions, SASProtocol, generateBlobSASQueryParameters } = blobSdk();
    const signatureValues = {
      containerName: this.containerName,
      blobName,
      permissions: BlobSASPermissions.parse(permissions),
      startsOn,
      expiresOn,
      protocol: SASProtocol.Https,
    };
    if (this.sharedKeyCredential !== undefined) {
      return generateBlobSASQueryParameters(signatureValues, this.sharedKeyCredential).toString();
    }
    if (!this.canRequestUserDelegationKey) {
      throw new MlflowError("Azure signed artifact URLs require an account key or an Azure identity with user-delegation-key permission.");
    }
    if (this.delegationKey === undefined || this.delegationKeyExpiresAt < expiresOn.getTime()) {
      this.delegationKey = await this.service.getUserDelegationKey(startsOn, expiresOn);
      this.delegationKeyExpiresAt = expiresOn.getTime();
    }
    return generateBlobSASQueryParameters(signatureValues, this.delegationKey, this.account).toString();
  }

  private async deleteBlob(key: string): Promise<void> {
    try {
      await this.container.getBlobClient(key).deleteIfExists({ deleteSnapshots: "include" });
    } catch (error) {
      if (!isMissingObject(error)) throw error;
    }
  }

  private async deletePrefix(prefix: string): Promise<void> {
    let continuationToken: string | undefined;
    do {
      const iterator = this.container.listBlobsFlat({ prefix }).byPage({
        maxPageSize: maximumPageSize,
        ...(continuationToken === undefined ? {} : { continuationToken }),
      });
      const page = await iterator.next();
      const names: string[] = (page.value?.segment.blobItems ?? []).map((blob: { name: string }) => blob.name);
      continuationToken = page.value?.continuationToken;
      for (let start = 0; start < names.length; start += maximumDeleteBatchSize) {
        await Promise.all(names.slice(start, start + maximumDeleteBatchSize).map(async (name) => await this.deleteBlob(name)));
      }
    } while (continuationToken !== undefined);
  }
}

function parseConnectionString(value: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const part of value.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 1) continue;
    fields[part.slice(0, separator)] = part.slice(separator + 1);
  }
  return fields;
}

function normalizeAzureArtifactPath(value: string, allowRoot: boolean): string {
  if (value.includes("\0")) throw new TypeError("Artifact path contains an invalid character.");
  const segments = value.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
  if ((!allowRoot && segments.length === 0) || segments.some((segment) => segment === "." || segment === "..")) {
    throw new TypeError("Artifact paths must be relative paths without dot segments.");
  }
  return segments.join("/");
}

function joinAzureArtifactPath(...parts: string[]): string {
  return parts.filter((part) => part.length > 0).join("/");
}

function validateExpiration(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximumSignedUrlExpirationSeconds) {
    throw new RangeError("Presigned artifact URL expiration must be an integer from 1 to 604800 seconds.");
  }
}

function isMissingObject(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const record = error as { code?: unknown; statusCode?: unknown; status?: unknown; response?: { status?: unknown } };
  return record.code === "BlobNotFound" || record.code === "ContainerNotFound"
    || record.statusCode === 404 || record.status === 404 || record.response?.status === 404;
}

function missingArtifact(message: string): MlflowError {
  return new MlflowError(message);
}
