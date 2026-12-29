#!/usr/bin/env node
import { createRequire } from "node:module";
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MlflowClient } from "./client.js";
import { MlflowError } from "./errors.js";
import { seedMlflowDemo } from "./demo.js";
import { createMlflowDoctorReport } from "./doctor.js";
import { createMlflowServer } from "./server/app.js";
import type { MlflowNativeAuthOptions, MlflowServerAuthenticationOptions } from "./server/app.js";
import { createMlflowModelServer, type MlflowModelEnvironmentManager } from "./model-server.js";
import { buildMlflowModelDockerImage, generateMlflowModelDockerfile } from "./model-docker.js";
import type { MlflowModelDockerOptions } from "./model-docker.js";
import { maxMlflowScoringTimeoutSeconds, preparePythonModelEnvironment } from "./python-model-worker.js";
import { parseSecurityList, parseXFrameOptions } from "./server/security.js";
import { migrateFileStoreToSqlite } from "./server/file-store-migration.js";
import { MlflowStore } from "./server/store.js";
import { runMlflowProject } from "./projects.js";
import type { MlflowProjectEnvironmentManager, MlflowProjectRunOptions } from "./projects.js";
import { mlflowMcpCategoriesFromEnvironment, runMlflowMcpServer } from "./mcp.js";
import type { MlflowXFrameOptions } from "./server/security.js";
import type { Experiment, FileInfo, MlflowPromptOptimizer, MlflowTrace, MlflowTraceEvaluationScorer, Run, RunStatus, RunTag, TraceAssessment, TraceAssessmentSourceType, TraceAssessmentValue, ViewType } from "./types.js";

const invokedName = process.argv[1]?.split(/[\\/]/).pop();
const cliName = invokedName === "mlflow-ts" || invokedName === "mlflow-typescript"
  ? invokedName
  : "mlflow";

interface CliOptions {
  host: string;
  port: number;
  allowedHosts?: string[];
  corsAllowedOrigins?: string[];
  xFrameOptions?: MlflowXFrameOptions;
  disableSecurityMiddleware?: boolean;
  backendStoreUri?: string;
  artifactRoot: string;
  artifactsDestination?: string;
  webhookSecretEncryptionKey?: string;
  webhookSecretKeyPath?: string;
  allowPrivateWebhookTargets?: boolean;
  allowPrivateGatewayTargets?: boolean;
  gatewayApiBaseAllowedSchemes?: string[];
  promptOptimizer?: MlflowPromptOptimizer;
  promptOptimizerModule?: string;
  promptOptimizationConcurrency?: number;
  enableWorkspaces?: boolean;
  traceArchivalConfigPath?: string;
  auth?: MlflowServerAuthenticationOptions;
  nativeAuth?: MlflowNativeAuthOptions;
}

function loadGlobalEnvironment(args: string[]): void {
  let consumed = 0;
  let envFile: string | undefined;
  const argument = args[consumed];
  if (argument === "--env-file") {
    envFile = args[consumed + 1];
    if (envFile === undefined || envFile.length === 0 || envFile.startsWith("--")) {
      throw new Error("--env-file requires a dotenv file path.");
    }
    consumed += 2;
  } else if (argument?.startsWith("--env-file=")) {
    envFile = argument.slice("--env-file=".length);
    if (envFile.length === 0) throw new Error("--env-file requires a dotenv file path.");
    consumed += 1;
  }
  if (envFile !== undefined) {
    process.loadEnvFile(envFile);
    args.splice(0, consumed);
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--version") {
    const { version } = createRequire(import.meta.url)("../package.json") as { version: string };
    console.log(version);
    return;
  }
  loadGlobalEnvironment(args);
  if (args[0] === "demo") {
    await runDemo(args.slice(1));
    return;
  }
  if (args[0] === "doctor") {
    await runDoctor(args.slice(1));
    return;
  }
  if (args[0] === "mcp") {
    await runMcp(args.slice(1));
    return;
  }
  if (args[0] === "db") {
    await runDatabaseCommand(args.slice(1));
    return;
  }
  if (args[0] === "run") {
    await runProject(args.slice(1));
    return;
  }
  if (args[0] === "gc") {
    await garbageCollect(args.slice(1));
    return;
  }
  if (args[0] === "artifacts") {
    await manageArtifacts(args.slice(1));
    return;
  }
  if (args[0] === "experiments") {
    await manageExperiments(args.slice(1));
    return;
  }
  if (args[0] === "runs") {
    await manageRuns(args.slice(1));
    return;
  }
  if (args[0] === "traces") {
    await manageTraces(args.slice(1));
    return;
  }
  if (args[0] === "migrate-filestore") {
    await migrateFileStore(args.slice(1));
    return;
  }
  if (args[0] === "models") {
    if (args[1] === "serve") {
      await serveModel(args.slice(2));
      return;
    }
    if (args[1] === "predict") {
      await predictModel(args.slice(2));
      return;
    }
    if (args[1] === "prepare-env") {
      await prepareModelEnvironment(args.slice(2));
      return;
    }
    if (args[1] === "build-docker") {
      await buildModelDockerImage(args.slice(2));
      return;
    }
    if (args[1] === "generate-dockerfile") {
      await generateModelDockerfile(args.slice(2));
      return;
    }
    if (args[1] === "update-pip-requirements") {
      await updateModelPipRequirementsCli(args.slice(2));
      return;
    }
    if (args[1] === undefined || args[1] === "--help" || args[1] === "-h") {
      printModelsHelp();
      return;
    }
    throw new Error(`Unknown models command '${args[1]}'.`);
  }

  if (args[0] === "--help" || args[0] === "-h") {
    printHelp();
    return;
  }

  const { promptOptimizerModule, ...options } = parseArguments(args);
  if (promptOptimizerModule !== undefined) {
    const optimizerModule = await import(resolveCliModuleSpecifier(promptOptimizerModule)) as { default?: unknown; promptOptimizer?: unknown };
    const promptOptimizer = optimizerModule.promptOptimizer ?? optimizerModule.default;
    if (typeof promptOptimizer !== "function") {
      throw new Error("The optimizer module must export a default function or a named promptOptimizer function.");
    }
    options.promptOptimizer = promptOptimizer as MlflowPromptOptimizer;
  }
  const server = createMlflowServer(options);
  const address = await server.listen();
  process.stdout.write(`MLflow tracking server ready at ${address}\n`);

  const shutdown = (): void => {
    void server.close().catch((error: unknown) => {
      process.stderr.write(`Unable to close the tracking server: ${errorMessage(error)}\n`);
      process.exitCode = 1;
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

interface DemoCliOptions {
  trackingUri?: string;
  directory: string;
  port: number;
  noBrowser: boolean;
  debug: boolean;
  refresh: boolean;
  directorySpecified: boolean;
  portSpecified: boolean;
  debugSpecified: boolean;
}

async function runDemo(args: string[]): Promise<void> {
  if (args.some((arg) => arg === "--help" || arg === "-h")) {
    printDemoHelp();
    return;
  }
  const options = parseDemoOptions(args);
  if (options.trackingUri !== undefined) {
    if (options.directorySpecified || options.portSpecified || options.debugSpecified) {
      throw new Error("--directory, --port, and --debug apply only when the demo starts a local server.");
    }
    const client = createTrackingClient({ trackingUri: options.trackingUri });
    await client.getServerInfo();
    const result = await seedMlflowDemo(client, { refresh: options.refresh });
    process.stdout.write(formatDemoResult(options.trackingUri, result) + "\n");
    if (!options.noBrowser) openDemoBrowser(options.trackingUri);
    return;
  }

  const directory = options.directory;
  if (options.refresh) await resetDemoDirectory(directory);
  await prepareDemoDirectory(directory);

  const server = createMlflowServer({
    host: "127.0.0.1",
    port: options.port,
    databasePath: join(directory, "mlflow.db"),
    artifactRoot: join(directory, "artifacts"),
    logger: options.debug,
  });
  let serverAddress: string | undefined;
  try {
    serverAddress = await server.listen();
    const result = await seedMlflowDemo(new MlflowClient({ trackingUri: serverAddress }));
    process.stdout.write(formatDemoResult(serverAddress, result) + "\n");
    if (!options.noBrowser) openDemoBrowser(serverAddress);

    const shutdown = (): void => {
      void server.close().catch((error: unknown) => {
        process.stderr.write(`Unable to close the demo tracking server: ${errorMessage(error)}\n`);
        process.exitCode = 1;
      });
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  } catch (error) {
    if (serverAddress !== undefined) await server.close().catch(() => undefined);
    throw error;
  }
}

interface DoctorCliOptions {
  trackingUri?: string;
  maskEnvs: boolean;
}

async function runDoctor(args: string[]): Promise<void> {
  if (args.some((arg) => arg === "--help" || arg === "-h")) {
    printDoctorHelp();
    return;
  }
  const options = parseDoctorOptions(args);
  const trackingUri = options.trackingUri ?? process.env.MLFLOW_TRACKING_URI ?? "http://127.0.0.1:5000";
  const report = await createMlflowDoctorReport(createTrackingClient({ trackingUri }), {
    trackingUri,
    maskEnvs: options.maskEnvs,
  });
  process.stdout.write(report.text + "\n");
  if (!report.trackingServerReachable) process.exitCode = 1;
}

async function runMcp(args: string[]): Promise<void> {
  const command = args[0];
  if (command === undefined || command === "--help" || command === "-h") {
    printMcpHelp();
    return;
  }
  if (command !== "run") throw new Error(`Unknown mcp command '${command}'.`);
  if (args.slice(1).some((argument) => argument === "--help" || argument === "-h")) {
    printMcpHelp();
    return;
  }
  if (args.length > 1) throw new Error(`Unknown option '${args[1]}' for mcp run.`);
  await runMlflowMcpServer({
    client: createTrackingClient({}),
    categories: mlflowMcpCategoriesFromEnvironment(),
  });
}

async function runDatabaseCommand(args: string[]): Promise<void> {
  const command = args[0];
  if (command === undefined || command === "--help" || command === "-h") {
    printDatabaseHelp();
    return;
  }
  if (command !== "upgrade") throw new Error(`Unknown database command '${command}'.`);
  if (args.slice(1).some((argument) => argument === "--help" || argument === "-h")) {
    printDatabaseUpgradeHelp();
    return;
  }

  const positional = args.slice(1);
  if (positional.length > 1 || positional.some((argument) => argument.startsWith("-"))) {
    throw new Error(`Usage: ${cliName} db upgrade [backend-store-uri]`);
  }
  const configuredUri = positional[0]
    ?? process.env.MLFLOW_BACKEND_STORE_URI
    ?? process.env.MLFLOW_SERVER_DATABASE;
  const trackingUri = process.env.MLFLOW_TRACKING_URI;
  const requestedUri = configuredUri ?? trackingUri ?? "./mlflow.db";
  if (!isDatabaseBackendUri(requestedUri)) {
    if (requestedUri === trackingUri) {
      throw new Error("Pass the tracking database URI, or set MLFLOW_BACKEND_STORE_URI. MLFLOW_TRACKING_URI points to a tracking server.");
    }
    throw new Error("The backend store URI must be a SQLite path or a PostgreSQL, MySQL, or SQL Server URI.");
  }
  if (requestedUri === ":memory:") throw new Error("Database upgrades require a persistent backend store URI.");
  const backendStoreUri = parseBackendStoreUri(requestedUri);
  const temporaryDirectory = await mkdtemp(join(tmpdir(), `${cliName}-db-upgrade-`));
  const traceArchivalConfigPath = process.env.MLFLOW_TRACE_ARCHIVAL_CONFIG;
  delete process.env.MLFLOW_TRACE_ARCHIVAL_CONFIG;
  let server: ReturnType<typeof createMlflowServer> | undefined;
  let failure: unknown;
  let failed = false;
  try {
    server = createMlflowServer({
      backendStoreUri,
      artifactRoot: join(temporaryDirectory, "artifacts"),
      webhookSecretKeyPath: process.env.MLFLOW_WEBHOOK_SECRET_KEY_PATH ?? join(temporaryDirectory, "webhook-key"),
      ...(process.env.MLFLOW_WEBHOOK_SECRET_ENCRYPTION_KEY === undefined
        ? {}
        : { webhookSecretEncryptionKey: process.env.MLFLOW_WEBHOOK_SECRET_ENCRYPTION_KEY }),
    });
    await server.app.ready();
  } catch (error) {
    failure = error;
    failed = true;
  } finally {
    if (server !== undefined) {
      try {
        await server.close();
      } catch (error) {
        if (!failed) {
          failure = error;
          failed = true;
        }
      }
    }
    if (traceArchivalConfigPath !== undefined) process.env.MLFLOW_TRACE_ARCHIVAL_CONFIG = traceArchivalConfigPath;
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
  if (failed) throw failure;
  process.stdout.write("MLflow tracking database schema is current.\n");
}

function isDatabaseBackendUri(value: string): boolean {
  return /^(?:sqlite:\/\/|postgres:\/\/|postgresql:\/\/|mysql:\/\/|mssql(?:\+tedious)?:\/\/)/i.test(value)
    || !/^[a-z][a-z\d+.-]*:\/\//i.test(value);
}

function printDatabaseHelp(): void {
  process.stdout.write([
    "Manage the MLflow tracking database",
    "",
    "Usage:",
    `  ${cliName} db upgrade [backend-store-uri]`,
    "",
    "Commands:",
    "  upgrade    Create or upgrade the tracking database schema",
    "",
    "Use MLFLOW_BACKEND_STORE_URI or MLFLOW_SERVER_DATABASE when the URI is omitted.",
  ].join("\n") + "\n");
}

function printDatabaseUpgradeHelp(): void {
  process.stdout.write([
    "Upgrade the MLflow tracking database schema",
    "",
    "Usage:",
    `  ${cliName} db upgrade [backend-store-uri]`,
    "",
    "The command uses the server schema initializer and does not bind a network port.",
    "If omitted, the URI comes from MLFLOW_BACKEND_STORE_URI, MLFLOW_SERVER_DATABASE,",
    "or a database-valued MLFLOW_TRACKING_URI; otherwise ./mlflow.db is used.",
  ].join("\n") + "\n");
}

function parseDoctorOptions(args: string[]): DoctorCliOptions {
  let trackingUri: string | undefined;
  let maskEnvs = false;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    if (argument === "--tracking-uri") {
      trackingUri = requireCliValue(args, index, argument);
      index += 1;
    } else if (argument === "--mask-envs") {
      maskEnvs = true;
    } else {
      throw new Error(`Unknown doctor option '${argument}'.`);
    }
  }
  return {
    ...(trackingUri === undefined ? {} : { trackingUri }),
    maskEnvs,
  };
}

function printDoctorHelp(): void {
  process.stdout.write([
    "Print runtime, environment, dependency, and tracking-server diagnostics",
    "",
    "Usage:",
    `  ${cliName} doctor [options]`,
    "",
    "Options:",
    "      --tracking-uri <uri>   Tracking server (default: MLFLOW_TRACKING_URI or localhost:5000)",
    "      --mask-envs            Mask values of MLFLOW_* environment variables",
    "  -h, --help                 Show this help",
  ].join("\n") + "\n");
}

function printMcpHelp(): void {
  process.stdout.write([
    "Connect an MCP-compatible client to MLflow tracking tools",
    "",
    "Usage:",
    `  ${cliName} mcp run`,
    "",
    "Environment:",
    "  MLFLOW_TRACKING_URI      Tracking server URL (default: http://127.0.0.1:5000)",
    "  MLFLOW_TRACKING_TOKEN    Optional bearer token",
    "  MLFLOW_TRACKING_USERNAME and MLFLOW_TRACKING_PASSWORD Optional Basic authentication",
    "  MLFLOW_WORKSPACE         Optional named workspace",
    "  MLFLOW_EXPERIMENT_ID     Default experiment for experiment-scoped tools",
    "  MLFLOW_MCP_TOOLS         genai (default) or a comma-separated category list",
    "                           traces, scorers, experiments, runs",
  ].join("\n") + "\n");
}

function parseDemoOptions(args: string[]): DemoCliOptions {
  let trackingUri: string | undefined;
  let directory = resolve("mlflow-demo");
  let port = 5000;
  let noBrowser = false;
  let debug = false;
  let refresh = false;
  let directorySpecified = false;
  let portSpecified = false;
  let debugSpecified = false;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    if (argument === "--tracking-uri") {
      trackingUri = requireCliValue(args, index, argument);
      index += 1;
    } else if (argument === "--directory") {
      directory = resolve(requireCliValue(args, index, argument));
      directorySpecified = true;
      index += 1;
    } else if (argument === "--port") {
      port = parseDemoPort(requireCliValue(args, index, argument));
      portSpecified = true;
      index += 1;
    } else if (argument === "--no-browser") {
      noBrowser = true;
    } else if (argument === "--debug") {
      debug = true;
      debugSpecified = true;
    } else if (argument === "--refresh") {
      refresh = true;
    } else {
      throw new Error(`Unknown demo option '${argument}'.`);
    }
  }

  trackingUri ??= process.env.MLFLOW_TRACKING_URI;
  return {
    ...(trackingUri === undefined ? {} : { trackingUri }),
    directory,
    port,
    noBrowser,
    debug,
    refresh,
    directorySpecified,
    portSpecified,
    debugSpecified,
  };
}

function requireCliValue(args: string[], index: number, option: string): string {
  const value = args[index + 1];
  if (value === undefined || value.length === 0 || value.startsWith("--")) {
    throw new Error(`${option} requires a value.`);
  }
  return value;
}

function parseDemoPort(value: string): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error("--port must be an integer between 0 and 65535.");
  }
  return port;
}

async function prepareDemoDirectory(directory: string): Promise<void> {
  const markerPath = join(directory, ".mlflow-demo");
  let directoryStats;
  try {
    directoryStats = await lstat(directory);
  } catch (error) {
    if (!isNodeError(error) || error.code !== "ENOENT") throw error;
  }

  if (directoryStats !== undefined) {
    if (!directoryStats.isDirectory() || directoryStats.isSymbolicLink()) {
      throw new Error(`Demo directory '${directory}' must be a real directory.`);
    }
    const entries = await readdir(directory);
    if (entries.includes(".mlflow-demo")) {
      const markerStats = await lstat(markerPath);
      if (!markerStats.isFile() || markerStats.isSymbolicLink()) {
        throw new Error(`Demo marker '${markerPath}' must be a regular file.`);
      }
      const marker = await readFile(markerPath, "utf8");
      if (marker !== "mlflow-typescript demo data\n") {
        throw new Error(`Demo marker '${markerPath}' has an unexpected value.`);
      }
      return;
    }
    if (entries.length > 0) {
      throw new Error(`Demo directory '${directory}' already contains files and is not owned by the MLflow demo. Choose an empty directory.`);
    }
  } else {
    await mkdir(directory, { recursive: true });
  }

  await writeFile(markerPath, "mlflow-typescript demo data\n", { encoding: "utf8", flag: "wx" });
}

async function resetDemoDirectory(directory: string): Promise<void> {
  let directoryStats;
  try {
    directoryStats = await lstat(directory);
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return;
    throw error;
  }
  if (!directoryStats.isDirectory() || directoryStats.isSymbolicLink()) {
    throw new Error(`Demo directory '${directory}' must be a real directory.`);
  }
  const markerPath = join(directory, ".mlflow-demo");
  let marker;
  try {
    const markerStats = await lstat(markerPath);
    if (!markerStats.isFile() || markerStats.isSymbolicLink()) {
      throw new Error(`Demo marker '${markerPath}' must be a regular file.`);
    }
    marker = await readFile(markerPath, "utf8");
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      throw new Error(`Cannot refresh '${directory}' because it has no MLflow demo marker. Choose a demo-owned directory.`);
    }
    throw error;
  }
  if (marker !== "mlflow-typescript demo data\n") {
    throw new Error(`Cannot refresh '${directory}' because its MLflow demo marker is invalid.`);
  }
  await rm(directory, { recursive: true, force: false });
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && "code" in error;
}

function formatDemoResult(trackingUri: string, result: Awaited<ReturnType<typeof seedMlflowDemo>>): string {
  const state = result.seeded ? "Created" : "Found existing";
  return [
    `${state} the MLflow TypeScript demo at ${trackingUri}`,
    `Experiment: ${result.experimentId}`,
    `Runs: ${result.runIds.length} | Traces: ${result.traceIds.length} | Dataset: ${result.datasetId || "not found"} | Prompt version: ${result.promptVersion || "not found"}`,
  ].join("\n");
}

function openDemoBrowser(url: string): void {
  const command = process.platform === "darwin"
    ? "open"
    : process.platform === "win32"
      ? "rundll32.exe"
      : "xdg-open";
  const args = process.platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url];
  const browser = spawn(command, args, { detached: true, stdio: "ignore" });
  browser.on("error", () => undefined);
  browser.unref();
}

