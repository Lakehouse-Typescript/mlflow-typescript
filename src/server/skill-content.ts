import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, open, readdir, rename } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { extract, list } from "tar";
import { invalidParameter, MlflowServiceError } from "./service-error.js";

const maximumArchiveEntries = 10_000;
const maximumPathDepth = 128;
const maximumPathBytes = 4_096;
const maximumPathSegmentBytes = 255;
const maximumArchiveMetadataBytes = 1024 * 1024;
const maximumDecompressionRatio = 1_000;
const invalidWindowsCharacters = /[<>"|?*:\\]/;
const windowsReservedNames = new Set([
  "CON", "PRN", "AUX", "NUL",
  ...Array.from({ length: 9 }, (_, index) => `COM${index + 1}`),
  ...Array.from({ length: 9 }, (_, index) => `LPT${index + 1}`),
]);

export interface SkillContentFile {
  path: string;
  localPath: string;
  size: number;
}

export interface SkillArchiveContents {
  files: SkillContentFile[];
  digest: string;
}

export async function extractSkillArchive(
  archivePath: string,
  destination: string,
  maximumContentBytes: number,
): Promise<SkillArchiveContents> {
  if (!Number.isSafeInteger(maximumContentBytes) || maximumContentBytes < 1) {
    throw invalidParameter("The Skill content size limit must be a positive integer.");
  }
  try {
    await validateArchive(archivePath, maximumContentBytes);
    await extract(archiveOptions(archivePath, destination));
    await normalizeExtractedNames(destination);
    const files = await collectSkillFiles(destination, maximumContentBytes);
    if (files.length === 0) throw invalidParameter("The uploaded Skill content contains no files.");
    return { files, digest: await computeTreeDigest(files) };
  } catch (error) {
    if (error instanceof MlflowServiceError) throw error;
    const detail = error instanceof Error && error.message.length > 0 ? ` ${error.message}` : "";
    throw invalidParameter(`The uploaded Skill content is not a valid tar archive.${detail}`);
  }
}

function archiveOptions(archivePath: string, destination: string) {
  return {
    file: archivePath,
    cwd: destination,
    strict: true,
    preservePaths: false,
    maxMetaEntrySize: maximumArchiveMetadataBytes,
    maxDecompressionRatio: maximumDecompressionRatio,
  };
}

async function validateArchive(archivePath: string, maximumContentBytes: number): Promise<void> {
  const archiveFile = await open(archivePath, "r");
  try {
    const gzipHeader = Buffer.alloc(2);
    const { bytesRead } = await archiveFile.read(gzipHeader, 0, gzipHeader.byteLength, 0);
    if (bytesRead !== 2 || gzipHeader[0] !== 0x1f || gzipHeader[1] !== 0x8b) {
      throw invalidParameter("Skill content must be uploaded as a gzip-compressed tar archive.");
    }
  } finally {
    await archiveFile.close();
  }
  const layout = new ArchiveLayout();
  let entryCount = 0;
  let totalBytes = 0;
  await list({
    file: archivePath,
    strict: true,
    maxMetaEntrySize: maximumArchiveMetadataBytes,
    maxDecompressionRatio: maximumDecompressionRatio,
    onEntry: (entry) => {
      if (entry.type === "Directory" && isArchiveRoot(entry.path)) return;
      entryCount += 1;
      if (entryCount > maximumArchiveEntries) {
        throw invalidParameter(`Skill archives may contain at most ${maximumArchiveEntries} entries.`);
      }
      const path = validateArchiveEntry(entry, maximumContentBytes, layout);
      if (path !== undefined && entry.type !== "Directory") {
        totalBytes += entry.size;
        if (totalBytes > maximumContentBytes) {
          throw invalidParameter(`Skill content exceeds the ${maximumContentBytes}-byte size limit.`);
        }
      }
    },
  });
}

function validateArchiveEntry(
  entry: import("tar").ReadEntry,
  maximumContentBytes: number,
  layout: ArchiveLayout,
): string | undefined {
  const isDirectory = entry.type === "Directory";
  const isRegularFile = entry.type === "File" || entry.type === "OldFile" || entry.type === "ContiguousFile";
  if (!isDirectory && !isRegularFile) {
    throw invalidParameter(`Skill archives may contain only regular files and directories; '${entry.path}' is '${entry.type}'.`);
  }
  if (!Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > maximumContentBytes) {
    throw invalidParameter(`Skill archive entry '${entry.path}' has an invalid or oversized file length.`);
  }
  if (isDirectory && entry.size !== 0) {
    throw invalidParameter(`Skill archive directory '${entry.path}' must not contain file data.`);
  }
  return layout.add(entry.path, isDirectory);
}

function isArchiveRoot(path: string): boolean {
  return path === "" || path === "." || path === "./";
}

class ArchiveLayout {
  private readonly canonicalPaths = new Map<string, string>();
  private readonly foldedPaths = new Map<string, string>();
  private readonly files = new Set<string>();
  private readonly directories = new Set<string>();

  add(rawPath: string, isDirectory: boolean): string | undefined {
    if (isArchiveRoot(rawPath)) {
      if (isDirectory) return undefined;
      throw invalidParameter("A Skill archive file must have a relative path.");
    }
    const value = rawPath.startsWith("./") ? rawPath.slice(2) : rawPath;
    const withoutDirectorySlash = isDirectory ? value.replace(/\/$/, "") : value;
    if (
      withoutDirectorySlash.length === 0
      || withoutDirectorySlash.startsWith("/")
      || withoutDirectorySlash.includes("\\")
      || withoutDirectorySlash.includes("\0")
    ) {
      throw invalidParameter(`Skill archive path '${rawPath}' must be relative and use forward slashes.`);
    }
    const parts = withoutDirectorySlash.split("/");
    if (parts.length > maximumPathDepth || parts.some((part) => part.length === 0)) {
      throw invalidParameter(`Skill archive path '${rawPath}' has an invalid depth or empty segment.`);
    }
    if (Math.max(Buffer.byteLength(withoutDirectorySlash), Buffer.byteLength(withoutDirectorySlash.normalize("NFC"))) > maximumPathBytes) {
      throw invalidParameter(`Skill archive path '${rawPath}' exceeds ${maximumPathBytes} UTF-8 bytes.`);
    }
    for (const part of parts) validatePathSegment(part, rawPath);

    const path = parts.join("/");
    for (let depth = 1; depth < parts.length; depth += 1) {
      this.registerDirectory(parts.slice(0, depth).join("/"), rawPath);
    }
    if (isDirectory) {
      this.registerDirectory(path, rawPath);
      return path;
    }
    if (this.directories.has(path) || this.files.has(path)) {
      throw invalidParameter(`Skill archive path '${rawPath}' conflicts with an existing entry.`);
    }
    const normalized = this.registerCanonical(path, rawPath);
    this.files.add(path);
    return normalized;
  }

  private registerDirectory(path: string, rawPath: string): void {
    if (this.directories.has(path)) return;
    if (this.files.has(path)) throw invalidParameter(`Skill archive path '${rawPath}' uses '${path}' as a directory and a file.`);
    this.registerCanonical(path, rawPath);
    this.directories.add(path);
  }

  private registerCanonical(path: string, rawPath: string): string {
    const normalized = path.normalize("NFC");
    const previousNormalized = this.canonicalPaths.get(normalized);
    if (previousNormalized !== undefined && previousNormalized !== path) {
      throw invalidParameter(`Skill archive paths '${previousNormalized}' and '${rawPath}' normalize to the same path.`);
    }
    if (previousNormalized === undefined && this.canonicalPaths.size >= maximumArchiveEntries) {
      throw invalidParameter(`Skill archives may contain at most ${maximumArchiveEntries} files and directories.`);
    }
    const folded = normalized.toLocaleLowerCase("und");
    const previousFolded = this.foldedPaths.get(folded);
    if (previousFolded !== undefined && previousFolded !== path) {
      throw invalidParameter(`Skill archive paths '${previousFolded}' and '${rawPath}' differ only by letter case.`);
    }
    this.canonicalPaths.set(normalized, path);
    this.foldedPaths.set(folded, path);
    return normalized;
  }
}

function validatePathSegment(segment: string, fullPath: string): void {
  if (
    segment === "."
    || segment === ".."
    || invalidWindowsCharacters.test(segment)
    || segment.endsWith(" ")
    || segment.endsWith(".")
    || /[\x00-\x1f\x7f]/.test(segment)
    || /[%?#]/.test(segment)
  ) {
    throw invalidParameter(`Skill archive path '${fullPath}' contains an unsupported name.`);
  }
  if (Math.max(Buffer.byteLength(segment), Buffer.byteLength(segment.normalize("NFC"))) > maximumPathSegmentBytes) {
    throw invalidParameter(`Skill archive path '${fullPath}' has a segment longer than ${maximumPathSegmentBytes} UTF-8 bytes.`);
  }
  if (windowsReservedNames.has(segment.split(".", 1)[0]!.toUpperCase())) {
    throw invalidParameter(`Skill archive path '${fullPath}' uses a reserved Windows device name.`);
  }
}

async function normalizeExtractedNames(root: string): Promise<void> {
  const visit = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const currentPath = join(directory, entry.name);
      const info = await lstat(currentPath);
      if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) {
        throw invalidParameter(`Skill content contains a non-regular entry at '${relative(root, currentPath)}'.`);
      }
      const normalizedName = entry.name.normalize("NFC");
      const normalizedPath = join(directory, normalizedName);
      if (normalizedName !== entry.name) await rename(currentPath, normalizedPath);
      if (info.isDirectory()) await visit(normalizedPath);
    }
  };
  await visit(root);
}

