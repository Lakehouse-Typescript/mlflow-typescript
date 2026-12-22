import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { delimiter, dirname, isAbsolute, resolve } from "node:path";

export type MlflowModelEnvironmentManager = "local" | "virtualenv" | "uv" | "conda";

export interface PythonModelInvocationResult {
  status: number;
  contentType: string;
  body: string;
}

export interface PythonModelEnvironmentPreparationOptions {
  modelUri: string;
  pythonExecutable: string;
  envManager: MlflowModelEnvironmentManager;
  installMlflow?: boolean;
}

const defaultInvocationTimeoutMs = 60_000;
export const maxMlflowScoringTimeoutSeconds = 2_147_478;
const startupPollIntervalMs = 250;
const processShutdownTimeoutMs = 5_000;

export async function preparePythonModelEnvironment(options: PythonModelEnvironmentPreparationOptions): Promise<void> {
  if (options.modelUri.trim().length === 0) throw new TypeError("modelUri must be a non-empty path or MLflow URI.");
  if (options.pythonExecutable.trim().length === 0) throw new TypeError("pythonExecutable must be a non-empty executable path.");

  const child = spawn(options.pythonExecutable, [
    "-m", "mlflow", "models", "prepare-env",
    "--model-uri", options.modelUri,
    "--env-manager", options.envManager,
    ...(options.installMlflow === true ? ["--install-mlflow"] : []),
  ], { stdio: "inherit", env: pythonProcessEnvironment(options.pythonExecutable) });
  const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  if (result.code !== 0) {
    throw new Error(`MLflow model environment preparation exited (${result.signal ?? result.code ?? "unknown status"}).`);
  }
}

export class PythonModelScoringServer {
  mlflowVersion = "unknown";
  private failure: Error | undefined;
  private diagnostic = "";
  private closed = false;
  private readonly closedPromise: Promise<void>;

  private constructor(
    private readonly child: ChildProcess,
    private readonly port: number,
    private readonly requestTimeoutMs: number,
  ) {
    this.closedPromise = new Promise<void>((resolve) => {
      child.once("close", () => resolve());
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      this.diagnostic = `${this.diagnostic}${chunk.toString()}`.slice(-8_192);
    });
    child.once("error", (error) => {
      this.failure = error;
    });
    child.once("exit", (code, signal) => {
      if (this.closed) return;
      this.failure = new Error(`The MLflow model-serving process exited (${signal ?? code ?? "unknown status"}).${this.diagnosticSuffix()}`);
    });
  }

  static async start(
    modelDirectory: string,
    pythonExecutable: string,
    envManager: MlflowModelEnvironmentManager,
    installMlflow = false,
    timeoutSeconds = Math.ceil(mlflowScoringServerRequestTimeoutMs() / 1_000),
  ): Promise<PythonModelScoringServer> {
    const port = await reservePort();
    const requestTimeoutMs = timeoutSeconds * 1_000;
    const child = spawn(pythonExecutable, [
      "-m", "mlflow", "models", "serve",
      "--model-uri", modelDirectory,
      "--host", "127.0.0.1",
      "--port", String(port),
      "--timeout", String(timeoutSeconds),
      "--workers", "1",
      "--env-manager", envManager,
      ...(installMlflow ? ["--install-mlflow"] : []),
    ], {
      stdio: ["ignore", "ignore", "pipe"],
      env: {
        ...pythonProcessEnvironment(pythonExecutable),
        MLFLOW_SCORING_SERVER_REQUEST_TIMEOUT: String(timeoutSeconds),
        MLFLOW_MODELS_WORKERS: "1",
      },
    });
    const server = new PythonModelScoringServer(child, port, requestTimeoutMs);
    try {
      await server.waitUntilReady();
      return server;
    } catch (error) {
      await server.close();
      throw error;
    }
  }

  get isHealthy(): boolean {
    return !this.closed
      && this.failure === undefined
      && this.child.exitCode === null
      && this.child.signalCode === null;
  }