function printDemoHelp(): void {
  process.stdout.write([
    "Start a local MLflow demo or add sample data to a tracking server",
    "",
    "Usage:",
    `  ${cliName} demo [options]`,
    "",
    "Options:",
    "      --tracking-uri <uri>   Seed an existing tracking server (default: MLFLOW_TRACKING_URI or local server)",
    "      --directory <path>     Local data directory (default: ./mlflow-demo)",
    "      --port <number>        Local server port (default: 5000; 0 selects an available port)",
    "      --no-browser           Do not open the browser",
    "      --debug                Enable local server logs",
    "      --refresh              Recreate demo data",
    "  -h, --help                 Show this help",
  ].join("\n") + "\n");
}

interface TrackingCliOptions {
  experimentId?: string;
  experimentName?: string;
  artifactLocation?: string;
  filename?: string;
  newName?: string;
  runId?: string;
  runName?: string;
  description?: string;
  tags: RunTag[];
  traceIds: string[];
  parentRunId?: string;
  status?: RunStatus;
  viewType?: ViewType;
  maxResults?: number;
  filter?: string;
  output: "table" | "json";
  trackingUri?: string;
  workspace?: string;
  traceArchivalRetention?: string;
}

type TrackingGroup = "experiments" | "runs";

async function manageExperiments(args: string[]): Promise<void> {
  const command = args[0];
  const commands = ["create", "csv", "search", "get", "rename", "update", "delete", "restore"];
  if (command === undefined || command === "--help" || command === "-h") {
    printTrackingHelp("experiments");
    return;
  }
  if (!commands.includes(command)) throw new Error("Unknown experiments command '" + command + "'.");
  if (args.slice(1).includes("--help") || args.slice(1).includes("-h")) {
    printTrackingCommandHelp("experiments", command);
    return;
  }
  if (command === "update") {
    await updateExperimentTracePolicy(args.slice(1));
    return;
  }
  validateTrackingCliOptions("experiments", command, args.slice(1));
  const options = parseTrackingCliOptions(args.slice(1));
  const client = createTrackingClient(options);

  if (command === "create") {
    if (options.experimentName === undefined) throw new Error("experiments create requires --experiment-name.");
    if (options.experimentId !== undefined || options.newName !== undefined || options.runId !== undefined) {
      throw new Error("experiments create accepts --experiment-name, --artifact-location, --trace-archival-retention, and --tags.");
    }
    const experimentId = await client.createExperiment(options.experimentName, {
      ...(options.artifactLocation === undefined ? {} : { artifactLocation: options.artifactLocation }),
      ...(options.tags.length === 0 ? {} : { tags: options.tags }),
      ...(options.traceArchivalRetention === undefined ? {} : { traceArchivalRetention: options.traceArchivalRetention }),
    });
    process.stdout.write("Created experiment " + experimentId + "\n");
    return;
  }

  if (command === "csv") {
    if (options.experimentId === undefined) throw new Error("experiments csv requires --experiment-id.");
    const runs = await searchAllRuns(client, options.experimentId, { ...options, maxResults: 100_000 });
    const csv = formatRunsAsCsv(runs);
    if (options.filename === undefined) {
      process.stdout.write(csv);
    } else {
      await writeFile(options.filename, csv, "utf8");
      process.stdout.write("Experiment " + options.experimentId + " exported to " + options.filename + "\n");
    }
    return;
  }

  if (command === "search") {
    if (options.experimentId !== undefined || options.experimentName !== undefined || options.runId !== undefined
      || options.artifactLocation !== undefined || options.newName !== undefined || options.runName !== undefined
      || options.description !== undefined || options.tags.length > 0 || options.traceArchivalRetention !== undefined) {
      throw new Error("experiments search accepts --view, --max-results, --filter, --output, --tracking-uri, and --workspace.");
    }
    const experiments = await searchAllExperiments(client, options);
    printExperiments(experiments, options.output);
    return;
  }

  if (command === "get") {
    const hasId = options.experimentId !== undefined;
    const hasName = options.experimentName !== undefined;
    if (hasId === hasName) throw new Error("experiments get requires exactly one of --experiment-id or --experiment-name.");
    const experiment = hasId
      ? await client.getExperiment(options.experimentId!)
      : await client.getExperimentByName(options.experimentName!);
    if (options.output === "json") process.stdout.write(JSON.stringify(experiment, null, 2) + "\n");
    else printExperiments([experiment], "table");
    return;
  }

  if (command === "rename") {
    if (options.experimentId === undefined || options.newName === undefined) {
      throw new Error("experiments rename requires --experiment-id and --new-name.");
    }
    await client.updateExperiment(options.experimentId, options.newName);
    process.stdout.write("Renamed experiment " + options.experimentId + " to " + options.newName + "\n");
    return;
  }

  if (options.experimentId === undefined) {
    throw new Error("experiments " + command + " requires --experiment-id.");
  }
  if (command === "delete") {
    await client.deleteExperiment(options.experimentId);
    process.stdout.write("Marked experiment " + options.experimentId + " for deletion\n");
  } else {
    await client.restoreExperiment(options.experimentId);
    process.stdout.write("Restored experiment " + options.experimentId + "\n");
  }
}

interface ExperimentUpdateCliOptions {
  experimentId?: string;
  traceArchivalRetention?: string;
  clearTraceArchivalRetention: boolean;
  traceArchiveNow: boolean;
  traceArchiveNowOlderThan?: string;
  clearTraceArchiveNow: boolean;
  trackingUri?: string;
  workspace?: string;
}

async function updateExperimentTracePolicy(args: string[]): Promise<void> {
  const options = parseExperimentUpdateCliOptions(args);
  if (options.experimentId === undefined || options.experimentId.trim().length === 0) {
    throw new Error("experiments update requires --experiment-id.");
  }
  const archiveRequests = Number(options.traceArchiveNow)
    + Number(options.traceArchiveNowOlderThan !== undefined)
    + Number(options.clearTraceArchiveNow);
  if (options.traceArchivalRetention !== undefined && options.clearTraceArchivalRetention) {
    throw new Error("Choose either --trace-archival-retention or --clear-trace-archival-retention.");
  }
  if (archiveRequests > 1) {
    throw new Error("Choose one of --trace-archive-now, --trace-archive-now-older-than, or --clear-trace-archive-now.");
  }
  if (options.traceArchivalRetention === undefined
    && !options.clearTraceArchivalRetention
    && archiveRequests === 0) {
    throw new Error("Provide at least one trace archival update option.");
  }

  const client = createTrackingClient(options);
  const actions: string[] = [];
  if (options.traceArchivalRetention !== undefined) {
    await client.setTraceArchivalRetention(options.experimentId, options.traceArchivalRetention);
    actions.push("retention set to " + options.traceArchivalRetention);
  } else if (options.clearTraceArchivalRetention) {
    await client.setTraceArchivalRetention(options.experimentId, null);
    actions.push("retention cleared");
  }
  if (options.traceArchiveNowOlderThan !== undefined) {
    await client.requestTraceArchiveNow(options.experimentId, options.traceArchiveNowOlderThan);
    actions.push("archive requested for traces older than " + options.traceArchiveNowOlderThan);
  } else if (options.traceArchiveNow) {
    await client.requestTraceArchiveNow(options.experimentId);
    actions.push("archive requested");
  } else if (options.clearTraceArchiveNow) {
    await client.clearTraceArchiveNow(options.experimentId);
    actions.push("archive request cleared");
  }
  process.stdout.write("Updated trace archival settings for experiment " + options.experimentId + ": " + actions.join("; ") + "\n");
}

function parseExperimentUpdateCliOptions(args: string[]): ExperimentUpdateCliOptions {
  const allowed = [
    "-x",
    "--experiment-id",
    "--trace-archival-retention",
    "--clear-trace-archival-retention",
    "--trace-archive-now",
    "--trace-archive-now-older-than",
    "--clear-trace-archive-now",
    "--tracking-uri",
    "--workspace",
  ];
  const options: ExperimentUpdateCliOptions = {
    clearTraceArchivalRetention: false,
    traceArchiveNow: false,
    clearTraceArchiveNow: false,
  };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    if (!allowed.includes(argument)) throw new Error("Unknown option '" + argument + "' for experiments update.");
    if (argument === "--clear-trace-archival-retention") {
      options.clearTraceArchivalRetention = true;
      continue;
    }
    if (argument === "--trace-archive-now") {
      options.traceArchiveNow = true;
      continue;
    }
    if (argument === "--clear-trace-archive-now") {
      options.clearTraceArchiveNow = true;
      continue;
    }
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error("Expected a value after " + argument + ".");
    index += 1;
    if (argument === "-x" || argument === "--experiment-id") options.experimentId = value;
    else if (argument === "--trace-archival-retention") {
      validateCliTraceDuration(value, argument);
      options.traceArchivalRetention = value;
    }
    else if (argument === "--trace-archive-now-older-than") {
      validateCliTraceDuration(value, argument);
      options.traceArchiveNowOlderThan = value;
    }
    else if (argument === "--tracking-uri") options.trackingUri = value;
    else if (argument === "--workspace") options.workspace = value;
  }
  return options;
}

function validateCliTraceDuration(value: string, option: string): void {
  const match = /^(\d+)(s|m|h|d|w)$/i.exec(value.trim());
  if (match === null) throw new Error(option + " must use a duration such as 12h, 7d, or 4w.");
  const amount = Number(match[1]);
  const multiplier = match[2]!.toLowerCase() === "s" ? 1_000
    : match[2]!.toLowerCase() === "m" ? 60_000
      : match[2]!.toLowerCase() === "h" ? 3_600_000
        : match[2]!.toLowerCase() === "d" ? 86_400_000
          : 604_800_000;
  if (!Number.isSafeInteger(amount * multiplier) || amount < 1) {
    throw new Error(option + " must be a positive safe duration.");
  }
}

async function manageRuns(args: string[]): Promise<void> {
  const command = args[0];
  const commands = ["create", "list", "describe", "link-traces", "delete", "restore"];
  if (command === undefined || command === "--help" || command === "-h") {
    printTrackingHelp("runs");
    return;
  }
  if (!commands.includes(command)) throw new Error("Unknown runs command '" + command + "'.");
  if (args.slice(1).includes("--help") || args.slice(1).includes("-h")) {
    printTrackingCommandHelp("runs", command);
    return;
  }
  validateTrackingCliOptions("runs", command, args.slice(1));
  const options = parseTrackingCliOptions(args.slice(1), "runs", command);
  const client = createTrackingClient(options);

  if (command === "create") {
    const selection = resolveTrackingExperimentSelection(options);
    const experimentId = await resolveTrackingExperimentId(
      client,
      selection.experimentId,
      selection.experimentName,
      true,
    );
    const tags = [...options.tags];
    if (options.description !== undefined) tags.push({ key: "mlflow.note.content", value: options.description });
    if (options.parentRunId !== undefined) tags.push({ key: "mlflow.parentRunId", value: options.parentRunId });
    const run = await client.createRun(experimentId, {
      ...(options.runName === undefined ? {} : { runName: options.runName }),
      tags,
    });
    const status = options.status ?? "FINISHED";
    await client.updateRun(run.info.run_id, { status, endTime: Date.now() });
    process.stdout.write("Created run " + run.info.run_id + " with status " + status + "\n");
    return;
  }

  if (command === "list") {
    const selection = resolveTrackingExperimentSelection(options);
    const experimentId = await resolveTrackingExperimentId(client, selection.experimentId, selection.experimentName);
    const runs = await searchAllRuns(client, experimentId, options);
    printRuns(runs, options.output);
    return;
  }

  if (command === "link-traces") {
    if (options.runId === undefined) throw new Error("runs link-traces requires --run-id.");
    if (options.traceIds.length === 0) throw new Error("runs link-traces requires at least one --trace-id.");
    if (options.traceIds.length > 100) throw new Error("runs link-traces accepts at most 100 trace IDs per command.");
    if (options.traceIds.some((traceId) => traceId.trim().length === 0)) {
      throw new Error("--trace-id values must not be empty.");
    }
    await client.linkTracesToRun(options.traceIds, options.runId);
    process.stdout.write("Linked " + options.traceIds.length + " trace(s) to run " + options.runId + "\n");
    return;
  }

  if (options.runId === undefined) throw new Error("runs " + command + " requires --run-id.");
  if (command === "describe") {
    const run = await client.getRun(options.runId);
    process.stdout.write(JSON.stringify(run, null, 2) + "\n");
  } else if (command === "delete") {
    await client.deleteRun(options.runId);
    process.stdout.write("Marked run " + options.runId + " for deletion\n");
  } else {
    await client.restoreRun(options.runId);
    process.stdout.write("Restored run " + options.runId + "\n");
  }
}

function parseTrackingCliOptions(args: string[], group?: TrackingGroup, command?: string): TrackingCliOptions {
  const options: TrackingCliOptions = { tags: [], traceIds: [], output: "table" };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error("Expected a value after " + argument + ".");
    index += 1;
    if (argument === "-x" || argument === "--experiment-id") options.experimentId = value;
    else if (argument === "-n" || argument === "--experiment-name") options.experimentName = value;
    else if (argument === "-l" || argument === "--artifact-location") options.artifactLocation = value;
    else if (argument === "-o" || argument === "--filename") options.filename = value;
    else if (argument === "--new-name") options.newName = value;
    else if (argument === "--run-id") options.runId = value;
    else if (argument === "--run-name") options.runName = value;
    else if (argument === "--description") options.description = value;
    else if (argument === "--trace-id" || (argument === "-t" && group === "runs" && command === "link-traces")) {
      options.traceIds.push(value);
    }
    else if (argument === "-t" || argument === "--tags") options.tags.push(parseCliTag(value, argument));
    else if (argument === "--parent-run-id") options.parentRunId = value;
    else if (argument === "--status") options.status = parseFinalRunStatus(value);
    else if (argument === "-v" || argument === "--view") options.viewType = parseCliViewType(value);
    else if (argument === "--max-results") options.maxResults = parsePositiveCliInteger(value, argument);
    else if (argument === "--filter" || argument === "--filter-string") options.filter = value;
    else if (argument === "--output") options.output = parseCliOutput(value);
    else if (argument === "--tracking-uri") options.trackingUri = value;
    else if (argument === "--workspace") options.workspace = value;
    else if (argument === "--trace-archival-retention") options.traceArchivalRetention = value;
    else throw new Error("Unknown tracking option '" + argument + "'.");
  }
  return options;
}

function parseCliTag(value: string, option: string): RunTag {
  const separator = value.indexOf("=");
  if (separator <= 0) throw new Error(option + " expects a key=value pair.");
  return { key: value.slice(0, separator), value: value.slice(separator + 1) };
}