async function collectSkillFiles(root: string, maximumContentBytes: number): Promise<SkillContentFile[]> {
  const files: SkillContentFile[] = [];
  const layout = new ArchiveLayout();
  let totalBytes = 0;
  const visit = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const localPath = join(directory, entry.name);
      const relativePath = relative(root, localPath).split(sep).join("/");
      const info = await lstat(localPath);
      if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) {
        throw invalidParameter(`Skill content contains a non-regular entry at '${relativePath}'.`);
      }
      const normalized = layout.add(relativePath, info.isDirectory());
      if (info.isDirectory()) {
        await visit(localPath);
        continue;
      }
      if (normalized === undefined) throw invalidParameter("A Skill file must have a relative path.");
      totalBytes += info.size;
      if (!Number.isSafeInteger(info.size) || totalBytes > maximumContentBytes) {
        throw invalidParameter(`Skill content exceeds the ${maximumContentBytes}-byte size limit.`);
      }
      files.push({ path: normalized, localPath, size: info.size });
    }
  };
  await visit(root);
  files.sort((left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)));
  return files;
}

async function computeTreeDigest(files: SkillContentFile[]): Promise<string> {
  const digest = createHash("sha256");
  for (const file of files) {
    const pathBytes = Buffer.from(file.path, "utf8");
    updateLength(digest, pathBytes.byteLength);
    digest.update(pathBytes);
    updateLength(digest, file.size);
    let read = 0;
    for await (const chunk of createReadStream(file.localPath)) {
      read += chunk.byteLength;
      if (read > file.size) throw invalidParameter(`Skill file '${file.path}' changed while being read.`);
      digest.update(chunk);
    }
    if (read !== file.size) throw invalidParameter(`Skill file '${file.path}' changed while being read.`);
  }
  return digest.digest("hex");
}

function updateLength(digest: ReturnType<typeof createHash>, value: number): void {
  const encoded = Buffer.alloc(8);
  encoded.writeBigUInt64BE(BigInt(value));
  digest.update(encoded);
}
