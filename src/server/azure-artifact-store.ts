import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { MlflowAzureArtifactRepository } from "../azure-artifacts.js";
import type { FileInfo } from "../types.js";
import { normalizeArtifactPath } from "./artifact-store.js";
import type { MlflowArtifactListOptions, MlflowArtifactListPage, MlflowArtifactStore, MlflowPresignedArtifactUrl } from "./artifact-store.js";

export class AzureMlflowArtifactStore implements MlflowArtifactStore {
  private readonly repository: MlflowAzureArtifactRepository;
  readonly supportsPresignedUploads: boolean;
  readonly supportsPresignedDownloads: boolean;

  constructor(destination: string) {
    this.repository = new MlflowAzureArtifactRepository(destination);
    this.supportsPresignedUploads = this.repository.supportsSignedUrls;
    this.supportsPresignedDownloads = this.repository.supportsSignedUrls;
  }

  async list(rootKey: string, artifactPath: string, options: MlflowArtifactListOptions = {}): Promise<MlflowArtifactListPage> {
    const root = normalizeArtifactPath(rootKey, true);
    const path = normalizeArtifactPath(artifactPath, true);
    const repositoryPath = [root, path].filter((part) => part.length > 0).join("/");
    const page = await this.repository.list(repositoryPath, options.pageToken, options.maxResults, options.signal);
    const rootPrefix = root.length === 0 ? "" : `${root}/`;
    const files: FileInfo[] = page.items.map((file) => ({
      ...file,
      path: file.path.startsWith(rootPrefix) ? file.path.slice(rootPrefix.length) : file.path,
    }));
    return { files, ...(page.nextPageToken === undefined ? {} : { nextPageToken: page.nextPageToken }) };
  }

  async read(rootKey: string, artifactPath: string): Promise<Uint8Array> {
    return await this.repository.read(joinArtifactPath(rootKey, artifactPath));
  }

  async open(rootKey: string, artifactPath: string): Promise<Readable> {
    return await this.repository.open(joinArtifactPath(rootKey, artifactPath));
  }

  async write(rootKey: string, artifactPath: string, bytes: Uint8Array): Promise<void> {
    await this.repository.write(joinArtifactPath(rootKey, artifactPath), bytes);
  }

  async writeStream(rootKey: string, artifactPath: string, source: Readable): Promise<void> {
    await this.repository.writeStream(joinArtifactPath(rootKey, artifactPath), source);
  }

  async writeMultipart(rootKey: string, artifactPath: string, partPaths: string[]): Promise<void> {
    const parts = async function* (): AsyncGenerator<Buffer> {
      for (const partPath of partPaths) {
        for await (const chunk of createReadStream(partPath)) {
          yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        }
      }
    };
    await this.repository.writeStream(joinArtifactPath(rootKey, artifactPath), Readable.from(parts()));
  }

  async delete(rootKey: string, artifactPath: string): Promise<void> {
    await this.repository.delete(joinArtifactPath(rootKey, artifactPath));
  }

  async deleteAll(): Promise<void> {
    await this.repository.deleteAll();
  }

  async presignUpload(
    rootKey: string,
    artifactPath: string,
    expiresInSeconds: number,
    contentType?: string,
  ): Promise<MlflowPresignedArtifactUrl> {
    const response = await this.repository.presignUpload(
      joinArtifactPath(rootKey, artifactPath),
      expiresInSeconds,
      contentType,
    );
    return {
      url: response.presigned_url,
      headers: response.headers,
      ...(response.file_size === undefined ? {} : { fileSize: response.file_size }),
    };
  }

  async presignDownload(rootKey: string, artifactPath: string, expiresInSeconds: number): Promise<MlflowPresignedArtifactUrl> {
    const response = await this.repository.presignDownload(joinArtifactPath(rootKey, artifactPath), expiresInSeconds);
    return {
      url: response.presigned_url,
      headers: response.headers,
      ...(response.file_size === undefined ? {} : { fileSize: response.file_size }),
    };
  }

  async close(): Promise<void> {
    this.repository.close();
  }
}

function joinArtifactPath(rootKey: string, artifactPath: string): string {
  return [normalizeArtifactPath(rootKey, true), normalizeArtifactPath(artifactPath)].filter(Boolean).join("/");
}
