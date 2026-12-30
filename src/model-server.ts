import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { parseDocument } from "yaml";
import { MlflowClient } from "./client.js";
import { arrowFile, arrowStream } from "./arrow-media.js";
import { xgboostPredictor, type XGBoostLoader } from "./model-xgboost.js";
import { arrowInvocation } from "./model-arrow.js";
import { applyModelInputs, parseModelInputs, type ModelInputs } from "./model-inputs.js";
import { applyModelParameters, parseModelParameters, type ModelParameters } from "./model-parameters.js";
import {
  maxMlflowScoringTimeoutSeconds,
  mlflowScoringServerRequestTimeoutMs,
  PythonModelScoringServer,
  type MlflowModelEnvironmentManager,
} from "./python-model-worker.js";

export type { MlflowModelEnvironmentManager } from "./python-model-worker.js";

const packageVersion = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
const inferenceBodyLimit = 100 * 1024 * 1024;
const inferenceFormats = ["dataframe_split", "dataframe_records", "instances", "inputs"] as const;
const unifiedLlmKeys = ["messages", "prompt", "input"] as const;

export type MlflowModelInputFormat = typeof inferenceFormats[number] | "raw" | "csv" | "arrow";

export interface MlflowModelPredictionContext {
  modelDirectory: string;
  inputFormat: MlflowModelInputFormat;
  signal: AbortSignal;
  params?: Record<string, unknown>;
}

export type MlflowModelPredictFunction = (
  inputs: unknown,
  context: MlflowModelPredictionContext,
) => unknown | Promise<unknown>;

export interface MlflowModelPredictor {
  predict: MlflowModelPredictFunction;
}

export interface MlflowModelServerOptions {
  modelDirectory?: string;
  modelUri?: string;
  /** Existing parent for ephemeral downloads. Use an application directory to resolve its installed model dependencies. */
  modelDownloadRoot?: string;
  trackingUri?: string;
  token?: string;
  username?: string;
  password?: string;
  workspace?: string;
  host?: string;
  port?: number;
  bodyLimit?: number;
  logger?: boolean;
  /** Use loadMlflowXGBoost from xgboost-typescript to serve the xgboost flavor in process. */
  xgboost?: XGBoostLoader;
  pythonExecutable?: string;
  envManager?: MlflowModelEnvironmentManager;
  installMlflow?: boolean;
  timeoutSeconds?: number;
}

type MlflowModelRuntime =
  | { kind: "typescript"; predictor: MlflowModelPredictor; version: string; parameters: ModelParameters; inputsSchema: ModelInputs | undefined }
  | { kind: "python"; server: PythonModelScoringServer; version: string };

export class MlflowModelServer {
  readonly app: FastifyInstance;
  readonly host: string;
  readonly port: number;
  readonly modelDirectory: string;
  private readonly requestTimeoutMs: number;

