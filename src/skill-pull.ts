import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, posix, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { inflateRawSync } from "node:zlib";
import { extract, list } from "tar";
import { MlflowError } from "./errors.js";
import type { ExternalRequestOptions } from "./http.js";
import type { FileInfo, MlflowSkillVersion, PullMlflowSkillOptions } from "./types.js";

const defaultMaximumContentBytes = 25 * 1024 * 1024;
const maximumArchiveEntries = 10_000;
const maximumPathDepth = 128;
const maximumPathBytes = 4_096;
const maximumPathSegmentBytes = 255;
const maximumArchiveMetadataBytes = 1024 * 1024;
const maximumOciLayers = 256;
const maximumOciManifestBytes = 4 * 1024 * 1024;
const maximumOciDecompressionRatio = 1_000;
const defaultRemoteRequestTimeoutMs = 60_000;
const invalidWindowsCharacters = /[<>"|?*:\\]/;
const windowsReservedNames = new Set([
  "CON", "PRN", "AUX", "NUL",
  ...Array.from({ length: 9 }, (_, index) => `COM${index + 1}`),
  ...Array.from({ length: 9 }, (_, index) => `LPT${index + 1}`),
]);
const execFileAsync = promisify(execFile);

export interface ParsedSkillUri {
  name: string;
  organization: string;
  version?: number;
  alias?: string;
}

export interface SkillPullDependencies {
  requestExternal(url: string, options: ExternalRequestOptions): Promise<Response>;
  listArtifacts(source: string, path: string, pageToken?: string): Promise<{ files: FileInfo[]; next_page_token?: string }>;
  downloadArtifact(source: string, path: string): Promise<Response>;
}

export function parseSkillUri(value: string): ParsedSkillUri {
  if (typeof value !== "string" || !value.startsWith("skills:/") || /[?#%\\]/.test(value)) {
    throw new MlflowError("Skill URI must use the form skills:/name, skills:/name/version, or skills:/name@alias.");
  }
  const parts = value.slice("skills:/".length).split("/");
  let organization = "";
  if (parts[0]?.startsWith("@")) {
    organization = parts.shift()!.slice(1);
    if (parts.length < 1 || !/^[a-z0-9]+(?:[-.][a-z0-9]+)*$/.test(organization) || organization.length > 64) {
      throw new MlflowError("Skill URI contains an invalid organization.");
    }
  }
  if (parts.length < 1 || parts.length > 2 || parts.some((part) => part.length === 0)) {
    throw new MlflowError("Skill URI has an invalid path.");
  }
  const identity = parts[0]!;
  const aliasSeparator = identity.indexOf("@");
  const name = aliasSeparator < 0 ? identity : identity.slice(0, aliasSeparator);
  const alias = aliasSeparator < 0 ? undefined : identity.slice(aliasSeparator + 1);
  if (name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
    throw new MlflowError("Skill URI contains an invalid name.");
  }
  if (alias !== undefined && (Buffer.byteLength(alias, "utf8") > 255 || !/^[\p{L}\p{N}_-]+$/u.test(alias))) {
    throw new MlflowError("Skill URI contains an invalid alias.");
  }
  if (parts.length === 2 && alias !== undefined) throw new MlflowError("Skill URI cannot select both an alias and a version.");
  if (parts.length === 2) {
    const encodedVersion = parts[1]!;
    if (!/^[1-9][0-9]*$/.test(encodedVersion)) throw new MlflowError("Skill URI version must be a positive integer without leading zeros.");
    const version = Number(encodedVersion);
    if (!Number.isSafeInteger(version) || version > 2_147_483_647) throw new MlflowError("Skill URI version exceeds the supported range.");
    return { name, organization, version };
  }
  return { name, organization, ...(alias === undefined ? {} : { alias }) };
}

export async function pullSkillContent(
  version: MlflowSkillVersion,
  destination: string,
  options: PullMlflowSkillOptions,
  dependencies: SkillPullDependencies,
): Promise<string> {
  const maximumContentBytes = options.maxContentBytes ?? defaultMaximumContentBytes;
  if (!Number.isSafeInteger(maximumContentBytes) || maximumContentBytes < 1) {
    throw new RangeError("maxContentBytes must be a positive safe integer.");
  }
  if (version.status === "deleted") throw new MlflowError(`Skill version '${version.name}/${version.version}' has been deleted and cannot be pulled.`);
  if (version.source_type === null || version.source === null || version.source.length === 0) {
    throw new MlflowError(`Skill version '${version.name}/${version.version}' has no fetchable source.`);
  }
  if (version.digest !== null && !/^[0-9a-f]{64}$/.test(version.digest)) {
    throw new MlflowError(`Skill version '${version.name}/${version.version}' has an invalid content digest.`);
  }

  const targetPath = resolve(destination);
  if (targetPath === dirname(targetPath) || basename(targetPath) === "..") {
    throw new MlflowError("Skill destination must name a directory below the filesystem root.");
  }
  const targetExists = await validateDestination(targetPath);
  const createdParents = await createMissingParents(dirname(targetPath));
  let staging: string | undefined;
  let published = false;
  try {
    staging = await mkdtemp(join(dirname(targetPath), ".mlflow-skill-pull-"));
    const contentPath = join(staging, "content");
    await mkdir(contentPath);
    const subpath = normalizeSubpath(version.subpath);
    switch (version.source_type) {
      case "git":
        await fetchGitSource(version.source, version.ref, subpath, contentPath, staging, maximumContentBytes);
        break;
      case "zip":
        await fetchZipSource(version.source, subpath, contentPath, staging, maximumContentBytes, dependencies);
        break;
      case "oci":
        await fetchOciSource(version.source, subpath, contentPath, staging, maximumContentBytes, dependencies);
        break;
      case "mlflow":
        await fetchMlflowArtifacts(version.source, subpath, contentPath, maximumContentBytes, dependencies);
        break;
      default:
        throw new MlflowError(`Skill source type '${String(version.source_type)}' cannot be pulled.`);
    }

    const tree = await inspectTree(contentPath, maximumContentBytes);
    if (tree.files.length === 0) throw new MlflowError("Fetched Skill content contains no files.");
    if (version.digest !== null && tree.digest !== version.digest) {
      throw new MlflowError(
        `Skill version '${version.name}/${version.version}' content digest does not match the registered digest (received ${tree.digest}).`,
      );
    }
    await publishDirectory(contentPath, targetPath, targetExists);
    published = true;
    return targetPath;
  } finally {
    if (staging !== undefined) await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    if (!published) await removeEmptyDirectories(createdParents);
  }
}

interface SkillFile {
  path: string;
  localPath: string;
  size: number;
}

interface InspectedTree {
  files: SkillFile[];
  digest: string;
}

async function inspectTree(root: string, maximumContentBytes: number): Promise<InspectedTree> {
  const files: SkillFile[] = [];
  const layout = new PathLayout();
  let totalBytes = 0;
  const visit = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const localPath = join(directory, entry.name);
      const path = relativePath(root, localPath);
      const info = await lstat(localPath);
      if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) {
        throw new MlflowError(`Skill content contains a non-regular entry at '${path}'.`);
      }
      const normalized = layout.add(path, info.isDirectory());
      if (info.isDirectory()) {
        await visit(localPath);
        continue;
      }
      if (normalized === undefined) throw new MlflowError("A Skill file must have a relative path.");
      totalBytes += info.size;
      if (!Number.isSafeInteger(info.size) || totalBytes > maximumContentBytes) {
        throw new MlflowError(`Skill content exceeds the ${maximumContentBytes}-byte size limit.`);
      }
      files.push({ path: normalized, localPath, size: info.size });
    }
  };
  await visit(root);
  files.sort((left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)));
  const digest = createHash("sha256");
  for (const file of files) {
    const pathBytes = Buffer.from(file.path, "utf8");
    updateLength(digest, pathBytes.byteLength);
    digest.update(pathBytes);
    updateLength(digest, file.size);
    const fileHandle = await open(file.localPath, "r");
    try {
      const buffer = Buffer.allocUnsafe(64 * 1024);
      let read = 0;
      while (true) {
        const result = await fileHandle.read(buffer, 0, buffer.byteLength, null);
        if (result.bytesRead === 0) break;
        read += result.bytesRead;
        digest.update(buffer.subarray(0, result.bytesRead));
      }
      if (read !== file.size) throw new MlflowError(`Skill file '${file.path}' changed while being read.`);
    } finally {
      await fileHandle.close();
    }
  }
  return { files, digest: digest.digest("hex") };
}