function parseFinalRunStatus(value: string): RunStatus {
  const normalized = value.toUpperCase();
  if (normalized === "FINISHED" || normalized === "FAILED" || normalized === "KILLED") return normalized;
  throw new Error("--status must be FINISHED, FAILED, or KILLED.");
}

function parseCliViewType(value: string): ViewType {
  const normalized = value.toLowerCase().replaceAll("-", "_");
  if (normalized === "active" || normalized === "active_only") return "ACTIVE_ONLY";
  if (normalized === "deleted" || normalized === "deleted_only") return "DELETED_ONLY";
  if (normalized === "all") return "ALL";
  throw new Error("--view must be active, deleted, or all.");
}

function parsePositiveCliInteger(value: string, option: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new Error(option + " must be a positive integer.");
  return parsed;
}

function parseCliOutput(value: string): "table" | "json" {
  if (value === "table" || value === "json") return value;
  throw new Error("--output must be table or json.");
}

async function resolveTrackingExperimentId(
  client: MlflowClient,
  experimentId?: string,
  experimentName?: string,
  createIfMissing = false,
): Promise<string> {
  if (experimentId !== undefined && experimentName !== undefined) {
    throw new Error("Choose either --experiment-id or --experiment-name.");
  }
  if (experimentId !== undefined) return experimentId;
  const name = experimentName;
  if (name === undefined) throw new Error("Provide --experiment-id or --experiment-name.");
  try {
    return (await client.getExperimentByName(name)).experiment_id;
  } catch (error) {
    if (!(error instanceof MlflowError) || error.status !== 404) throw error;
    if (!createIfMissing) throw error;
  }
  try {
    return await client.createExperiment(name);
  } catch (error) {
    if (!(error instanceof MlflowError) || error.status !== 409) throw error;
    return (await client.getExperimentByName(name)).experiment_id;
  }
}

function resolveTrackingExperimentSelection(options: TrackingCliOptions): {
  experimentId?: string;
  experimentName?: string;
} {
  if (options.experimentId !== undefined && options.experimentName !== undefined) {
    throw new Error("Choose either --experiment-id or --experiment-name.");
  }
  if (options.experimentId !== undefined) return { experimentId: options.experimentId };
  if (options.experimentName !== undefined) return { experimentName: options.experimentName };

  const experimentId = process.env.MLFLOW_EXPERIMENT_ID;
  const experimentName = process.env.MLFLOW_EXPERIMENT_NAME;
  if (experimentId !== undefined && experimentName !== undefined) {
    throw new Error("Choose either MLFLOW_EXPERIMENT_ID or MLFLOW_EXPERIMENT_NAME.");
  }
  return {
    ...(experimentId === undefined ? {} : { experimentId }),
    ...(experimentName === undefined ? {} : { experimentName }),
  };
}

function validateTrackingCliOptions(group: TrackingGroup, command: string, args: string[]): void {
  const common = ["--tracking-uri", "--workspace"];
  const allowed = group === "experiments"
    ? command === "create"
      ? ["-n", "--experiment-name", "-l", "--artifact-location", "--trace-archival-retention", "-t", "--tags", ...common]
      : command === "csv"
        ? ["-x", "--experiment-id", "-o", "--filename", ...common]
        : command === "search"
        ? ["-v", "--view", "--max-results", "--filter", "--filter-string", "--output", ...common]
        : command === "get"
          ? ["-x", "--experiment-id", "-n", "--experiment-name", "--output", ...common]
          : command === "rename"
            ? ["-x", "--experiment-id", "--new-name", ...common]
            : ["-x", "--experiment-id", ...common]
    : command === "create"
      ? ["-x", "--experiment-id", "-n", "--experiment-name", "--run-name", "--description", "-t", "--tags", "--parent-run-id", "--status", ...common]
      : command === "list"
        ? ["-x", "--experiment-id", "-n", "--experiment-name", "-v", "--view", "--max-results", "--filter", "--filter-string", "--output", ...common]
        : command === "link-traces"
          ? ["--run-id", "-t", "--trace-id", ...common]
          : ["--run-id", ...common];

  for (let index = 0; index < args.length; index += 1) {
    const option = args[index]!;
    if (!allowed.includes(option)) throw new Error("Unknown option '" + option + "' for " + group + " " + command + ".");
    index += 1;
  }
}

async function searchAllExperiments(client: MlflowClient, options: TrackingCliOptions): Promise<Experiment[]> {
  const results: Experiment[] = [];
  const seenPageTokens = new Set<string>();
  let pageToken: string | undefined;
  do {
    const remaining = options.maxResults === undefined ? 1000 : options.maxResults - results.length;
    if (remaining <= 0) break;
    const page = await client.searchExperiments({
      viewType: options.viewType ?? "ACTIVE_ONLY",
      maxResults: Math.min(1000, remaining),
      ...(options.filter === undefined ? {} : { filter: options.filter }),
      ...(pageToken === undefined ? {} : { pageToken }),
    });
    results.push(...page.items);
    pageToken = page.nextPageToken;
    if (pageToken !== undefined) {
      if (seenPageTokens.has(pageToken)) throw new Error("Experiment search returned a repeated page token.");
      seenPageTokens.add(pageToken);
    }
  } while (pageToken !== undefined);
  return results;
}

async function searchAllRuns(client: MlflowClient, experimentId: string, options: TrackingCliOptions): Promise<Run[]> {
  const results: Run[] = [];
  const seenPageTokens = new Set<string>();
  let pageToken: string | undefined;
  do {
    const remaining = options.maxResults === undefined ? 1000 : options.maxResults - results.length;
    if (remaining <= 0) break;
    const page = await client.searchRuns({
      experimentIds: [experimentId],
      viewType: options.viewType ?? "ACTIVE_ONLY",
      maxResults: Math.min(1000, remaining),
      ...(options.filter === undefined ? {} : { filter: options.filter }),
      ...(pageToken === undefined ? {} : { pageToken }),
    });
    results.push(...page.items);
    pageToken = page.nextPageToken;
    if (pageToken !== undefined) {
      if (seenPageTokens.has(pageToken)) throw new Error("Run search returned a repeated page token.");
      seenPageTokens.add(pageToken);
    }
  } while (pageToken !== undefined);
  return results;
}

function printExperiments(experiments: Experiment[], output: "table" | "json"): void {
  if (output === "json") {
    process.stdout.write(JSON.stringify(experiments, null, 2) + "\n");
    return;
  }
  printCliTable(
    ["experiment_id", "name", "lifecycle_stage", "artifact_location"],
    experiments.map((experiment) => [
      experiment.experiment_id,
      experiment.name,
      experiment.lifecycle_stage,
      experiment.artifact_location,
    ]),
  );
}

function printRuns(runs: Run[], output: "table" | "json"): void {
  if (output === "json") {
    process.stdout.write(JSON.stringify(runs, null, 2) + "\n");
    return;
  }
  printCliTable(
    ["run_id", "run_name", "status", "start_time", "lifecycle_stage"],
    runs.map((run) => [
      run.info.run_id,
      run.info.run_name ?? "",
      run.info.status,
      formatCliTimestamp(run.info.start_time),
      run.info.lifecycle_stage,
    ]),
  );
}

function printCliTable(headers: string[], rows: string[][]): void {
  const widths = headers.map((header, index) => Math.max(
    header.length,
    ...rows.map((row) => sanitizeCliCell(row[index] ?? "").length),
  ));
  const formatRow = (row: string[]): string => row
    .map((cell, index) => sanitizeCliCell(cell ?? "").padEnd(widths[index]!))
    .join("  ");
  process.stdout.write(formatRow(headers) + "\n");
  process.stdout.write(widths.map((width) => "-".repeat(width)).join("  ") + "\n");
  for (const row of rows) process.stdout.write(formatRow(row) + "\n");
}

function formatRunsAsCsv(runs: Run[]): string {
  const metrics = new Set<string>();
  const params = new Set<string>();
  const tags = new Set<string>();
  for (const run of runs) {
    for (const metric of run.data.metrics) metrics.add(metric.key);
    for (const param of run.data.params) params.add(param.key);
    for (const tag of run.data.tags) tags.add(tag.key);
  }

  const headers = [
    "run_id",
    "experiment_id",
    "status",
    "artifact_uri",
    "start_time",
    "end_time",
    ...[...metrics].map((key) => "metrics." + key),
    ...[...params].map((key) => "params." + key),
    ...[...tags].map((key) => "tags." + key),
  ];
  const rows = runs.map((run) => {
    const metricValues = new Map(run.data.metrics.map((metric) => [metric.key, metric.value]));
    const paramValues = new Map(run.data.params.map((param) => [param.key, param.value]));
    const tagValues = new Map(run.data.tags.map((tag) => [tag.key, tag.value]));
    return [
      run.info.run_id,
      run.info.experiment_id,
      run.info.status,
      run.info.artifact_uri,
      formatCsvTimestamp(run.info.start_time),
      formatCsvTimestamp(run.info.end_time),
      ...[...metrics].map((key) => metricValues.get(key)),
      ...[...params].map((key) => paramValues.get(key)),
      ...[...tags].map((key) => tagValues.get(key)),
    ];
  });
  return [
    headers.map(escapeCsvCell).join(","),
    ...rows.map((row) => row.map(escapeCsvCell).join(",")),
  ].join("\n") + "\n";
}

function formatCsvTimestamp(value: number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "" : date.toISOString();
}

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined || (typeof value === "number" && !Number.isFinite(value))) return "";
  const text = String(value);
  return /[",\r\n]/.test(text) ? "\"" + text.replaceAll("\"", "\"\"") + "\"" : text;
}

function sanitizeCliCell(value: string): string {
  return value.replaceAll("\r", " ").replaceAll("\n", " ");
}

function formatCliTimestamp(value: number): string {
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? String(value) : date.toISOString();
}

function createTrackingClient(options: { trackingUri?: string; workspace?: string }): MlflowClient {
  const trackingUri = options.trackingUri ?? process.env.MLFLOW_TRACKING_URI ?? "http://127.0.0.1:5000";
  const workspace = options.workspace ?? process.env.MLFLOW_WORKSPACE;
  return new MlflowClient({
    trackingUri,
    ...(workspace === undefined ? {} : { workspace }),
    ...(process.env.MLFLOW_TRACKING_TOKEN === undefined ? {} : { token: process.env.MLFLOW_TRACKING_TOKEN }),
    ...(process.env.MLFLOW_TRACKING_USERNAME === undefined ? {} : { username: process.env.MLFLOW_TRACKING_USERNAME }),
    ...(process.env.MLFLOW_TRACKING_PASSWORD === undefined ? {} : { password: process.env.MLFLOW_TRACKING_PASSWORD }),
  });
}

function printTrackingHelp(group: TrackingGroup): void {
  const commands = group === "experiments"
    ? ["create", "csv", "search", "get", "rename", "update", "delete", "restore"]
    : ["create", "list", "describe", "link-traces", "delete", "restore"];
  process.stdout.write([
    "Manage MLflow " + group,
    "",
    "Usage:",
    `  ${cliName} ` + group + " <" + commands.join("|") + "> [options]",
    "",
    "Set MLFLOW_TRACKING_URI to select the tracking server. MLFLOW_WORKSPACE and MLFLOW_TRACKING_* configure workspace and authentication.",
  ].join("\n") + "\n");
}

function printTrackingCommandHelp(group: TrackingGroup, command: string): void {
  const common = [
    "      --tracking-uri <uri>       Tracking server (default: MLFLOW_TRACKING_URI or localhost:5000)",
    "      --workspace <name>         Workspace (default: MLFLOW_WORKSPACE or default)",
    "  -h, --help                     Show this help",
  ];
  const groupOptions = group === "experiments"
    ? command === "create" || command === "search"
      ? []
      : command === "get"
        ? ["  -x, --experiment-id <id>      Experiment ID", "  -n, --experiment-name <name>  Experiment name"]
        : ["  -x, --experiment-id <id>      Experiment ID"]
    : command === "create" || command === "list"
      ? ["  -x, --experiment-id <id>      Experiment ID (default: MLFLOW_EXPERIMENT_ID)", "  -n, --experiment-name <name>  Experiment name (default: MLFLOW_EXPERIMENT_NAME)"]
      : ["      --run-id <id>              Run ID"];
  const actionOptions = command === "create" && group === "experiments"
    ? ["  -n, --experiment-name <name>  Required experiment name", "  -l, --artifact-location <uri> Experiment artifact location", "      --trace-archival-retention <duration> Experiment trace retention", "  -t, --tags <key=value>         Experiment tag (repeatable)"]
    : group === "experiments" && command === "csv"
      ? ["  -o, --filename <path>          CSV file path (default: stdout)"]
    : group === "experiments" && command === "update"
      ? [
        "      --trace-archival-retention <duration> Set retention such as 7d",
        "      --clear-trace-archival-retention     Inherit broader retention",
        "      --trace-archive-now                  Request archive processing",
        "      --trace-archive-now-older-than <age> Limit request by trace age",
        "      --clear-trace-archive-now            Clear a pending request",
      ]
    : group === "experiments" && command === "search"
      ? ["  -v, --view <view>             active, deleted, or all (default: active)", "      --max-results <number>     Maximum total experiments", "      --filter <expression>      MLflow experiment filter", "      --output <format>          table or json (default: table)"]
      : group === "experiments" && command === "get"
        ? ["      --output <format>          table or json (default: table)"]
        : group === "experiments" && command === "rename"
          ? ["      --new-name <name>          New experiment name"]
          : group === "runs" && command === "create"
            ? ["      --run-name <name>          Human-readable run name", "      --description <text>        Run description", "  -t, --tags <key=value>         Run tag (repeatable)", "      --parent-run-id <id>        Parent run ID", "      --status <status>           FINISHED, FAILED, or KILLED (default: FINISHED)"]
            : group === "runs" && command === "link-traces"
              ? ["  -t, --trace-id <id>            Trace ID to link (repeatable, max 100)"]
            : group === "runs" && command === "list"
              ? ["  -v, --view <view>             active, deleted, or all (default: active)", "      --max-results <number>     Maximum total runs", "      --filter <expression>      MLflow run filter", "      --output <format>          table or json (default: table)"]
              : [];
  const header = group === "experiments" && command === "create"
    ? "Create an experiment"
    : group === "experiments" && command === "csv"
      ? "Export experiment runs as CSV"
    : group === "experiments" && command === "update"
      ? "Update experiment trace archival settings"
    : group === "experiments" && command === "search"
      ? "Search experiments"
      : group === "experiments" && command === "get"
        ? "Get an experiment"
        : group === "experiments" && command === "rename"
          ? "Rename an experiment"
          : group === "experiments" && command === "delete"
            ? "Delete an experiment"
            : group === "experiments"
              ? "Restore an experiment"
              : group === "runs" && command === "create"
                ? "Create and close a run"
                    : group === "runs" && command === "link-traces"
                      ? "Link traces to a run"
                    : group === "runs" && command === "list"
                  ? "List runs in an experiment"
                  : group === "runs" && command === "describe"
                    ? "Describe a run"
                    : group === "runs" && command === "delete"
                      ? "Delete a run"
                      : "Restore a run";
  process.stdout.write([
    header,
    "",
    "Options:",
    ...actionOptions,
    ...groupOptions,
    ...common,
  ].join("\n") + "\n");
}

interface TraceCliOptions {
  experimentId?: string;
  modelId?: string;
  traceId?: string;
  traceIds: string[];
  filterString?: string;
  maxResults?: number;
  orderBy?: string[];
  pageToken?: string;
  runId?: string;
  includeSpans: boolean;
  output: "table" | "json";
  extractFields?: TraceCliFieldSelector[];
  maxTimestampMillis?: number;
  maxTraces?: number;
  key?: string;
  value?: string;
  assessmentId?: string;
  assessmentName?: string;
  sourceType?: TraceAssessmentSourceType;
  sourceId?: string;
  rationale?: string;
  metadata?: string;
  spanId?: string;
  scorerModule?: string;
  scorerNames?: string[];
  maxConcurrency?: number;
  trackingUri?: string;
  workspace?: string;
}

interface TraceCliFieldSelector {
  label: string;
  segments: string[];
}

type TraceCommand =
  | "search"
  | "get"
  | "evaluate"
  | "delete"
  | "set-tag"
  | "delete-tag"
  | "log-feedback"
  | "log-expectation"
  | "get-assessment"
  | "update-assessment"
  | "delete-assessment";

