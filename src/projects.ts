import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { MlflowClient } from "./client.js";
import { MlflowError } from "./errors.js";
import type { FileInfo, RunStatus, RunTag } from "./types.js";
import { MlflowProjectCancelledError } from './error-definitions.js';


export type MlflowProjectEnvironmentManager = "local" | "virtualenv" | "uv" | "conda" | "docker";

export interface MlflowProjectDockerAuth {
  username: string;
  password: string;
  registry?: string;
}

export interface MlflowProjectRunOptions {
  projectUri: string;
  entryPoint?: string;
  parameters?: Record<string, string>;
  version?: string;
  subdirectory?: string;
  experimentId?: string;
  experimentName?: string;
  runId?: string;
  runName?: string;
  trackingUri?: string;
  workspace?: string;
  storageDir?: string;
  envManager?: MlflowProjectEnvironmentManager;
  pythonExecutable?: string;
  buildImage?: boolean;
  dockerArgs?: Record<string, string | boolean>;
  dockerAuth?: MlflowProjectDockerAuth;
  signal?: AbortSignal;
}

export { MlflowProjectCancelledError } from './error-definitions.js';

export interface MlflowProjectRunResult {
  runId: string;
  projectName: string;
  entryPoint: string;
  status: RunStatus;
  exitCode: number;
}

interface ProjectEntryPoint {
  command: string;
  parameters: Record<string, ProjectParameterDefinition>;
}

interface ProjectParameterDefinition {
  type: string;
  defaultValue?: unknown;
  hasDefault: boolean;
}

interface LoadedProject {
  directory: string;
  name: string;
  entryPoints: Map<string, ProjectEntryPoint>;
  condaEnvironment?: string;
  pythonEnvironment?: string;
  dockerEnvironment?: ProjectDockerEnvironment;
}

interface ProjectDockerEnvironment {
  image: string;
  volumes: string[];
  environment: Array<string | [string, string]>;
}

interface ResolvedProjectSource {
  directory: string;
  cleanup(): Promise<void>;
  gitCommit?: string;
}

interface PreparedProjectEnvironment {
  manager: MlflowProjectEnvironmentManager;
  environment: NodeJS.ProcessEnv;
  cleanup(): Promise<void>;
}

interface PreparedProjectParameters {
  values: Record<string, string>;
  storageDirectory?: string;
  cleanup(): Promise<void>;
}

interface ChildResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
}