  private constructor(
    options: Required<Pick<MlflowModelServerOptions, "host" | "port" | "bodyLimit" | "logger">>
      & { modelDirectory: string; requestTimeoutMs: number },
    private readonly runtime: MlflowModelRuntime,
    private readonly temporaryModelDirectory: string | undefined,
  ) {
    this.host = options.host;
    this.port = options.port;
    this.modelDirectory = options.modelDirectory;
    this.requestTimeoutMs = options.requestTimeoutMs;
    this.app = Fastify({ logger: options.logger, bodyLimit: options.bodyLimit });

    this.app.removeContentTypeParser("application/json");
    this.app.addContentTypeParser("application/json", { parseAs: "string" }, (_request, body, done) => {
      done(null, body);
    });

    for (const contentType of ["application/csv", "text/csv"]) {
      this.app.addContentTypeParser(contentType, { parseAs: "string" }, (_request, body, done) => {
        done(null, body);
      });
    }
    if (this.runtime.kind === "typescript") {
      this.app.addContentTypeParser([arrowStream, arrowFile], { parseAs: "buffer" }, (_request, body, done) => {
        done(null, body);
      });
    }
    this.app.addContentTypeParser("application/vnd.apache.parquet", { parseAs: "buffer" }, (_request, body, done) => {
      done(null, body);
    });

    const healthCheck = async (_request: FastifyRequest, reply: FastifyReply) => {
      if (this.runtime.kind === "python" && !this.runtime.server.isHealthy) {
        return reply.status(404).type("application/json").send("\n");
      }
      return reply.type("application/json").send("\n");
    };
    this.app.get("/ping", healthCheck);
    this.app.get("/health", healthCheck);
    this.app.get("/version", async (_request, reply) => reply.type("application/json").send(this.runtime.version));
    this.app.post("/invocations", async (request, reply) => {
      if (this.runtime.kind === "python") {
        const result = await this.runtime.server.invoke(toRequestBuffer(request.body), request.headers["content-type"] ?? "");
        return reply.status(result.status).type(result.contentType).send(result.body);
      }

      const contentType = normalizeInferenceContentType(request.headers["content-type"]);
      let encodeArrow: ((result: unknown) => Uint8Array | undefined) | undefined;
      let inputs: unknown;
      let inputFormat: MlflowModelInputFormat;
      let params: Record<string, unknown> | undefined;

      if (contentType === "application/json") {
        if (typeof request.body !== "string") throw invalidRequest("JSON input must be UTF-8 text.");
        let jsonBody: unknown;
        try {
          jsonBody = JSON.parse(request.body) as unknown;
        } catch {
          throw invalidRequest("JSON input must contain a valid JSON value.");
        }
        const normalized = normalizeJsonInvocation(jsonBody, this.runtime.parameters);
        inputs = normalized.inputs;
        inputFormat = normalized.inputFormat;
        params = normalized.params;
      } else if (contentType === "application/csv" || contentType === "text/csv") {
        if (typeof request.body !== "string") throw invalidRequest("CSV input must be UTF-8 text.");
        inputs = parseCsv(request.body);
        inputFormat = "csv";
      } else if (contentType === arrowStream || contentType === arrowFile) {
        const invocation = await arrowInvocation(request.body, contentType, this.runtime.inputsSchema, options.bodyLimit);
        inputs = invocation.inputs;
        encodeArrow = invocation.encode;
        inputFormat = "arrow";
      } else {
        throw unsupportedMediaType("Expected JSON, CSV or Arrow IPC content.");
      }

      if (inputFormat !== "arrow") inputs = applyModelInputs(this.runtime.inputsSchema, inputs, inputFormat);
      params = applyModelParameters(this.runtime.parameters, params);
      const predictionController = new AbortController();
      const context: MlflowModelPredictionContext = {
        modelDirectory: this.modelDirectory,
        inputFormat,
        signal: predictionController.signal,
        ...(params === undefined ? {} : { params }),
      };
      const predictor = this.runtime.predictor;
      const timeoutToken = Symbol("prediction-timeout");
      const disconnectedToken = Symbol("prediction-disconnected");
      let timeout: ReturnType<typeof setTimeout> | undefined;
      let resolveDisconnected: (() => void) | undefined;
      const disconnected = new Promise<typeof disconnectedToken>((resolve) => {
        resolveDisconnected = () => resolve(disconnectedToken);
      });
      const onResponseClose = () => {
        if (reply.raw.writableEnded) return;
        predictionController.abort(new Error("Inference request was canceled by the client."));
        reply.hijack();
        resolveDisconnected?.();
      };
      reply.raw.once("close", onResponseClose);
      try {
        const result = await Promise.race([
          Promise.resolve().then(() => predictor.predict(inputs, context)),
          disconnected,
          new Promise<typeof timeoutToken>((resolve) => {
            timeout = setTimeout(() => {
              predictionController.abort(new Error("Request processing time exceeded limit"));
              resolve(timeoutToken);
            }, this.requestTimeoutMs);
          }),
        ]);
        if (result === timeoutToken) {
          return reply.status(504).type("application/json").send("Request processing time exceeded limit");
        }
        if (result === disconnectedToken) return reply;
        const encoded = encodeArrow?.(result);
        if (encoded) return reply.type(contentType).send(encoded);
        const response = inputFormat === "raw" ? result : { predictions: result };
        const serialized = JSON.stringify(response);
        if (serialized === undefined) throw new Error("Model predictions must be JSON serializable.");
        return reply.type("application/json").send(serialized);
      } finally {
        if (timeout !== undefined) clearTimeout(timeout);
        reply.raw.off("close", onResponseClose);
      }
    });

    this.app.setNotFoundHandler((_request, reply) => {
      reply.status(404).type("application/json").send({
        error_code: "ENDPOINT_NOT_FOUND",
        message: "The requested endpoint does not exist.",
      });
    });
    this.app.setErrorHandler((error, _request, reply) => {
      const rawStatusCode = (error as Error & { statusCode?: unknown }).statusCode;
      const statusCode = typeof rawStatusCode === "number" && rawStatusCode >= 400 && rawStatusCode < 600
        ? rawStatusCode
        : 500;
      reply.status(statusCode).type("application/json").send({
        error_code: statusCode < 500
          ? statusCode === 415 ? "UNSUPPORTED_MEDIA_TYPE" : "INVALID_PARAMETER_VALUE"
          : "INTERNAL_ERROR",
        message: statusCode < 500
          ? error instanceof Error ? error.message : String(error)
          : "Model inference could not be completed.",
      });
    });
  }