async function manageTraces(args: string[]): Promise<void> {
  const command = args[0];
  const commands: TraceCommand[] = [
    "search", "get", "evaluate", "delete", "set-tag", "delete-tag", "log-feedback", "log-expectation",
    "get-assessment", "update-assessment", "delete-assessment",
  ];
  if (command === undefined || command === "--help" || command === "-h") {
    printTraceHelp();
    return;
  }
  if (!commands.includes(command as TraceCommand)) throw new Error("Unknown traces command '" + command + "'.");
  const traceCommand = command as TraceCommand;
  if (args.slice(1).includes("--help") || args.slice(1).includes("-h")) {
    printTraceCommandHelp(traceCommand);
    return;
  }
  const options = parseTraceCliOptions(traceCommand, args.slice(1));
  const client = createTrackingClient(options);

  if (traceCommand === "evaluate") {
    if (options.traceIds.length === 0) throw new Error("traces evaluate requires at least one --trace-ids value.");
    if (options.scorerModule === undefined) throw new Error("traces evaluate requires --scorer-module.");
    const loaded = await import(resolveCliModuleSpecifier(options.scorerModule)) as { default?: unknown; scorers?: unknown };
    const scorerExport = loaded.scorers ?? loaded.default;
    if (!Array.isArray(scorerExport) || scorerExport.length === 0 || !scorerExport.every(isCliTraceEvaluationScorer)) {
      throw new Error("The scorer module must export a non-empty scorer array as 'scorers' or the default export.");
    }
    const availableScorers = scorerExport as MlflowTraceEvaluationScorer[];
    const selectedScorers = options.scorerNames === undefined
      ? availableScorers
      : options.scorerNames.map((name) => {
        const scorer = availableScorers.find((candidate) => candidate.name === name);
        if (scorer === undefined) throw new Error(`Scorer '${name}' is not exported by '${options.scorerModule}'.`);
        return scorer;
      });
    const results = await client.evaluateTraces({
      traceIds: options.traceIds,
      scorers: selectedScorers,
      ...(options.maxConcurrency === undefined ? {} : { maxConcurrency: options.maxConcurrency }),
    });
    if (options.output === "json") {
      process.stdout.write(JSON.stringify(results, null, 2) + "\n");
    } else {
      printCliTable(
        ["trace_id", "scores", "scorer_errors"],
        results.map((result) => [result.traceId, JSON.stringify(result.scores), JSON.stringify(result.scorerErrors)]),
      );
    }
    return;
  }

  if (traceCommand === "search") {
    const experimentId = resolveTraceExperimentId(options.experimentId);
    const escapedRunId = options.runId?.replaceAll("'", "''");
    const filter = escapedRunId === undefined
      ? options.filterString
      : options.filterString === undefined
        ? "run_id = '" + escapedRunId + "'"
        : "(" + options.filterString + ") AND run_id = '" + escapedRunId + "'";
    const page = await client.searchTraces({
      experimentIds: [experimentId],
      maxResults: options.maxResults ?? 100,
      includeSpans: options.includeSpans,
      ...(options.modelId === undefined ? {} : { modelId: options.modelId }),
      ...(filter === undefined ? {} : { filter }),
      ...(options.orderBy === undefined ? {} : { orderBy: options.orderBy }),
      ...(options.pageToken === undefined ? {} : { pageToken: options.pageToken }),
    });
    if (options.output === "json") {
      process.stdout.write(JSON.stringify({
        traces: page.items.map((trace) => selectTraceFields(traceToCliJson(trace), options.extractFields)),
        next_page_token: page.nextPageToken ?? null,
      }, null, 2) + "\n");
    } else if (options.extractFields !== undefined) {
      printTraceFieldTable(page.items, options.extractFields);
    } else {
      printTraceTable(page.items);
      if (page.nextPageToken !== undefined) process.stdout.write("\nNext page token: " + page.nextPageToken + "\n");
    }
    return;
  }

  if (traceCommand === "get") {
    const trace = await client.getTrace(requireTraceId(options));
    process.stdout.write(JSON.stringify(selectTraceFields(traceToCliJson(trace), options.extractFields), null, 2) + "\n");
    return;
  }

  if (traceCommand === "get-assessment") {
    const assessment = await client.getAssessment(requireTraceId(options), requireAssessmentId(options));
    process.stdout.write(JSON.stringify(assessment, null, 2) + "\n");
    return;
  }

  if (traceCommand === "delete-assessment") {
    const traceId = requireTraceId(options);
    const assessmentId = requireAssessmentId(options);
    await client.deleteAssessment(traceId, assessmentId);
    process.stdout.write("Deleted assessment " + assessmentId + " from trace " + traceId + ".\n");
    return;
  }

  if (traceCommand === "update-assessment") {
    const traceId = requireTraceId(options);
    const assessmentId = requireAssessmentId(options);
    if (options.value === undefined && options.rationale === undefined && options.metadata === undefined) {
      throw new Error("traces update-assessment requires --value, --rationale, or --metadata.");
    }
    const existing = await client.getAssessment(traceId, assessmentId);
    const updates: Partial<TraceAssessment> = {};
    const updateMask: Array<keyof TraceAssessment> = [];
    if (options.value !== undefined) {
      const value = parseTraceAssessmentValue(options.value);
      if (existing.feedback !== undefined) {
        if (value === null) throw new Error("A feedback value cannot be null.");
        updates.feedback = { value };
        updateMask.push("feedback");
      } else if (existing.expectation !== undefined) {
        updates.expectation = { value };
        updateMask.push("expectation");
      } else {
        throw new Error("Only feedback and expectation assessments accept --value.");
      }
    }
    if (options.rationale !== undefined) {
      if (existing.feedback === undefined) throw new Error("Rationale can be updated on feedback assessments.");
      updates.rationale = options.rationale;
      updateMask.push("rationale");
    }
    if (options.metadata !== undefined) {
      updates.metadata = parseTraceAssessmentMetadata(options.metadata);
      updateMask.push("metadata");
    }
    await client.updateAssessment(traceId, assessmentId, updates, updateMask);
    process.stdout.write("Updated assessment " + assessmentId + " in trace " + traceId + ".\n");
    return;
  }

  if (traceCommand === "log-feedback" || traceCommand === "log-expectation") {
    const traceId = requireTraceId(options);
    if (options.assessmentName === undefined) throw new Error("traces " + traceCommand + " requires --name.");
    if (options.value === undefined) throw new Error("traces " + traceCommand + " requires --value.");
    const value = parseTraceAssessmentValue(options.value);
    const metadata = options.metadata === undefined ? undefined : parseTraceAssessmentMetadata(options.metadata);
    const source = {
      source_type: options.sourceType ?? (traceCommand === "log-feedback" ? "CODE" : "HUMAN"),
      source_id: options.sourceId ?? process.env.MLFLOW_TRACKING_USERNAME ?? `${cliName}-cli`,
    } satisfies { source_type: TraceAssessmentSourceType; source_id: string };
    const commonAssessment = {
      trace_id: traceId,
      assessment_name: options.assessmentName,
      source,
      ...(options.spanId === undefined ? {} : { span_id: options.spanId }),
      ...(metadata === undefined ? {} : { metadata }),
    };
    let assessment: TraceAssessment;
    if (traceCommand === "log-feedback") {
      if (value === null) throw new Error("A feedback value cannot be null.");
      assessment = await client.createAssessment({
        ...commonAssessment,
        feedback: { value },
        ...(options.rationale === undefined ? {} : { rationale: options.rationale }),
      });
    } else {
      assessment = await client.createAssessment({ ...commonAssessment, expectation: { value } });
    }
    const kind = traceCommand === "log-feedback" ? "feedback" : "expectation";
    process.stdout.write("Logged " + kind + " '" + options.assessmentName + "' to trace " + traceId + ". Assessment ID: " + assessment.assessment_id + "\n");
    return;
  }

  if (traceCommand === "delete") {
    const experimentId = resolveTraceExperimentId(options.experimentId);
    const hasTraceIds = options.traceIds.length > 0;
    const hasTimestamp = options.maxTimestampMillis !== undefined;
    if (hasTraceIds === hasTimestamp) {
      throw new Error("traces delete requires --trace-ids or --max-timestamp-millis.");
    }
    if (hasTraceIds && options.maxTraces !== undefined) {
      throw new Error("--max-traces can only be used with --max-timestamp-millis.");
    }
    const deleted = await client.deleteTraces(experimentId, {
      ...(hasTraceIds ? { requestIds: options.traceIds } : {}),
      ...(options.maxTimestampMillis === undefined ? {} : { maxTimestampMillis: options.maxTimestampMillis }),
      ...(options.maxTraces === undefined ? {} : { maxTraces: options.maxTraces }),
    });
    process.stdout.write("Deleted " + deleted + " trace(s) from experiment " + experimentId + ".\n");
    return;
  }

  const traceId = requireTraceId(options);
  if (options.key === undefined) throw new Error("traces " + traceCommand + " requires --key.");
  if (traceCommand === "set-tag") {
    if (options.value === undefined) throw new Error("traces set-tag requires --value.");
    await client.setTraceTag(traceId, options.key, options.value);
    process.stdout.write("Set tag '" + options.key + "' on trace " + traceId + ".\n");
  } else {
    await client.deleteTraceTag(traceId, options.key);
    process.stdout.write("Deleted tag '" + options.key + "' from trace " + traceId + ".\n");
  }
}

function parseTraceCliOptions(command: TraceCommand, args: string[]): TraceCliOptions {
  const common = ["--tracking-uri", "--workspace"];
  const allowed: Record<TraceCommand, string[]> = {
    search: ["-x", "--experiment-id", "--filter-string", "--max-results", "--order-by", "--page-token", "--run-id", "--model-id", "--include-spans", "--no-include-spans", "--output", "--extract-fields", ...common],
    get: ["--trace-id", "--extract-fields", ...common],
    evaluate: ["--trace-ids", "--scorer-module", "--scorers", "--max-concurrency", "--output", ...common],
    delete: ["-x", "--experiment-id", "--trace-ids", "--max-timestamp-millis", "--max-traces", ...common],
    "set-tag": ["--trace-id", "--key", "--value", ...common],
    "delete-tag": ["--trace-id", "--key", ...common],
    "log-feedback": ["--trace-id", "--name", "--value", "--source-type", "--source-id", "--rationale", "--metadata", "--span-id", ...common],
    "log-expectation": ["--trace-id", "--name", "--value", "--source-type", "--source-id", "--metadata", "--span-id", ...common],
    "get-assessment": ["--trace-id", "--assessment-id", ...common],
    "update-assessment": ["--trace-id", "--assessment-id", "--value", "--rationale", "--metadata", ...common],
    "delete-assessment": ["--trace-id", "--assessment-id", ...common],
  };
  const options: TraceCliOptions = { traceIds: [], includeSpans: true, output: "table" };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    if (!allowed[command].includes(argument)) throw new Error("Unknown option '" + argument + "' for traces " + command + ".");
    if (argument === "--include-spans" || argument === "--no-include-spans") {
      options.includeSpans = argument === "--include-spans";
      continue;
    }
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error("Expected a value after " + argument + ".");
    index += 1;
    if (argument === "-x" || argument === "--experiment-id") options.experimentId = value;
    else if (argument === "--trace-id") options.traceId = value;
    else if (argument === "--trace-ids") {
      const traceIds = value.split(",").map((traceId) => traceId.trim());
      if (traceIds.some((traceId) => traceId.length === 0)) throw new Error("--trace-ids expects comma-separated non-empty IDs.");
      options.traceIds.push(...traceIds);
    }
    else if (argument === "--scorer-module") options.scorerModule = value;
    else if (argument === "--scorers") {
      const scorerNames = value.split(",").map((name) => name.trim());
      if (scorerNames.some((name) => name.length === 0)) throw new Error("--scorers expects comma-separated non-empty names.");
      options.scorerNames ??= [];
      options.scorerNames.push(...scorerNames);
    }
    else if (argument === "--max-concurrency") options.maxConcurrency = parsePositiveCliInteger(value, argument);
    else if (argument === "--filter-string") options.filterString = value;
    else if (argument === "--max-results") options.maxResults = parsePositiveCliInteger(value, argument);
    else if (argument === "--order-by") {
      const orderBy = value.split(",").map((field) => field.trim()).filter((field) => field.length > 0);
      if (orderBy.length === 0) throw new Error("--order-by expects one or more comma-separated fields.");
      options.orderBy = orderBy;
    }
    else if (argument === "--page-token") options.pageToken = value;
    else if (argument === "--run-id") options.runId = value;
    else if (argument === "--model-id") options.modelId = value;
    else if (argument === "--output") options.output = parseCliOutput(value);
    else if (argument === "--extract-fields") options.extractFields = parseTraceFieldSelectors(value);
    else if (argument === "--max-timestamp-millis") options.maxTimestampMillis = parseNonNegativeCliInteger(value, argument);
    else if (argument === "--max-traces") options.maxTraces = parsePositiveCliInteger(value, argument);
    else if (argument === "--key") options.key = value;
    else if (argument === "--value") options.value = value;
    else if (argument === "--assessment-id") options.assessmentId = value;
    else if (argument === "--name") options.assessmentName = value;
    else if (argument === "--source-type") options.sourceType = parseTraceAssessmentSourceType(value);
    else if (argument === "--source-id") options.sourceId = value;
    else if (argument === "--rationale") options.rationale = value;
    else if (argument === "--metadata") options.metadata = value;
    else if (argument === "--span-id") options.spanId = value;
    else if (argument === "--tracking-uri") options.trackingUri = value;
    else if (argument === "--workspace") options.workspace = value;
  }
  return options;
}

function parseNonNegativeCliInteger(value: string, option: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error(option + " must be a non-negative integer.");
  return parsed;
}

function resolveTraceExperimentId(experimentId?: string): string {
  const resolved = experimentId ?? process.env.MLFLOW_EXPERIMENT_ID;
  if (resolved === undefined) throw new Error("Provide --experiment-id or set MLFLOW_EXPERIMENT_ID.");
  return resolved;
}

function requireTraceId(options: TraceCliOptions): string {
  if (options.traceId === undefined) throw new Error("This traces command requires --trace-id.");
  return options.traceId;
}

function requireAssessmentId(options: TraceCliOptions): string {
  if (options.assessmentId === undefined) throw new Error("This traces command requires --assessment-id.");
  return options.assessmentId;
}

function parseTraceAssessmentSourceType(value: string): TraceAssessmentSourceType {
  if (value === "HUMAN" || value === "LLM_JUDGE" || value === "CODE") return value;
  throw new Error("--source-type must be HUMAN, LLM_JUDGE, or CODE.");
}

function isCliTraceEvaluationScorer(value: unknown): value is MlflowTraceEvaluationScorer {
  return typeof value === "object"
    && value !== null
    && !Array.isArray(value)
    && typeof (value as { name?: unknown }).name === "string"
    && typeof (value as { score?: unknown }).score === "function";
}

function resolveCliModuleSpecifier(specifier: string): string {
  if (specifier.startsWith("file:")) return specifier;
  if (specifier.startsWith(".") || specifier.startsWith("/")) return pathToFileURL(resolve(specifier)).href;
  return specifier;
}

function parseTraceAssessmentValue(value: string): TraceAssessmentValue {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return value;
  }
  if (!isCliTraceAssessmentValue(parsed)) {
    throw new Error("--value must be a JSON value with finite numbers.");
  }
  return parsed;
}

function isCliTraceAssessmentValue(value: unknown, depth = 0): value is TraceAssessmentValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (depth > 100 || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.every((entry) => isCliTraceAssessmentValue(entry, depth + 1));
  const prototype = Object.getPrototypeOf(value);
  return (prototype === Object.prototype || prototype === null)
    && Object.values(value).every((entry) => isCliTraceAssessmentValue(entry, depth + 1));
}

function parseTraceAssessmentMetadata(value: string): Record<string, string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("--metadata must be a JSON object.");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("--metadata must be a JSON object.");
  }
  const result: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [key, entry] of Object.entries(parsed)) {
    if (typeof entry === "string") result[key] = entry;
    else if (entry === null || typeof entry === "number" || typeof entry === "boolean") result[key] = String(entry);
    else result[key] = JSON.stringify(entry);
  }
  return result;
}

function traceToCliJson(trace: MlflowTrace): { info: MlflowTrace["trace_info"]; data: { spans: MlflowTrace["spans"] } } {
  return { info: trace.trace_info, data: { spans: trace.spans } };
}