export async function runMlflowProject(options: MlflowProjectRunOptions): Promise<MlflowProjectRunResult> {
  if (options.projectUri.trim().length === 0) throw new TypeError("projectUri must be a local path or Git URI.");
  if (options.runId !== undefined && options.runId.trim().length === 0) throw new TypeError("runId must not be empty.");
  checkProjectCancellation(options.signal);
  const source = await resolveProjectSource(options.projectUri, options.version, options.subdirectory, options.signal);
  let environment: PreparedProjectEnvironment | undefined;
  let preparedParameters: PreparedProjectParameters | undefined;
  try {
    const project = await loadProject(source.directory, options.envManager);
    const container = options.envManager === "docker" || (options.envManager === undefined && project.dockerEnvironment !== undefined);
    const entryPointName = options.entryPoint
      ?? (project.entryPoints.has("main") ? "main" : project.entryPoints.size === 1 ? [...project.entryPoints.keys()][0]! : "main");
    const entryPoint = project.entryPoints.get(entryPointName)
      ?? (options.entryPoint === undefined ? undefined : projectScriptEntryPoint(entryPointName, container));
    if (entryPoint === undefined) {
      throw new Error(`Project '${project.name}' has no entry point named '${entryPointName}'.`);
    }
    const { declared: parameters, extra: extraParameters } = resolveProjectParameters(entryPoint, options.parameters ?? {});
    const pythonExecutable = options.pythonExecutable ?? process.env.MLFLOW_PYTHON_EXECUTABLE;
    checkProjectCancellation(options.signal);
    environment = await prepareProjectEnvironment(project, options.envManager, pythonExecutable, options.signal);

    const trackingUri = options.trackingUri ?? process.env.MLFLOW_TRACKING_URI ?? "http://127.0.0.1:5000";
    const workspace = options.workspace ?? process.env.MLFLOW_WORKSPACE;
    const clientOptions = {
      trackingUri,
      ...(workspace === undefined ? {} : { workspace }),
      ...(process.env.MLFLOW_TRACKING_TOKEN === undefined ? {} : { token: process.env.MLFLOW_TRACKING_TOKEN }),
      ...(process.env.MLFLOW_TRACKING_USERNAME === undefined ? {} : { username: process.env.MLFLOW_TRACKING_USERNAME }),
      ...(process.env.MLFLOW_TRACKING_PASSWORD === undefined ? {} : { password: process.env.MLFLOW_TRACKING_PASSWORD }),
    };
    const client = new MlflowClient(clientOptions);
    const preparationClient = options.signal === undefined ? client : new MlflowClient({
      ...clientOptions,
      fetchImpl: projectPreparationFetch(options.signal),
    });
    preparedParameters = await prepareProjectParameters(project, entryPoint, parameters, preparationClient, options.storageDir, options.signal);
    checkProjectCancellation(options.signal);
    if (environment.manager !== "docker" && (options.buildImage || options.dockerArgs !== undefined || options.dockerAuth !== undefined)) {
      throw new Error("Docker options require a Docker project environment.");
    }
    const command = formatProjectCommand(entryPoint.command, preparedParameters.values, extraParameters, environment.manager === "docker");
    if (options.experimentId !== undefined && options.experimentName !== undefined) {
      throw new Error("Choose either experimentId or experimentName.");
    }
    const existingRun = options.runId === undefined ? undefined : await client.getRun(options.runId.trim());
    if (existingRun !== undefined && existingRun.info.lifecycle_stage !== "active") {
      throw new Error(`Run '${existingRun.info.run_id}' is deleted.`);
    }
    const experimentId = options.experimentName === undefined
      ? options.experimentId ?? existingRun?.info.experiment_id ?? process.env.MLFLOW_EXPERIMENT_ID ?? "0"
      : existingRun === undefined
        ? await findOrCreateExperiment(client, options.experimentName)
        : (await client.getExperimentByName(options.experimentName)).experiment_id;
    if (existingRun !== undefined && existingRun.info.experiment_id !== experimentId) {
      throw new Error(`Run '${existingRun.info.run_id}' does not belong to experiment '${experimentId}'.`);
    }
    const loggedParameters = new Map(existingRun?.data.params.map(({ key, value }) => [key, value]));
    for (const [key, value] of Object.entries({ ...parameters, ...extraParameters })) {
      if (loggedParameters.has(key) && loggedParameters.get(key) !== value) {
        throw new Error(`Run '${existingRun!.info.run_id}' already has a different value for parameter '${key}'.`);
      }
    }
    checkProjectCancellation(options.signal);
    const tags: RunTag[] = [
      { key: "mlflow.source.type", value: "PROJECT" },
      { key: "mlflow.source.name", value: safeProjectSourceName(options.projectUri) },
      { key: "mlflow.project.entryPoint", value: entryPointName },
      { key: "mlflow.project.env", value: environment.manager },
      { key: "mlflow.user", value: process.env.USER ?? process.env.USERNAME ?? "unknown" },
    ];
    if (source.gitCommit !== undefined) tags.push({ key: "mlflow.source.git.commit", value: source.gitCommit });
    const runId = existingRun === undefined
      ? (await client.createRun(experimentId, {
        ...(options.runName === undefined ? {} : { runName: options.runName }),
        userId: process.env.USER ?? process.env.USERNAME ?? "unknown",
        tags,
      })).info.run_id
      : (await client.updateRun(existingRun.info.run_id, {
        status: "RUNNING",
        ...(options.runName === undefined ? {} : { runName: options.runName }),
      })).run_id;
    let runTerminated = false;
    try {
      checkProjectCancellation(options.signal, runId);
      if (existingRun !== undefined) await client.setTag(runId, "mlflow.project.env", environment.manager);
      for (const [key, value] of Object.entries({ ...parameters, ...extraParameters })) {
        if (loggedParameters.has(key)) continue;
        await client.logParam(runId, key, value);
        checkProjectCancellation(options.signal, runId);
      }
      const childEnvironment: NodeJS.ProcessEnv = {
        ...environment.environment,
        MLFLOW_TRACKING_URI: trackingUri,
        MLFLOW_RUN_ID: runId,
        MLFLOW_EXPERIMENT_ID: experimentId,
        MLFLOW_PROJECT_DIR: project.directory,
        MLFLOW_PROJECT_NAME: project.name,
        MLFLOW_PROJECT_ENTRY_POINT: entryPointName,
        ...(preparedParameters.storageDirectory === undefined ? {} : { MLFLOW_TMP_DIR: preparedParameters.storageDirectory }),
        ...(workspace === undefined ? {} : { MLFLOW_WORKSPACE: workspace }),
      };
      const child = environment.manager === "docker"
        ? await runDockerProject(project, entryPoint, preparedParameters, command, childEnvironment, client, runId, options, source.gitCommit)
        : await runShellCommand(command, project.directory, childEnvironment, options.signal);
      checkProjectCancellation(options.signal, runId);
      const status: RunStatus = child.code === 0 ? "FINISHED" : child.signal === null ? "FAILED" : "KILLED";
      const exitCode = child.code ?? (child.signal === null ? 1 : signalExitCode(child.signal));
      const finalStatus = await terminateProjectRun(client, runId, status);
      runTerminated = true;
      if (exitCode !== 0) {
        throw new Error(`Project '${project.name}' entry point '${entryPointName}' exited with ${child.signal ?? child.code ?? "unknown status"} (run ${runId}).`);
      }
      return { runId, projectName: project.name, entryPoint: entryPointName, status: finalStatus, exitCode };
    } catch (error) {
      if (!runTerminated) await terminateProjectRun(client, runId, options.signal?.aborted ? "KILLED" : "FAILED").catch(() => undefined);
      if (options.signal?.aborted) throw new MlflowProjectCancelledError(runId, options.signal.reason);
      throw error;
    }
  } catch (error) {
    if (options.signal?.aborted && !(error instanceof MlflowProjectCancelledError)) {
      throw new MlflowProjectCancelledError(undefined, options.signal.reason);
    }
    throw error;
  } finally {
    try { await preparedParameters?.cleanup(); }
    finally {
      try { await environment?.cleanup(); }
      finally { await source.cleanup(); }
    }
  }
}

async function terminateProjectRun(client: MlflowClient, runId: string, status: RunStatus): Promise<RunStatus> {
  const current = (await client.getRun(runId)).info.status;
  if (current === "FINISHED" || current === "FAILED" || current === "KILLED") return current;
  return (await client.updateRun(runId, { status, endTime: Date.now() })).status;
}

function checkProjectCancellation(signal?: AbortSignal, runId?: string): void {
  if (signal?.aborted) throw new MlflowProjectCancelledError(runId, signal.reason);
}

function projectPreparationFetch(signal: AbortSignal): typeof fetch {
  return async (input, init) => {
    const requestSignal = init?.signal ?? undefined;
    return await fetch(input, {
      ...init,
      signal: requestSignal === undefined ? signal : AbortSignal.any([signal, requestSignal]),
    });
  };
}

async function findOrCreateExperiment(client: MlflowClient, name: string): Promise<string> {
  try {
    return (await client.getExperimentByName(name)).experiment_id;
  } catch (error) {
    if (!(error instanceof MlflowError) || error.status !== 404) throw error;
  }
  try {
    return await client.createExperiment(name);
  } catch (error) {
    if (!(error instanceof MlflowError) || error.status !== 409) throw error;
    return (await client.getExperimentByName(name)).experiment_id;
  }
}