function updateLength(digest: ReturnType<typeof createHash>, value: number): void {
  const encoded = Buffer.alloc(8);
  encoded.writeBigUInt64BE(BigInt(value));
  digest.update(encoded);
}

function relativePath(root: string, path: string): string {
  return importPathRelative(root, path).split(sep).join("/");
}

function importPathRelative(root: string, path: string): string {
  const rootPrefix = root.endsWith(sep) ? root : `${root}${sep}`;
  return path.startsWith(rootPrefix) ? path.slice(rootPrefix.length) : "";
}

async function validateDestination(path: string): Promise<boolean> {
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    if (isMissingPath(error)) return false;
    throw new MlflowError(`Cannot inspect Skill destination '${path}'.`);
  }
  if (info.isSymbolicLink()) throw new MlflowError(`Skill destination '${path}' is a symbolic link.`);
  if (!info.isDirectory()) throw new MlflowError(`Skill destination '${path}' exists and is not a directory.`);
  if ((await readdir(path)).length > 0) throw new MlflowError(`Skill destination '${path}' must be empty.`);
  return true;
}

async function createMissingParents(path: string): Promise<string[]> {
  const missing: string[] = [];
  let current = path;
  while (true) {
    try {
      const info = await stat(current);
      if (!info.isDirectory()) throw new MlflowError(`Skill destination parent '${current}' is not a directory.`);
      break;
    } catch (error) {
      if (!isMissingPath(error)) throw error;
      missing.push(current);
      const parent = dirname(current);
      if (parent === current) throw new MlflowError(`Cannot create Skill destination parent '${path}'.`);
      current = parent;
    }
  }
  const created: string[] = [];
  try {
    for (const directory of missing.reverse()) {
      await mkdir(directory);
      created.push(directory);
    }
    return created.reverse();
  } catch (error) {
    await removeEmptyDirectories(created.reverse());
    throw error;
  }
}

async function removeEmptyDirectories(paths: string[]): Promise<void> {
  for (const path of paths) {
    try {
      await rm(path, { recursive: false });
    } catch {
      return;
    }
  }
}

async function publishDirectory(source: string, destination: string, destinationExists: boolean): Promise<void> {
  if (!destinationExists) {
    await rename(source, destination);
    return;
  }
  const backup = join(dirname(destination), `.mlflow-skill-empty-${randomUUID()}`);
  await rename(destination, backup);
  try {
    if ((await readdir(backup)).length > 0) {
      await rename(backup, destination);
      throw new MlflowError(`Skill destination '${destination}' changed while content was being fetched.`);
    }
    await rename(source, destination);
  } catch (error) {
    try {
      await lstat(backup);
      await rename(backup, destination);
    } catch {
      // Preserve the original publication error.
    }
    throw error;
  }
  await rm(backup, { recursive: true, force: true }).catch(() => undefined);
}

function normalizeSubpath(value: string | null): string | undefined {
  if (value === null) return undefined;
  const normalized = posix.normalize(value.replaceAll("\\", "/")).replace(/^\.\//, "");
  if (normalized === "." || normalized === "") return undefined;
  if (normalized.startsWith("/") || normalized === ".." || normalized.startsWith("../")) {
    throw new MlflowError("Skill source subpath must stay inside the source directory.");
  }
  return new PathLayout().add(normalized, true)!;
}

function isWithinSubpath(path: string, prefix: string | undefined): boolean {
  return prefix === undefined || path === prefix || path.startsWith(`${prefix}/`);
}

function pathWithinSubpath(path: string, prefix: string | undefined): string | undefined {
  if (!isWithinSubpath(path, prefix)) return undefined;
  if (prefix === undefined) return path;
  return path === prefix ? "" : path.slice(prefix.length + 1);
}

class PathLayout {
  private readonly canonicalPaths = new Map<string, string>();
  private readonly foldedPaths = new Map<string, string>();
  private readonly files = new Set<string>();
  private readonly directories = new Set<string>();

  add(rawPath: string, isDirectory: boolean): string | undefined {
    if (rawPath === "" || rawPath === "." || rawPath === "./") {
      if (isDirectory) return undefined;
      throw new MlflowError("A Skill file must have a relative path.");
    }
    const value = rawPath.startsWith("./") ? rawPath.slice(2) : rawPath;
    const pathValue = isDirectory ? value.replace(/\/$/, "") : value;
    if (
      pathValue.length === 0
      || pathValue.startsWith("/")
      || pathValue.includes("\\")
      || pathValue.includes("\0")
    ) throw new MlflowError(`Skill path '${rawPath}' must be relative and use forward slashes.`);
    const parts = pathValue.split("/");
    if (parts.length > maximumPathDepth || parts.some((part) => part.length === 0)) {
      throw new MlflowError(`Skill path '${rawPath}' has an invalid depth or empty segment.`);
    }
    if (Math.max(Buffer.byteLength(pathValue), Buffer.byteLength(pathValue.normalize("NFC"))) > maximumPathBytes) {
      throw new MlflowError(`Skill path '${rawPath}' exceeds ${maximumPathBytes} UTF-8 bytes.`);
    }
    for (const part of parts) this.validateSegment(part, rawPath);
    const path = parts.join("/");
    for (let depth = 1; depth < parts.length; depth += 1) this.registerDirectory(parts.slice(0, depth).join("/"), rawPath);
    if (isDirectory) {
      this.registerDirectory(path, rawPath);
      return path;
    }
    if (this.directories.has(path) || this.files.has(path)) {
      throw new MlflowError(`Skill path '${rawPath}' conflicts with an existing entry.`);
    }
    const normalized = this.registerCanonical(path, rawPath);
    this.files.add(path);
    return normalized;
  }

  private registerDirectory(path: string, rawPath: string): void {
    if (this.directories.has(path)) return;
    if (this.files.has(path)) throw new MlflowError(`Skill path '${rawPath}' uses '${path}' as a directory and a file.`);
    this.registerCanonical(path, rawPath);
    this.directories.add(path);
  }

  private registerCanonical(path: string, rawPath: string): string {
    const normalized = path.normalize("NFC");
    const previousNormalized = this.canonicalPaths.get(normalized);
    if (previousNormalized !== undefined && previousNormalized !== path) {
      throw new MlflowError(`Skill paths '${previousNormalized}' and '${rawPath}' normalize to the same path.`);
    }
    if (previousNormalized === undefined && this.canonicalPaths.size >= maximumArchiveEntries) {
      throw new MlflowError(`Skill content may contain at most ${maximumArchiveEntries} files and directories.`);
    }
    const folded = normalized.toLocaleLowerCase("und");
    const previousFolded = this.foldedPaths.get(folded);
    if (previousFolded !== undefined && previousFolded !== path) {
      throw new MlflowError(`Skill paths '${previousFolded}' and '${rawPath}' differ only by letter case.`);
    }
    this.canonicalPaths.set(normalized, path);
    this.foldedPaths.set(folded, path);
    return normalized;
  }

  private validateSegment(segment: string, fullPath: string): void {
    if (
      segment === "."
      || segment === ".."
      || invalidWindowsCharacters.test(segment)
      || segment.endsWith(" ")
      || segment.endsWith(".")
      || /[\x00-\x1f\x7f]/.test(segment)
      || /[%?#]/.test(segment)
    ) throw new MlflowError(`Skill path '${fullPath}' contains an unsupported name.`);
    if (Math.max(Buffer.byteLength(segment), Buffer.byteLength(segment.normalize("NFC"))) > maximumPathSegmentBytes) {
      throw new MlflowError(`Skill path '${fullPath}' has a segment longer than ${maximumPathSegmentBytes} UTF-8 bytes.`);
    }
    if (windowsReservedNames.has(segment.split(".", 1)[0]!.toUpperCase())) {
      throw new MlflowError(`Skill path '${fullPath}' uses a reserved Windows device name.`);
    }
  }
}

async function fetchGitSource(
  source: string,
  ref: string | null,
  subpath: string | undefined,
  destination: string,
  scratch: string,
  maximumContentBytes: number,
): Promise<void> {
  validateGitRemote(source);
  const repositoryPath = join(scratch, "git-source");
  const noHooksPath = join(scratch, "git-no-hooks");
  await mkdir(noHooksPath);
  const environment = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.hooksPath",
    GIT_CONFIG_VALUE_0: noHooksPath,
  };
  try {
    await runGit(["init", "--quiet", repositoryPath], environment, 1_000_000);
    await runGit(["-C", repositoryPath, "remote", "add", "origin", source], environment, 1_000_000);
    await runGit([
      "-C", repositoryPath, "fetch", "--quiet", "--depth=1", "--filter=blob:none", "origin", "--", ref ?? "HEAD",
    ], environment, 4_000_000, 600_000);
    const { stdout } = await execFileAsync("git", ["-C", repositoryPath, "ls-tree", "-r", "-z", "FETCH_HEAD"], {
      encoding: "buffer",
      maxBuffer: 64 * 1024 * 1024,
      timeout: 60_000,
      env: environment,
    });
    const records = splitNullTerminated(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout as string));
    const layout = new PathLayout();
    let totalBytes = 0;
    for (const record of records) {
      const tab = record.indexOf(0x09);
      if (tab < 0) throw new MlflowError("Git source returned an invalid tree entry.");
      const metadata = record.subarray(0, tab).toString("ascii").split(" ");
      const path = decodeUtf8(record.subarray(tab + 1), "Git source path");
      const [mode, type, objectId] = metadata;
      if (objectId === undefined || mode === undefined || type === undefined) throw new MlflowError("Git source returned an invalid tree entry.");
      const selected = pathWithinSubpath(path.normalize("NFC"), subpath);
      if (selected === undefined) continue;
      if (type === "commit" || mode === "160000") throw new MlflowError(`Git source contains an unsupported submodule at '${path}'.`);
      if (type !== "blob") continue;
      if (mode === "120000") throw new MlflowError(`Git source contains a symbolic link at '${path}'.`);
      if (mode !== "100644" && mode !== "100755") throw new MlflowError(`Git source contains an unsupported file at '${path}'.`);
      const normalized = layout.add(selected, false);
      if (normalized === undefined) throw new MlflowError("Git source contains a file without a relative path.");
      const remaining = maximumContentBytes - totalBytes;
      if (remaining <= 0) throw new MlflowError(`Git Skill content exceeds the ${maximumContentBytes}-byte size limit.`);
      let blob: Buffer;
      try {
        const result = await execFileAsync("git", ["-C", repositoryPath, "cat-file", "blob", objectId], {
          encoding: "buffer",
          maxBuffer: remaining + 1,
          timeout: 600_000,
          env: environment,
        });
        blob = Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.from(result.stdout as string);
      } catch {
        throw new MlflowError(`Could not read Git Skill file '${path}'.`);
      }
      totalBytes += blob.byteLength;
      if (totalBytes > maximumContentBytes) throw new MlflowError(`Git Skill content exceeds the ${maximumContentBytes}-byte size limit.`);
      const target = join(destination, ...normalized.split("/"));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, blob, { flag: "wx" });
      if (mode === "100755") await chmod(target, 0o755);
    }
  } catch (error) {
    if (error instanceof MlflowError) throw error;
    throw new MlflowError("Could not fetch registered Git Skill content.");
  }
}

