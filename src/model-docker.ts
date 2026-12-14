import { spawn } from "node:child_process";
import { cp, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseDocument } from "yaml";
import { MlflowClient } from "./client.js";
import type { MlflowModelEnvironmentManager } from "./python-model-worker.js";

export interface MlflowModelDockerOptions {
  modelUri?: string;
  envManager?: MlflowModelEnvironmentManager;
  installMlflow?: boolean;
  installJava?: boolean;
  trackingUri?: string;
  token?: string;
  username?: string;
  password?: string;
  workspace?: string;
}

export interface GenerateMlflowModelDockerfileOptions extends MlflowModelDockerOptions {
  outputDirectory: string;
}

export interface BuildMlflowModelDockerImageOptions extends MlflowModelDockerOptions {
  imageName: string;
}

interface DockerContextOptions extends MlflowModelDockerOptions {
  outputDirectory: string;
}

interface ModelDockerFeatures {
  python: boolean;
  java: boolean;
}

export async function generateMlflowModelDockerfile(options: GenerateMlflowModelDockerfileOptions): Promise<string> {
  const outputDirectory = resolve(options.outputDirectory);
  if (options.outputDirectory.trim().length === 0) throw new TypeError("outputDirectory must be a non-empty path.");
  await writeDockerContext({ ...options, outputDirectory });
  return outputDirectory;
}

export async function buildMlflowModelDockerImage(options: BuildMlflowModelDockerImageOptions): Promise<void> {
  if (options.imageName.trim().length === 0) throw new TypeError("imageName must be a non-empty Docker image name.");
  const outputDirectory = await mkdtemp(join(tmpdir(), "mlflow-ts-docker-"));
  try {
    await writeDockerContext({ ...options, outputDirectory });
    const result = await runDockerBuild(options.imageName, outputDirectory);
    if (result.code !== 0) {
      throw new Error(`Docker image build exited with ${result.signal ?? result.code ?? "unknown status"}.`);
    }
  } finally {
    await rm(outputDirectory, { recursive: true, force: true });
  }
}

async function writeDockerContext(options: DockerContextOptions): Promise<void> {
  const envManager = options.envManager ?? "virtualenv";
  if (!isEnvironmentManager(envManager)) throw new TypeError("envManager must be local, virtualenv, uv, or conda.");
  await mkdir(options.outputDirectory, { recursive: true });

  const runtimeDirectory = join(options.outputDirectory, ".mlflow-runtime");
  await rm(runtimeDirectory, { recursive: true, force: true });
  await copyRuntimeBundle(runtimeDirectory);

  let features: ModelDockerFeatures = { python: options.modelUri === undefined, java: false };
  if (options.modelUri !== undefined) {
    if (options.modelUri.trim().length === 0) throw new TypeError("modelUri must be a non-empty model path or MLflow URI.");
    const modelStagingDirectory = await mkdtemp(join(tmpdir(), "mlflow-ts-model-docker-"));
    const token = options.token ?? process.env.MLFLOW_TRACKING_TOKEN;
    const username = options.username ?? process.env.MLFLOW_TRACKING_USERNAME;
    const password = options.password ?? process.env.MLFLOW_TRACKING_PASSWORD;
    const workspace = options.workspace ?? process.env.MLFLOW_WORKSPACE;
    const client = new MlflowClient({
      trackingUri: options.trackingUri ?? process.env.MLFLOW_TRACKING_URI ?? "http://127.0.0.1:5000",
      ...(token === undefined ? {} : { token }),
      ...(username === undefined ? {} : { username }),
      ...(password === undefined ? {} : { password }),
      ...(workspace === undefined ? {} : { workspace }),
    });
    try {
      await client.downloadModelArtifactsToDirectory(options.modelUri, modelStagingDirectory);
      features = await inspectModelFeatures(modelStagingDirectory, options.installJava ?? false);
      if (options.installMlflow === true && !features.python) {
        throw new TypeError("installMlflow applies to python_function models.");
      }
      const modelDirectory = join(options.outputDirectory, "model");
      await rm(modelDirectory, { recursive: true, force: true });
      await cp(modelStagingDirectory, modelDirectory, { recursive: true });
    } finally {
      await rm(modelStagingDirectory, { recursive: true, force: true });
    }
  }

  const includePython = features.python;
  const includeJava = features.java || options.installJava === true;
  await writeFile(join(options.outputDirectory, "Dockerfile"), createDockerfile({
    envManager,
    includePython,
    includeJava,
    includeModel: options.modelUri !== undefined,
    installMlflow: options.installMlflow ?? false,
  }));
  await writeFile(join(options.outputDirectory, "Dockerfile.dockerignore"), [
    "**",
    "!Dockerfile",
    "!Dockerfile.dockerignore",
    "!.mlflow-runtime/",
    "!.mlflow-runtime/**",
    ...(options.modelUri === undefined ? [] : ["!model/", "!model/**"]),
    "",
  ].join("\n"));
}

async function copyRuntimeBundle(runtimeDirectory: string): Promise<void> {
  const packageDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const packageFile = join(packageDirectory, "package.json");
  const distributionDirectory = join(packageDirectory, "dist");
  await mkdir(runtimeDirectory, { recursive: true });
  await copyFile(packageFile, join(runtimeDirectory, "package.json"));
  await cp(distributionDirectory, join(runtimeDirectory, "dist"), { recursive: true, force: true });
  try {
    await copyFile(join(packageDirectory, "package-lock.json"), join(runtimeDirectory, "package-lock.json"));
  } catch (error) {
    if (!isMissingFileError(error)) throw error;
  }
}