async function resolveProjectSource(projectUri: string, requestedVersion?: string, requestedSubdirectory?: string, signal?: AbortSignal): Promise<ResolvedProjectSource> {
  const parsed = parseProjectUri(projectUri);
  const version = requestedVersion ?? parsed.version;
  const subdirectory = requestedSubdirectory ?? parsed.subdirectory;
  const remoteGit = isGitUri(parsed.uri);
  const localDirectory = remoteGit ? undefined
    : parsed.uri.startsWith("file:") ? fileURLToPath(new URL(parsed.uri)) : resolve(parsed.uri);
  if (!remoteGit && version === undefined) {
    const directory = localDirectory!;
    const projectDirectory = await resolveProjectDirectory(directory, subdirectory);
    return { directory: projectDirectory, cleanup: async () => undefined };
  }

  if (version?.startsWith("-")) throw new Error("A Git version must be a branch, tag, or commit.");
  if (localDirectory !== undefined) {
    const metadata = await stat(localDirectory);
    if (!metadata.isDirectory()) throw new Error(`Project source '${localDirectory}' is not a directory.`);
  }

  const temporaryDirectory = await mkdtemp(join(tmpdir(), "mlflow-project-"));
  try {
    const result = await runExecutable("git", ["clone", "--quiet", "--", localDirectory ?? parsed.uri, temporaryDirectory], process.cwd(), false, process.env, signal);
    if (result.code !== 0) throw commandFailure("git clone", result);
    if (version !== undefined) {
      const checkout = await runExecutable("git", ["checkout", "--quiet", version], temporaryDirectory, false, process.env, signal);
      if (checkout.code !== 0) throw commandFailure(`git checkout ${version}`, checkout);
    }
    const submodules = await runExecutable("git", ["submodule", "update", "--init", "--recursive", "--quiet"], temporaryDirectory, false, process.env, signal);
    if (submodules.code !== 0) throw commandFailure("git submodule update", submodules);
    const commit = await runExecutable("git", ["rev-parse", "HEAD"], temporaryDirectory, true, process.env, signal);
    if (commit.code !== 0) throw commandFailure("git rev-parse HEAD", commit);
    return {
      directory: await resolveProjectDirectory(temporaryDirectory, subdirectory),
      gitCommit: commit.stdout.trim(),
      cleanup: async () => await rm(temporaryDirectory, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(temporaryDirectory, { recursive: true, force: true });
    throw error;
  }
}

function parseProjectUri(projectUri: string): { uri: string; version?: string; subdirectory?: string } {
  const hashIndex = projectUri.indexOf("#");
  if (hashIndex === -1) return { uri: projectUri };
  const uri = projectUri.slice(0, hashIndex);
  const fragment = projectUri.slice(hashIndex + 1);
  const values = new URLSearchParams(fragment);
  const subdirectory = values.get("subdirectory") ?? undefined;
  const version = values.get("version") ?? (subdirectory === undefined && !fragment.includes("=") ? fragment : undefined);
  return {
    uri,
    ...(version === undefined || version.length === 0 ? {} : { version }),
    ...(subdirectory === undefined || subdirectory.length === 0 ? {} : { subdirectory }),
  };
}

function isGitUri(uri: string): boolean {
  return /^(?:https?|ssh|git):\/\//i.test(uri) || /^[^/]+@[^:]+:.+/.test(uri);
}

async function resolveProjectDirectory(root: string, subdirectory?: string): Promise<string> {
  const rootDirectory = resolve(root);
  const directory = subdirectory === undefined ? rootDirectory : resolve(rootDirectory, subdirectory);
  const relativeDirectory = relative(rootDirectory, directory);
  if (relativeDirectory === ".." || relativeDirectory.startsWith(`..${sep}`) || isAbsolute(relativeDirectory)) {
    throw new Error("Project subdirectory must stay inside the project source.");
  }
  const metadata = await stat(directory);
  if (!metadata.isDirectory()) throw new Error(`Project source '${directory}' is not a directory.`);
  return directory;
}

async function loadProject(directory: string, requestedManager?: MlflowProjectEnvironmentManager): Promise<LoadedProject> {
  const directoryEntries = await readdir(directory, { withFileTypes: true });
  const projectFilename = directoryEntries.find((entry) => entry.name === "MLproject")?.name
    ?? directoryEntries.find((entry) => entry.name.toLowerCase() === "mlproject")?.name;
  let document: Record<string, unknown> = {};
  if (projectFilename !== undefined) {
    const parsed: unknown = parseYaml(await readFile(join(directory, projectFilename), "utf8"));
    if (!isRecord(parsed)) throw new Error("MLproject must contain a YAML mapping.");
    document = parsed;
  }
  const declaredEnvironments = ["docker_env", "conda_env", "python_env"].filter((key) => document[key] !== undefined && document[key] !== null);
  if (declaredEnvironments.length > 1) throw new Error("MLproject can declare only one environment.");
  const dockerEnvironment = document.docker_env == null ? undefined : parseProjectDockerEnvironment(document.docker_env);
  const container = requestedManager === "docker" || (requestedManager === undefined && dockerEnvironment !== undefined);
  const quote = container ? quotePosixShellValue : quoteShellValue;
  if (dockerEnvironment !== undefined && (typeof document.name !== "string" || document.name.trim().length === 0)) {
    throw new Error("A Docker project must declare a name in MLproject.");
  }

  const entryPoints = new Map<string, ProjectEntryPoint>();
  const configuredEntryPoints = document.entry_points;
  if (configuredEntryPoints !== undefined) {
    if (!isRecord(configuredEntryPoints)) throw new Error("MLproject entry_points must be a mapping.");
    for (const [name, value] of Object.entries(configuredEntryPoints)) {
      if (!isRecord(value) || typeof value.command !== "string" || value.command.trim().length === 0) {
        throw new Error(`MLproject entry point '${name}' must define a command.`);
      }
      entryPoints.set(name, {
        command: value.command,
        parameters: parseProjectParameterDefinitions(value.parameters, name),
      });
    }
  }
  if (entryPoints.size === 0) {
    const files = directoryEntries
      .filter((entry) => entry.isFile() && /\.(?:py|sh)$/i.test(entry.name))
      .map((entry) => entry.name)
      .sort((left, right) => left.localeCompare(right));
    for (const file of files) {
      const extension = file.slice(file.lastIndexOf(".")).toLowerCase();
      const name = file === "main.py" || file === "main.sh" ? "main" : file.slice(0, -extension.length);
      const command = extension === ".py" ? `python ${quote(file)}` : `bash ${quote(file)}`;
      entryPoints.set(name, { command, parameters: {} });
    }
  }

  const condaEnvironment = await configuredProjectFile(document.conda_env, "conda.yaml", directory);
  const pythonEnvironment = await configuredProjectFile(document.python_env, "python_env.yaml", directory);
  return {
    directory,
    name: typeof document.name === "string" && document.name.trim().length > 0 ? document.name : basename(directory),
    entryPoints,
    ...(condaEnvironment === undefined ? {} : { condaEnvironment }),
    ...(pythonEnvironment === undefined ? {} : { pythonEnvironment }),
    ...(dockerEnvironment === undefined ? {} : { dockerEnvironment }),
  };
}

function parseProjectDockerEnvironment(value: unknown): ProjectDockerEnvironment {
  if (!isRecord(value) || typeof value.image !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._/:@-]*$/.test(value.image)) {
    throw new Error("docker_env must specify a valid image.");
  }
  const volumes = value.volumes ?? [];
  if (!Array.isArray(volumes) || !volumes.every((volume): volume is string => typeof volume === "string" && volume.length > 0)) {
    throw new Error("docker_env.volumes must be a list of volume strings.");
  }
  const variables = value.environment ?? [];
  if (!Array.isArray(variables)) throw new Error("docker_env.environment must be a list.");
  const environment: ProjectDockerEnvironment["environment"] = [];
  for (const variable of variables) {
    const name = Array.isArray(variable) ? variable[0] : variable;
    if (typeof name !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      throw new Error("Docker environment variable names must be valid identifiers.");
    }
    if (Array.isArray(variable)) {
      if (variable.length !== 2 || typeof variable[1] !== "string") throw new Error("Docker environment entries must be name/value pairs.");
      environment.push([name, variable[1]]);
    } else environment.push(name);
  }
  return { image: value.image, volumes, environment };
}

function projectScriptEntryPoint(name: string, container: boolean): ProjectEntryPoint | undefined {
  const extension = name.slice(name.lastIndexOf(".")).toLowerCase();
  if (extension !== ".py" && extension !== ".sh") return undefined;
  const executable = extension === ".py" ? (container ? "python" : defaultProjectPythonExecutable())
    : container ? "/bin/sh" : process.env.SHELL || "bash";
  const quote = container ? quotePosixShellValue : quoteShellValue;
  return { command: `${quote(executable)} ${quote(name)}`, parameters: {} };
}

function parseProjectParameterDefinitions(value: unknown, entryPoint: string): Record<string, ProjectParameterDefinition> {
  if (value === undefined) return {};
  if (!isRecord(value)) throw new Error(`MLproject parameters for '${entryPoint}' must be a mapping.`);
  const result: Record<string, ProjectParameterDefinition> = {};
  for (const [name, definition] of Object.entries(value)) {
    if (typeof definition === "string") {
      result[name] = { type: definition, hasDefault: false };
    } else if (isRecord(definition)) {
      const type = typeof definition.type === "string" ? definition.type : "string";
      result[name] = {
        type,
        hasDefault: Object.hasOwn(definition, "default"),
        ...(Object.hasOwn(definition, "default") ? { defaultValue: definition.default } : {}),
      };
    } else {
      throw new Error(`MLproject parameter '${name}' must define a type or parameter mapping.`);
    }
  }
  return result;
}

function resolveProjectParameters(
  entryPoint: ProjectEntryPoint,
  supplied: Record<string, string>,
): { declared: Record<string, string>; extra: Record<string, string> } {
  const extra = Object.fromEntries(Object.entries(supplied).filter(([name]) => !Object.hasOwn(entryPoint.parameters, name)));
  const result: Record<string, string> = {};
  for (const [name, definition] of Object.entries(entryPoint.parameters)) {
    const value = Object.hasOwn(supplied, name)
      ? supplied[name]
      : definition.hasDefault ? String(definition.defaultValue) : undefined;
    if (value === undefined) throw new Error(`Required project parameter '${name}' has no value or default.`);
    result[name] = validateProjectParameter(name, definition.type, value);
  }
  return { declared: result, extra };
}

function validateProjectParameter(name: string, type: string, value: string): string {
  switch (type.toLowerCase()) {
    case "int":
    case "integer": {
      if (!/^[+-]?\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
        throw new Error(`Project parameter '${name}' must be an integer.`);
      }
      return String(Number(value));
    }
    case "float":
    case "double": {
      if (value.trim().length === 0 || !Number.isFinite(Number(value))) throw new Error(`Project parameter '${name}' must be a number.`);
      return String(Number(value));
    }
    case "bool":
    case "boolean": {
      const normalized = value.toLowerCase();
      if (normalized !== "true" && normalized !== "false") throw new Error(`Project parameter '${name}' must be true or false.`);
      return normalized;
    }
    case "str":
    case "string":
    case "path":
    case "uri":
      return value;
    default:
      throw new Error(`Project parameter '${name}' uses unsupported type '${type}'.`);
  }
}

async function prepareProjectParameters(
  project: LoadedProject,
  entryPoint: ProjectEntryPoint,
  parameters: Record<string, string>,
  client: MlflowClient,
  requestedStorageDirectory?: string,
  signal?: AbortSignal,
): Promise<PreparedProjectParameters> {
  const values = { ...parameters };
  let storageDirectory: string | undefined;
  let cleanupTemporaryDirectory = false;
  let parameterIndex = 0;
  const ensureStorageDirectory = async (): Promise<string> => {
    if (storageDirectory !== undefined) return storageDirectory;
    const configuredDirectory = requestedStorageDirectory ?? process.env.MLFLOW_TMP_DIR;
    if (configuredDirectory !== undefined && configuredDirectory.trim().length === 0) {
      throw new Error("The project storage directory must be a non-empty path.");
    }
    if (configuredDirectory === undefined) {
      storageDirectory = await mkdtemp(join(tmpdir(), "mlflow-project-"));
      cleanupTemporaryDirectory = true;
    } else {
      const parent = resolve(configuredDirectory);
      await mkdir(parent, { recursive: true });
      storageDirectory = await mkdtemp(join(parent, "mlflow-project-"));
    }
    return storageDirectory;
  };
  try {
    for (const [name, value] of Object.entries(parameters)) {
      checkProjectCancellation(signal);
      const type = entryPoint.parameters[name]!.type.toLowerCase();
      if (type === "uri") {
        values[name] = hasUriScheme(value) ? value : resolve(project.directory, value);
        continue;
      }
      if (type !== "path") continue;
      if (value.startsWith("file:")) {
        values[name] = fileURLToPath(value);
        continue;
      }
      if (process.platform === "win32" && isAbsolute(value)) {
        values[name] = value;
        continue;
      }
      if (!hasUriScheme(value)) {
        values[name] = resolve(project.directory, value);
        continue;
      }
      const storageRoot = await ensureStorageDirectory();
      const safeName = name.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "parameter";
      const parameterDirectory = join(storageRoot, "path-" + parameterIndex + "-" + safeName);
      parameterIndex += 1;
      await mkdir(parameterDirectory, { recursive: true });
      values[name] = await downloadProjectPathParameter(client, value, parameterDirectory);
      checkProjectCancellation(signal);
    }
    return {
      values,
      ...(storageDirectory === undefined ? {} : { storageDirectory }),
      cleanup: async () => {
        if (cleanupTemporaryDirectory && storageDirectory !== undefined) {
          await rm(storageDirectory, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    if (cleanupTemporaryDirectory && storageDirectory !== undefined) {
      await rm(storageDirectory, { recursive: true, force: true });
    }
    throw error;
  }
}

async function downloadProjectPathParameter(client: MlflowClient, uri: string, destinationDirectory: string): Promise<string> {
  if (uri.startsWith("runs:/")) {
    const reference = uri.slice("runs:/".length);
    const separator = reference.indexOf("/");
    const runId = separator < 0 ? reference : reference.slice(0, separator);
    const artifactPath = separator < 0 ? "" : reference.slice(separator + 1);
    if (runId.length === 0) throw new Error("A runs:/ path parameter must include a run ID.");
    if (artifactPath.length === 0) {
      await client.downloadModelArtifactsToDirectory(uri, destinationDirectory);
      return destinationDirectory;
    }
    const pathSegments = parseProjectArtifactPath(artifactPath);
    const name = pathSegments.pop()!;
    const parentPath = pathSegments.join("/");
    const entries = await listProjectRunArtifacts(client, runId, parentPath || undefined);
    const entry = entries.find((file) => projectListedArtifactChild(file.path, parentPath) === name);
    if (entry === undefined) throw new Error("Run '" + runId + "' has no artifact at '" + artifactPath + "'.");
    if (entry.is_dir) {
      await client.downloadModelArtifactsToDirectory(uri, destinationDirectory);
      return destinationDirectory;
    }
    const destination = safeProjectArtifactDestination(destinationDirectory, name);
    await mkdir(dirname(destination), { recursive: true });
    await client.downloadArtifactToFile(runId, artifactPath, destination);
    return destination;
  }

  if (!/^(?:s3|gs|wasbs|mlflow-artifacts|models):/i.test(uri)) {
    throw new Error("Project path parameter URI scheme is not supported: '" + uri.split(":")[0] + "'.");
  }
  if (/^models:/i.test(uri)) {
    await client.downloadModelArtifactsToDirectory(uri, destinationDirectory);
    return destinationDirectory;
  }

  const parent = splitProjectArtifactUri(uri);
  if (parent !== undefined && !uri.endsWith("/")) {
    let entries: FileInfo[] | undefined;
    try {
      entries = await listProjectUriArtifacts(client, parent.parentUri);
    } catch {
      // Directory transfers can resolve URI roots that do not list as individual children.
    }
    const entry = entries?.find((file) => basename(file.path.replaceAll("\\", "/")) === parent.name);
    if (entry !== undefined && !entry.is_dir) {
      const destination = safeProjectArtifactDestination(destinationDirectory, parent.name);
      await mkdir(dirname(destination), { recursive: true });
      await client.downloadArtifactToFileByUri(parent.parentUri, parent.name, destination);
      return destination;
    }
  }
  await client.downloadModelArtifactsToDirectory(uri, destinationDirectory);
  return destinationDirectory;
}

async function listProjectRunArtifacts(client: MlflowClient, runId: string, path?: string): Promise<FileInfo[]> {
  const files: FileInfo[] = [];
  const seenPageTokens = new Set<string>();
  let pageToken: string | undefined;
  do {
    const page = await client.listArtifacts(runId, path, pageToken);
    files.push(...page.items);
    pageToken = page.nextPageToken;
    if (pageToken !== undefined) {
      if (seenPageTokens.has(pageToken)) throw new Error("Artifact listing returned a repeated page token.");
      seenPageTokens.add(pageToken);
    }
  } while (pageToken !== undefined);
  return files;
}

async function listProjectUriArtifacts(client: MlflowClient, uri: string): Promise<FileInfo[]> {
  const files: FileInfo[] = [];
  const seenPageTokens = new Set<string>();
  let pageToken: string | undefined;
  do {
    const page = await client.listArtifactsByUri(uri, undefined, pageToken);
    files.push(...page.items);
    pageToken = page.nextPageToken;
    if (pageToken !== undefined) {
      if (seenPageTokens.has(pageToken)) throw new Error("Artifact listing returned a repeated page token.");
      seenPageTokens.add(pageToken);
    }
  } while (pageToken !== undefined);
  return files;
}

function projectListedArtifactChild(path: string, parentPath: string): string | undefined {
  const segments = parseProjectArtifactPath(path);
  const parent = parentPath.length === 0 ? [] : parseProjectArtifactPath(parentPath);
  const hasParent = parent.length <= segments.length && parent.every((segment, index) => segments[index] === segment);
  const child = hasParent ? segments.slice(parent.length) : segments;
  return child.length === 1 ? child[0] : undefined;
}

function splitProjectArtifactUri(uri: string): { parentUri: string; name: string } | undefined {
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

function hasUriScheme(value: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(value);
}

function parseProjectArtifactPath(path: string): string[] {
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

function safeProjectArtifactDestination(root: string, artifactPath: string): string {
  const destinationRoot = resolve(root);
  const destination = resolve(destinationRoot, ...parseProjectArtifactPath(artifactPath));
  const destinationRelative = relative(destinationRoot, destination);
  if (destinationRelative === ".." || destinationRelative.startsWith(".." + sep) || isAbsolute(destinationRelative)) {
    throw new Error("Artifact path escapes the project storage directory.");
  }
  return destination;
}

function formatProjectCommand(command: string, parameters: Record<string, string>, extra: Record<string, string>, container = false): string {
  const quote = container ? quotePosixShellValue : quoteShellValue;
  const formatted = command.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_placeholder, name: string) => {
    const value = parameters[name];
    if (value === undefined) throw new Error(`Project command refers to undefined parameter '${name}'.`);
    return quote(value);
  });
  const arguments_ = Object.entries(extra).flatMap(([name, value]) => [quote(`--${name}`), quote(value)]);
  return [formatted, ...arguments_].join(" ");
}

function quoteShellValue(value: string): string {
  if (process.platform !== "win32") return quotePosixShellValue(value);
  const escaped = value
    .replaceAll("^", "^^")
    .replaceAll("%", "%%")
    .replaceAll("!", "^!")
    .replaceAll('"', '\\"')
    .replaceAll("&", "^&")
    .replaceAll("|", "^|")
    .replaceAll("<", "^<")
    .replaceAll(">", "^>");
  return `"${escaped}"`;
}

function quotePosixShellValue(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

async function prepareProjectEnvironment(
  project: LoadedProject,
  requestedManager: MlflowProjectEnvironmentManager | undefined,
  requestedPythonExecutable?: string,
  signal?: AbortSignal,
): Promise<PreparedProjectEnvironment> {
  const manager = requestedManager ?? (project.dockerEnvironment !== undefined ? "docker" : project.condaEnvironment !== undefined
    ? "conda"
    : project.pythonEnvironment !== undefined ? "virtualenv" : "local");
  if (manager === "docker") {
    if (project.dockerEnvironment === undefined) throw new Error("The docker environment manager requires docker_env in MLproject.");
    return { manager, environment: process.env, cleanup: async () => undefined };
  }
  if (manager === "local") return { manager, environment: process.env, cleanup: async () => undefined };

  const pythonEnvironmentDocument = project.pythonEnvironment === undefined
    || (manager !== "virtualenv" && manager !== "uv")
    ? undefined
    : await readProjectPythonEnvironment(project.pythonEnvironment);
  const pythonVersion = pythonEnvironmentDocument === undefined
    ? undefined
    : parseProjectPythonVersion(pythonEnvironmentDocument);
  const temporaryDirectory = await mkdtemp(join(tmpdir(), "mlflow-project-env-"));
  const environmentPath = join(temporaryDirectory, "environment");
  try {
    if (manager === "conda") {
      if (project.condaEnvironment === undefined) throw new Error("The conda environment manager requires conda_env in MLproject or conda.yaml.");
      const result = await runExecutable("conda", ["env", "create", "--prefix", environmentPath, "--file", project.condaEnvironment], project.directory, false, process.env, signal);
      if (result.code !== 0) throw commandFailure("conda environment creation", result);
    } else {
      if (project.condaEnvironment !== undefined && project.pythonEnvironment === undefined) {
        throw new Error(`${manager} requires python_env.yaml; this project declares a conda environment.`);
      }
      if (manager === "virtualenv") {
        const pythonExecutable = requestedPythonExecutable ?? (pythonVersion === undefined
          ? defaultProjectPythonExecutable()
          : await resolveProjectPythonExecutable(pythonVersion, project.directory, signal));
        const result = await runExecutable(pythonExecutable, ["-m", "venv", environmentPath], project.directory, false, process.env, signal);
        if (result.code !== 0) throw commandFailure("Python virtual environment creation", result);
      } else {
        const pythonExecutable = requestedPythonExecutable ?? pythonVersion ?? defaultProjectPythonExecutable();
        const result = await runExecutable("uv", ["venv", environmentPath, "--python", pythonExecutable], project.directory, false, process.env, signal);
        if (result.code !== 0) throw commandFailure("uv environment creation", result);
      }
      if (pythonEnvironmentDocument !== undefined) {
        const document = pythonEnvironmentDocument;
        const dependencies = [
          ...flattenDependencyList(document.build_dependencies, "build_dependencies"),
          ...flattenDependencyList(document.dependencies, "dependencies"),
        ].flatMap(splitDependencyArguments);
        if (dependencies.length > 0) {
          const environmentPython = projectPythonPath(environmentPath);
          const result = manager === "uv"
            ? await runExecutable("uv", ["pip", "install", "--python", environmentPython, ...dependencies], project.directory, false, process.env, signal)
            : await runExecutable(environmentPython, ["-m", "pip", "install", ...dependencies], project.directory, false, process.env, signal);
          if (result.code !== 0) throw commandFailure(`${manager} project dependencies installation`, result);
        }
      }
    }
    const environmentBin = manager === "conda"
      ? process.platform === "win32" ? join(environmentPath, "Scripts") : join(environmentPath, "bin")
      : process.platform === "win32" ? join(environmentPath, "Scripts") : join(environmentPath, "bin");
    return {
      manager,
      environment: {
        ...process.env,
        PATH: `${environmentBin}${delimiter}${process.env.PATH ?? ""}`,
        ...(manager === "conda" ? {} : { VIRTUAL_ENV: environmentPath }),
        ...(manager === "conda" ? { CONDA_PREFIX: environmentPath, CONDA_DEFAULT_ENV: environmentPath } : {}),
      },
      cleanup: async () => await rm(temporaryDirectory, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(temporaryDirectory, { recursive: true, force: true });
    throw error;
  }
}

async function readProjectPythonEnvironment(path: string): Promise<Record<string, unknown>> {
  const document: unknown = parseYaml(await readFile(path, "utf8"));
  if (!isRecord(document)) throw new Error("python_env.yaml must contain a YAML mapping.");
  return document;
}

function parseProjectPythonVersion(document: Record<string, unknown>): string | undefined {
  if (document.python === undefined) return undefined;
  if (typeof document.python !== "string" || !/^[0-9]+\.[0-9]+(?:\.[0-9]+)?$/.test(document.python)) {
    throw new Error("python_env.yaml python must be a version such as 3.11 or 3.11.8.");
  }
  return document.python;
}

function defaultProjectPythonExecutable(): string {
  return process.platform === "win32" ? "python" : "python3";
}

async function runDockerProject(
  project: LoadedProject,
  entryPoint: ProjectEntryPoint,
  parameters: PreparedProjectParameters,
  command: string,
  childEnvironment: NodeJS.ProcessEnv,
  client: MlflowClient,
  runId: string,
  options: MlflowProjectRunOptions,
  gitCommit?: string,
): Promise<ChildResult> {
  const docker = project.dockerEnvironment!;
  if (options.buildImage !== undefined && typeof options.buildImage !== "boolean") throw new TypeError("buildImage must be a boolean.");
  const dockerArguments: string[] = [];
  for (const [name, value] of Object.entries(options.dockerArgs ?? {})) {
    if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(name) || ["name", "rm", "detach", "d"].includes(name)) {
      throw new Error(`Docker run argument '${name}' is reserved or invalid.`);
    }
    const flag = name.length === 1 ? `-${name}` : `--${name}`;
    if (value === true) dockerArguments.push(flag);
    else if (typeof value === "string") dockerArguments.push(flag, value);
    else if (value !== false) throw new TypeError(`Docker run argument '${name}' must be a string or boolean.`);
  }
  const variables = new Map<string, string>();
  for (const name of ["MLFLOW_TRACKING_URI", "MLFLOW_RUN_ID", "MLFLOW_EXPERIMENT_ID", "MLFLOW_WORKSPACE",
    "MLFLOW_TRACKING_TOKEN", "MLFLOW_TRACKING_USERNAME", "MLFLOW_TRACKING_PASSWORD", "MLFLOW_TMP_DIR",
    "MLFLOW_PROJECT_NAME", "MLFLOW_PROJECT_ENTRY_POINT"]) {
    const value = childEnvironment[name];
    if (value !== undefined) variables.set(name, value);
  }
  if (options.buildImage) variables.set("MLFLOW_PROJECT_DIR", "/mlflow/projects/code/");
  for (const variable of docker.environment) {
    if (Array.isArray(variable)) variables.set(variable[0], variable[1]);
    else {
      const value = process.env[variable];
      if (value === undefined) throw new Error(`Docker project requires environment variable '${variable}'.`);
      variables.set(variable, value);
    }
  }
  const temporaryDirectory = await mkdtemp(join(tmpdir(), "mlflow-project-docker-"));
  const environment = { ...process.env };
  let containerName: string | undefined;
  try {
    if (options.dockerAuth !== undefined) {
      const { username, password, registry } = options.dockerAuth;
      if (!username || !password || /[\r\n]/.test(username + password) || (registry !== undefined && !/^[A-Za-z0-9][A-Za-z0-9.:-]*$/.test(registry))) {
        throw new TypeError("Docker authentication requires a username, password, and optional registry host.");
      }
      environment.DOCKER_CONFIG = join(temporaryDirectory, "docker-config");
      await mkdir(environment.DOCKER_CONFIG);
      const login = await runProjectDockerCommand(["login", "--username", username, "--password-stdin", ...(registry === undefined ? [] : [registry])],
        project.directory, environment, options.signal, { input: password + "\n" });
      if (login.code !== 0) throw commandFailure("docker login", login);
    }
    const info = await runProjectDockerCommand(["info", "--format", "{{.ServerVersion}}"], project.directory, environment, options.signal, { quiet: true });
    if (info.code !== 0) throw new Error("The Docker daemon is unavailable. Start Docker and try again.");
    let image = docker.image;
    if (options.buildImage) {
      const repository = project.name.toLowerCase().replace(/[^a-z0-9._/-]+/g, "-").replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "");
      if (!repository) throw new Error("The Docker project name must contain an image repository name.");
      image = repository + (gitCommit === undefined ? "" : `:${gitCommit.slice(0, 7)}`);
      const dockerfile = join(temporaryDirectory, "Dockerfile");
      await writeFile(dockerfile, `FROM ${docker.image}\nCOPY . /mlflow/projects/code/\nWORKDIR /mlflow/projects/code/\n`);
      const build = await runProjectDockerCommand(["build", "--tag", image, "--file", dockerfile, "."], project.directory, environment, options.signal);
      if (build.code !== 0) throw commandFailure("docker build", build);
    } else {
      const inspect = await runProjectDockerCommand(["image", "inspect", "--format", "{{.Id}}", image], project.directory, environment, options.signal, { quiet: true });
      if (inspect.code !== 0) {
        const pull = await runProjectDockerCommand(["pull", image], project.directory, environment, options.signal);
        if (pull.code !== 0) throw commandFailure("docker pull", pull);
      }
    }
    const inspected = await runProjectDockerCommand(["image", "inspect", "--format", "{{.Id}}", image], project.directory, environment, options.signal, { capture: true });
    if (inspected.code !== 0 || !inspected.stdout.trim()) throw commandFailure("docker image inspect", inspected);
    await client.setTag(runId, "mlflow.docker.image.uri", image);
    await client.setTag(runId, "mlflow.docker.image.id", inspected.stdout.trim());
    const args = ["run", "--rm", ...dockerArguments];
    containerName = `mlflow-project-${randomUUID()}`;
    args.push("--name", containerName);
    for (const volume of docker.volumes) args.push("--volume", volume);
    if (parameters.storageDirectory !== undefined) args.push("--volume", `${parameters.storageDirectory}:${parameters.storageDirectory}`);
    for (const [name, value] of Object.entries(parameters.values)) {
      if (entryPoint.parameters[name]?.type.toLowerCase() !== "path" || !isAbsolute(value)) continue;
      if (parameters.storageDirectory !== undefined && (value === parameters.storageDirectory || value.startsWith(parameters.storageDirectory + sep))) continue;
      try { await stat(value); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
      args.push("--volume", `${value}:${value}:ro`);
    }
    const dockerClientVariables = new Set(["PATH", "HOME", "USERPROFILE", "SSH_AUTH_SOCK", "XDG_CONFIG_HOME"]);
    const isolatedVariables: string[] = [];
    for (const [name, value] of variables) {
      if (dockerClientVariables.has(name.toUpperCase()) || name.toUpperCase().startsWith("DOCKER_")) {
        if (/[\r\n]/.test(value)) throw new Error(`Docker environment variable '${name}' must be a single line.`);
        isolatedVariables.push(`${name}=${value}`);
      } else {
        environment[name] = value;
        args.push("--env", name);
      }
    }
    if (isolatedVariables.length > 0) {
      const envFile = join(temporaryDirectory, "container.env");
      await writeFile(envFile, isolatedVariables.join("\n") + "\n", { mode: 0o600 });
      args.push("--env-file", envFile);
    }
    args.push(image, "/bin/sh", "-c", command);
    return await runProjectDockerCommand(args, project.directory, environment, options.signal);
  } finally {
    if (containerName !== undefined && options.signal?.aborted) {
      await runProjectDockerCommand(["rm", "--force", containerName], project.directory, environment, AbortSignal.timeout(10_000), { quiet: true }).catch(() => undefined);
    }
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

async function runProjectDockerCommand(
  args: string[], cwd: string, environment: NodeJS.ProcessEnv, signal?: AbortSignal,
  options: { capture?: boolean; quiet?: boolean; input?: string } = {},
): Promise<ChildResult> {
  checkProjectCancellation(signal);
  const child = spawn("docker", args, {
    cwd, env: environment, detached: process.platform !== "win32",
    stdio: [options.input === undefined ? "inherit" : "pipe", options.capture || options.quiet ? "pipe" : "inherit", options.quiet ? "ignore" : "inherit"],
  });
  let stdout = "";
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => { if (options.capture) stdout += chunk; });
  if (options.input !== undefined) {
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(options.input);
  }
  try {
    return { ...await waitForProjectProcess(child, signal), stdout };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("Docker CLI was not found. Install Docker and try again.", { cause: error });
    throw error;
  }
}

async function resolveProjectPythonExecutable(version: string, cwd: string, signal?: AbortSignal): Promise<string> {
  try {
    const install = await runExecutable("pyenv", ["install", "--skip-existing", version], cwd, false, process.env, signal);
    if (install.code !== 0) throw commandFailure("pyenv Python installation", install);
    const environment = { ...process.env, PYENV_VERSION: version };
    const resolved = await runExecutable("pyenv", ["which", "python"], cwd, true, environment, signal);
    if (resolved.code !== 0 || resolved.stdout.trim().length === 0) {
      throw new Error("pyenv did not return the selected Python interpreter.");
    }
    return resolved.stdout.trim();
  } catch (error) {
    if (error instanceof MlflowProjectCancelledError) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      "python_env.yaml requests Python " + version + ". Install pyenv or pass --python-executable to select an interpreter. " + detail,
    );
  }
}

function projectPythonPath(environmentPath: string): string {
  return process.platform === "win32"
    ? join(environmentPath, "Scripts", "python.exe")
    : join(environmentPath, "bin", "python");
}

function flattenDependencyList(value: unknown, name: string): string[] {
  if (value === undefined || value === null) return [];
  if (typeof value === "string") return [value];
  if (!Array.isArray(value)) throw new Error(`python_env.yaml ${name} must be a list of package requirements.`);
  return value.flatMap((item) => flattenDependencyList(item, name));
}

function splitDependencyArguments(dependency: string): string[] {
  const matches = dependency.match(/(?:[^\s"']+|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')+/g) ?? [];
  return matches.map((argument) => {
    if ((argument.startsWith('"') && argument.endsWith('"')) || (argument.startsWith("'") && argument.endsWith("'"))) {
      return argument.slice(1, -1);
    }
    return argument;
  });
}

async function configuredProjectFile(value: unknown, fallback: string, directory: string): Promise<string | undefined> {
  if (value !== undefined && (typeof value !== "string" || value.trim().length === 0)) {
    throw new Error(`MLproject environment file '${fallback}' must be a relative or absolute path.`);
  }
  if (typeof value === "string") return resolve(directory, value);
  const fallbackPath = join(directory, fallback);
  return await fileExists(fallbackPath) ? fallbackPath : undefined;
}

async function runExecutable(
  executable: string,
  arguments_: string[],
  cwd: string,
  captureStdout = false,
  environment: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal,
): Promise<ChildResult> {
  checkProjectCancellation(signal);
  const child = spawn(executable, arguments_, {
    cwd,
    env: environment,
    detached: process.platform !== "win32",
    stdio: captureStdout ? ["ignore", "pipe", "inherit"] : "inherit",
  });
  let stdout = "";
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => { stdout += chunk; });
  const result = await waitForProjectProcess(child, signal);
  return { ...result, stdout };
}

async function runShellCommand(command: string, cwd: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<ChildResult> {
  checkProjectCancellation(signal);
  const child = spawn(command, { cwd, env, shell: true, stdio: "inherit", detached: process.platform !== "win32" });
  return { ...await waitForProjectProcess(child, signal), stdout: "" };
}

async function waitForProjectProcess(child: ChildProcess, signal?: AbortSignal): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return await new Promise((resolveResult, reject) => {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const abort = (): void => {
      stopProjectProcess(child, false);
      timeout = setTimeout(() => stopProjectProcess(child, true), 5_000);
      timeout.unref();
    };
    const cleanup = (): void => {
      signal?.removeEventListener("abort", abort);
      if (timeout !== undefined) clearTimeout(timeout);
    };
    child.once("error", (error) => {
      cleanup();
      reject(signal?.aborted ? new MlflowProjectCancelledError(undefined, signal.reason) : error);
    });
    child.once("close", (code, exitSignal) => {
      if (signal?.aborted) {
        const cancelled = (): void => {
          cleanup();
          reject(new MlflowProjectCancelledError(undefined, signal.reason));
        };
        void waitForProjectGroup(child).then(cancelled, cancelled);
      } else {
        cleanup();
        resolveResult({ code, signal: exitSignal });
      }
    });
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}

async function waitForProjectGroup(child: ChildProcess): Promise<void> {
  if (process.platform === "win32" || child.pid === undefined) return;
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    try { process.kill(-child.pid, 0); }
    catch { return; }
    await new Promise<void>((resolveWait) => setTimeout(resolveWait, 50));
  }
  stopProjectProcess(child, true);
}

function stopProjectProcess(child: ChildProcess, force: boolean): void {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    const terminator = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    terminator.once("error", () => { child.kill(); });
    return;
  }
  try { process.kill(-child.pid, force ? "SIGKILL" : "SIGTERM"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") child.kill(force ? "SIGKILL" : "SIGTERM");
  }
}

function commandFailure(command: string, result: ChildResult): Error {
  return new Error(`${command} exited with ${result.signal ?? result.code ?? "unknown status"}.`);
}

function signalExitCode(signal: NodeJS.Signals): number {
  const signalNumber = signal === "SIGINT" ? 2 : signal === "SIGTERM" ? 15 : 1;
  return 128 + signalNumber;
}

function safeProjectSourceName(projectUri: string): string {
  try {
    const uri = new URL(projectUri);
    uri.username = "";
    uri.password = "";
    return uri.toString();
  } catch {
    return projectUri;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