function validateGitRemote(source: string): void {
  if (source !== source.trim() || /[\x00-\x20\x7f]/.test(source) || source.includes("::")
    || source.startsWith("-") || source.startsWith("/") || source.startsWith("./") || source.startsWith("../")
    || /^file:/i.test(source)) {
    throw new MlflowError("Git Skill sources must use a remote repository URL.");
  }
  if (source.includes("://")) {
    let url: URL;
    try {
      url = new URL(source);
    } catch {
      throw new MlflowError("Git Skill sources must use a remote repository URL.");
    }
    if (!["https:", "http:", "ssh:", "git:"].includes(url.protocol) || url.hostname.length === 0) {
      throw new MlflowError("Git Skill sources must use a remote repository URL.");
    }
    return;
  }
  try {
    const url = new URL(source);
    if (!["https:", "http:", "ssh:", "git:"].includes(url.protocol) || url.hostname.length === 0) {
      throw new Error("unsupported");
    }
    return;
  } catch {
    if (!/^(?:[^\s/@:]+@)?[A-Za-z0-9.-]+:[^\s]+$/.test(source)) {
      throw new MlflowError("Git Skill sources must use a remote repository URL.");
    }
  }
}

async function runGit(args: string[], env: NodeJS.ProcessEnv, maxBuffer: number, timeout = 60_000): Promise<void> {
  try {
    await execFileAsync("git", args, { encoding: "buffer", maxBuffer, timeout, env });
  } catch {
    throw new MlflowError("Could not fetch registered Git Skill content.");
  }
}

function splitNullTerminated(bytes: Buffer): Buffer[] {
  const records: Buffer[] = [];
  let start = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    if (bytes[index] !== 0) continue;
    records.push(bytes.subarray(start, index));
    start = index + 1;
  }
  if (start !== bytes.length) throw new MlflowError("Git source returned an incomplete tree listing.");
  return records.filter((record) => record.length > 0);
}

function decodeUtf8(value: Buffer, what: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(value);
  } catch {
    throw new MlflowError(`${what} is not valid UTF-8.`);
  }
}

async function fetchZipSource(
  source: string,
  subpath: string | undefined,
  destination: string,
  scratch: string,
  maximumContentBytes: number,
  dependencies: SkillPullDependencies,
): Promise<void> {
  const url = validatePublicZipUrl(source);
  const response = await fetchWithoutCredentials(url, dependencies);
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new MlflowError(`ZIP Skill source returned HTTP ${response.status}.`);
  }
  const archivePath = join(scratch, "source.zip");
  await writeResponseToFile(response, archivePath, maximumContentBytes);
  await extractZipArchive(archivePath, destination, subpath, maximumContentBytes);
}

function validatePublicZipUrl(source: string): URL {
  let url: URL;
  try {
    url = new URL(source);
  } catch {
    throw new MlflowError("ZIP Skill sources must use a public HTTP or HTTPS URL.");
  }
  if (source !== source.trim() || /[\x00-\x20\x7f]/.test(source) || url.hash.length > 0
    || !["http:", "https:"].includes(url.protocol) || url.username.length > 0 || url.password.length > 0) {
    throw new MlflowError("ZIP Skill sources must use a public HTTP or HTTPS URL without credentials.");
  }
  for (const key of url.searchParams.keys()) {
    if (/(?:auth|token|password|secret|signature|credential|api[_-]?key)/i.test(key)) {
      throw new MlflowError("ZIP Skill source URLs must not contain credentials in the query string.");
    }
  }
  return url;
}

async function fetchWithoutCredentials(url: URL, dependencies: SkillPullDependencies): Promise<Response> {
  let current = url;
  for (let redirectCount = 0; redirectCount <= 10; redirectCount += 1) {
    let response: Response;
    try {
      response = await dependencies.requestExternal(current.toString(), {
        method: "GET",
        redirect: "manual",
        timeoutMs: defaultRemoteRequestTimeoutMs,
      });
    } catch {
      throw new MlflowError("Could not fetch the public ZIP Skill source.");
    }
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get("location");
    await response.body?.cancel().catch(() => undefined);
    if (location === null || redirectCount === 10) throw new MlflowError("ZIP Skill source returned an invalid redirect.");
    current = new URL(location, current);
    if (!["http:", "https:"].includes(current.protocol) || current.username.length > 0 || current.password.length > 0) {
      throw new MlflowError("ZIP Skill source redirected to an invalid URL.");
    }
  }
  throw new MlflowError("ZIP Skill source returned too many redirects.");
}

async function writeResponseToFile(response: Response, target: string, maximumBytes: number): Promise<number> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maximumBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new MlflowError(`Source download exceeds the ${maximumBytes}-byte size limit.`);
  }
  if (response.body === null) throw new MlflowError("Source returned an empty response body.");
  let totalBytes = 0;
  const output = createWriteStream(target, { flags: "wx" });
  try {
    const source = Readable.fromWeb(response.body as import("node:stream/web").ReadableStream);
    const limiter = async function* () {
      for await (const chunk of source) {
        const bytes = Buffer.from(chunk as Uint8Array);
        totalBytes += bytes.byteLength;
        if (totalBytes > maximumBytes) throw new MlflowError(`Source download exceeds the ${maximumBytes}-byte size limit.`);
        yield bytes;
      }
    };
    await pipeline(Readable.from(limiter()), output);
    return totalBytes;
  } catch (error) {
    await rm(target, { force: true }).catch(() => undefined);
    if (error instanceof MlflowError) throw error;
    throw new MlflowError("Could not read source download.");
  }
}