async function inspectModelFeatures(modelDirectory: string, installJava: boolean): Promise<ModelDockerFeatures> {
  const contents = await readFile(join(modelDirectory, "MLmodel"), "utf8");
  const document = parseDocument(contents, { logLevel: "error" });
  if (document.errors.length > 0) {
    throw new TypeError(`MLmodel is not valid YAML: ${document.errors[0]?.message ?? "parse error"}.`);
  }
  const metadata = asRecord(document.toJS(), "MLmodel must contain a YAML mapping at its root.");
  const flavors = asRecord(metadata.flavors, "MLmodel.flavors must contain a supported model flavor.");
  const python = flavors.python_function !== undefined || flavors.pyfunc !== undefined;
  if (!python && flavors.typescript === undefined) {
    throw new TypeError("MLmodel.flavors must contain python_function, pyfunc, or typescript.");
  }
  const java = installJava || ["johnsnowlabs", "h2o", "spark"].some((flavor) => flavors[flavor] !== undefined);
  return { python, java };
}

function createDockerfile(options: {
  envManager: MlflowModelEnvironmentManager;
  includePython: boolean;
  includeJava: boolean;
  includeModel: boolean;
  installMlflow: boolean;
}): string {
  const packages = new Set(["build-essential", "ca-certificates", "python3"]);
  if (options.includePython) {
    packages.add("python3-pip");
    packages.add("python3-venv");
    packages.add("python3-dev");
    if (options.envManager === "virtualenv") {
      for (const name of [
        "curl", "git", "libbz2-dev", "libffi-dev", "liblzma-dev", "libncursesw5-dev", "libreadline-dev",
        "libsqlite3-dev", "libssl-dev", "tk-dev", "xz-utils", "zlib1g-dev",
      ]) packages.add(name);
    }
    if (options.envManager === "uv" || options.envManager === "conda") packages.add("curl");
    if (options.envManager === "conda") packages.add("bzip2");
  }
  if (options.includeJava) packages.add("openjdk-17-jre-headless");

  const lines = [
    "FROM node:24-bookworm-slim",
    "ENV NODE_ENV=production",
    `RUN apt-get update && apt-get install -y --no-install-recommends ${[...packages].join(" ")} && rm -rf /var/lib/apt/lists/*`,
  ];
  if (options.includePython) {
    lines.push(
      "RUN python3 -m venv /opt/mlflow-python && /opt/mlflow-python/bin/pip install --no-cache-dir mlflow",
      "ENV MLFLOW_PYTHON_EXECUTABLE=/opt/mlflow-python/bin/python",
      "ENV PATH=/opt/mlflow-python/bin:${PATH}",
    );
    if (options.envManager === "uv") {
      lines.push("RUN /opt/mlflow-python/bin/pip install --no-cache-dir uv");
    } else if (options.envManager === "virtualenv") {
      lines.push(
        "RUN git clone --depth 1 https://github.com/pyenv/pyenv.git /opt/pyenv",
        "ENV PYENV_ROOT=/opt/pyenv",
        "ENV PATH=/opt/pyenv/bin:/opt/pyenv/shims:/opt/mlflow-python/bin:${PATH}",
      );
    } else if (options.envManager === "conda") {
      lines.push(
        "ARG TARGETARCH",
        "RUN case \"$TARGETARCH\" in amd64) conda_arch=x86_64 ;; arm64) conda_arch=aarch64 ;; *) echo \"Unsupported architecture: $TARGETARCH\" >&2; exit 1 ;; esac \\",
        "    && curl -fsSL \"https://github.com/conda-forge/miniforge/releases/latest/download/Miniforge3-Linux-${conda_arch}.sh\" -o /tmp/miniforge.sh \\",
        "    && bash /tmp/miniforge.sh -b -p /opt/conda \\",
        "    && rm /tmp/miniforge.sh",
        "ENV PATH=/opt/conda/bin:/opt/mlflow-python/bin:${PATH}",
      );
    }
  }
  lines.push(
    "WORKDIR /opt/mlflow",
    "COPY .mlflow-runtime/ ./",
    "RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi",
  );
  if (options.includeModel) {
    lines.push("COPY model/ /opt/ml/model/");
    lines.push(
      "RUN if [ -f /opt/ml/model/package.json ] && [ -f /opt/ml/model/package-lock.json ]; then npm ci --omit=dev --prefix /opt/ml/model; \\",
      "    elif [ -f /opt/ml/model/package.json ]; then npm install --omit=dev --prefix /opt/ml/model; \\",
      "    else true; fi",
    );
    if (options.includePython) {
      lines.push(
        `RUN node /opt/mlflow/dist/cli.js models prepare-env --model /opt/ml/model --python-executable /opt/mlflow-python/bin/python --env-manager ${options.envManager}${options.installMlflow ? " --install-mlflow" : ""}`,
      );
    }
  }
  lines.push(
    "EXPOSE 8080",
    `CMD ["node", "/opt/mlflow/dist/cli.js", "models", "serve", "--model", "/opt/ml/model", "--host", "0.0.0.0", "--port", "8080", "--env-manager", "${options.envManager}"${options.installMlflow ? ', "--install-mlflow"' : ""}]`,
    "",
  );
  return lines.join("\n");
}

async function runDockerBuild(imageName: string, contextDirectory: string): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return await new Promise((resolveResult, reject) => {
    const child = spawn("docker", ["build", "--tag", imageName, contextDirectory], { stdio: "inherit" });
    child.once("error", reject);
    child.once("close", (code, signal) => resolveResult({ code, signal }));
  });
}

function asRecord(value: unknown, message: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError(message);
  return value as Record<string, unknown>;
}

function isEnvironmentManager(value: string): value is MlflowModelEnvironmentManager {
  return value === "local" || value === "virtualenv" || value === "uv" || value === "conda";
}

function isMissingFileError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