  async invoke(body: Buffer, contentType: string): Promise<PythonModelInvocationResult> {
    if (!this.isHealthy) throw this.failure ?? new Error(`The MLflow model-serving process is unavailable.${this.diagnosticSuffix()}`);
    let response: Response;
    try {
      response = await fetch(`http://127.0.0.1:${this.port}/invocations`, {
        method: "POST",
        headers: { "content-type": contentType },
        body: Uint8Array.from(body),
        signal: AbortSignal.timeout(this.requestTimeoutMs + 5_000),
      });
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") {
        return {
          status: 504,
          contentType: "application/json",
          body: "Request processing time exceeded limit",
        };
      }
      throw new Error(`Unable to reach the MLflow model-serving process.${this.diagnosticSuffix()}`, { cause: error });
    }

    return {
      status: response.status,
      contentType: response.headers.get("content-type") ?? "application/json",
      body: await response.text(),
    };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    this.child.kill("SIGTERM");
    if (await settlesWithin(this.closedPromise, processShutdownTimeoutMs)) return;
    this.child.kill("SIGKILL");
    await settlesWithin(this.closedPromise, processShutdownTimeoutMs);
  }

  private async waitUntilReady(): Promise<void> {
    const timeoutMs = configuredStartupTimeoutMs();
    const deadline = Date.now() + timeoutMs;
    let lastError: unknown;
    while (Date.now() < deadline) {
      if (this.failure !== undefined) throw this.failure;
      if (this.child.exitCode !== null || this.child.signalCode !== null) {
        throw new Error(`The MLflow model-serving process stopped during startup.${this.diagnosticSuffix()}`);
      }
      try {
        const health = await fetch(`http://127.0.0.1:${this.port}/ping`, {
          signal: AbortSignal.timeout(1_000),
        });
        if (health.ok) {
          const version = await fetch(`http://127.0.0.1:${this.port}/version`, {
            signal: AbortSignal.timeout(1_000),
          });
          if (version.ok) this.mlflowVersion = (await version.text()).trim();
          return;
        }
        lastError = new Error(`The scoring server returned HTTP ${health.status} from /ping.`);
      } catch (error) {
        lastError = error;
      }
      await delay(startupPollIntervalMs);
    }
    const reason = lastError instanceof Error ? ` ${lastError.message}` : "";
    throw new Error(`The MLflow model-serving process did not become healthy within ${Math.ceil(timeoutMs / 1_000)} seconds.${reason}${this.diagnosticSuffix()}`);
  }

  private diagnosticSuffix(): string {
    const diagnostic = this.diagnostic.trim();
    return diagnostic.length === 0 ? "" : `\nMLflow output:\n${diagnostic}`;
  }
}

function pythonProcessEnvironment(executable: string): NodeJS.ProcessEnv {
  if (!isAbsolute(executable) && !executable.includes("/") && !executable.includes("\\")) return process.env;
  const binDirectory = dirname(resolve(executable));
  return { ...process.env, PATH: [binDirectory, process.env.PATH].filter(Boolean).join(delimiter) };
}

async function reservePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error("Unable to allocate a local port for MLflow model serving.");
  }
  const port = address.port;
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function settlesWithin(promise: Promise<unknown>, timeoutMs: number): Promise<boolean> {
  return await Promise.race([
    promise.then(() => true),
    new Promise<false>((resolve) => {
      const timer = setTimeout(() => resolve(false), timeoutMs);
      timer.unref();
    }),
  ]);
}

export function mlflowScoringServerRequestTimeoutMs(): number {
  const configuredSeconds = Number(process.env.MLFLOW_SCORING_SERVER_REQUEST_TIMEOUT);
  if (!Number.isFinite(configuredSeconds) || configuredSeconds <= 0) return defaultInvocationTimeoutMs;
  return Math.min(maxMlflowScoringTimeoutSeconds, Math.max(1, Math.ceil(configuredSeconds))) * 1_000;
}

function configuredStartupTimeoutMs(): number {
  const configuredSeconds = Number(process.env.MLFLOW_MODEL_SERVER_STARTUP_TIMEOUT);
  if (!Number.isFinite(configuredSeconds) || configuredSeconds <= 0) return 30 * 60 * 1_000;
  return Math.floor(configuredSeconds * 1_000);
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