interface ZipEntry {
  path: string;
  rawPath: string;
  flags: number;
  isDirectory: boolean;
  compressedSize: number;
  uncompressedSize: number;
  compressionMethod: number;
  crc: number;
  localHeaderOffset: number;
  executable: boolean;
}

async function extractZipArchive(
  archivePath: string,
  destination: string,
  subpath: string | undefined,
  maximumContentBytes: number,
): Promise<void> {
  const archive = await readFile(archivePath);
  const { entries, data, centralOffset } = parseZipDirectory(archive, maximumContentBytes);
  let extractedBytes = 0;
  for (const entry of entries) {
    const selectedPath = pathWithinSubpath(entry.path, subpath);
    if (selectedPath === undefined) continue;
    if (selectedPath.length === 0) {
      if (entry.isDirectory) continue;
      throw new MlflowError("ZIP Skill source subpath must identify a directory.");
    }
    const outputPath = join(destination, ...selectedPath.split("/"));
    if (entry.isDirectory) {
      await mkdir(outputPath, { recursive: true });
      continue;
    }
    const localHeader = entry.localHeaderOffset;
    if (localHeader + 30 > centralOffset || data.readUInt32LE(localHeader) !== 0x04034b50) {
      throw new MlflowError(`ZIP entry '${entry.path}' has an invalid local header.`);
    }
    const localNameLength = data.readUInt16LE(localHeader + 26);
    const localExtraLength = data.readUInt16LE(localHeader + 28);
    const contentStart = localHeader + 30 + localNameLength + localExtraLength;
    const contentEnd = contentStart + entry.compressedSize;
    if (contentEnd > centralOffset) throw new MlflowError(`ZIP entry '${entry.path}' is truncated.`);
    const localName = decodeUtf8(data.subarray(localHeader + 30, localHeader + 30 + localNameLength), "ZIP source path");
    const localMethod = data.readUInt16LE(localHeader + 8);
    if (localName !== entry.rawPath && localName.replace(/\/$/, "") !== entry.rawPath) {
      throw new MlflowError(`ZIP entry '${entry.path}' has a mismatched local file name.`);
    }
    const localFlags = data.readUInt16LE(localHeader + 6);
    if (localMethod !== entry.compressionMethod || (localFlags & 0x2041) !== 0
      || (localFlags & 0x808) !== (entry.flags & 0x808)) {
      throw new MlflowError(`ZIP entry '${entry.path}' has invalid local metadata.`);
    }
    const compressed = data.subarray(contentStart, contentEnd);
    let bytes: Buffer;
    try {
      if (entry.compressionMethod === 0) bytes = Buffer.from(compressed);
      else bytes = inflateRawSync(compressed, { maxOutputLength: maximumContentBytes + 1 });
    } catch {
      throw new MlflowError(`ZIP entry '${entry.path}' could not be decompressed.`);
    }
    if (bytes.byteLength !== entry.uncompressedSize || crc32(bytes) !== entry.crc) {
      throw new MlflowError(`ZIP entry '${entry.path}' failed its integrity check.`);
    }
    extractedBytes += bytes.byteLength;
    if (extractedBytes > maximumContentBytes) throw new MlflowError(`ZIP Skill content exceeds the ${maximumContentBytes}-byte size limit.`);
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, bytes, { flag: "wx" });
    if (entry.executable) await chmod(outputPath, 0o755);
  }
}