  async listen(): Promise<string> {
    try {
      return await this.app.listen({ host: this.host, port: this.port });
    } catch (error) {
      if (this.runtime.kind === "python") await this.runtime.server.close();
      await this.removeTemporaryModelDirectory();
      throw error;
    }
  }

  /** Calls `close()` at the end of an `await using` scope. */
  [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }

  async close(): Promise<void> {
    try {
      await this.app.close();
    } finally {
      if (this.runtime.kind === "python") await this.runtime.server.close();
      await this.removeTemporaryModelDirectory();
    }
  }

  static async create(options: MlflowModelServerOptions): Promise<MlflowModelServer> {
    const host = options.host ?? "127.0.0.1";
    const port = options.port ?? 5000;
    const bodyLimit = options.bodyLimit ?? inferenceBodyLimit;
    const logger = options.logger ?? false;
    const timeoutSeconds = options.timeoutSeconds ?? Math.ceil(mlflowScoringServerRequestTimeoutMs() / 1_000);
    if (host.trim().length === 0) throw new TypeError("host must be a non-empty address.");
    if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new TypeError("port must be an integer from 0 to 65535.");
    if (!Number.isSafeInteger(bodyLimit) || bodyLimit < 1) throw new TypeError("bodyLimit must be a positive safe integer.");
    if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > maxMlflowScoringTimeoutSeconds) {
      throw new RangeError(`timeoutSeconds must be an integer from 1 to ${maxMlflowScoringTimeoutSeconds}.`);
    }
    const requestTimeoutMs = timeoutSeconds * 1_000;

    const hasDirectory = options.modelDirectory !== undefined;
    const hasUri = options.modelUri !== undefined;
    if (hasDirectory === hasUri) throw new TypeError("Provide either modelDirectory or modelUri.");
    const pythonExecutable = options.pythonExecutable ?? process.env.MLFLOW_PYTHON_EXECUTABLE ?? (process.platform === "win32" ? "python" : "python3");
    if (pythonExecutable.trim().length === 0) throw new TypeError("pythonExecutable must be a non-empty executable path.");
    const envManagerValue = options.envManager ?? process.env.MLFLOW_MODEL_SERVER_ENV_MANAGER ?? "virtualenv";
    if (envManagerValue !== "local" && envManagerValue !== "virtualenv" && envManagerValue !== "uv" && envManagerValue !== "conda") {
      throw new TypeError("envManager must be local, virtualenv, uv, or conda.");
    }