function parseTraceFieldSelectors(value: string): TraceCliFieldSelector[] {
  const selectors: TraceCliFieldSelector[] = [];
  let segments: string[] = [];
  let segment = "";
  let quoted = false;
  let quotedSegment = false;
  let closedQuotedSegment = false;

  const pushSegment = (): void => {
    const field = quotedSegment ? segment : segment.trim();
    if (field.length === 0) throw new Error("--extract-fields expects comma-separated, non-empty field paths.");
    segments.push(field);
    segment = "";
    quotedSegment = false;
    closedQuotedSegment = false;
  };
  const pushSelector = (): void => {
    pushSegment();
    const label = segments.map((field) => field === "*" || !/[.,`\s]/.test(field)
      ? field
      : "`" + field.replaceAll("`", "``") + "`").join(".");
    selectors.push({ label, segments });
    segments = [];
  };

  for (let index = 0; index < value.length; index += 1) {
    const character = value[index]!;
    if (character === "`") {
      if (quoted && value[index + 1] === "`") {
        segment += "`";
        index += 1;
      } else if (quoted) {
        quoted = false;
        closedQuotedSegment = true;
      } else {
        if (segment.trim().length > 0 || quotedSegment) {
          throw new Error("--extract-fields backticks must quote a complete field name.");
        }
        quoted = true;
        quotedSegment = true;
      }
    } else if (!quoted && (character === "." || character === ",")) {
      pushSegment();
      if (character === ",") {
        const label = segments.map((field) => field === "*" || !/[.,`\s]/.test(field)
          ? field
          : "`" + field.replaceAll("`", "``") + "`").join(".");
        selectors.push({ label, segments });
        segments = [];
      }
    } else if (closedQuotedSegment && /\s/.test(character)) {
      continue;
    } else if (closedQuotedSegment) {
      throw new Error("--extract-fields backticks must quote a complete field name.");
    } else {
      segment += character;
    }
  }
  if (quoted) throw new Error("--extract-fields contains an unclosed backtick-quoted field name.");
  pushSelector();
  return selectors;
}

const missingTraceField = Symbol("missing trace field");

function selectTraceFields(
  trace: Record<string, unknown>,
  selectors?: TraceCliFieldSelector[],
): Record<string, unknown> {
  if (selectors === undefined) return trace;
  let selected: unknown = Object.create(null) as Record<string, unknown>;
  for (const selector of selectors) {
    const field = projectTraceField(trace, selector.segments, 0);
    if (field !== missingTraceField) selected = mergeTraceFieldProjection(selected, field);
  }
  return selected as Record<string, unknown>;
}

function projectTraceField(value: unknown, segments: string[], index: number): unknown | typeof missingTraceField {
  if (index === segments.length) return value;
  const segment = segments[index]!;
  if (segment === "*") {
    if (Array.isArray(value)) {
      return value.map((entry) => {
        const projected = projectTraceField(entry, segments, index + 1);
        return projected === missingTraceField ? Object.create(null) as Record<string, unknown> : projected;
      });
    }
    if (typeof value === "object" && value !== null) {
      const projected: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      for (const [key, entry] of Object.entries(value)) {
        const child = projectTraceField(entry, segments, index + 1);
        projected[key] = child === missingTraceField ? Object.create(null) as Record<string, unknown> : child;
      }
      return projected;
    }
    return missingTraceField;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value) || !Object.hasOwn(value, segment)) {
    return missingTraceField;
  }
  const child = projectTraceField((value as Record<string, unknown>)[segment], segments, index + 1);
  if (child === missingTraceField) return missingTraceField;
  const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  result[segment] = child;
  return result;
}

function mergeTraceFieldProjection(target: unknown, source: unknown): unknown {
  if (Array.isArray(target) && Array.isArray(source)) {
    return source.map((entry, index) => index < target.length ? mergeTraceFieldProjection(target[index], entry) : entry);
  }
  if (typeof target === "object" && target !== null && !Array.isArray(target)
    && typeof source === "object" && source !== null && !Array.isArray(source)) {
    const result: Record<string, unknown> = Object.assign(Object.create(null) as Record<string, unknown>, target);
    for (const [key, value] of Object.entries(source)) {
      result[key] = Object.hasOwn(result, key) ? mergeTraceFieldProjection(result[key], value) : value;
    }
    return result;
  }
  return source;
}

function printTraceFieldTable(traces: MlflowTrace[], selectors: TraceCliFieldSelector[]): void {
  const headers = selectors.map((selector) => selector.label);
  const rows = traces.map((trace) => {
    const value = traceToCliJson(trace) as unknown as Record<string, unknown>;
    return selectors.map((selector) => formatTraceFieldCell(readTraceField(value, selector.segments, 0)));
  });
  printCliTable(headers, rows);
}

function readTraceField(value: unknown, segments: string[], index: number): unknown | typeof missingTraceField {
  if (index === segments.length) return value;
  const segment = segments[index]!;
  if (segment === "*") {
    if (Array.isArray(value)) {
      return value.map((entry) => {
        const selected = readTraceField(entry, segments, index + 1);
        return selected === missingTraceField ? null : selected;
      });
    }
    if (typeof value === "object" && value !== null) {
      const selected: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      for (const [key, entry] of Object.entries(value)) {
        const field = readTraceField(entry, segments, index + 1);
        selected[key] = field === missingTraceField ? null : field;
      }
      return selected;
    }
    return missingTraceField;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value) || !Object.hasOwn(value, segment)) {
    return missingTraceField;
  }
  return readTraceField((value as Record<string, unknown>)[segment], segments, index + 1);
}

function formatTraceFieldCell(value: unknown): string {
  if (value === missingTraceField) return "";
  if (value === null) return "null";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function printTraceTable(traces: MlflowTrace[]): void {
  printCliTable(
    ["info.trace_id", "info.request_time", "info.state", "info.execution_duration", "info.request_preview", "info.response_preview"],
    traces.map((trace) => [
      trace.trace_info.trace_id,
      trace.trace_info.request_time,
      trace.trace_info.state,
      trace.trace_info.execution_duration,
      trace.trace_info.request_preview ?? "",
      trace.trace_info.response_preview ?? "",
    ]),
  );
}

function printTraceHelp(): void {
  process.stdout.write([
    "Manage MLflow traces",
    "",
    "Usage:",
    `  ${cliName} traces <search|get|evaluate|delete|set-tag|delete-tag|log-feedback|log-expectation|get-assessment|update-assessment|delete-assessment> [options]`,
    "",
    "Set MLFLOW_TRACKING_URI to select the tracking server. MLFLOW_EXPERIMENT_ID provides the default experiment for search and delete.",
  ].join("\n") + "\n");
}

function printTraceCommandHelp(command: TraceCommand): void {
  const options = command === "search"
    ? [
      "  -x, --experiment-id <id>       Experiment ID (default: MLFLOW_EXPERIMENT_ID)",
      "      --filter-string <filter>   Trace filter expression",
      "      --max-results <number>     Maximum results (default: 100)",
      "      --order-by <fields>        Comma-separated sort fields",
      "      --page-token <token>       Continue a paginated search",
      "      --run-id <id>              Filter linked traces by run",
      "      --model-id <id>            Filter traces linked to a logged model",
      "      --no-include-spans         Return trace metadata without spans",
      "      --extract-fields <paths>   Comma-separated fields using dot paths and *",
      "      --output <format>          table or json (default: table)",
    ]
    : command === "evaluate"
      ? [
        "      --trace-ids <ids>          Comma-separated trace IDs (repeatable)",
        "      --scorer-module <module>  Module exporting a scorer array",
        "      --scorers <names>          Optional comma-separated scorer names",
        "      --max-concurrency <n>      Concurrent traces (default: 5)",
        "      --output <format>          table or json (default: table)",
      ]
    : command === "log-feedback"
      ? [
        "      --trace-id <id>            Trace ID",
        "      --name <name>              Feedback name",
        "      --value <value>            Scalar, string list, or JSON value",
        "      --source-type <type>       HUMAN, LLM_JUDGE, or CODE (default: CODE)",
        "      --source-id <id>           Source identifier (default: MLFLOW_TRACKING_USERNAME or CLI)",
        "      --rationale <text>         Feedback explanation",
        "      --metadata <json>          Additional metadata",
        "      --span-id <id>             Associate feedback with a span",
      ]
      : command === "log-expectation"
        ? [
          "      --trace-id <id>            Trace ID",
          "      --name <name>              Expectation name",
          "      --value <value>            Scalar, string list, or JSON value",
          "      --source-type <type>       HUMAN, LLM_JUDGE, or CODE (default: HUMAN)",
          "      --source-id <id>           Source identifier (default: MLFLOW_TRACKING_USERNAME or CLI)",
          "      --metadata <json>          Additional metadata",
          "      --span-id <id>             Associate expectation with a span",
        ]
        : command === "get-assessment" || command === "delete-assessment"
          ? ["      --trace-id <id>            Trace ID", "      --assessment-id <id>        Assessment ID"]
          : command === "update-assessment"
            ? [
              "      --trace-id <id>            Trace ID",
              "      --assessment-id <id>        Assessment ID",
              "      --value <value>            Updated scalar or JSON value",
              "      --rationale <text>         Updated feedback rationale",
              "      --metadata <json>          Updated metadata object",
            ]
    : command === "get"
      ? [
        "      --trace-id <id>            Trace ID",
        "      --extract-fields <paths>   Comma-separated fields using dot paths and *",
      ]
      : command === "delete"
        ? [
          "  -x, --experiment-id <id>       Experiment ID (default: MLFLOW_EXPERIMENT_ID)",
          "      --trace-ids <ids>          Comma-separated trace IDs",
          "      --max-timestamp-millis <n> Delete traces older than this timestamp",
          "      --max-traces <number>      Maximum traces for timestamp deletion",
        ]
        : command === "set-tag"
          ? ["      --trace-id <id>            Trace ID", "      --key <key>                 Tag key", "      --value <value>             Tag value"]
          : ["      --trace-id <id>            Trace ID", "      --key <key>                 Tag key"];
  process.stdout.write([
    "Manage MLflow traces",
    "",
    "Usage:",
    `  ${cliName} traces ` + command + " [options]",
    "",
    "Options:",
    ...options,
    "      --tracking-uri <uri>        Tracking server (default: MLFLOW_TRACKING_URI or localhost:5000)",
    "      --workspace <name>          Workspace (default: MLFLOW_WORKSPACE or default)",
    "  -h, --help                      Show this help",
  ].join("\n") + "\n");
}

type ArtifactCommand = "list" | "download" | "log-artifact" | "log-artifacts";

interface ArtifactCliOptions {
  runId?: string;
  artifactPath?: string;
  artifactUri?: string;
  destinationPath?: string;
  localFile?: string;
  localDirectory?: string;
  trackingUri?: string;
  workspace?: string;
}

async function manageArtifacts(args: string[]): Promise<void> {
  const command = args[0];
  if (command === undefined || command === "--help" || command === "-h") {
    printArtifactHelp();
    return;
  }
  if (command !== "list" && command !== "download" && command !== "log-artifact" && command !== "log-artifacts") {
    throw new Error("Unknown artifacts command '" + command + "'.");
  }
  const commandArgs = args.slice(1);
  if (commandArgs.includes("--help") || commandArgs.includes("-h")) {
    printArtifactCommandHelp(command);
    return;
  }

  const options = parseArtifactArguments(commandArgs);
  if (command === "list") {
    if (options.runId === undefined) throw new Error("artifacts list requires --run-id.");
    if (options.artifactUri !== undefined || options.destinationPath !== undefined || options.localFile !== undefined || options.localDirectory !== undefined) {
      throw new Error("artifacts list accepts --run-id and --artifact-path.");
    }
    const client = createArtifactClient(options);
    const files = await listAllRunArtifacts(client, options.runId, options.artifactPath);
    process.stdout.write(JSON.stringify(files, null, 2) + "\n");
    return;
  }

  if (command === "download") {
    const hasRun = options.runId !== undefined;
    const hasUri = options.artifactUri !== undefined;
    if (hasRun === hasUri) throw new Error("artifacts download requires exactly one of --run-id or --artifact-uri.");
    if (hasUri && options.artifactPath !== undefined) throw new Error("--artifact-path can only be used with --run-id.");
    if (options.localFile !== undefined || options.localDirectory !== undefined) {
      throw new Error("artifacts download does not accept local upload paths.");
    }
    const client = createArtifactClient(options);
    const destination = await prepareArtifactDownloadDirectory(options.destinationPath);
    try {
      const localPath = hasRun
        ? await downloadRunArtifact(client, options.runId!, options.artifactPath, destination.path)
        : await downloadArtifactUri(client, options.artifactUri!, destination.path);
      process.stdout.write(localPath + "\n");
    } catch (error) {
      if (destination.temporary) await rm(destination.path, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
    return;
  }

  if (options.runId === undefined) throw new Error("artifacts " + command + " requires --run-id.");
  if (options.artifactUri !== undefined || options.destinationPath !== undefined || options.localFile !== undefined && options.localDirectory !== undefined) {
    throw new Error("Choose one local upload source and use --run-id with an optional --artifact-path.");
  }
  const client = createArtifactClient(options);
  if (command === "log-artifact") {
    if (options.localFile === undefined || options.localDirectory !== undefined) {
      throw new Error("artifacts log-artifact requires --local-file.");
    }
    const localPath = resolve(options.localFile);
    const metadata = await lstat(localPath);
    if (!metadata.isFile()) throw new Error("The --local-file path must be a regular file.");
    const artifactPath = joinArtifactPath(options.artifactPath, basename(localPath));
    await client.logArtifact(options.runId, localPath, options.artifactPath);
    process.stdout.write("Logged " + artifactPath + " to run " + options.runId + "\n");
    return;
  }

  if (options.localDirectory === undefined || options.localFile !== undefined) {
    throw new Error("artifacts log-artifacts requires --local-dir.");
  }
  const localRoot = resolve(options.localDirectory);
  const metadata = await lstat(localRoot);
  if (!metadata.isDirectory()) throw new Error("The --local-dir path must be a directory.");
  await client.logArtifacts(options.runId, localRoot, options.artifactPath);
  process.stdout.write("Logged artifacts to run " + options.runId + "\n");
}

function parseArtifactArguments(args: string[]): ArtifactCliOptions {
  const options: ArtifactCliOptions = {};
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error("Expected a value after " + argument + ".");
    index += 1;
    if (argument === "-r" || argument === "--run-id") options.runId = value;
    else if (argument === "-a" || argument === "--artifact-path") options.artifactPath = value;
    else if (argument === "-u" || argument === "--artifact-uri") options.artifactUri = value;
    else if (argument === "-d" || argument === "--dst-path") options.destinationPath = value;
    else if (argument === "-l" || argument === "--local-file") options.localFile = value;
    else if (argument === "--local-dir") options.localDirectory = value;
    else if (argument === "--tracking-uri") options.trackingUri = value;
    else if (argument === "--workspace") options.workspace = value;
    else throw new Error("Unknown artifacts option '" + argument + "'.");
  }
  return options;
}

function createArtifactClient(options: ArtifactCliOptions): MlflowClient {
  const trackingUri = options.trackingUri ?? process.env.MLFLOW_TRACKING_URI ?? "http://127.0.0.1:5000";
  const workspace = options.workspace ?? process.env.MLFLOW_WORKSPACE;
  return new MlflowClient({
    trackingUri,
    ...(workspace === undefined ? {} : { workspace }),
    ...(process.env.MLFLOW_TRACKING_TOKEN === undefined ? {} : { token: process.env.MLFLOW_TRACKING_TOKEN }),
    ...(process.env.MLFLOW_TRACKING_USERNAME === undefined ? {} : { username: process.env.MLFLOW_TRACKING_USERNAME }),
    ...(process.env.MLFLOW_TRACKING_PASSWORD === undefined ? {} : { password: process.env.MLFLOW_TRACKING_PASSWORD }),
  });
}

async function listAllRunArtifacts(client: MlflowClient, runId: string, artifactPath?: string): Promise<FileInfo[]> {
  const files: FileInfo[] = [];
  const seenPageTokens = new Set<string>();
  let pageToken: string | undefined;
  do {
    const page = await client.listArtifacts(runId, artifactPath, pageToken);
    files.push(...page.items);
    pageToken = page.nextPageToken;
    if (pageToken !== undefined) {
      if (seenPageTokens.has(pageToken)) throw new Error("Artifact listing returned a repeated page token.");
      seenPageTokens.add(pageToken);
    }
  } while (pageToken !== undefined);
  return files;
}

async function listAllUriArtifacts(client: MlflowClient, artifactUri: string): Promise<FileInfo[]> {
  const files: FileInfo[] = [];
  const seenPageTokens = new Set<string>();
  let pageToken: string | undefined;
  do {
    const page = await client.listArtifactsByUri(artifactUri, undefined, pageToken);
    files.push(...page.items);
    pageToken = page.nextPageToken;
    if (pageToken !== undefined) {
      if (seenPageTokens.has(pageToken)) throw new Error("Artifact listing returned a repeated page token.");
      seenPageTokens.add(pageToken);
    }
  } while (pageToken !== undefined);
  return files;
}

async function findRunArtifact(client: MlflowClient, runId: string, artifactPath: string): Promise<FileInfo> {
  const segments = parseCliArtifactPath(artifactPath);
  const name = segments.pop()!;
  const parentPath = segments.join("/");
  const files = await listAllRunArtifacts(client, runId, parentPath || undefined);
  const file = files.find((entry) => listedArtifactChild(entry.path, parentPath) === name);
  if (file === undefined) throw new Error("Run '" + runId + "' has no artifact at '" + artifactPath + "'.");
  return file;
}

function listedArtifactChild(path: string, parentPath: string): string | undefined {
  const segments = parseCliArtifactPath(path);
  const parent = parentPath.length === 0 ? [] : parseCliArtifactPath(parentPath);
  const hasParent = parent.length <= segments.length && parent.every((segment, index) => segments[index] === segment);
  const child = hasParent ? segments.slice(parent.length) : segments;
  return child.length === 1 ? child[0] : undefined;
}

async function prepareArtifactDownloadDirectory(destinationPath?: string): Promise<{ path: string; temporary: boolean }> {
  if (destinationPath === undefined) {
    return { path: await mkdtemp(join(tmpdir(), "mlflow-artifacts-")), temporary: true };
  }
  const path = resolve(destinationPath);
  await mkdir(path, { recursive: true });
  const metadata = await lstat(path);
  if (!metadata.isDirectory()) throw new Error("--dst-path must be a directory.");
  return { path, temporary: false };
}

async function downloadRunArtifact(client: MlflowClient, runId: string, artifactPath: string | undefined, destinationRoot: string): Promise<string> {
  if (artifactPath === undefined || artifactPath.length === 0) {
    await client.downloadModelArtifactsToDirectory("runs:/" + runId, destinationRoot);
    return destinationRoot;
  }
  const normalizedPath = parseCliArtifactPath(artifactPath).join("/");
  const entry = await findRunArtifact(client, runId, normalizedPath);
  const destination = safeArtifactDestination(destinationRoot, normalizedPath);
  if (entry.is_dir) {
    await client.downloadModelArtifactsToDirectory("runs:/" + runId + "/" + normalizedPath, destination);
  } else {
    await mkdir(dirname(destination), { recursive: true });
    await client.downloadArtifactToFile(runId, normalizedPath, destination);
  }
  return destination;
}

async function downloadArtifactUri(client: MlflowClient, artifactUri: string, destinationRoot: string): Promise<string> {
  const uri = artifactUri.trim();
  if (uri.startsWith("file:")) return await copyLocalArtifact(fileURLToPath(uri), destinationRoot);
  if (!/^[a-z][a-z0-9+.-]*:/i.test(uri)) return await copyLocalArtifact(resolve(uri), destinationRoot);

  const parent = splitArtifactUri(uri);
  if (parent !== undefined && !uri.endsWith("/")) {
    let entries: FileInfo[] | undefined;
    try {
      entries = await listAllUriArtifacts(client, parent.parentUri);
    } catch {
      // A URI may identify a directory directly, so try the directory transfer below.
    }
    const entry = entries?.find((file) => basename(file.path.replaceAll("\\", "/")) === parent.name);
    if (entry !== undefined && !entry.is_dir) {
      const destination = safeArtifactDestination(destinationRoot, parent.name);
      await mkdir(dirname(destination), { recursive: true });
      await client.downloadArtifactToFileByUri(parent.parentUri, parent.name, destination);
      return destination;
    }
  }
  await client.downloadModelArtifactsToDirectory(uri, destinationRoot);
  return destinationRoot;
}

function splitArtifactUri(uri: string): { parentUri: string; name: string } | undefined {
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return undefined;
  }
  const path = parsed.pathname.replace(/\/+$/, "");
  const separator = path.lastIndexOf("/");
  const name = path.slice(separator + 1);
  if (name.length === 0) return undefined;
  const parentPath = separator <= 0 ? "/" : path.slice(0, separator);
  const pathOffset = uri.indexOf(parsed.pathname);
  if (pathOffset < 0) return undefined;
  const parentUri = uri.slice(0, pathOffset) + parentPath;
  if (parentUri.endsWith(":") || parentUri.endsWith(":/")) return undefined;
  return { parentUri, name: decodeURIComponent(name) };
}

async function copyLocalArtifact(sourcePath: string, destinationRoot: string): Promise<string> {
  const metadata = await lstat(sourcePath);
  if (metadata.isSymbolicLink()) throw new Error("Artifact sources cannot be symbolic links.");
  if (metadata.isFile()) {
    const destination = safeArtifactDestination(destinationRoot, basename(sourcePath));
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(sourcePath, destination);
    return destination;
  }
  if (!metadata.isDirectory()) throw new Error("Artifact sources must be regular files or directories.");
  await copyLocalArtifactDirectory(sourcePath, destinationRoot);
  return destinationRoot;
}

async function copyLocalArtifactDirectory(sourceRoot: string, destinationRoot: string): Promise<void> {
  const entries = await readdir(sourceRoot, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    const source = join(sourceRoot, entry.name);
    const metadata = await lstat(source);
    if (metadata.isSymbolicLink()) throw new Error("Artifact sources cannot contain symbolic links.");
    const destination = safeArtifactDestination(destinationRoot, relative(sourceRoot, source).split(sep).join("/"));
    if (metadata.isDirectory()) {
      await mkdir(destination, { recursive: true });
      await copyLocalArtifactDirectory(source, destination);
    } else if (metadata.isFile()) {
      await mkdir(dirname(destination), { recursive: true });
      await copyFile(source, destination);
    } else {
      throw new Error("Artifact sources must contain only regular files and directories.");
    }
  }
}

function joinArtifactPath(directory: string | undefined, filePath: string): string {
  const fileSegments = parseCliArtifactPath(filePath);
  const directorySegments = directory === undefined || directory.length === 0 ? [] : parseCliArtifactPath(directory);
  return [...directorySegments, ...fileSegments].join("/");
}

function parseCliArtifactPath(path: string): string[] {
  const normalized = path.replaceAll("\\", "/");
  if (normalized.startsWith("/") || /^[a-z]:\//i.test(normalized)) {
    throw new Error("Artifact paths must be relative to the artifact root.");
  }
  const segments = normalized.split("/").filter((segment) => segment.length > 0);
  if (segments.some((segment) => segment === "." || segment === "..")) {
    throw new Error("Artifact paths cannot contain dot segments.");
  }
  return segments;
}

function safeArtifactDestination(root: string, artifactPath: string): string {
  const segments = parseCliArtifactPath(artifactPath);
  const destinationRoot = resolve(root);
  const destination = resolve(destinationRoot, ...segments);
  const pathFromRoot = relative(destinationRoot, destination);
  if (pathFromRoot === ".." || pathFromRoot.startsWith(".." + sep) || isAbsolute(pathFromRoot)) {
    throw new Error("Artifact path escapes the destination directory.");
  }
  return destination;
}

function printArtifactHelp(): void {
  process.stdout.write([
    "Manage MLflow run artifacts",
    "",
    "Usage:",
    `  ${cliName} artifacts list --run-id <id> [--artifact-path <path>]`,
    `  ${cliName} artifacts download (--run-id <id> | --artifact-uri <uri>) [options]`,
    `  ${cliName} artifacts log-artifact --run-id <id> --local-file <path> [options]`,
    `  ${cliName} artifacts log-artifacts --run-id <id> --local-dir <path> [options]`,
    "",
    "Set MLFLOW_TRACKING_URI to choose a tracking server. Workspace and authentication settings are read from MLFLOW_WORKSPACE and MLFLOW_TRACKING_* environment variables.",
  ].join("\n") + "\n");
}

function printArtifactCommandHelp(command: ArtifactCommand): void {
  const common = [
    "  -r, --run-id <id>          Run whose artifacts are managed",
    "  -a, --artifact-path <path> Path within the run artifact directory",
    "      --tracking-uri <uri>   Tracking server (default: MLFLOW_TRACKING_URI or http://127.0.0.1:5000)",
    "      --workspace <name>     Workspace (default: MLFLOW_WORKSPACE or default)",
    "  -h, --help                 Show this help",
  ];
  const options = command === "download"
    ? ["  -u, --artifact-uri <uri>  Artifact file or directory URI", "  -d, --dst-path <path>      Local destination directory (default: unique temporary directory)", ...common]
    : command === "log-artifact"
      ? ["  -l, --local-file <path>   Local file to upload", ...common]
      : command === "log-artifacts"
        ? ["  --local-dir <path>        Local directory to upload recursively", ...common]
        : common;
  process.stdout.write(["Manage MLflow artifacts", "", "Options:", ...options].join("\n") + "\n");
}

interface GarbageCollectionCliOptions {
  backendStoreUri?: string;
  artifactsDestination?: string;
  workspace?: string;
  allWorkspaces: boolean;
  olderThan?: number;
  runIds?: string[];
  experimentIds?: string[];
  loggedModelIds?: string[];
  jobs: boolean;
  jobIds?: string[];
}

async function garbageCollect(args: string[]): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    printGarbageCollectionHelp();
    return;
  }
  const options = parseGarbageCollectionArguments(args);
  const configuredBackendStoreUri = options.backendStoreUri
    ?? process.env.MLFLOW_BACKEND_STORE_URI
    ?? process.env.MLFLOW_SERVER_DATABASE;
  const trackingUri = process.env.MLFLOW_TRACKING_URI;
  if (configuredBackendStoreUri === undefined && trackingUri !== undefined
    && !/^(?:sqlite:\/\/\/|postgres:\/\/|postgresql:\/\/|mysql:\/\/|mssql(?:\+tedious)?:\/\/)/i.test(trackingUri)) {
    throw new Error("Set MLFLOW_BACKEND_STORE_URI or --backend-store-uri to the metadata database used by the tracking server.");
  }
  const backendStoreUri = configuredBackendStoreUri
    ?? (trackingUri === undefined ? "./mlflow.db" : parseBackendStoreUri(trackingUri));
  const artifactsDestination = options.artifactsDestination ?? process.env.MLFLOW_ARTIFACTS_DESTINATION;
  const artifactRoot = process.env.MLFLOW_SERVER_ARTIFACTS ?? "./mlflow-artifacts";
  const storeOptions = {
    backendStoreUri,
    artifactRoot,
    ...(artifactsDestination === undefined ? {} : { artifactsDestination }),
    ...(process.env.MLFLOW_WEBHOOK_SECRET_ENCRYPTION_KEY === undefined
      ? {} : { webhookSecretEncryptionKey: process.env.MLFLOW_WEBHOOK_SECRET_ENCRYPTION_KEY }),
    ...(process.env.MLFLOW_WEBHOOK_SECRET_KEY_PATH === undefined
      ? {} : { webhookSecretKeyPath: process.env.MLFLOW_WEBHOOK_SECRET_KEY_PATH }),
  };

  let workspaces: string[];
  if (options.allWorkspaces) {
    const store = new MlflowStore({ ...storeOptions, workspaceName: "default" });
    try {
      await store.ready;
      workspaces = (await store.listWorkspaces()).map((workspace) => workspace.name);
    } finally {
      await store.close();
    }
  } else {
    workspaces = [options.workspace ?? process.env.MLFLOW_WORKSPACE ?? "default"];
  }

  const totals = { runsDeleted: 0, experimentsDeleted: 0, loggedModelsDeleted: 0, jobsDeleted: 0 };
  for (const workspaceName of workspaces) {
    const store = new MlflowStore({ ...storeOptions, workspaceName });
    try {
      await store.ready;
      const result = await store.garbageCollect({
        ...(options.olderThan === undefined ? {} : { olderThan: options.olderThan }),
        ...(options.runIds === undefined ? {} : { runIds: options.runIds }),
        ...(options.experimentIds === undefined ? {} : { experimentIds: options.experimentIds }),
        ...(options.loggedModelIds === undefined ? {} : { loggedModelIds: options.loggedModelIds }),
        ...(options.jobs ? { jobs: true } : {}),
        ...(options.jobIds === undefined ? {} : { jobIds: options.jobIds }),
      });
      totals.runsDeleted += result.runsDeleted;
      totals.experimentsDeleted += result.experimentsDeleted;
      totals.loggedModelsDeleted += result.loggedModelsDeleted;
      totals.jobsDeleted += result.jobsDeleted;
    } finally {
      await store.close();
    }
  }

  process.stdout.write([
    "Garbage collection complete",
    `  workspaces: ${workspaces.join(", ") || "none"}`,
    `  runs deleted: ${totals.runsDeleted}`,
    `  experiments deleted: ${totals.experimentsDeleted}`,
    `  logged models deleted: ${totals.loggedModelsDeleted}`,
    `  prompt-optimization jobs deleted: ${totals.jobsDeleted}`,
  ].join("\n") + "\n");
}

function parseGarbageCollectionArguments(args: string[]): GarbageCollectionCliOptions {
  const options: GarbageCollectionCliOptions = { allWorkspaces: false, jobs: false };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    if (argument === "--all-workspaces") {
      options.allWorkspaces = true;
      continue;
    }
    if (argument === "--jobs") {
      options.jobs = true;
      continue;
    }
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`Expected a value after ${argument}.`);
    index += 1;
    if (argument === "--older-than") options.olderThan = parseOlderThan(value);
    else if (argument === "--backend-store-uri") options.backendStoreUri = parseBackendStoreUri(value);
    else if (argument === "--artifacts-destination") options.artifactsDestination = value;
    else if (argument === "--run-ids") options.runIds = parseGarbageCollectionIds(value, argument);
    else if (argument === "--experiment-ids") options.experimentIds = parseGarbageCollectionIds(value, argument);
    else if (argument === "--logged-model-ids") options.loggedModelIds = parseGarbageCollectionIds(value, argument);
    else if (argument === "--job-ids") options.jobIds = parseGarbageCollectionIds(value, argument);
    else if (argument === "--workspace") options.workspace = value;
    else throw new Error(`Unknown garbage collection option '${argument}'.`);
  }
  if (options.allWorkspaces && options.workspace !== undefined) {
    throw new Error("Use either --workspace or --all-workspaces.");
  }
  return options;
}