function parseZipDirectory(
  archive: Buffer,
  maximumContentBytes: number,
): { entries: ZipEntry[]; data: Buffer; centralOffset: number } {
  const searchStart = Math.max(0, archive.length - 22 - 65_535);
  let endOffset = -1;
  for (let index = archive.length - 22; index >= searchStart; index -= 1) {
    if (archive.readUInt32LE(index) === 0x06054b50) {
      endOffset = index;
      break;
    }
  }
  if (endOffset < 0 || endOffset + 22 > archive.length) throw new MlflowError("ZIP source has no valid end-of-directory record.");
  const diskNumber = archive.readUInt16LE(endOffset + 4);
  const centralDisk = archive.readUInt16LE(endOffset + 6);
  const entriesOnDisk = archive.readUInt16LE(endOffset + 8);
  const entryCount = archive.readUInt16LE(endOffset + 10);
  const centralSize = archive.readUInt32LE(endOffset + 12);
  const centralOffset = archive.readUInt32LE(endOffset + 16);
  const commentLength = archive.readUInt16LE(endOffset + 20);
  if (diskNumber !== 0 || centralDisk !== 0 || entriesOnDisk !== entryCount || entryCount === 0xffff
    || centralSize === 0xffffffff || centralOffset === 0xffffffff || endOffset + 22 + commentLength !== archive.length) {
    throw new MlflowError("ZIP source uses an unsupported or malformed archive layout.");
  }
  if (entryCount > maximumArchiveEntries || centralOffset + centralSize > endOffset) {
    throw new MlflowError("ZIP source has an invalid central directory.");
  }
  const entries: ZipEntry[] = [];
  const layout = new PathLayout();
  let totalUncompressed = 0;
  let offset = centralOffset;
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > archive.length || archive.readUInt32LE(offset) !== 0x02014b50) {
      throw new MlflowError("ZIP source contains an invalid central directory entry.");
    }
    const madeBy = archive.readUInt16LE(offset + 4);
    const flags = archive.readUInt16LE(offset + 8);
    const compressionMethod = archive.readUInt16LE(offset + 10);
    const crc = archive.readUInt32LE(offset + 16);
    const compressedSize = archive.readUInt32LE(offset + 20);
    const uncompressedSize = archive.readUInt32LE(offset + 24);
    const nameLength = archive.readUInt16LE(offset + 28);
    const extraLength = archive.readUInt16LE(offset + 30);
    const commentLength = archive.readUInt16LE(offset + 32);
    const externalAttributes = archive.readUInt32LE(offset + 38);
    const localHeaderOffset = archive.readUInt32LE(offset + 42);
    const end = offset + 46 + nameLength + extraLength + commentLength;
    if (end > archive.length || nameLength === 0 || compressedSize === 0xffffffff || uncompressedSize === 0xffffffff
      || localHeaderOffset === 0xffffffff || localHeaderOffset >= centralOffset || (flags & 0x2041) !== 0
      || ![0, 8].includes(compressionMethod)) {
      throw new MlflowError("ZIP source contains an unsupported or malformed entry.");
    }
    const path = decodeUtf8(archive.subarray(offset + 46, offset + 46 + nameLength), "ZIP source path");
    const unixMode = madeBy >>> 8 === 3 ? externalAttributes >>> 16 : 0;
    const unixType = unixMode & 0o170000;
    const isDirectory = path.endsWith("/") || unixType === 0o040000 || (externalAttributes & 0x10) !== 0;
    const normalizedPath = layout.add(path, isDirectory);
    if (unixType !== 0 && unixType !== 0o100000 && unixType !== 0o040000) {
      throw new MlflowError(`ZIP entry '${path}' is not a regular file or directory.`);
    }
    if (isDirectory && uncompressedSize !== 0) {
      throw new MlflowError(`ZIP directory '${path}' contains file data.`);
    }
    if (!isDirectory) {
      totalUncompressed += uncompressedSize;
      if (totalUncompressed > maximumContentBytes) throw new MlflowError(`ZIP Skill content exceeds the ${maximumContentBytes}-byte size limit.`);
    }
    if (normalizedPath !== undefined) {
      entries.push({
        path: normalizedPath,
        isDirectory,
        compressedSize,
        uncompressedSize,
        compressionMethod,
        flags,
        crc,
        rawPath: path,
        localHeaderOffset,
        executable: (unixMode & 0o111) !== 0,
      });
    }
    offset = end;
  }
  if (offset !== centralOffset + centralSize) throw new MlflowError("ZIP source has trailing or missing central directory data.");
  return { entries, data: archive, centralOffset };
}

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let value = 0; value < table.length; value += 1) {
    let crc = value;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    table[value] = crc >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

async function fetchMlflowArtifacts(
  source: string,
  subpath: string | undefined,
  destination: string,
  maximumContentBytes: number,
  dependencies: SkillPullDependencies,
): Promise<void> {
  validateMlflowArtifactSource(source);
  const queue = [subpath ?? ""];
  const visitedDirectories = new Set<string>();
  const layout = new PathLayout();
  let entries = 0;
  let downloadedBytes = 0;
  while (queue.length > 0) {
    const currentPath = queue.shift()!;
    if (visitedDirectories.has(currentPath)) continue;
    visitedDirectories.add(currentPath);
    let pageToken: string | undefined;
    const pageTokens = new Set<string>();
    do {
      const page = await dependencies.listArtifacts(source, currentPath, pageToken);
      for (const info of page.files) {
        entries += 1;
        if (entries > maximumArchiveEntries) throw new MlflowError(`MLflow artifact source has more than ${maximumArchiveEntries} entries.`);
        const artifactPath = canonicalExternalPath(info.path);
        if (artifactPath === undefined) throw new MlflowError("MLflow artifact source returned an empty path.");
        const selectedPath = pathWithinSubpath(artifactPath, subpath);
        if (selectedPath === undefined || selectedPath.length === 0) continue;
        if (info.is_dir) {
          layout.add(selectedPath, true);
          queue.push(artifactPath);
          continue;
        }
        const normalized = layout.add(selectedPath, false);
        if (normalized === undefined) continue;
        if (info.file_size !== undefined && (!Number.isSafeInteger(info.file_size) || info.file_size < 0)) {
          throw new MlflowError(`MLflow artifact '${artifactPath}' has an invalid file size.`);
        }
        if (info.file_size !== undefined && downloadedBytes + info.file_size > maximumContentBytes) {
          throw new MlflowError(`MLflow Skill content exceeds the ${maximumContentBytes}-byte size limit.`);
        }
        const response = await dependencies.downloadArtifact(source, artifactPath);
        if (!response.ok) throw new MlflowError(`MLflow artifact '${artifactPath}' could not be downloaded (HTTP ${response.status}).`);
        const target = join(destination, ...normalized.split("/"));
        await mkdir(dirname(target), { recursive: true });
        const written = await writeResponseToFile(response, target, maximumContentBytes - downloadedBytes);
        if (info.file_size !== undefined && written !== info.file_size) {
          throw new MlflowError(`MLflow artifact '${artifactPath}' size changed during download.`);
        }
        downloadedBytes += written;
      }
      pageToken = page.next_page_token;
      if (pageToken !== undefined) {
        if (pageTokens.has(pageToken)) throw new MlflowError("MLflow artifact source returned a repeated page token.");
        pageTokens.add(pageToken);
      }
    } while (pageToken !== undefined);
  }
}

function validateMlflowArtifactSource(source: string): void {
  if (!source.startsWith("mlflow-artifacts:/") || source.includes("\\") || /[?#%]/.test(source)) {
    throw new MlflowError("MLflow Skill source must be an MLflow artifact URI.");
  }
  const segments = source.slice("mlflow-artifacts:/".length).split("/");
  if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) {
    throw new MlflowError("MLflow Skill source contains an invalid artifact path.");
  }
}

function canonicalExternalPath(value: string): string | undefined {
  const path = value.startsWith("./") ? value.slice(2) : value;
  const layout = new PathLayout();
  return layout.add(path, false);
}

interface OciReference {
  registry: string;
  repository: string;
  reference: string;
}

interface RegistryCredentials {
  username: string;
  secret: string;
}

class OciRegistryClient {
  readonly baseUrl: string;
  private readonly requestExternal: SkillPullDependencies["requestExternal"];
  private readonly credentials: RegistryCredentials | undefined;
  private token: string | undefined;

  constructor(registry: string, credentials: RegistryCredentials | undefined, requestExternal: SkillPullDependencies["requestExternal"]) {
    this.baseUrl = `${isLoopbackHost(registry) ? "http" : "https"}://${registry}`;
    this.credentials = credentials;
    this.requestExternal = requestExternal;
  }

  async get(path: string, accept?: string): Promise<Response> {
    const url = new URL(path, this.baseUrl);
    const headers = new Headers();
    if (accept !== undefined) headers.set("accept", accept);
    if (this.token !== undefined) headers.set("authorization", `Bearer ${this.token}`);
    let response = await this.fetchWithRedirects(url, headers);
    if (response.status !== 401) return response;
    const challenge = response.headers.get("www-authenticate") ?? "";
    await response.body?.cancel().catch(() => undefined);
    if (/^Bearer\s+/i.test(challenge)) {
      const params = parseAuthChallenge(challenge);
      const realm = params.get("realm");
      if (realm === undefined) throw new MlflowError("OCI registry returned an invalid authentication challenge.");
      this.token = await this.requestBearerToken(realm, params);
      headers.set("authorization", `Bearer ${this.token}`);
      response = await this.fetchWithRedirects(url, headers);
      return response;
    }
    if (/^Basic\s+/i.test(challenge) && this.credentials !== undefined) {
      headers.set("authorization", basicAuthorization(this.credentials.username, this.credentials.secret));
      return await this.fetchWithRedirects(url, headers);
    }
    return await this.fetchWithRedirects(url, headers);
  }

  private async external(url: string, options: ExternalRequestOptions): Promise<Response> {
    try {
      return await this.requestExternal(url, options);
    } catch {
      throw new MlflowError("Could not connect to the OCI registry.");
    }
  }

  private async requestBearerToken(realm: string, params: Map<string, string>): Promise<string> {
    let tokenUrl: URL;
    try {
      tokenUrl = new URL(realm);
    } catch {
      throw new MlflowError("OCI registry returned an invalid token endpoint.");
    }
    if (tokenUrl.username.length > 0 || tokenUrl.password.length > 0 || tokenUrl.hash.length > 0
      || (tokenUrl.protocol !== "https:" && !(tokenUrl.protocol === "http:" && isLoopbackHost(tokenUrl.host)))) {
      throw new MlflowError("OCI registry token endpoints must use HTTPS.");
    }
    for (const [key, value] of params) if (key === "service" || key === "scope") tokenUrl.searchParams.set(key, value);
    let response: Response;
    if (this.credentials?.username === "<token>") {
      const body = new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: this.credentials.secret,
        client_id: "mlflow",
        ...Object.fromEntries([...params].filter(([key]) => key === "service" || key === "scope")),
      });
      response = await this.external(tokenUrl.toString(), {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
        redirect: "manual",
        timeoutMs: defaultRemoteRequestTimeoutMs,
      });
    } else {
      const headers = new Headers();
      if (this.credentials !== undefined) headers.set("authorization", basicAuthorization(this.credentials.username, this.credentials.secret));
      response = await this.external(tokenUrl.toString(), {
        method: "GET",
        headers,
        redirect: "manual",
        timeoutMs: defaultRemoteRequestTimeoutMs,
      });
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined);
      throw new MlflowError("OCI registry token endpoint redirected the authentication request.");
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new MlflowError(`OCI registry token request returned HTTP ${response.status}.`);
    }
    const tokenResponse = await readJsonResponse(response, 1024 * 1024, "OCI registry token response");
    const token = typeof tokenResponse.token === "string" ? tokenResponse.token : tokenResponse.access_token;
    if (typeof token !== "string" || token.length === 0) throw new MlflowError("OCI registry returned no bearer token.");
    return token;
  }

  private async fetchWithRedirects(url: URL, headers: Headers): Promise<Response> {
    let current = url;
    let requestHeaders = new Headers(headers);
    for (let redirectCount = 0; redirectCount <= 10; redirectCount += 1) {
      const response = await this.external(current.toString(), {
        method: "GET",
        headers: requestHeaders,
        redirect: "manual",
        timeoutMs: defaultRemoteRequestTimeoutMs,
      });
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => undefined);
      if (location === null || redirectCount === 10) throw new MlflowError("OCI registry returned an invalid redirect.");
      const next = new URL(location, current);
      if (!["http:", "https:"].includes(next.protocol) || next.username.length > 0 || next.password.length > 0) {
        throw new MlflowError("OCI registry redirected to an invalid URL.");
      }
      if (next.origin !== current.origin) requestHeaders.delete("authorization");
      current = next;
    }
    throw new MlflowError("OCI registry returned too many redirects.");
  }
}