    let modelDirectory: string;
    let temporaryModelDirectory: string | undefined;
    let runtime: MlflowModelRuntime | undefined;
    try {
      if (options.modelDirectory !== undefined) {
        if (options.modelDirectory.trim().length === 0) throw new TypeError("modelDirectory must be a non-empty path.");
        modelDirectory = resolve(options.modelDirectory);
      } else {
        const modelUri = options.modelUri!.trim();
        if (modelUri.length === 0) throw new TypeError("modelUri must be a non-empty path or MLflow URI.");
        if (modelUri.startsWith("file:")) {
          modelDirectory = fileURLToPath(modelUri);
        } else if (!/^(runs:|models:|mlflow-artifacts:\/|s3:\/\/|gs:\/\/|wasbs:\/\/)/i.test(modelUri)) {
          modelDirectory = resolve(modelUri);
        } else {
          temporaryModelDirectory = await mkdtemp(resolve(options.modelDownloadRoot ?? tmpdir(), "mlflow-ts-model-"));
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
          await client.downloadModelArtifactsToDirectory(modelUri, temporaryModelDirectory);
          modelDirectory = temporaryModelDirectory;
        }
      }

      const loaded = await loadMlflowModel(
        modelDirectory,
        pythonExecutable,
        envManagerValue,
        options.installMlflow ?? false,
        timeoutSeconds,
        options.xgboost,
      );
      runtime = loaded.runtime;
      return new MlflowModelServer({ host, port, bodyLimit, logger, requestTimeoutMs, modelDirectory: loaded.modelDirectory }, loaded.runtime, temporaryModelDirectory);
    } catch (error) {
      if (runtime?.kind === "python") await runtime.server.close();
      if (temporaryModelDirectory !== undefined) {
        await rm(temporaryModelDirectory, { recursive: true, force: true }).catch(() => undefined);
      }
      throw error;
    }
  }

  private async removeTemporaryModelDirectory(): Promise<void> {
    if (this.temporaryModelDirectory !== undefined) {
      await rm(this.temporaryModelDirectory, { recursive: true, force: true });
    }
  }
}

export async function createMlflowModelServer(options: MlflowModelServerOptions): Promise<MlflowModelServer> {
  return await MlflowModelServer.create(options);
}

async function modelFilePath(root: string, path: unknown, field: string, label: string): Promise<string> {
  if (typeof path !== "string" || path.trim().length === 0 || isAbsolute(path)) {
    throw new TypeError(`${field} must be a relative module path.`);
  }
  const file = await realpath(resolve(root, path));
  const within = relative(root, file);
  if (within.length === 0 || within === ".." || within.startsWith(`..${sep}`) || isAbsolute(within)) {
    throw new TypeError(`The ${label} must be inside the model directory.`);
  }
  return file;
}

