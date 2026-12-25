import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, mkdirSync } from "node:fs";
import { mkdir, open, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { checkArtifactToken } from "../artifact-pages.js";
import type { FileInfo } from "../types.js";
import { invalidParameter, missingResource } from "./service-error.js";

export interface MlflowArtifactStore {
  supportsPresignedUploads?: boolean;
  supportsPresignedDownloads?: boolean;
  list(rootKey: string, artifactPath: string, options?: MlflowArtifactListOptions): Promise<MlflowArtifactListPage>;
  read(rootKey: string, artifactPath: string): Promise<Uint8Array>;
  open(rootKey: string, artifactPath: string): Promise<Readable>;
  write(rootKey: string, artifactPath: string, bytes: Uint8Array): Promise<void>;
  writeStream?(rootKey: string, artifactPath: string, source: Readable): Promise<void>;
  writeMultipart(rootKey: string, artifactPath: string, partPaths: string[]): Promise<void>;
  delete(rootKey: string, artifactPath: string): Promise<void>;
  deleteAll?(): Promise<void>;
  presignUpload?(rootKey: string, artifactPath: string, expiresInSeconds: number, contentType?: string): Promise<MlflowPresignedArtifactUrl>;
  presignDownload?(rootKey: string, artifactPath: string, expiresInSeconds: number): Promise<MlflowPresignedArtifactUrl>;
  close?(): Promise<void>;
}

export interface MlflowArtifactListOptions {
  /** Cancel the current request and stop further pages. */
  signal?: AbortSignal;
  pageToken?: string;
  maxResults?: number;
}

export interface MlflowArtifactIterationOptions extends MlflowArtifactListOptions {
  /** Total across all pages. Zero completes without contacting the store. */
  maxItems: number;
}

/** List one directory lazily, checking continuation tokens even on empty pages. */
export async function* iterateArtifacts(
  store: Pick<MlflowArtifactStore, "list">,
  rootKey: string,
  artifactPath: string,
  options: MlflowArtifactIterationOptions,
): AsyncGenerator<FileInfo> {
  const { signal } = options;
  signal?.throwIfAborted();
  let remaining = options.maxItems;
  if (!Number.isSafeInteger(remaining) || remaining < 0) {
    throw new RangeError("maxItems must be a non-negative safe integer.");
  }
  const pageSize = validateArtifactListLimit(options.maxResults);
  let pageToken = options.pageToken;
  const seen = new Set<string>();
  while (remaining > 0) {
    if (pageToken !== undefined) checkArtifactToken(seen, pageToken);
    signal?.throwIfAborted();
    const page = await loadPage(store, rootKey, artifactPath, {
      ...(signal === undefined ? {} : { signal }),
      maxResults: Math.min(pageSize, remaining),
      ...(pageToken === undefined ? {} : { pageToken }),
    });
    for (const file of page.files) {
      signal?.throwIfAborted();
      yield file;
      if (--remaining === 0) return;
    }
    pageToken = page.nextPageToken;
    if (pageToken === undefined || pageToken === "") return;
  }
}

// A custom store can finish after its caller has stopped waiting.
async function loadPage(
  store: Pick<MlflowArtifactStore, "list">,
  rootKey: string,
  artifactPath: string,
  options: MlflowArtifactListOptions,
): Promise<MlflowArtifactListPage> {
  const { signal } = options;
  if (!signal) return store.list(rootKey, artifactPath, options);
  let abort!: () => void;
  const promise = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
  });
  signal.addEventListener("abort", abort, { once: true });
  try {
    return await Promise.race([promise, store.list(rootKey, artifactPath, options)]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export interface MlflowArtifactListPage {
  files: FileInfo[];
  nextPageToken?: string;
}

export interface MlflowPresignedArtifactUrl {
  url: string;
  headers: Array<{ key: string; value: string }>;
  fileSize?: number;
}

export class FileSystemMlflowArtifactStore implements MlflowArtifactStore {
  readonly rootPath: string;

  constructor(rootPath: string) {
    this.rootPath = resolve(rootPath);
    mkdirSync(this.rootPath, { recursive: true });
  }

  async list(
    rootKey: string,
    artifactPath: string,
    options: MlflowArtifactListOptions = {},
  ): Promise<MlflowArtifactListPage> {
    options.signal?.throwIfAborted();
    const normalizedPath = normalizeArtifactSegments(artifactPath, true);
    const { root, target } = await this.targetPath(rootKey, artifactPath, normalizedPath.length === 0);
    let entries;
    try {
      entries = await readdir(target, { withFileTypes: true });
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOTDIR") return { files: [] };
      if (isMissingPath(error)) throw missingResource("Artifact directory", artifactPath);
      throw error;
    }
    const files: FileInfo[] = [];
    for (const entry of entries) {
      options.signal?.throwIfAborted();
      if (entry.isSymbolicLink()) continue;
      const childPath = join(target, entry.name);
      const metadata = await stat(childPath);
      const path = relative(root, childPath).split(sep).join("/");
      const file: FileInfo = { path, is_dir: entry.isDirectory() };
      if (entry.isFile()) file.file_size = metadata.size;
      file.last_modified = Math.trunc(metadata.mtimeMs);
      files.push(file);
    }
    files.sort((left, right) => left.path.localeCompare(right.path));
    const maxResults = validateArtifactListLimit(options.maxResults);
    const offset = readLocalArtifactOffset(options.pageToken);
    const result: MlflowArtifactListPage = { files: files.slice(offset, offset + maxResults) };
    if (offset + maxResults < files.length) result.nextPageToken = String(offset + maxResults);
    return result;
  }

  async read(rootKey: string, artifactPath: string): Promise<Uint8Array> {
    const { target } = await this.targetPath(rootKey, artifactPath, false);
    const metadata = await this.fileMetadata(target, artifactPath);
    if (!metadata.isFile()) throw missingResource("Artifact", artifactPath);
    return new Uint8Array(await readFile(target));
  }

  async open(rootKey: string, artifactPath: string): Promise<Readable> {
    const { target } = await this.targetPath(rootKey, artifactPath, false);
    const metadata = await this.fileMetadata(target, artifactPath);
    if (!metadata.isFile()) throw missingResource("Artifact", artifactPath);
    return createReadStream(target);
  }

  async write(rootKey: string, artifactPath: string, bytes: Uint8Array): Promise<void> {
    const { target } = await this.targetPath(rootKey, artifactPath, false, true);
    await writeFile(target, bytes);
  }

  async writeStream(rootKey: string, artifactPath: string, source: Readable): Promise<void> {
    const { target } = await this.targetPath(rootKey, artifactPath, false, true);
    const temporaryPath = `${target}.upload-${randomUUID()}`;
    try {
      await pipeline(source, createWriteStream(temporaryPath, { flags: "wx" }));
      await rename(temporaryPath, target);
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  async writeMultipart(rootKey: string, artifactPath: string, partPaths: string[]): Promise<void> {
    const { target } = await this.targetPath(rootKey, artifactPath, false, true);
    const temporaryPath = `${target}.multipart-${randomUUID()}`;
    let destination: Awaited<ReturnType<typeof open>> | undefined;
    try {
      destination = await open(temporaryPath, "wx");
      for (const partPath of partPaths) {
        for await (const chunk of createReadStream(partPath)) {
          let offset = 0;
          while (offset < chunk.byteLength) {
            const { bytesWritten } = await destination.write(chunk, offset, chunk.byteLength - offset);
            if (bytesWritten === 0) throw new Error("Artifact part could not be appended to the destination file.");
            offset += bytesWritten;
          }
        }
      }
      await destination.sync();
      await destination.close();
      destination = undefined;
      await rename(temporaryPath, target);
    } catch (error) {
      if (destination !== undefined) await destination.close().catch(() => undefined);
      await rm(temporaryPath, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  async delete(rootKey: string, artifactPath: string): Promise<void> {
    const { target } = await this.targetPath(rootKey, artifactPath, false);
    await rm(target, { recursive: true, force: false });
  }

  async deleteAll(): Promise<void> {
    await rm(this.rootPath, { recursive: true, force: true });
  }

  private async targetPath(
    rootKey: string,
    artifactPath: string,
    allowRoot: boolean,
    createParents = false,
  ): Promise<{ root: string; target: string }> {
    const rootSegments = normalizeArtifactSegments(rootKey, true);
    const pathSegments = normalizeArtifactSegments(artifactPath, allowRoot);
    const root = resolve(this.rootPath, ...rootSegments);
    const target = resolve(root, ...pathSegments);
    const rootPrefix = `${root}${sep}`;
    if (target !== root && !target.startsWith(rootPrefix)) {
      throw invalidParameter("Artifact path escapes its run directory.");
    }
    if (createParents) await this.ensureDirectoryInsideStorageRoot(root);
    try {
      await this.assertInsideRoot(root, root);
    } catch (error) {
      if (isMissingPath(error)) throw missingResource("Artifact directory", artifactPath);
      throw error;
    }

    if (allowRoot && pathSegments.length > 0) {
      try {
        const metadata = await stat(target);
        if (!metadata.isDirectory()) throw invalidParameter("Artifact path is not a directory.");
      } catch (error) {
        if (isMissingPath(error)) throw missingResource("Artifact directory", artifactPath);
        throw error;
      }
      await this.assertInsideRoot(root, target);
    } else if (!allowRoot) {
      if (createParents) {
        await this.ensureDirectoryInsideStorageRoot(dirname(target));
        await this.assertInsideRoot(root, dirname(target));
      }
      try {
        await this.assertInsideRoot(root, target);
      } catch (error) {
        if (!isMissingPath(error)) throw error;
      }
    }
    return { root, target };
  }

  private async fileMetadata(path: string, artifactPath: string): Promise<Awaited<ReturnType<typeof stat>>> {
    try {
      return await stat(path);
    } catch (error) {
      if (isMissingPath(error)) throw missingResource("Artifact", artifactPath);
      throw error;
    }
  }

  private async assertInsideRoot(root: string, path: string): Promise<void> {
    const [realArtifactRoot, realBase, realPath] = await Promise.all([
      realpath(this.rootPath),
      realpath(root),
      realpath(path),
    ]);
    const expectedBase = resolve(realArtifactRoot, relative(this.rootPath, root));
    if (realBase !== expectedBase) {
      throw invalidParameter("Artifact run directory does not match its configured location.");
    }
    if (realPath !== realBase && !realPath.startsWith(`${realBase}${sep}`)) {
      throw invalidParameter("Artifact path resolves outside its run directory.");
    }
  }

  private async ensureDirectoryInsideStorageRoot(path: string): Promise<void> {
    const relativePath = relative(this.rootPath, path);
    if (relativePath === ".." || relativePath.startsWith(`..${sep}`) || relativePath.startsWith(sep)) {
      throw invalidParameter("Artifact path escapes its configured storage root.");
    }
    let current = this.rootPath;
    for (const segment of relativePath.split(sep).filter((value) => value.length > 0)) {
      await this.assertInsideRoot(this.rootPath, current);
      const next = join(current, segment);
      try {
        await mkdir(next);
      } catch (error) {
        if (!isAlreadyExistsPath(error)) throw error;
      }
      await this.assertInsideRoot(this.rootPath, next);
      if (!(await stat(next)).isDirectory()) throw invalidParameter("Artifact path component is not a directory.");
      current = next;
    }
  }
}

export function normalizeArtifactPath(value: string, allowRoot = false): string {
  return normalizeArtifactSegments(value, allowRoot).join("/");
}

function normalizeArtifactSegments(value: string, allowRoot: boolean): string[] {
  if (value.includes("\0")) throw invalidParameter("Artifact path contains an invalid character.");
  const segments = value.replaceAll("\\", "/").split("/").filter((segment) => segment.length > 0);
  if ((!allowRoot && segments.length === 0) || segments.some((segment) => segment === "." || segment === "..")) {
    throw invalidParameter("Artifact paths must be relative paths without dot segments.");
  }
  return segments;
}

function isMissingPath(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code: unknown }).code === "ENOENT";
}

function isAlreadyExistsPath(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code: unknown }).code === "EEXIST";
}

function validateArtifactListLimit(value: number | undefined): number {
  const limit = value ?? 1000;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
    throw invalidParameter("Artifact list maxResults must be an integer from 1 to 1000.");
  }
  return limit;
}

function readLocalArtifactOffset(token: string | undefined): number {
  if (token === undefined || token.length === 0) return 0;
  const offset = Number(token);
  if (!Number.isSafeInteger(offset) || offset < 0) throw invalidParameter("Artifact page_token is invalid.");
  return offset;
}