async function fetchOciSource(
  source: string,
  subpath: string | undefined,
  destination: string,
  scratch: string,
  maximumContentBytes: number,
  dependencies: SkillPullDependencies,
): Promise<void> {
  const reference = parseOciReference(source);
  const credentials = await loadOciCredentials(reference.registry);
  const registry = new OciRegistryClient(reference.registry, credentials, dependencies.requestExternal);
  const manifest = await fetchOciManifest(registry, reference);
  const layers = manifest.layers;
  if (!Array.isArray(layers) || layers.length > maximumOciLayers) throw new MlflowError("OCI manifest has an invalid layer list.");
  let totalDownloaded = 0;
  let totalExpanded = 0;
  const workLimit = Math.min(Number.MAX_SAFE_INTEGER, maximumContentBytes * 10);
  const mergedPaths = new Map<string, string>();
  for (let index = 0; index < layers.length; index += 1) {
    const layer = asRecord(layers[index]);
    if (layer === undefined) throw new MlflowError("OCI manifest contains an invalid layer descriptor.");
    const digest = layer.digest;
    if (typeof digest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(digest)) throw new MlflowError("OCI layer has an invalid digest.");
    if (layer.size !== undefined && (typeof layer.size !== "number" || !Number.isSafeInteger(layer.size) || layer.size < 0)) {
      throw new MlflowError(`OCI layer '${digest}' has an invalid size.`);
    }
    if (typeof layer.size === "number" && layer.size > maximumContentBytes) {
      throw new MlflowError(`OCI layer '${digest}' exceeds the ${maximumContentBytes}-byte size limit.`);
    }
    const mediaType = typeof layer.mediaType === "string" ? layer.mediaType.toLowerCase() : "";
    if (mediaType.includes("tar") && mediaType.includes("zstd")) {
      throw new MlflowError("OCI Skill sources using zstd-compressed layers are not supported.");
    }
    const blobPath = join(scratch, `oci-layer-${index}`);
    const size = await downloadOciBlob(registry, reference, digest, blobPath, maximumContentBytes);
    if (size > workLimit - totalDownloaded) throw new MlflowError("OCI Skill source exceeds the transfer work limit.");
    totalDownloaded += size;
    if (mediaType.includes("tar")) {
      const layerDirectory = join(scratch, `oci-layer-content-${index}`);
      await mkdir(layerDirectory);
      const extractedLayer = await extractOciTarLayer(blobPath, layerDirectory, mediaType.includes("gzip"), maximumContentBytes);
      if (extractedLayer.uncompressedBytes > workLimit - totalExpanded) {
        throw new MlflowError("OCI Skill source exceeds the decompression work limit.");
      }
      totalExpanded += extractedLayer.uncompressedBytes;
      await normalizeTreeNames(layerDirectory);
      await applyOciWhiteouts(extractedLayer.whiteouts, destination, subpath, mergedPaths);
      const selectedRoot = subpath === undefined ? layerDirectory : join(layerDirectory, ...subpath.split("/"));
      try {
        if ((await stat(selectedRoot)).isDirectory()) {
          const selectedPaths = await listTreePaths(selectedRoot);
          for (const selected of selectedPaths) {
            const full = subpath === undefined ? selected.path : `${subpath}/${selected.path}`;
            addMergedPath(mergedPaths, full);
          }
          await mergeDirectory(selectedRoot, destination);
        }
      } catch (error) {
        if (!isMissingPath(error)) throw error;
      }
      const current = await inspectTree(destination, maximumContentBytes);
      if (current.files.reduce((sum, file) => sum + file.size, 0) > maximumContentBytes) {
        throw new MlflowError(`OCI Skill content exceeds the ${maximumContentBytes}-byte size limit.`);
      }
      await rm(layerDirectory, { recursive: true, force: true });
    } else {
      const annotations = asRecord(layer.annotations) ?? {};
      const title = annotations["org.opencontainers.image.title"];
      if (typeof title !== "string" || title.length === 0) throw new MlflowError(`OCI file layer '${digest}' has no title annotation.`);
      const titlePath = canonicalExternalPath(title);
      if (titlePath === undefined) throw new MlflowError(`OCI file layer '${digest}' has an invalid title.`);
      const selected = pathWithinSubpath(titlePath, subpath);
      if (selected === undefined || selected.length === 0) {
        await rm(blobPath, { force: true });
        continue;
      }
      if (size > workLimit - totalExpanded) throw new MlflowError("OCI Skill source exceeds the decompression work limit.");
      totalExpanded += size;
      addMergedPath(mergedPaths, titlePath);
      const target = join(destination, ...selected.split("/"));
      await mkdir(dirname(target), { recursive: true });
      if (await pathIsDirectory(target)) throw new MlflowError(`OCI file layer '${title}' conflicts with a directory.`);
      await rm(target, { force: true });
      await rename(blobPath, target);
      const current = await inspectTree(destination, maximumContentBytes);
      if (current.files.reduce((sum, file) => sum + file.size, 0) > maximumContentBytes) {
        throw new MlflowError(`OCI Skill content exceeds the ${maximumContentBytes}-byte size limit.`);
      }
    }
    await rm(blobPath, { force: true });
  }
}

async function fetchOciManifest(registry: OciRegistryClient, reference: OciReference): Promise<Record<string, unknown>> {
  const accept = [
    "application/vnd.oci.image.manifest.v1+json",
    "application/vnd.oci.image.index.v1+json",
    "application/vnd.docker.distribution.manifest.v2+json",
    "application/vnd.docker.distribution.manifest.list.v2+json",
  ].join(", ");
  const requested = await requestOciManifest(registry, reference, accept);
  const top = requested.manifest;
  const mediaType = typeof top.mediaType === "string" ? top.mediaType : requested.contentType;
  if (!mediaType.includes("index") && !Array.isArray(top.manifests)) return top;
  if (!Array.isArray(top.manifests)) throw new MlflowError("OCI index has a malformed manifest list.");
  let platformless: Record<string, unknown> | undefined;
  const platformSpecific: Record<string, unknown>[] = [];
  let selected: Record<string, unknown> | undefined;
  for (const item of top.manifests) {
    const candidate = asRecord(item);
    if (candidate === undefined) continue;
    const platform = asRecord(candidate.platform) ?? {};
    const annotations = asRecord(candidate.annotations) ?? {};
    if (platform.os === "unknown" && platform.architecture === "unknown") continue;
    if ("vnd.docker.reference.type" in annotations) continue;
    if (platform.os === "linux" && platform.architecture === "amd64") {
      selected = candidate;
      break;
    }
    if (Object.keys(platform).length === 0) platformless ??= candidate;
    else platformSpecific.push(candidate);
  }
  selected ??= platformless;
  if (selected === undefined && platformSpecific.length === 1) selected = platformSpecific[0];
  if (selected === undefined) throw new MlflowError("OCI image index has no unambiguous Linux amd64 manifest.");
  const digest = selected.digest;
  if (typeof digest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(digest)) throw new MlflowError("OCI index contains an invalid manifest digest.");
  const child = await requestOciManifest(registry, { ...reference, reference: digest }, accept);
  if (child.manifest.mediaType?.toString().includes("index") || Array.isArray(child.manifest.manifests)) {
    throw new MlflowError("Nested OCI indexes are not supported.");
  }
  return child.manifest;
}

async function requestOciManifest(
  registry: OciRegistryClient,
  reference: OciReference,
  accept: string,
): Promise<{ manifest: Record<string, unknown>; contentType: string }> {
  const response = await registry.get(`/v2/${reference.repository}/manifests/${reference.reference}`, accept);
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new MlflowError(`OCI registry returned HTTP ${response.status} while fetching a manifest.`);
  }
  const bytes = await readResponseBytes(response, maximumOciManifestBytes, "OCI manifest");
  if (reference.reference.startsWith("sha256:") && sha256Digest(bytes) !== reference.reference) {
    throw new MlflowError("OCI manifest content does not match its requested digest.");
  }
  let manifest: unknown;
  try {
    manifest = JSON.parse(bytes.toString("utf8")) as unknown;
  } catch {
    throw new MlflowError("OCI manifest is not valid JSON.");
  }
  const record = asRecord(manifest);
  if (record === undefined) throw new MlflowError("OCI manifest must be a JSON object.");
  return { manifest: record, contentType: (response.headers.get("content-type") ?? "").split(";", 1)[0]!.trim() };
}

async function downloadOciBlob(
  registry: OciRegistryClient,
  reference: OciReference,
  digest: string,
  target: string,
  maximumBytes: number,
): Promise<number> {
  const response = await registry.get(`/v2/${reference.repository}/blobs/${digest}`);
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new MlflowError(`OCI registry returned HTTP ${response.status} while fetching a layer.`);
  }
  const size = await writeResponseToFile(response, target, maximumBytes);
  const bytes = await readFile(target);
  if (sha256Digest(bytes) !== digest) throw new MlflowError(`OCI layer '${digest}' failed its digest check.`);
  return size;
}

interface OciWhiteout {
  path: string;
  opaque: boolean;
}

interface ExtractedOciLayer {
  whiteouts: OciWhiteout[];
  uncompressedBytes: number;
}