async function loadMlflowModel(
  modelDirectory: string,
  pythonExecutable: string,
  envManager: MlflowModelEnvironmentManager,
  installMlflow: boolean,
  timeoutSeconds: number,
  xgboost: XGBoostLoader | undefined,
): Promise<{ modelDirectory: string; runtime: MlflowModelRuntime }> {
  const root = await realpath(resolve(modelDirectory));
  const modelFile = await readFile(resolve(root, "MLmodel"), "utf8");
  const document = parseDocument(modelFile, { logLevel: "error" });
  if (document.errors.length > 0) {
    throw new TypeError(`MLmodel is not valid YAML: ${document.errors[0]?.message ?? "parse error"}.`);
  }
  const metadata = asRecord(document.toJS(), "MLmodel must contain a YAML mapping at its root.");
  const flavors = asRecord(metadata.flavors, "MLmodel.flavors must contain a supported model flavor.");

  if (xgboost !== undefined && flavors.xgboost !== undefined) {
    if (installMlflow) throw new TypeError("Choose either the in-process XGBoost loader or installMlflow.");
    const flavor = asRecord(flavors.xgboost, "MLmodel.flavors.xgboost must be a mapping.");
    const modelClass = flavor.model_class === undefined ? "xgboost.core.Booster" : flavor.model_class;
    if (typeof modelClass !== "string" || !modelClass.trim()) throw new TypeError("Expected an XGBoost model class.");
    const path = await modelFilePath(root, flavor.data, "MLmodel.flavors.xgboost.data", "XGBoost model file");
    const inputsSchema = parseModelInputs(metadata.signature);
    const parameters = parseModelParameters(metadata.signature);
    const predictor = xgboostPredictor(xgboost, await readFile(path), modelClass, inputsSchema);
    return { modelDirectory: root, runtime: { kind: "typescript", predictor, version: packageVersion, parameters, inputsSchema } };
  }

  if (flavors.python_function !== undefined || flavors.pyfunc !== undefined) {
    const server = await PythonModelScoringServer.start(root, pythonExecutable, envManager, installMlflow, timeoutSeconds);
    return { modelDirectory: root, runtime: { kind: "python", server, version: server.mlflowVersion } };
  }

  if (installMlflow) throw new TypeError("The installMlflow option applies to python_function models.");
  if (flavors.typescript === undefined) {
    throw new TypeError("MLmodel.flavors must contain python_function, pyfunc, or typescript.");
  }
  const flavor = asRecord(flavors.typescript, "MLmodel.flavors.typescript must be a mapping.");
  const parameters = parseModelParameters(metadata.signature);
  const inputsSchema = parseModelInputs(metadata.signature);
  const entryPoint = typeof flavor.entry_point === "string" ? flavor.entry_point : flavor.entryPoint;
  const realEntryPath = await modelFilePath(root, entryPoint, "MLmodel.flavors.typescript.entry_point", "TypeScript model entry point");

  const modelModule = await import(pathToFileURL(realEntryPath).href) as Record<string, unknown>;
  const moduleContext = { modelDirectory: root };
  if (typeof modelModule.loadModel === "function") {
    const loaded = await (modelModule.loadModel as (context: { modelDirectory: string }) => unknown | Promise<unknown>)(moduleContext);
    return { modelDirectory: root, runtime: { kind: "typescript", predictor: normalizePredictor(loaded, "loadModel() result"), version: packageVersion, parameters, inputsSchema } };
  }

  const moduleDefault = modelModule.default;
  if (moduleDefault !== undefined) {
    return { modelDirectory: root, runtime: { kind: "typescript", predictor: normalizePredictor(moduleDefault, "default export"), version: packageVersion, parameters, inputsSchema } };
  }
  if (modelModule.model !== undefined) {
    return { modelDirectory: root, runtime: { kind: "typescript", predictor: normalizePredictor(modelModule.model, "model export"), version: packageVersion, parameters, inputsSchema } };
  }
  if (typeof modelModule.predict === "function") {
    return {
      modelDirectory: root,
      runtime: { kind: "typescript", predictor: { predict: modelModule.predict as MlflowModelPredictFunction }, version: packageVersion, parameters, inputsSchema },
    };
  }
  throw new TypeError("The TypeScript model module must export loadModel(), a predictor, or predict().");
}

function normalizePredictor(value: unknown, label: string): MlflowModelPredictor {
  if (typeof value === "function") return { predict: value as MlflowModelPredictFunction };
  const candidate = asRecord(value, `${label} must be a predictor with a predict() function.`);
  if (typeof candidate.predict !== "function") {
    throw new TypeError(`${label} must be a predictor with a predict() function.`);
  }
  return {
    predict: (inputs, context) => (candidate.predict as MlflowModelPredictFunction).call(value, inputs, context),
  };
}