function parseGarbageCollectionIds(value: string, option: string): string[] {
  const ids = value.split(",").map((id) => id.trim());
  if (ids.some((id) => id.length === 0)) throw new Error(`${option} must be a comma-separated list of non-empty IDs.`);
  return [...new Set(ids)];
}

function parseOlderThan(value: string): number {
  const factors: Record<string, number> = { d: 86_400, h: 3_600, m: 60, s: 1 };
  const expression = /(\d+(?:\.\d+)?)([dhms])/gy;
  const units = new Set<string>();
  let seconds = 0;
  let position = 0;
  let match: RegExpExecArray | null;
  while ((match = expression.exec(value)) !== null) {
    const unit = match[2]!;
    if (units.has(unit)) throw new Error("--older-than may specify each duration unit once.");
    units.add(unit);
    seconds += Number(match[1]) * factors[unit]!;
    position = expression.lastIndex;
  }
  if (position !== value.length || position === 0 || !Number.isFinite(seconds) || seconds <= 0) {
    throw new Error("--older-than must be a positive duration such as 30d, 12h, or 1d2h3m4s.");
  }
  return Math.max(0, Date.now() - Math.ceil(seconds * 1000));
}

function printGarbageCollectionHelp(): void {
  process.stdout.write([
    "Permanently remove soft-deleted MLflow resources and their artifacts",
    "",
    "Usage:",
    `  ${cliName} gc [options]`,
    "",
    "Options:",
    "  --backend-store-uri <URI>  SQLite path or database URI (default: ./mlflow.db)",
    "  --artifacts-destination <URI> Proxied s3://, gs://, or wasbs:// artifact root",
    "  --older-than <duration>    Keep resources deleted more recently, e.g. 30d or 1d2h",
    "  --run-ids <ids>            Comma-separated deleted run IDs",
    "  --experiment-ids <ids>     Comma-separated deleted experiment IDs",
    "  --logged-model-ids <ids>   Comma-separated deleted logged model IDs",
    "  --jobs                     Include terminal prompt-optimization jobs",
    "  --job-ids <ids>            Comma-separated prompt-optimization job IDs",
    "  --workspace <name>         Target workspace (default: MLFLOW_WORKSPACE or default)",
    "  --all-workspaces           Process every workspace in the backend store",
    "  -h, --help                 Show this help",
    "",
    "Environment: MLFLOW_BACKEND_STORE_URI, MLFLOW_ARTIFACTS_DESTINATION, MLFLOW_WORKSPACE",
  ].join("\n") + "\n");
}

async function runProject(args: string[]): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    printProjectRunHelp();
    return;
  }
  const options = parseProjectRunArguments(args);
  const controller = new AbortController();
  let interrupt: NodeJS.Signals | undefined;
  const stop = (signal: NodeJS.Signals): void => {
    interrupt ??= signal;
    controller.abort();
  };
  const onInterrupt = (): void => stop("SIGINT");
  const onTerminate = (): void => stop("SIGTERM");
  process.on("SIGINT", onInterrupt);
  process.on("SIGTERM", onTerminate);
  try {
    const result = await runMlflowProject({ ...options, signal: controller.signal });
    process.stdout.write([
      `Project '${result.projectName}' completed`,
      `  entry point: ${result.entryPoint}`,
      `  run ID: ${result.runId}`,
      `  status: ${result.status}`,
    ].join("\n") + "\n");
  } catch (error) {
    if (interrupt === undefined) throw error;
    process.stderr.write("Project execution was cancelled.\n");
    process.exitCode = interrupt === "SIGINT" ? 130 : 143;
  } finally {
    process.off("SIGINT", onInterrupt);
    process.off("SIGTERM", onTerminate);
  }
}

function parseProjectRunArguments(args: string[]): MlflowProjectRunOptions {
  let projectUri: string | undefined;
  let entryPoint: string | undefined;
  let version: string | undefined;
  let subdirectory: string | undefined;
  let experimentId: string | undefined;
  let experimentName: string | undefined;
  let runId: string | undefined;
  let runName: string | undefined;
  let trackingUri: string | undefined;
  let workspace: string | undefined;
  let storageDir: string | undefined;
  let envManager: MlflowProjectEnvironmentManager | undefined;
  let pythonExecutable: string | undefined;
  let buildImage = false;
  const dockerArgs: Record<string, string | boolean> = Object.create(null) as Record<string, string | boolean>;
  const parameters: Record<string, string> = {};
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    if (argument === "--no-conda") {
      envManager = "local";
      continue;
    }
    if (argument === "--build-image") {
      buildImage = true;
      continue;
    }
    if (!argument.startsWith("-") && projectUri === undefined) {
      projectUri = argument;
      continue;
    }
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`Expected a value after ${argument}.`);
    index += 1;
    if (argument === "-e" || argument === "--entry-point") entryPoint = value;
    else if (argument === "-P" || argument === "--parameter") {
      const separator = value.indexOf("=");
      if (separator <= 0) throw new Error(`${argument} expects a key=value pair.`);
      const key = value.slice(0, separator);
      if (Object.hasOwn(parameters, key)) throw new Error(`Project parameter '${key}' was supplied more than once.`);
      parameters[key] = value.slice(separator + 1);
    } else if (argument === "-A" || argument === "--docker-args") {
      const separator = value.indexOf("=");
      const key = separator < 0 ? value : value.slice(0, separator);
      if (!key || Object.hasOwn(dockerArgs, key)) throw new Error(`Docker argument '${key}' is empty or repeated.`);
      dockerArgs[key] = separator < 0 ? true : value.slice(separator + 1);
    } else if (argument === "-v" || argument === "--version") version = value;
    else if (argument === "--subdirectory") subdirectory = value;
    else if (argument === "--experiment-id") experimentId = value;
    else if (argument === "--experiment-name") experimentName = value;
    else if (argument === "--run-id") runId = value;
    else if (argument === "--run-name") runName = value;
    else if (argument === "--tracking-uri") trackingUri = value;
    else if (argument === "--workspace") workspace = value;
    else if (argument === "--storage-dir") storageDir = value;
    else if (argument === "--env-manager") envManager = parseProjectEnvironmentManager(value);
    else if (argument === "--python-executable") pythonExecutable = value;
    else throw new Error(`Unknown project run option '${argument}'.`);
  }
  if (projectUri === undefined) throw new Error("Provide a local directory or Git project URI.");
  return {
    projectUri,
    ...(entryPoint === undefined ? {} : { entryPoint }),
    ...(Object.keys(parameters).length === 0 ? {} : { parameters }),
    ...(version === undefined ? {} : { version }),
    ...(subdirectory === undefined ? {} : { subdirectory }),
    ...(experimentId === undefined ? {} : { experimentId }),
    ...(experimentName === undefined ? {} : { experimentName }),
    ...(runId === undefined ? {} : { runId }),
    ...(runName === undefined ? {} : { runName }),
    ...(trackingUri === undefined ? {} : { trackingUri }),
    ...(workspace === undefined ? {} : { workspace }),
    ...(storageDir === undefined ? {} : { storageDir }),
    ...(envManager === undefined ? {} : { envManager }),
    ...(pythonExecutable === undefined ? {} : { pythonExecutable }),
    ...(buildImage ? { buildImage } : {}),
    ...(Object.keys(dockerArgs).length === 0 ? {} : { dockerArgs }),
  };
}

