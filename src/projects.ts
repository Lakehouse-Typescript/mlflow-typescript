import { spawn } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { MlflowClient } from "./client.js";
import { MlflowError } from "./errors.js";
import type { FileInfo, RunStatus, RunTag } from "./types.js";

export type MlflowProjectEnvironmentManager = "local" | "virtualenv" | "uv" | "conda";

export interface MlflowProjectRunOptions {
  projectUri: string;
  entryPoint?: string;
  parameters?: Record<string, string>;
  version?: string;
  subdirectory?: string;
  experimentId?: string;
  experimentName?: string;
  runName?: string;
  trackingUri?: string;
  workspace?: string;
  storageDir?: string;
  envManager?: MlflowProjectEnvironmentManager;
  pythonExecutable?: string;
}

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
  hasDockerEnvironment: boolean;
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
  const source = await resolveProjectSource(options.projectUri, options.version, options.subdirectory);
  let environment: PreparedProjectEnvironment | undefined;
  let preparedParameters: PreparedProjectParameters | undefined;
  try {
    const project = await loadProject(source.directory);
    const entryPointName = options.entryPoint
      ?? (project.entryPoints.has("main") ? "main" : project.entryPoints.size === 1 ? [...project.entryPoints.keys()][0]! : "main");
    const entryPoint = project.entryPoints.get(entryPointName);
    if (entryPoint === undefined) {
      throw new Error(`Project '${project.name}' has no entry point named '${entryPointName}'.`);
    }
    const parameters = resolveProjectParameters(entryPoint, options.parameters ?? {});
    const pythonExecutable = options.pythonExecutable ?? process.env.MLFLOW_PYTHON_EXECUTABLE;
    environment = await prepareProjectEnvironment(project, options.envManager, pythonExecutable);

    const trackingUri = options.trackingUri ?? process.env.MLFLOW_TRACKING_URI ?? "http://127.0.0.1:5000";
    const workspace = options.workspace ?? process.env.MLFLOW_WORKSPACE;
    const client = new MlflowClient({
      trackingUri,
      ...(workspace === undefined ? {} : { workspace }),
      ...(process.env.MLFLOW_TRACKING_TOKEN === undefined ? {} : { token: process.env.MLFLOW_TRACKING_TOKEN }),
      ...(process.env.MLFLOW_TRACKING_USERNAME === undefined ? {} : { username: process.env.MLFLOW_TRACKING_USERNAME }),
      ...(process.env.MLFLOW_TRACKING_PASSWORD === undefined ? {} : { password: process.env.MLFLOW_TRACKING_PASSWORD }),
    });
    preparedParameters = await prepareProjectParameters(project, entryPoint, parameters, client, options.storageDir);
    const command = formatProjectCommand(entryPoint.command, preparedParameters.values);
    if (options.experimentId !== undefined && options.experimentName !== undefined) {
      throw new Error("Choose either experimentId or experimentName.");
    }
    const experimentId = options.experimentName === undefined
      ? options.experimentId ?? process.env.MLFLOW_EXPERIMENT_ID ?? "0"
      : await findOrCreateExperiment(client, options.experimentName);
    const tags: RunTag[] = [
      { key: "mlflow.source.type", value: "PROJECT" },
      { key: "mlflow.source.name", value: safeProjectSourceName(options.projectUri) },
      { key: "mlflow.project.entryPoint", value: entryPointName },
      { key: "mlflow.project.env", value: environment.manager },
      { key: "mlflow.user", value: process.env.USER ?? process.env.USERNAME ?? "unknown" },
    ];
    if (source.gitCommit !== undefined) tags.push({ key: "mlflow.source.git.commit", value: source.gitCommit });
    const run = await client.createRun(experimentId, {
      ...(options.runName === undefined ? {} : { runName: options.runName }),
      userId: process.env.USER ?? process.env.USERNAME ?? "unknown",
      tags,
    });
    const runId = run.info.run_id;
    let runTerminated = false;
    try {
      for (const [key, value] of Object.entries(parameters)) await client.logParam(runId, key, value);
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
      const child = await runShellCommand(command, project.directory, childEnvironment);
      const status: RunStatus = child.code === 0 ? "FINISHED" : child.signal === null ? "FAILED" : "KILLED";
      const exitCode = child.code ?? (child.signal === null ? 1 : signalExitCode(child.signal));
      await client.updateRun(runId, { status, endTime: Date.now() });
      runTerminated = true;
      if (status !== "FINISHED") {
        throw new Error(`Project '${project.name}' entry point '${entryPointName}' exited with ${child.signal ?? child.code ?? "unknown status"} (run ${runId}).`);
      }
      return { runId, projectName: project.name, entryPoint: entryPointName, status, exitCode };
    } catch (error) {
      if (!runTerminated) await client.updateRun(runId, { status: "FAILED", endTime: Date.now() }).catch(() => undefined);
      throw error;
    }
  } finally {
    await preparedParameters?.cleanup();
    await environment?.cleanup();
    await source.cleanup();
  }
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