function normalizeJsonInvocation(value: unknown, parameters: ModelParameters): {
  inputs: unknown;
  inputFormat: MlflowModelInputFormat;
  params?: Record<string, unknown>;
} {
  if (!isRecord(value)) throw invalidRequest("JSON input must be an object.");

  if (unifiedLlmKeys.some((key) => Object.hasOwn(value, key))) {
    const inputs = Object.fromEntries(Object.entries(value).filter(([key]) => !parameters.has(key)));
    const params = Object.fromEntries(Object.entries(value).filter(([key]) => parameters.has(key)));
    return { inputs, inputFormat: "raw", ...(Object.keys(params).length === 0 ? {} : { params }) };
  }

  if (value.params !== undefined && value.params !== null && !isRecord(value.params)) throw invalidRequest("Inference params must be a JSON object.");
  const params = value.params == null ? undefined : value.params as Record<string, unknown>;
  const formats = inferenceFormats.filter((format) => Object.hasOwn(value, format));
  if (formats.length > 1) throw invalidRequest("Inference input must use one MLflow input format at a time.");
  if (formats.length === 1) {
    const format = formats[0]!;
    const unsupportedFields = Object.keys(value).filter((key) => key !== format && key !== "params");
    if (unsupportedFields.length > 0) throw invalidRequest("Wrapped inference input can contain only one input format and params.");
    return { inputs: value[format], inputFormat: format, ...(params === undefined ? {} : { params }) };
  }

  const inputs = Object.fromEntries(Object.entries(value).filter(([key]) => key !== "params"));
  return { inputs, inputFormat: "raw", ...(params === undefined ? {} : { params }) };
}

function toRequestBuffer(value: unknown): Buffer {
  if (Buffer.isBuffer(value)) return value;
  if (typeof value === "string") return Buffer.from(value, "utf8");
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw invalidRequest("Inference input must be a serializable JSON value.");
  return Buffer.from(serialized, "utf8");
}

function parseCsv(value: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let quoteClosed = false;
  let endedWithNewline = false;

  for (let index = 0; index < value.length; index += 1) {
    const character = value[index]!;
    if (quoted) {
      if (character === "\"" && value[index + 1] === "\"") {
        field += "\"";
        index += 1;
      } else if (character === "\"") {
        quoted = false;
        quoteClosed = true;
      } else {
        field += character;
      }
      endedWithNewline = false;
      continue;
    }

    if (character === "\"" && field.length === 0 && !quoteClosed) {
      quoted = true;
      endedWithNewline = false;
    } else if (character === "\"") {
      throw invalidRequest("CSV input contains a quote outside a quoted field.");
    } else if (character === ",") {
      row.push(field);
      field = "";
      quoteClosed = false;
      endedWithNewline = false;
    } else if (character === "\n" || character === "\r") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      quoteClosed = false;
      if (character === "\r" && value[index + 1] === "\n") index += 1;
      endedWithNewline = true;
    } else {
      if (quoteClosed) throw invalidRequest("CSV input contains data after a quoted field.");
      field += character;
      endedWithNewline = false;
    }
  }

  if (quoted) throw invalidRequest("CSV input contains an unclosed quoted field.");
  if (!endedWithNewline && (field.length > 0 || row.length > 0 || value.length > 0)) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function normalizeInferenceContentType(value: string | undefined): string {
  if (value === undefined) throw unsupportedMediaType("Expected JSON, CSV or Arrow IPC content.");
  const [rawMediaType, ...rawParameters] = value.split(";");
  const mediaType = rawMediaType?.trim().toLowerCase() ?? "";
  if (mediaType.length === 0) throw unsupportedMediaType("Expected JSON, CSV or Arrow IPC content.");
  if (rawParameters.length && (mediaType === arrowFile || mediaType === arrowStream)) {
    throw unsupportedMediaType("Arrow IPC uses a binary Content-Type without parameters.");
  }
  let charset: string | undefined;
  for (const rawParameter of rawParameters) {
    const separator = rawParameter.indexOf("=");
    if (separator < 1) throw unsupportedMediaType("The Content-Type header has an unsupported parameter.");
    const name = rawParameter.slice(0, separator).trim().toLowerCase();
    const parameterValue = rawParameter.slice(separator + 1).trim().replace(/^"|"$/g, "").toLowerCase();
    if (name !== "charset" || charset !== undefined || parameterValue !== "utf-8") {
      throw unsupportedMediaType("The inference server accepts UTF-8 JSON or CSV content.");
    }
    charset = parameterValue;
  }
  return mediaType;
}

function asRecord(value: unknown, message: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError(message);
  return value as Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalidRequest(message: string): Error & { statusCode: number } {
  return Object.assign(new Error(message), { statusCode: 400 });
}

function unsupportedMediaType(message: string): Error & { statusCode: number } {
  return Object.assign(new Error(message), { statusCode: 415 });
}