async function extractOciTarLayer(
  archivePath: string,
  destination: string,
  gzip: boolean,
  maximumContentBytes: number,
): Promise<ExtractedOciLayer> {
  const layout = new PathLayout();
  const whiteouts: OciWhiteout[] = [];
  let entries = 0;
  let totalBytes = 0;
  const inspect = (entry: import("tar").ReadEntry): void => {
    if (entry.path === "" || entry.path === "." || entry.path === "./") return;
    const isDirectory = entry.type === "Directory";
    const isFile = entry.type === "File" || entry.type === "OldFile" || entry.type === "ContiguousFile";
    if (!isDirectory && !isFile) throw new MlflowError(`OCI tar layer contains unsupported entry '${entry.path}'.`);
    if (!Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > maximumContentBytes) {
      throw new MlflowError(`OCI tar entry '${entry.path}' has an invalid size.`);
    }
    if (isDirectory && entry.size !== 0) throw new MlflowError(`OCI tar directory '${entry.path}' contains file data.`);
    const cleanPath = normalizeArchivePath(entry.path, isDirectory);
    const lastSegment = cleanPath.split("/").at(-1)!;
    if (isFile && lastSegment.startsWith(".wh.")) {
      if (entry.size !== 0) throw new MlflowError(`OCI whiteout '${cleanPath}' must be empty.`);
      const parent = cleanPath.split("/").slice(0, -1).join("/");
      if (lastSegment === ".wh..wh..opq") whiteouts.push({ path: parent, opaque: true });
      else {
        const targetName = lastSegment.slice(4);
        if (targetName.length === 0) throw new MlflowError(`OCI whiteout '${cleanPath}' has no target.`);
        whiteouts.push({ path: parent.length === 0 ? targetName : `${parent}/${targetName}`, opaque: false });
      }
      entries += 1;
      return;
    }
    layout.add(cleanPath, isDirectory);
    if (!isDirectory) {
      totalBytes += entry.size;
      if (totalBytes > maximumContentBytes) throw new MlflowError(`OCI tar layer exceeds the ${maximumContentBytes}-byte size limit.`);
    }
    entries += 1;
    if (entries > maximumArchiveEntries) throw new MlflowError(`OCI tar layer has more than ${maximumArchiveEntries} entries.`);
  };
  try {
    const archiveFile = await open(archivePath, "r");
    try {
      const header = Buffer.alloc(2);
      const { bytesRead } = await archiveFile.read(header, 0, header.byteLength, 0);
      const isGzip = bytesRead === 2 && header[0] === 0x1f && header[1] === 0x8b;
      if (gzip !== isGzip) throw new MlflowError("OCI layer compression does not match its media type.");
    } finally {
      await archiveFile.close();
    }
    await list({
      file: archivePath,
      strict: true,
      maxMetaEntrySize: maximumArchiveMetadataBytes,
      maxDecompressionRatio: maximumOciDecompressionRatio,
      onEntry: inspect,
    });
    await extract({
      file: archivePath,
      cwd: destination,
      strict: true,
      preservePaths: false,
      maxMetaEntrySize: maximumArchiveMetadataBytes,
      maxDecompressionRatio: maximumOciDecompressionRatio,
      filter: (path) => !path.split("/").at(-1)!.startsWith(".wh."),
    });
  } catch (error) {
    if (error instanceof MlflowError) throw error;
    throw new MlflowError("OCI tar layer is invalid or could not be extracted.");
  }
  return { whiteouts, uncompressedBytes: totalBytes };
}

function normalizeArchivePath(value: string, isDirectory: boolean): string {
  const layout = new PathLayout();
  const normalized = layout.add(value, isDirectory);
  return normalized ?? "";
}

async function applyOciWhiteouts(
  whiteouts: OciWhiteout[],
  destination: string,
  prefix: string | undefined,
  mergedPaths: Map<string, string>,
): Promise<void> {
  for (const marker of whiteouts) {
    if (marker.opaque) {
      const directory = marker.path;
      if (prefix === undefined && directory === "") {
        await clearDirectory(destination);
        clearMergedPaths(mergedPaths, "");
      } else if (prefix !== undefined && directory === prefix) {
        await clearDirectory(destination);
        clearMergedPaths(mergedPaths, prefix);
      } else if (prefix !== undefined && (directory === "" || prefix.startsWith(`${directory}/`))) {
        await clearDirectory(destination);
        clearMergedPaths(mergedPaths, prefix);
      } else if (prefix === undefined || directory.startsWith(`${prefix}/`)) {
        const relative = prefix === undefined ? directory : directory.slice(prefix.length + 1);
        if (relative.length > 0) {
          await removePath(join(destination, ...relative.split("/")));
          clearMergedPaths(mergedPaths, directory);
        }
      }
      continue;
    }
    const target = marker.path;
    if (prefix !== undefined && (target === prefix || target.startsWith(`${prefix}/`))) {
      const relative = target === prefix ? "" : target.slice(prefix.length + 1);
      if (relative.length === 0) {
        await clearDirectory(destination);
        clearMergedPaths(mergedPaths, prefix);
      } else {
        await removePath(join(destination, ...relative.split("/")));
        removeMergedPaths(mergedPaths, target);
      }
    } else if (prefix !== undefined && prefix.startsWith(`${target}/`)) {
      await clearDirectory(destination);
      clearMergedPaths(mergedPaths, prefix);
    } else if (prefix === undefined) {
      await removePath(join(destination, ...target.split("/")));
      removeMergedPaths(mergedPaths, target);
    }
  }
}

function clearMergedPaths(paths: Map<string, string>, root: string): void {
  if (root.length === 0) {
    paths.clear();
    return;
  }
  const key = root.normalize("NFC").toLocaleLowerCase("und");
  for (const [existingKey] of paths) {
    if (existingKey === key || existingKey.startsWith(`${key}/`)) paths.delete(existingKey);
  }
}

function removeMergedPaths(paths: Map<string, string>, root: string): void {
  clearMergedPaths(paths, root);
}

function addMergedPath(paths: Map<string, string>, path: string): void {
  const parts = path.split("/");
  for (let depth = 1; depth <= parts.length; depth += 1) {
    const canonical = parts.slice(0, depth).join("/").normalize("NFC");
    const key = canonical.toLocaleLowerCase("und");
    const previous = paths.get(key);
    if (previous !== undefined && previous !== canonical) {
      throw new MlflowError(`OCI layers contain paths '${previous}' and '${canonical}' that differ only by letter case.`);
    }
    paths.set(key, canonical);
  }
}

async function clearDirectory(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true });
  await mkdir(path, { recursive: true });
}

async function removePath(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true });
}

async function listTreePaths(root: string): Promise<Array<{ path: string; isDirectory: boolean }>> {
  const result: Array<{ path: string; isDirectory: boolean }> = [];
  const visit = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = relativePath(root, join(directory, entry.name));
      const info = await lstat(join(directory, entry.name));
      if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) throw new MlflowError(`OCI layer contains a non-regular entry at '${path}'.`);
      result.push({ path, isDirectory: info.isDirectory() });
      if (info.isDirectory()) await visit(join(directory, entry.name));
    }
  };
  await visit(root);
  return result;
}

async function normalizeTreeNames(root: string): Promise<void> {
  const visit = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const currentPath = join(directory, entry.name);
      const info = await lstat(currentPath);
      if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) {
        throw new MlflowError(`OCI layer contains a non-regular entry at '${relativePath(root, currentPath)}'.`);
      }
      const normalizedName = entry.name.normalize("NFC");
      const normalizedPath = join(directory, normalizedName);
      if (normalizedName !== entry.name) await rename(currentPath, normalizedPath);
      if (info.isDirectory()) await visit(normalizedPath);
    }
  };
  await visit(root);
}

async function mergeDirectory(source: string, destination: string): Promise<void> {
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (entry.name.startsWith(".wh.")) continue;
    const sourcePath = join(source, entry.name);
    const destinationPath = join(destination, entry.name);
    const sourceInfo = await lstat(sourcePath);
    if (sourceInfo.isSymbolicLink() || (!sourceInfo.isDirectory() && !sourceInfo.isFile())) {
      throw new MlflowError(`OCI layer contains a non-regular entry at '${entry.name}'.`);
    }
    let destinationInfo;
    try {
      destinationInfo = await lstat(destinationPath);
    } catch (error) {
      if (!isMissingPath(error)) throw error;
    }
    if (sourceInfo.isDirectory()) {
      if (destinationInfo !== undefined && !destinationInfo.isDirectory()) throw new MlflowError(`OCI layers disagree about '${entry.name}'.`);
      await mkdir(destinationPath, { recursive: true });
      await mergeDirectory(sourcePath, destinationPath);
    } else {
      if (destinationInfo?.isDirectory()) throw new MlflowError(`OCI layers disagree about '${entry.name}'.`);
      await writeFile(destinationPath, await readFile(sourcePath));
      await chmod(destinationPath, sourceInfo.mode & 0o777);
    }
  }
}