async function resolveProjectSource(projectUri: string, requestedVersion?: string, requestedSubdirectory?: string): Promise<ResolvedProjectSource> {
  const parsed = parseProjectUri(projectUri);
  const version = requestedVersion ?? parsed.version;
  const subdirectory = requestedSubdirectory ?? parsed.subdirectory;
  if (!isGitUri(parsed.uri)) {
    if (version !== undefined) throw new Error("--version applies to Git project URIs.");
    const directory = parsed.uri.startsWith("file:") ? fileURLToPath(new URL(parsed.uri)) : resolve(parsed.uri);
    const projectDirectory = await resolveProjectDirectory(directory, subdirectory);
    return { directory: projectDirectory, cleanup: async () => undefined };
  }

  const temporaryDirectory = await mkdtemp(join(tmpdir(), "mlflow-project-"));
  try {
    const result = await runExecutable("git", ["clone", "--quiet", parsed.uri, temporaryDirectory], process.cwd());
    if (result.code !== 0) throw commandFailure("git clone", result);
    if (version !== undefined) {
      const checkout = await runExecutable("git", ["checkout", "--quiet", version], temporaryDirectory);
      if (checkout.code !== 0) throw commandFailure(`git checkout ${version}`, checkout);
    }
    const commit = await runExecutable("git", ["rev-parse", "HEAD"], temporaryDirectory, true);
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

async function loadProject(directory: string): Promise<LoadedProject> {
  const projectFile = join(directory, "MLproject");
  let document: Record<string, unknown> = {};
  if (await fileExists(projectFile)) {
    const parsed: unknown = parseYaml(await readFile(projectFile, "utf8"));
    if (!isRecord(parsed)) throw new Error("MLproject must contain a YAML mapping.");
    document = parsed;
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
    const files = (await readdir(directory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && /\.(?:py|sh)$/i.test(entry.name))
      .map((entry) => entry.name)
      .sort((left, right) => left.localeCompare(right));
    for (const file of files) {
      const extension = file.slice(file.lastIndexOf(".")).toLowerCase();
      const name = file === "main.py" || file === "main.sh" ? "main" : file.slice(0, -extension.length);
      const command = extension === ".py" ? `python ${quoteShellValue(file)}` : `bash ${quoteShellValue(file)}`;
      entryPoints.set(name, { command, parameters: {} });
    }
    if (entryPoints.size === 0) throw new Error("Project requires an MLproject file or a Python/shell entry point.");
  }

  const condaEnvironment = await configuredProjectFile(document.conda_env, "conda.yaml", directory);
  const pythonEnvironment = await configuredProjectFile(document.python_env, "python_env.yaml", directory);
  return {
    directory,
    name: typeof document.name === "string" && document.name.trim().length > 0 ? document.name : basename(directory),
    entryPoints,
    ...(condaEnvironment === undefined ? {} : { condaEnvironment }),
    ...(pythonEnvironment === undefined ? {} : { pythonEnvironment }),
    hasDockerEnvironment: document.docker_env !== undefined,
  };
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
): Record<string, string> {
  const unknown = Object.keys(supplied).filter((name) => !Object.hasOwn(entryPoint.parameters, name));
  if (unknown.length > 0) throw new Error(`Unknown project parameter(s): ${unknown.join(", ")}.`);
  const result: Record<string, string> = {};
  for (const [name, definition] of Object.entries(entryPoint.parameters)) {
    const value = Object.hasOwn(supplied, name)
      ? supplied[name]
      : definition.hasDefault ? String(definition.defaultValue) : undefined;
    if (value === undefined) throw new Error(`Required project parameter '${name}' has no value or default.`);
    result[name] = validateProjectParameter(name, definition.type, value);
  }
  return result;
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

function formatProjectCommand(command: string, parameters: Record<string, string>): string {
  return command.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_placeholder, name: string) => {
    const value = parameters[name];
    if (value === undefined) throw new Error(`Project command refers to undefined parameter '${name}'.`);
    return quoteShellValue(value);
  });
}

function quoteShellValue(value: string): string {
  if (process.platform !== "win32") return `'${value.replaceAll("'", "'\\''")}'`;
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

async function prepareProjectEnvironment(
  project: LoadedProject,
  requestedManager: MlflowProjectEnvironmentManager | undefined,
  requestedPythonExecutable?: string,
): Promise<PreparedProjectEnvironment> {
  if (requestedManager === undefined && project.hasDockerEnvironment
    && project.condaEnvironment === undefined && project.pythonEnvironment === undefined) {
    throw new Error("This project declares a Docker environment. Choose local, virtualenv, uv, or conda with --env-manager.");
  }
  const manager = requestedManager ?? (project.condaEnvironment !== undefined
    ? "conda"
    : project.pythonEnvironment !== undefined ? "virtualenv" : "local");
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
      const result = await runExecutable("conda", ["env", "create", "--prefix", environmentPath, "--file", project.condaEnvironment], project.directory);
      if (result.code !== 0) throw commandFailure("conda environment creation", result);
    } else {
      if (project.condaEnvironment !== undefined && project.pythonEnvironment === undefined) {
        throw new Error(`${manager} requires python_env.yaml; this project declares a conda environment.`);
      }
      if (manager === "virtualenv") {
        const pythonExecutable = requestedPythonExecutable ?? (pythonVersion === undefined
          ? defaultProjectPythonExecutable()
          : await resolveProjectPythonExecutable(pythonVersion, project.directory));
        const result = await runExecutable(pythonExecutable, ["-m", "venv", environmentPath], project.directory);
        if (result.code !== 0) throw commandFailure("Python virtual environment creation", result);
      } else {
        const pythonExecutable = requestedPythonExecutable ?? pythonVersion ?? defaultProjectPythonExecutable();
        const result = await runExecutable("uv", ["venv", environmentPath, "--python", pythonExecutable], project.directory);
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
            ? await runExecutable("uv", ["pip", "install", "--python", environmentPython, ...dependencies], project.directory)
            : await runExecutable(environmentPython, ["-m", "pip", "install", ...dependencies], project.directory);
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

async function resolveProjectPythonExecutable(version: string, cwd: string): Promise<string> {
  try {
    const install = await runExecutable("pyenv", ["install", "--skip-existing", version], cwd);
    if (install.code !== 0) throw commandFailure("pyenv Python installation", install);
    const environment = { ...process.env, PYENV_VERSION: version };
    const resolved = await runExecutable("pyenv", ["which", "python"], cwd, true, environment);
    if (resolved.code !== 0 || resolved.stdout.trim().length === 0) {
      throw new Error("pyenv did not return the selected Python interpreter.");
    }
    return resolved.stdout.trim();
  } catch (error) {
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
): Promise<ChildResult> {
  const child = spawn(executable, arguments_, {
    cwd,
    env: environment,
    stdio: captureStdout ? ["ignore", "pipe", "inherit"] : "inherit",
  });
  let stdout = "";
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => { stdout += chunk; });
  const result = await new Promise<ChildResult>((resolveResult, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolveResult({ code, signal, stdout }));
  });
  return result;
}

async function runShellCommand(command: string, cwd: string, env: NodeJS.ProcessEnv): Promise<ChildResult> {
  const child = spawn(command, { cwd, env, shell: true, stdio: "inherit" });
  return await new Promise<ChildResult>((resolveResult, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolveResult({ code, signal, stdout: "" }));
  });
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