function parseProjectEnvironmentManager(value: string): MlflowProjectEnvironmentManager {
  if (value === "local" || value === "virtualenv" || value === "uv" || value === "conda" || value === "docker") return value;
  throw new Error("--env-manager must be local, virtualenv, uv, conda, or docker.");
}

function printProjectRunHelp(): void {
  process.stdout.write([
    "Run a local or Git MLflow Project",
    "",
    "Usage:",
    `  ${cliName} run <project-uri> [options]`,
    "",
    "Options:",
    "  -e, --entry-point <name>       Project entry point (default: main)",
    "  -P, --parameter <key=value>    Entry point parameter; repeat to add parameters",
    "  -v, --version <ref>            Git branch, tag, or commit",
    "      --subdirectory <path>      Project directory inside the source",
    "      --env-manager <name>       local, virtualenv, uv, conda, or docker",
    "      --build-image              Build a Docker project image",
    "  -A, --docker-args <name=value> Docker run option or flag; repeat to add options",
    "      --python-executable <path> Python override for virtualenv or uv",
    "      --experiment-id <id>       Target experiment (default: MLFLOW_EXPERIMENT_ID or 0)",
    "      --experiment-name <name>   Find or create the target experiment",
    "      --run-id <id>              Reuse an existing run",
    "      --run-name <name>          Name for the tracked run",
    "      --tracking-uri <URI>       Tracking server (default: MLFLOW_TRACKING_URI or localhost:5000)",
    "      --workspace <name>         Target workspace (default: MLFLOW_WORKSPACE)",
    "      --storage-dir <path>       Persistent root for downloaded path parameters (default: temporary storage)",
    "      --no-conda                 Run in the current environment",
    "  -h, --help                     Show this help",
  ].join("\n") + "\n");
}

async function migrateFileStore(args: string[]): Promise<void> {
  let source: string | undefined;
  let target: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    if (argument === "--help" || argument === "-h") {
      printFileStoreMigrationHelp();
      return;
    }
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`Expected a value after ${argument}.`);
    index += 1;
    if (argument === "--source") source = value;
    else if (argument === "--target") target = value;
    else throw new Error(`Unknown FileStore migration option '${argument}'.`);
  }
  if (source === undefined) throw new Error("Provide the FileStore directory with --source.");
  if (target === undefined) throw new Error("Provide a SQLite database path or URI with --target.");
  const stats = await migrateFileStoreToSqlite({ source, target });
  process.stdout.write([
    "FileStore migration complete",
    `  source: ${resolve(source)}`,
    `  target: ${target}`,
    ...Object.entries(stats).filter(([, count]) => count > 0).map(([name, count]) => `  ${name}: ${count}`),
    "  artifacts: existing artifact locations retained",
  ].join("\n") + "\n");
}

function printFileStoreMigrationHelp(): void {
  process.stdout.write([
    "Migrate MLflow FileStore metadata into SQLite",
    "",
    "Usage:",
    `  ${cliName} migrate-filestore --source <mlruns-directory> --target <SQLite-path-or-URI>`,
    "",
    "Options:",
    "  --source <path>      FileStore root, or its parent directory containing mlruns/",
    "  --target <URI>       SQLite path or URI such as sqlite:///./mlflow.db",
  ].join("\n") + "\n");
}

async function serveModel(args: string[]): Promise<void> {
  const options = parseModelServeArguments(args);
  const server = await createMlflowModelServer(options);
  const address = await server.listen();
  process.stdout.write(`MLflow model server ready at ${address}\n`);

  const shutdown = (): void => {
    void server.close().catch((error: unknown) => {
      process.stderr.write(`Unable to close the model server: ${errorMessage(error)}\n`);
      process.exitCode = 1;
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

interface ModelPredictOptions {
  modelUri: string;
  inputPath?: string;
  outputPath?: string;
  contentType: "json" | "csv";
  pythonExecutable?: string;
  envManager?: MlflowModelEnvironmentManager;
  installMlflow?: boolean;
}

async function predictModel(args: string[]): Promise<void> {
  const options = parseModelPredictArguments(args);
  const input = options.inputPath === undefined
    ? await readStandardInput()
    : await readFile(options.inputPath);
  const server = await createMlflowModelServer({
    modelUri: options.modelUri,
    host: "127.0.0.1",
    port: 0,
    ...(options.pythonExecutable === undefined ? {} : { pythonExecutable: options.pythonExecutable }),
    ...(options.envManager === undefined ? {} : { envManager: options.envManager }),
    ...(options.installMlflow === true ? { installMlflow: true } : {}),
  });

  try {
    const address = await server.listen();
    const response = await fetch(new URL("/invocations", address), {
      method: "POST",
      headers: { "content-type": options.contentType === "json" ? "application/json" : "text/csv" },
      body: Uint8Array.from(input),
    });
    const result = await response.text();
    if (!response.ok) throw new Error(result.trim() || `Model prediction failed with HTTP ${response.status}.`);
    if (options.outputPath === undefined) {
      process.stdout.write(result);
      if (!result.endsWith("\n")) process.stdout.write("\n");
    } else {
      await writeFile(options.outputPath, result);
    }
  } finally {
    await server.close();
  }
}

interface ModelPrepareEnvironmentOptions {
  modelUri: string;
  pythonExecutable: string;
  envManager: MlflowModelEnvironmentManager;
  installMlflow: boolean;
}

async function prepareModelEnvironment(args: string[]): Promise<void> {
  const options = parseModelPrepareEnvironmentArguments(args);
  await preparePythonModelEnvironment(options);
}

interface ModelDockerCliOptions extends MlflowModelDockerOptions {
  imageName?: string;
  outputDirectory?: string;
}

async function buildModelDockerImage(args: string[]): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    printModelDockerHelp("build-docker");
    return;
  }
  const options = parseModelDockerArguments(args);
  if (options.imageName === undefined) throw new Error("models build-docker requires --name.");
  await buildMlflowModelDockerImage({ ...options, imageName: options.imageName });
  process.stdout.write(`Built Docker image ${options.imageName}\n`);
}

async function generateModelDockerfile(args: string[]): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    printModelDockerHelp("generate-dockerfile");
    return;
  }
  const options = parseModelDockerArguments(args);
  if (options.outputDirectory === undefined) throw new Error("models generate-dockerfile requires --output-directory.");
  const outputDirectory = await generateMlflowModelDockerfile({ ...options, outputDirectory: options.outputDirectory });
  process.stdout.write(`Generated Dockerfile and build context in ${outputDirectory}\n`);
}

async function updateModelPipRequirementsCli(args: string[]): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    printModelPipRequirementsHelp();
    return;
  }

  let modelUri: string | undefined;
  let trackingUri: string | undefined;
  let workspace: string | undefined;
  let operation: string | undefined;
  const requirements: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    if (argument === "--model" || argument === "--model-uri" || argument === "-m"
      || argument === "--tracking-uri" || argument === "--workspace") {
      const value = args[index + 1];
      if (value === undefined || value.startsWith("--")) throw new Error("Expected a value after " + argument + ".");
      index += 1;
      if (argument === "--model" || argument === "--model-uri" || argument === "-m") modelUri = value;
      else if (argument === "--tracking-uri") trackingUri = value;
      else workspace = value;
      continue;
    }
    if (argument.startsWith("-")) throw new Error("Unknown model requirements option '" + argument + "'.");
    if (operation === undefined) operation = argument;
    else requirements.push(argument);
  }

  if (modelUri === undefined || modelUri.trim().length === 0) {
    throw new Error("models update-pip-requirements requires --model-uri.");
  }
  if (operation !== "add" && operation !== "remove") {
    throw new Error("models update-pip-requirements requires the add or remove operation.");
  }
  const client = createArtifactClient({
    ...(trackingUri === undefined ? {} : { trackingUri }),
    ...(workspace === undefined ? {} : { workspace }),
  });
  await client.updateModelPipRequirements(modelUri, operation, requirements);
  process.stdout.write("Updated model requirements for " + modelUri + "\n");
}

function parseModelDockerArguments(args: string[]): ModelDockerCliOptions {
  const options: ModelDockerCliOptions = {};
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    if (argument === "--install-mlflow" || argument === "--install-java") {
      if (argument === "--install-mlflow") options.installMlflow = true;
      else options.installJava = true;
      continue;
    }
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`Expected a value after ${argument}.`);
    index += 1;
    if (argument === "-m" || argument === "--model-uri" || argument === "--model") options.modelUri = value;
    else if (argument === "-n" || argument === "--name") options.imageName = value;
    else if (argument === "-d" || argument === "--output-directory") options.outputDirectory = value;
    else if (argument === "--env-manager") options.envManager = parseModelEnvironmentManager(value);
    else if (argument === "--tracking-uri") options.trackingUri = value;
    else if (argument === "--workspace") options.workspace = value;
    else throw new Error(`Unknown model container option '${argument}'.`);
  }
  return options;
}

function parseModelPrepareEnvironmentArguments(args: string[]): ModelPrepareEnvironmentOptions {
  let modelUri: string | undefined;
  let pythonExecutable = process.env.MLFLOW_PYTHON_EXECUTABLE
    ?? (process.platform === "win32" ? "python" : "python3");
  let envManagerValue = process.env.MLFLOW_MODEL_SERVER_ENV_MANAGER ?? "virtualenv";
  let installMlflow = false;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    if (argument === "--help" || argument === "-h") {
      printModelPrepareEnvironmentHelp();
      process.exit(0);
    }
    if (argument === "--install-mlflow") {
      installMlflow = true;
      continue;
    }
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`Expected a value after ${argument}.`);
    index += 1;

    if (argument === "--model" || argument === "--model-uri" || argument === "-m") modelUri = value;
    else if (argument === "--python-executable") pythonExecutable = value;
    else if (argument === "--env-manager") envManagerValue = value;
    else throw new Error(`Unknown model environment option '${argument}'.`);
  }

  if (modelUri === undefined) throw new Error("Provide a Python model directory or MLflow model URI with --model or -m.");
  if (pythonExecutable.trim().length === 0) throw new Error("--python-executable must be a non-empty executable path.");
  return {
    modelUri,
    pythonExecutable,
    envManager: parseModelEnvironmentManager(envManagerValue),
    installMlflow,
  };
}

function parseModelEnvironmentManager(value: string): MlflowModelEnvironmentManager {
  if (value === "local" || value === "virtualenv" || value === "uv" || value === "conda") return value;
  throw new Error("--env-manager must be local, virtualenv, uv, or conda.");
}

function parseModelPredictArguments(args: string[]): ModelPredictOptions {
  let modelUri: string | undefined;
  let inputPath: string | undefined;
  let outputPath: string | undefined;
  let contentType: ModelPredictOptions["contentType"] = "json";
  let pythonExecutable: string | undefined;
  let envManager: MlflowModelEnvironmentManager | undefined;
  let installMlflow = false;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    if (argument === "--help" || argument === "-h") {
      printModelPredictHelp();
      process.exit(0);
    }
    if (argument === "--install-mlflow") {
      installMlflow = true;
      continue;
    }
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`Expected a value after ${argument}.`);
    index += 1;

    if (argument === "--model" || argument === "--model-uri" || argument === "-m") modelUri = value;
    else if (argument === "--input-path" || argument === "-i") inputPath = value;
    else if (argument === "--output-path" || argument === "-o") outputPath = value;
    else if (argument === "--content-type" || argument === "-t") {
      if (value !== "json" && value !== "csv") throw new Error("--content-type must be json or csv.");
      contentType = value;
    } else if (argument === "--python-executable") pythonExecutable = value;
    else if (argument === "--env-manager") envManager = parseModelEnvironmentManager(value);
    else throw new Error(`Unknown model prediction option '${argument}'.`);
  }

  if (modelUri === undefined) throw new Error("Provide a model directory or MLflow model URI with --model or -m.");
  return {
    modelUri,
    ...(inputPath === undefined ? {} : { inputPath }),
    ...(outputPath === undefined ? {} : { outputPath }),
    contentType,
    ...(pythonExecutable === undefined ? {} : { pythonExecutable }),
    ...(envManager === undefined ? {} : { envManager }),
    ...(installMlflow ? { installMlflow } : {}),
  };
}

async function readStandardInput(): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function parseModelServeArguments(args: string[]): {
  modelUri: string;
  host: string;
  port: number;
  pythonExecutable?: string;
  envManager?: MlflowModelEnvironmentManager;
  installMlflow?: boolean;
  timeoutSeconds?: number;
} {
  let modelUri: string | undefined;
  let host = process.env.MLFLOW_MODEL_SERVER_HOST ?? process.env.MLFLOW_SERVER_HOST ?? "127.0.0.1";
  let port = parsePort(process.env.MLFLOW_MODEL_SERVER_PORT ?? process.env.MLFLOW_SERVER_PORT ?? "5000");
  let pythonExecutable: string | undefined;
  let envManager: MlflowModelEnvironmentManager | undefined;
  let installMlflow = false;
  let timeoutSeconds: number | undefined;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    if (argument === "--help" || argument === "-h") {
      printModelServeHelp();
      process.exit(0);
    }
    if (argument === "--install-mlflow") {
      installMlflow = true;
      continue;
    }
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`Expected a value after ${argument}.`);
    index += 1;

    if (argument === "--model" || argument === "--model-uri" || argument === "--model-directory" || argument === "-m") {
      modelUri = value;
    } else if (argument === "--host") host = value;
    else if (argument === "--port" || argument === "-p") port = parsePort(value);
    else if (argument === "--timeout" || argument === "-t") timeoutSeconds = parseModelServeTimeout(value);
    else if (argument === "--python-executable") pythonExecutable = value;
    else if (argument === "--env-manager") envManager = parseModelEnvironmentManager(value);
    else throw new Error(`Unknown model serving option '${argument}'.`);
  }

  if (modelUri === undefined) throw new Error("Provide a model directory or MLflow model URI with --model or -m.");
  return {
    modelUri,
    host,
    port,
    ...(pythonExecutable === undefined ? {} : { pythonExecutable }),
    ...(envManager === undefined ? {} : { envManager }),
    ...(installMlflow ? { installMlflow } : {}),
    ...(timeoutSeconds === undefined ? {} : { timeoutSeconds }),
  };
}