async function pathIsDirectory(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory();
  } catch (error) {
    if (isMissingPath(error)) return false;
    throw error;
  }
}

function parseOciReference(value: string): OciReference {
  const input = value.replace(/^oci:\/\//, "");
  if (input.length === 0 || /[?#\\\s]/.test(input) || input.startsWith("-")) throw new MlflowError("OCI Skill source has an invalid image reference.");
  let name = input;
  let reference: string;
  if (input.includes("@")) {
    const separator = input.lastIndexOf("@");
    name = input.slice(0, separator);
    reference = input.slice(separator + 1);
    if (!/^sha256:[0-9a-f]{64}$/.test(reference)) throw new MlflowError("OCI Skill source must use a valid sha256 digest.");
  } else {
    const slash = input.lastIndexOf("/");
    const colon = input.lastIndexOf(":");
    if (colon > slash) {
      name = input.slice(0, colon);
      reference = input.slice(colon + 1);
      if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(reference)) throw new MlflowError("OCI Skill source has an invalid image tag.");
    } else reference = "latest";
  }
  const parts = name.split("/");
  if (parts.some((part) => part.length === 0)) throw new MlflowError("OCI Skill source has an invalid repository path.");
  let registry = "docker.io";
  let repositoryParts = parts;
  if (parts.length > 1 && (/\.|:|^localhost$/i.test(parts[0]!) || parts[0]!.startsWith("["))) {
    registry = parts[0]!.toLowerCase();
    repositoryParts = parts.slice(1);
  }
  if (registry === "docker.io" || registry === "index.docker.io") registry = "registry-1.docker.io";
  if (!/^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/.test(registry)) {
    throw new MlflowError("OCI Skill source has an invalid registry host.");
  }
  if (repositoryParts.length === 0 || repositoryParts.some((part) => !/^[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*$/.test(part))) {
    throw new MlflowError("OCI Skill source has an invalid repository name.");
  }
  if (registry === "registry-1.docker.io" && repositoryParts.length === 1) repositoryParts = ["library", ...repositoryParts];
  return { registry, repository: repositoryParts.join("/"), reference };
}

async function loadOciCredentials(registry: string): Promise<RegistryCredentials | undefined> {
  const configDirectory = process.env.DOCKER_CONFIG ?? join(homedir(), ".docker");
  const registryKey = registry === "registry-1.docker.io" ? "https://index.docker.io/v1/" : registry;
  const configPaths = [
    ...(process.env.REGISTRY_AUTH_FILE === undefined ? [] : [process.env.REGISTRY_AUTH_FILE]),
    join(configDirectory, "config.json"),
    ...(process.env.XDG_RUNTIME_DIR === undefined ? [] : [join(process.env.XDG_RUNTIME_DIR, "containers", "auth.json")]),
    join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "containers", "auth.json"),
  ];
  const configs: Record<string, unknown>[] = [];
  for (const configPath of configPaths) {
    try {
      const parsed = asRecord(JSON.parse(await readFile(configPath, "utf8")) as unknown);
      if (parsed !== undefined) configs.push(parsed);
    } catch {
      continue;
    }
  }
  const authKeys = [registryKey, registry, `https://${registry}`, `https://${registry}/v1/`];
  const helperConfig = configs.find((candidate) => {
    const helpers = asRecord(candidate.credHelpers);
    return typeof helpers?.[registry] === "string"
      || typeof helpers?.[registryKey] === "string"
      || typeof candidate.credsStore === "string";
  });
  const helpers = asRecord(helperConfig?.credHelpers);
  const helper = typeof helpers?.[registry] === "string"
    ? helpers[registry] as string
    : typeof helpers?.[registryKey] === "string"
      ? helpers[registryKey] as string
      : helperConfig?.credsStore;
  if (typeof helper === "string" && /^[A-Za-z0-9_-]+$/.test(helper)) {
    try {
      const helperServer = registryKey.startsWith("https://") ? registryKey : `https://${registryKey}`;
      const output = await runCredentialHelper(`docker-credential-${helper}`, helperServer);
      const record = asRecord(JSON.parse(output) as unknown);
      if (typeof record?.Username === "string" && typeof record.Secret === "string") {
        return { username: record.Username, secret: record.Secret };
      }
    } catch {
      // Docker's inline auth entry remains a supported fallback when a helper is unavailable.
    }
  }
  for (const config of configs) {
    const auths = asRecord(config.auths);
    if (auths === undefined) continue;
    for (const key of authKeys) {
      const entry = asRecord(auths[key]);
      if (entry === undefined) continue;
      if (typeof entry.identitytoken === "string" && entry.identitytoken.length > 0) {
        return { username: "<token>", secret: entry.identitytoken };
      }
      if (typeof entry.username === "string" && typeof entry.password === "string") {
        return { username: entry.username, secret: entry.password };
      }
      if (typeof entry.auth === "string") {
        try {
          const decoded = Buffer.from(entry.auth, "base64").toString("utf8");
          const separator = decoded.indexOf(":");
          if (separator >= 0) return { username: decoded.slice(0, separator), secret: decoded.slice(separator + 1) };
        } catch {
          continue;
        }
      }
    }
  }
  return undefined;
}

async function runCredentialHelper(command: string, server: string): Promise<string> {
  return await new Promise<string>((resolvePromise, rejectPromise) => {
    const child = spawn(command, ["get"], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    const output: Buffer[] = [];
    let outputBytes = 0;
    let settled = false;
    const timeout = setTimeout(() => {
      child.kill();
      settled = true;
      rejectPromise(new MlflowError("OCI credential helper timed out."));
    }, 30_000);
    child.stdout.on("data", (chunk: Buffer) => {
      outputBytes += chunk.byteLength;
      if (outputBytes > 1024 * 1024) {
        child.kill();
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          rejectPromise(new MlflowError("OCI credential helper returned too much data."));
        }
        return;
      }
      output.push(Buffer.from(chunk));
    });
    child.once("error", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      rejectPromise(new MlflowError("OCI credential helper is unavailable."));
    });
    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (code !== 0) rejectPromise(new MlflowError("OCI credential helper did not return credentials."));
      else resolvePromise(Buffer.concat(output, outputBytes).toString("utf8"));
    });
    child.stdin.end(server);
  });
}

function parseAuthChallenge(challenge: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const match of challenge.matchAll(/([A-Za-z][A-Za-z0-9_-]*)="([^"]*)"/g)) result.set(match[1]!.toLowerCase(), match[2]!);
  return result;
}

function basicAuthorization(username: string, secret: string): string {
  return `Basic ${Buffer.from(`${username}:${secret}`).toString("base64")}`;
}

function isLoopbackHost(host: string): boolean {
  const hostname = host.startsWith("[") ? host.slice(1, host.indexOf("]")) : host.split(":", 1)[0]!;
  return ["localhost", "127.0.0.1", "::1"].includes(hostname.toLowerCase());
}

async function readJsonResponse(response: Response, maximumBytes: number, what: string): Promise<Record<string, unknown>> {
  const bytes = await readResponseBytes(response, maximumBytes, what);
  try {
    const result = asRecord(JSON.parse(bytes.toString("utf8")) as unknown);
    if (result === undefined) throw new Error("not an object");
    return result;
  } catch {
    throw new MlflowError(`${what} is not a JSON object.`);
  }
}

async function readResponseBytes(response: Response, maximumBytes: number, what: string): Promise<Buffer> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maximumBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new MlflowError(`${what} exceeds the ${maximumBytes}-byte size limit.`);
  }
  if (response.body === null) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of Readable.fromWeb(response.body as import("node:stream/web").ReadableStream)) {
    const bytes = Buffer.from(chunk as Uint8Array);
    total += bytes.byteLength;
    if (total > maximumBytes) {
      await response.body.cancel().catch(() => undefined);
      throw new MlflowError(`${what} exceeds the ${maximumBytes}-byte size limit.`);
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks, total);
}

function sha256Digest(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function isMissingPath(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "ENOENT";
}
