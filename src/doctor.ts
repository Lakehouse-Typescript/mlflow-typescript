import { readFile } from "node:fs/promises";
import os from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { MlflowClient } from "./client.js";

interface PackageMetadata {
  version: string;
  dependencies?: Record<string, string>;
}

export interface MlflowDoctorOptions {
  trackingUri: string;
  maskEnvs?: boolean;
}

export interface MlflowDoctorReport {
  text: string;
  trackingServerReachable: boolean;
}

export async function createMlflowDoctorReport(
  client: MlflowClient,
  options: MlflowDoctorOptions,
): Promise<MlflowDoctorReport> {
  const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
  const packageMetadata = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8")) as PackageMetadata;
  const moduleLocation = fileURLToPath(import.meta.url);
  const environment = Object.entries(process.env)
    .filter(([key]) => key.startsWith("MLFLOW_"))
    .sort(([left], [right]) => left.localeCompare(right));

  const lines = [
    `System information: ${os.type()} ${os.release()} ${os.arch()}`,
    `Node.js version: ${process.version}`,
    `MLflow TypeScript version: ${packageMetadata.version}`,
    `MLflow TypeScript module location: ${moduleLocation}`,
    `Tracking URI: ${options.trackingUri}`,
    `Registry URI: ${options.trackingUri}`,
    "MLflow environment variables:",
    ...(environment.length === 0
      ? ["  (none)"]
      : environment.map(([key, value]) => `  ${key}: ${options.maskEnvs === true ? "***" : value}`)),
    "Declared package dependencies:",
    ...Object.entries(packageMetadata.dependencies ?? {})
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, version]) => `  ${name}: ${version}`),
  ];

  try {
    const serverInfo = await client.getServerInfo();
    lines.push(
      "Tracking server: reachable",
      `  Store type: ${serverInfo.store_type ?? "unavailable"}`,
      `  Workspaces: ${serverInfo.workspaces_enabled ? "enabled" : "disabled"}`,
      `  Trace archival: ${serverInfo.trace_archival_enabled ? "enabled" : "disabled"}`,
      `  Gateway: ${serverInfo.features_enabled.gateway ? "enabled" : "disabled"}`,
      `  Prompt optimization: ${serverInfo.features_enabled.prompt_optimization ? "enabled" : "disabled"}`,
    );
    return { text: lines.join("\n"), trackingServerReachable: true };
  } catch (error) {
    lines.push(
      "Tracking server: unavailable",
      `  ${error instanceof Error ? error.message : String(error)}`,
    );
    return { text: lines.join("\n"), trackingServerReachable: false };
  }
}