function parseArguments(args: string[]): CliOptions {
  const enableWorkspaces = parseOptionalBoolean(process.env.MLFLOW_ENABLE_WORKSPACES, "MLFLOW_ENABLE_WORKSPACES");
  const enableNativeAuth = parseOptionalBoolean(process.env.MLFLOW_AUTH_ENABLED, "MLFLOW_AUTH_ENABLED");
  const disableSecurityMiddleware = parseOptionalBoolean(
    process.env.MLFLOW_SERVER_DISABLE_SECURITY_MIDDLEWARE,
    "MLFLOW_SERVER_DISABLE_SECURITY_MIDDLEWARE",
  );
  const allowedHosts = parseSecurityList(process.env.MLFLOW_SERVER_ALLOWED_HOSTS, "MLFLOW_SERVER_ALLOWED_HOSTS");
  const corsAllowedOrigins = parseSecurityList(
    process.env.MLFLOW_SERVER_CORS_ALLOWED_ORIGINS,
    "MLFLOW_SERVER_CORS_ALLOWED_ORIGINS",
  );
  const backendStoreUri = process.env.MLFLOW_BACKEND_STORE_URI ?? process.env.MLFLOW_SERVER_DATABASE;
  const options: CliOptions = {
    host: process.env.MLFLOW_SERVER_HOST ?? "127.0.0.1",
    port: parsePort(process.env.MLFLOW_SERVER_PORT ?? "5000"),
    ...(allowedHosts === undefined ? {} : { allowedHosts }),
    ...(corsAllowedOrigins === undefined ? {} : { corsAllowedOrigins }),
    ...(process.env.MLFLOW_SERVER_X_FRAME_OPTIONS === undefined
      ? {}
      : { xFrameOptions: parseXFrameOptions(process.env.MLFLOW_SERVER_X_FRAME_OPTIONS) }),
    ...(disableSecurityMiddleware === undefined ? {} : { disableSecurityMiddleware }),
    ...(backendStoreUri === undefined ? {} : { backendStoreUri }),
    artifactRoot: process.env.MLFLOW_SERVER_ARTIFACTS ?? "./mlflow-artifacts",
    ...(process.env.MLFLOW_ARTIFACTS_DESTINATION === undefined
      ? {}
      : { artifactsDestination: process.env.MLFLOW_ARTIFACTS_DESTINATION }),
    ...(process.env.MLFLOW_WEBHOOK_SECRET_ENCRYPTION_KEY === undefined
      ? {}
      : { webhookSecretEncryptionKey: process.env.MLFLOW_WEBHOOK_SECRET_ENCRYPTION_KEY }),
    ...(process.env.MLFLOW_WEBHOOK_SECRET_KEY_PATH === undefined
      ? {}
      : { webhookSecretKeyPath: process.env.MLFLOW_WEBHOOK_SECRET_KEY_PATH }),
    ...(process.env.MLFLOW_WEBHOOK_ALLOW_PRIVATE_IPS === "true" ? { allowPrivateWebhookTargets: true } : {}),
    ...(process.env.MLFLOW_GATEWAY_API_BASE_ALLOW_PRIVATE_IPS === "true" ? { allowPrivateGatewayTargets: true } : {}),
    ...(process.env.MLFLOW_GATEWAY_API_BASE_ALLOWED_SCHEMES === undefined
      ? {}
      : { gatewayApiBaseAllowedSchemes: parseAllowedSchemes(process.env.MLFLOW_GATEWAY_API_BASE_ALLOWED_SCHEMES) }),
    ...(process.env.MLFLOW_PROMPT_OPTIMIZER_MODULE === undefined
      ? {}
      : { promptOptimizerModule: process.env.MLFLOW_PROMPT_OPTIMIZER_MODULE }),
    ...(process.env.MLFLOW_PROMPT_OPTIMIZATION_CONCURRENCY === undefined
      ? {}
      : { promptOptimizationConcurrency: parseConcurrency(process.env.MLFLOW_PROMPT_OPTIMIZATION_CONCURRENCY) }),
    ...(process.env.MLFLOW_TRACE_ARCHIVAL_CONFIG === undefined
      ? {}
      : { traceArchivalConfigPath: process.env.MLFLOW_TRACE_ARCHIVAL_CONFIG }),
    ...(enableWorkspaces === undefined ? {} : { enableWorkspaces }),
  };

  if (enableNativeAuth === true) {
    const adminPassword = process.env.MLFLOW_AUTH_ADMIN_PASSWORD;
    if (adminPassword === undefined) {
      throw new Error("Set MLFLOW_AUTH_ADMIN_PASSWORD to enable native authentication.");
    }
    options.nativeAuth = {
      adminUsername: process.env.MLFLOW_AUTH_ADMIN_USERNAME ?? "admin",
      adminPassword,
    };
  }

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    if (argument === "server") continue;
    if (argument === "--help" || argument === "-h") {
      printHelp();
      process.exit(0);
    }
    if (argument === "--enable-workspaces") {
      options.enableWorkspaces = true;
      continue;
    }
    if (argument === "--disable-workspaces") {
      options.enableWorkspaces = false;
      continue;
    }
    if (argument === "--disable-security-middleware") {
      options.disableSecurityMiddleware = true;
      continue;
    }
    const readValue = (): string => {
      const value = args[++index];
      if (value === undefined || value.startsWith("--")) throw new Error(`Expected a value after ${argument}.`);
      return value;
    };

    if (argument === "--host") options.host = readValue();
    else if (argument === "--port") options.port = parsePort(readValue());
    else if (argument === "--allowed-hosts") options.allowedHosts = parseSecurityList(readValue(), argument) ?? [];
    else if (argument === "--cors-allowed-origins") options.corsAllowedOrigins = parseSecurityList(readValue(), argument) ?? [];
    else if (argument === "--x-frame-options") options.xFrameOptions = parseXFrameOptions(readValue());
    else if (argument === "--database") options.backendStoreUri = parseDatabasePath(readValue());
    else if (argument === "--backend-store-uri") options.backendStoreUri = parseBackendStoreUri(readValue());
    else if (argument === "--artifact-root" || argument === "--default-artifact-root") options.artifactRoot = resolve(readValue());
    else if (argument === "--artifacts-destination") options.artifactsDestination = readValue();
    else if (argument === "--trace-archival-config") options.traceArchivalConfigPath = readValue();
    else if (argument === "--prompt-optimizer-module") options.promptOptimizerModule = readValue();
    else if (argument === "--prompt-optimization-concurrency") options.promptOptimizationConcurrency = parseConcurrency(readValue());
    else if (!argument.startsWith("-")) throw new Error(`Unknown command '${argument}'. Run ${cliName} --help for usage.`);
    else throw new Error(`Unknown option '${argument}'. Run ${cliName} --help for usage.`);
  }

  const auth = serverAuthenticationFromEnvironment();
  if (auth !== undefined) options.auth = auth;

  return options;
}

function serverAuthenticationFromEnvironment(): MlflowServerAuthenticationOptions | undefined {
  const token = process.env.MLFLOW_SERVER_TOKEN;
  const username = process.env.MLFLOW_SERVER_USERNAME;
  const password = process.env.MLFLOW_SERVER_PASSWORD;
  const hasToken = token !== undefined;
  const hasBasicCredentials = username !== undefined || password !== undefined;
  if (hasToken && hasBasicCredentials) {
    throw new Error("Configure either MLFLOW_SERVER_TOKEN or the Basic authentication variables.");
  }
  if (hasToken) return { token };
  if (hasBasicCredentials) {
    if (username === undefined || password === undefined) {
      throw new Error("Basic authentication requires both MLFLOW_SERVER_USERNAME and MLFLOW_SERVER_PASSWORD.");
    }
    return { username, password };
  }
  return undefined;
}

function parseDatabasePath(value: string): string {
  if (value === ":memory:" || value.startsWith("./") || value.startsWith("../") || value.startsWith("/")) {
    return value === ":memory:" ? value : resolve(value);
  }
  if (value.startsWith("sqlite:////")) return `/${value.slice("sqlite:////".length)}`;
  if (value.startsWith("sqlite:///")) return resolve(value.slice("sqlite:///".length));
  if (value.startsWith("sqlite://")) throw new Error("Use sqlite:///path for a local SQLite database.");
  return resolve(value);
}

function parseBackendStoreUri(value: string): string {
  if (value.startsWith("postgres://") || value.startsWith("postgresql://") || value.startsWith("mysql://")
    || value.startsWith("mssql://") || value.startsWith("mssql+tedious://")) return value;
  return parseDatabasePath(value);
}

function parsePort(value: string): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error("Port must be an integer from 0 to 65535.");
  return port;
}

function parseModelServeTimeout(value: string): number {
  const timeoutSeconds = Number(value);
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > maxMlflowScoringTimeoutSeconds) {
    throw new Error(`--timeout must be an integer from 1 to ${maxMlflowScoringTimeoutSeconds} seconds.`);
  }
  return timeoutSeconds;
}

function parseConcurrency(value: string): number {
  const concurrency = Number(value);
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 32) {
    throw new Error("Prompt optimization concurrency must be an integer between 1 and 32.");
  }
  return concurrency;
}

function parseOptionalBoolean(value: string | undefined, name: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  throw new Error(`${name} must be true, false, 1, or 0.`);
}

function printHelp(): void {
  process.stdout.write([
    "MLflow TypeScript platform",
    "",
    "Usage:",
    `  ${cliName} server [options]`,
    `  ${cliName} demo [options]`,
    `  ${cliName} doctor [options]`,
    `  ${cliName} mcp run`,
    `  ${cliName} db upgrade [backend-store-uri]`,
    `  ${cliName} run <project-uri> [options]`,
    `  ${cliName} gc [options]`,
    `  ${cliName} experiments <create|csv|search|get|rename|update|delete|restore> [options]`,
    `  ${cliName} runs <create|list|describe|link-traces|delete|restore> [options]`,
    `  ${cliName} traces <search|get|evaluate|delete|set-tag|delete-tag|log-feedback|log-expectation|get-assessment|update-assessment|delete-assessment> [options]`,
    `  ${cliName} artifacts <list|download|log-artifact|log-artifacts> [options]`,
    `  ${cliName} migrate-filestore --source <mlruns-directory> --target <SQLite-path-or-URI>`,
    `  ${cliName} models serve --model <URI> [options]`,
    `  ${cliName} models predict --model <URI> [options]`,
    `  ${cliName} models prepare-env --model <URI> [options]`,
    `  ${cliName} models build-docker --name <image> [options]`,
    `  ${cliName} models generate-dockerfile --output-directory <path> [options]`,
    `  ${cliName} models update-pip-requirements --model-uri <URI> {add|remove} [requirements...]`,
    "",
    "Options:",
    "      --env-file <path>                Load environment variables before the command",
    "  --host <host>                       Bind address (default: 127.0.0.1)",
    "  --port <port>                       Port (default: 5000)",
    "  --allowed-hosts <list>              Allowed Host headers (default: localhost and private IPs)",
    "  --cors-allowed-origins <list>       Browser origins allowed to access APIs (default: localhost)",
    "  --x-frame-options <value>           SAMEORIGIN, DENY, or NONE (default: SAMEORIGIN)",
    "  --disable-security-middleware       Delegate network protection to a fronting proxy",
    "  --database <path>                   SQLite database path",
    "  --backend-store-uri <URI>           SQLite path/URI or PostgreSQL connection URI",
    "  --artifact-root <path>              Local artifact directory",
    "  --default-artifact-root <path>      Alias for --artifact-root",
    "  --artifacts-destination <uri>       Proxied S3-compatible, Google Cloud Storage, or Azure Blob artifacts",
    "  --trace-archival-config <path>      YAML config for server-owned trace archival",
    "  --enable-workspaces                 Enable isolated named workspaces",
    "  --disable-workspaces                Use the default workspace only",
    "  --prompt-optimizer-module <module>  Load a promptOptimizer or default function",
    "  --prompt-optimization-concurrency <n> Maximum concurrent prompt optimizations (default: 2)",
    "",
    "Network protection:",
    "  MLFLOW_SERVER_ALLOWED_HOSTS         Comma-separated Host header patterns",
    "  MLFLOW_SERVER_CORS_ALLOWED_ORIGINS  Comma-separated browser origins",
    "  MLFLOW_SERVER_X_FRAME_OPTIONS       SAMEORIGIN, DENY, or NONE",
    "  MLFLOW_SERVER_DISABLE_SECURITY_MIDDLEWARE Delegate network protection to a proxy (true/false)",
    "",
    "Optional server authentication:",
    "  MLFLOW_SERVER_TOKEN                 Bearer token for API and browser access",
    "  MLFLOW_SERVER_USERNAME and MLFLOW_SERVER_PASSWORD HTTP Basic credentials",
    "  MLFLOW_AUTH_ENABLED=true             Enable persistent MLflow users (set MLFLOW_AUTH_ADMIN_PASSWORD)",
    "  MLFLOW_AUTH_ADMIN_USERNAME          Initial administrator name (default: admin)",
    "  MLFLOW_AUTH_ADMIN_PASSWORD          Initial administrator password (minimum 12 characters)",
    "  MLFLOW_ARTIFACTS_DESTINATION         Proxied s3://, gs://, or wasbs:// artifact URI",
    "  MLFLOW_S3_ENDPOINT_URL               Custom S3 endpoint, for example MinIO",
    "  MLFLOW_S3_REGION                     S3 region (default: us-east-1)",
    "  MLFLOW_S3_FORCE_PATH_STYLE           Use path-style requests (default with custom endpoints)",
    "  AZURE_STORAGE_CONNECTION_STRING       Azure Blob connection string",
    "  AZURE_STORAGE_ACCESS_KEY              Azure Blob account key",
    "  MLFLOW_ENABLE_WORKSPACES             Enable named workspaces (true/false, default: false)",
    "  MLFLOW_TRACE_ARCHIVAL_CONFIG         YAML config path for server-owned trace archival",
    "",
    "Webhook settings:",
    "  MLFLOW_WEBHOOK_SECRET_ENCRYPTION_KEY Key used to encrypt secrets at rest",
    "  MLFLOW_WEBHOOK_SECRET_KEY_PATH       Persistent key file for PostgreSQL backends",
    "  MLFLOW_WEBHOOK_ALLOW_PRIVATE_IPS     Allow delivery to trusted private hosts",
    "",
    "AI Gateway settings:",
    "  MLFLOW_GATEWAY_API_BASE_ALLOW_PRIVATE_IPS Allow custom provider URLs on private networks",
    "  MLFLOW_GATEWAY_API_BASE_ALLOWED_SCHEMES   Allowed custom URL schemes (default: https)",
    "  MLFLOW_PROMPT_OPTIMIZER_MODULE            Optimizer module path or package name",
    "  MLFLOW_PROMPT_OPTIMIZATION_CONCURRENCY    Maximum concurrent optimization jobs",
    "",
    "Options:",
    "  -h, --help  Show this help",
    "  --version   Print the version",
    "",
    "Example:",
    `  ${cliName} doctor`,
  ].join("\n") + "\n");
}

function printModelsHelp(): void {
  process.stdout.write([
    "Manage, serve, and prepare MLflow models",
    "",
    "Usage:",
    `  ${cliName} models serve --model <URI> [options]`,
    `  ${cliName} models predict --model <URI> [options]`,
    `  ${cliName} models prepare-env --model <URI> [options]`,
    `  ${cliName} models build-docker --name <image> [options]`,
    `  ${cliName} models generate-dockerfile --output-directory <path> [options]`,
    `  ${cliName} models update-pip-requirements --model-uri <URI> {add|remove} [requirements...]`,
    "",
    `Run '${cliName} models <command> --help' for command options.`,
  ].join("\n") + "\n");
}

function printModelPrepareEnvironmentHelp(): void {
  process.stdout.write([
    "Prepare a Python MLflow model environment",
    "",
    "Usage:",
    `  ${cliName} models prepare-env --model <URI> [options]`,
    "",
    "Options:",
    "  -m, --model <URI>        Local path, runs:/ URI, or remote MLflow model URI",
    "      --env-manager <name> Environment manager: virtualenv, uv, conda, or local (default: virtualenv)",
    "      --python-executable <path> Python executable with MLflow installed",
    "      --install-mlflow     Install the invoking MLflow version into the model environment",
  ].join("\n") + "\n");
}

function printModelServeHelp(): void {
  process.stdout.write([
    "Serve an MLflow model directory or URI",
    "",
    "Usage:",
    `  ${cliName} models serve --model <URI> [options]`,
    "",
    "Options:",
    "  -m, --model <URI>        Local path, runs:/ URI, models:/ URI, or mlflow-artifacts:/ URI",
    "      --host <host>        Bind address (default: 127.0.0.1)",
    "  -p, --port <port>        Port (default: 5000)",
    "  -t, --timeout <seconds>  Inference timeout (default: 60 or MLFLOW_SCORING_SERVER_REQUEST_TIMEOUT)",
    "      --python-executable  Python executable for python_function models",
    "      --env-manager <name> Environment manager: virtualenv, uv, conda, or local (default: virtualenv)",
    "      --install-mlflow     Install the invoking MLflow version into the model environment",
    "",
    "python_function models use MLflow's scoring server and model environment.",
    "Set MLFLOW_PYTHON_EXECUTABLE or pass --python-executable to select the MLflow interpreter.",
    "Pass --timeout to override MLFLOW_SCORING_SERVER_REQUEST_TIMEOUT for this server.",
    "TypeScript flavor modules can export loadModel({ modelDirectory }), a predictor, or predict(inputs, context).",
    "Tracked model URIs use MLFLOW_TRACKING_URI, MLFLOW_TRACKING_TOKEN, and MLFLOW_WORKSPACE when configured.",
  ].join("\n") + "\n");
}

function printModelDockerHelp(command: "build-docker" | "generate-dockerfile"): void {
  const generating = command === "generate-dockerfile";
  process.stdout.write([
    generating
      ? "Generate a Docker build context for serving an MLflow model"
      : "Build a Docker image for serving an MLflow model",
    "",
    "Usage:",
    generating
      ? `  ${cliName} models generate-dockerfile --output-directory <path> [options]`
      : `  ${cliName} models build-docker --name <image> [options]`,
    "",
    "Options:",
    "  -m, --model-uri <URI>       Local path, runs:/, models:/, or artifact URI",
    ...(generating ? ["  -d, --output-directory <path> Output directory for Dockerfile and model context"] : ["  -n, --name <image>          Name for the built Docker image"]),
    "      --env-manager <name>    local, virtualenv, uv, or conda (default: virtualenv)",
    "      --install-mlflow        Install the base MLflow version into the model environment",
    "      --install-java          Include Java for models that require it",
    "      --tracking-uri <URI>    Tracking server for remote model artifacts",
    "      --workspace <name>      Workspace for remote model artifacts",
    "  -h, --help                  Show this help",
    "",
    "The image serves predictions on port 8080.",
    ...(generating ? ["Build it with docker build -t <image> <output-directory>."] : []),
  ].join("\n") + "\n");
}

function printModelPipRequirementsHelp(): void {
  process.stdout.write([
    "Add or remove Python requirements from an MLflow model",
    "",
    "Usage:",
    `  ${cliName} models update-pip-requirements --model-uri <URI> {add|remove} [requirements...]`,
    "",
    "Options:",
    "  -m, --model-uri <URI>    Local path, runs:/ URI, logged-model URI, or artifact URI",
    "      --tracking-uri <URI> Tracking server for remote model artifacts",
    "      --workspace <name>   Workspace for remote model artifacts",
    "  -h, --help               Show this help",
    "",
    "Requirements update both conda.yaml and requirements.txt. Use the source run or logged model URI, then register a new version.",
  ].join("\n") + "\n");
}

function printModelPredictHelp(): void {
  process.stdout.write([
    "Generate predictions with an MLflow model",
    "",
    "Usage:",
    `  ${cliName} models predict --model <URI> [options]`,
    "",
    "Options:",
    "  -m, --model <URI>        Local path, runs:/ URI, models:/ URI, or mlflow-artifacts:/ URI",
    "  -i, --input-path <path>  JSON or CSV input file (default: stdin)",
    "  -o, --output-path <path> Write JSON predictions to a file (default: stdout)",
    "  -t, --content-type <type> Input format: json or csv (default: json)",
    "      --python-executable  Python executable for python_function models",
    "      --env-manager <name> Environment manager: virtualenv, uv, conda, or local",
    "      --install-mlflow     Install the invoking MLflow version into the model environment",
  ].join("\n") + "\n");
}

function parseAllowedSchemes(value: string): string[] {
  const schemes = value.split(",").map((scheme) => scheme.trim().toLowerCase()).filter((scheme) => scheme.length > 0);
  if (schemes.length === 0 || schemes.some((scheme) => scheme !== "http" && scheme !== "https")) {
    throw new Error("MLFLOW_GATEWAY_API_BASE_ALLOWED_SCHEMES must contain http and/or https.");
  }
  return [...new Set(schemes)];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

void main().catch((error: unknown) => {
  process.stderr.write(`${errorMessage(error)}\n`);
  process.exitCode = 1;
});
