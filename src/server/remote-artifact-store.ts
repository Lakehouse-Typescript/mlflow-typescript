import type { MlflowArtifactStore } from "./artifact-store.js";
import type { S3MlflowArtifactStoreOptions } from "./s3-artifact-store.js";
import { AzureMlflowArtifactStore } from "./azure-artifact-store.js";
import { GcsMlflowArtifactStore } from "./gcs-artifact-store.js";
import { S3MlflowArtifactStore } from "./s3-artifact-store.js";
import { invalidParameter } from "./service-error.js";

export function isRemoteArtifactUri(value: string): boolean {
  return /^s3:\/\//i.test(value) || /^gs:\/\//i.test(value) || /^wasbs:\/\//i.test(value);
}

export function createRemoteArtifactStore(
  destination: string,
  s3Options?: S3MlflowArtifactStoreOptions,
): MlflowArtifactStore {
  if (/^s3:\/\//i.test(destination)) return new S3MlflowArtifactStore(destination, s3Options);
  if (/^gs:\/\//i.test(destination)) return new GcsMlflowArtifactStore(destination);
  if (/^wasbs:\/\//i.test(destination)) return new AzureMlflowArtifactStore(destination);
  throw invalidParameter("Artifact destination must use s3://, gs://, or wasbs://.");
}
