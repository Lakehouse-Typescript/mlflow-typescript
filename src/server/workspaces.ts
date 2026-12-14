import { createHash } from "node:crypto";
import { basename, dirname, join, resolve, sep } from "node:path";
import { sqlitePathFromUri } from "./database.js";
import { isRemoteArtifactUri } from "./remote-artifact-store.js";
import { formatMlflowAzureArtifactUri, parseMlflowAzureArtifactUri } from "../azure-artifacts.js";

export function workspaceDatabaseSchema(name: string): string {
  return `mlflow_ws_${createHash("sha256").update(name, "utf8").digest("hex").slice(0, 24)}`;
}

export function workspaceBackendStoreUri(defaultUri: string, name: string): string {
  if (defaultUri.startsWith("postgres://")
    || defaultUri.startsWith("postgresql://")
    || defaultUri.startsWith("mysql://")
    || defaultUri.startsWith("mssql://")
    || defaultUri.startsWith("mssql+tedious://")) return defaultUri;
  const databasePath = sqlitePathFromUri(defaultUri);
  if (databasePath === ":memory:") return databasePath;
  return join(dirname(databasePath), ".mlflow-workspaces", name, basename(databasePath));
}

export function workspaceArtifactOptions(
  name: string,
  defaultArtifactRoot: string | null,
  artifactRoot: string,
  artifactsDestination: string | undefined,
): { artifactRoot: string; artifactsDestination?: string } {
  if (defaultArtifactRoot !== null) {
    if (isRemoteArtifactUri(defaultArtifactRoot)) return { artifactRoot, artifactsDestination: defaultArtifactRoot };
    return { artifactRoot: resolve(defaultArtifactRoot) };
  }
  if (artifactsDestination !== undefined) {
    return {
      artifactRoot,
      artifactsDestination: name === "default" ? artifactsDestination : appendWorkspacePrefix(artifactsDestination, name),
    };
  }
  return { artifactRoot: name === "default" ? resolve(artifactRoot) : join(resolve(artifactRoot), "workspaces", name) };
}

export function workspaceArtifactNamespace(
  name: string,
  defaultArtifactRoot: string | null,
  artifactRoot: string,
  artifactsDestination: string | undefined,
): string {
  const options = workspaceArtifactOptions(name, defaultArtifactRoot, artifactRoot, artifactsDestination);
  if (options.artifactsDestination !== undefined) {
    const location = parseRemoteArtifactUri(options.artifactsDestination);
    return `${location.scheme}://${location.bucket.toLowerCase()}/${location.prefix}`;
  }
  return `file:${resolve(options.artifactRoot)}`;
}

export function workspaceArtifactNamespacesOverlap(left: string, right: string): boolean {
  if (left.startsWith("file:") && right.startsWith("file:")) {
    const leftPath = resolve(left.slice("file:".length));
    const rightPath = resolve(right.slice("file:".length));
    return pathContains(leftPath, rightPath) || pathContains(rightPath, leftPath);
  }
  if (isRemoteArtifactUri(left) && isRemoteArtifactUri(right)) {
    const leftLocation = parseRemoteArtifactUri(left);
    const rightLocation = parseRemoteArtifactUri(right);
    if (leftLocation.scheme !== rightLocation.scheme || leftLocation.bucket.toLowerCase() !== rightLocation.bucket.toLowerCase()) return false;
    const leftPrefix = leftLocation.prefix;
    const rightPrefix = rightLocation.prefix;
    if (leftPrefix.length === 0 || rightPrefix.length === 0) return true;
    return leftPrefix === rightPrefix
      || leftPrefix.startsWith(`${rightPrefix}/`)
      || rightPrefix.startsWith(`${leftPrefix}/`);
  }
  return false;
}

function pathContains(parent: string, child: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : `${parent}${sep}`);
}

function appendWorkspacePrefix(destination: string, name: string): string {
  const location = parseRemoteArtifactUri(destination);
  if (location.scheme === "wasbs") {
    return formatMlflowAzureArtifactUri({
      account: location.account,
      container: location.container,
      prefix: [location.prefix, "workspaces", name].filter((part) => part.length > 0).join("/"),
    });
  }
  return `${location.scheme}://${location.bucket}${location.prefix.length === 0 ? "" : `/${location.prefix}`}/workspaces/${name}`;
}

type RemoteArtifactLocation =
  | { scheme: "s3" | "gs"; bucket: string; prefix: string }
  | { scheme: "wasbs"; bucket: string; prefix: string; account: string; container: string };

function parseRemoteArtifactUri(value: string): RemoteArtifactLocation {
  if (/^wasbs:\/\//i.test(value)) {
    const location = parseMlflowAzureArtifactUri(value);
    return {
      scheme: "wasbs",
      bucket: `${location.account}/${location.container}`,
      prefix: location.prefix,
      account: location.account,
      container: location.container,
    };
  }
  const match = /^(s3|gs):\/\/([^/]+)(?:\/(.*))?$/i.exec(value);
  if (match === null) throw new TypeError("Workspace artifact destinations must use s3://, gs://, or wasbs://.");
  return {
    scheme: match[1]!.toLowerCase() as "s3" | "gs",
    bucket: match[2]!,
    prefix: (match[3] ?? "").replace(/^\/+|\/+$/g, ""),
  };
}
