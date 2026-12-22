import { AsyncLocalStorage } from "node:async_hooks";
import { MlflowClient } from "./client.js";
import { getActiveRunId, getLastActiveRunId, getPendingActiveRun } from "./active-run.js";
import { getActiveModelId } from "./active-model.js";
import { getLastLoggedModelId, recordLastLoggedModelId } from "./last-logged-model.js";
import { appendMlflowUriPath } from "./artifact-uri.js";
import type {
  CreateExperimentOptions,
  CreateLoggedModelOptions,
  EndRunStatus,
  Experiment,
  ActiveModelSelection,
  FluentCreateLoggedModelOptions,
  FluentLogMlflowModelOptions,
  FluentLogMlflowTypeScriptModelOptions,
  FluentSearchLoggedModelsOptions,
  FluentSearchRunsOptions,
  LogBatchData,
  LogInputOptions,
  LogImageOptions,
  LoadMlflowTableOptions,
  LoggedModel,
  LoggedModelStatus,
  LogMetricOptions,
  LogRunInputsOptions,
  MlflowArtifactStream,
  MlflowClientOptions,
  MlflowImageData,
  MlflowTableData,
  MlflowTableRows,
  ModelInput,
  ModelOutput,
  ModelVersion,
  Page,
  RegisterModelOptions,
  Run,
  SearchExperimentsOptions,
  StartRunOptions,
  SetExperimentOptions,
  WithRunOptions,
} from "./types.js";

const clientContext = new AsyncLocalStorage<MlflowClient>();
let clientOptions = optionsFromEnvironment();
let defaultClient: MlflowClient | undefined;

export function configureMlflow(options: MlflowClientOptions): MlflowClient {
  const client = new MlflowClient(options);
  clientOptions = { ...options };
  defaultClient = client;
  return client;
}

export function getMlflowClient(): MlflowClient {
  return clientContext.getStore() ?? (defaultClient ??= new MlflowClient(clientOptions));
}

export function setTrackingUri(trackingUri: string): void {
  const options = { ...clientOptions, trackingUri };
  const client = new MlflowClient(options);
  clientOptions = options;
  defaultClient = client;
}

export function getTrackingUri(): string {
  return clientOptions.trackingUri;
}

export async function setExperiment(experimentName: string): Promise<Experiment>;
export async function setExperiment(options: SetExperimentOptions): Promise<Experiment>;
export async function setExperiment(experimentNameOrOptions: string | SetExperimentOptions): Promise<Experiment> {
  const options = typeof experimentNameOrOptions === "string"
    ? { experimentName: experimentNameOrOptions }
    : experimentNameOrOptions;
  return await getMlflowClient().setExperiment(options);
}

export async function setExperimentTag(key: string, value: string): Promise<void> {
  const client = getMlflowClient();
  await client.setExperimentTag(await client.getActiveExperimentId(), key, value);
}

export async function setExperimentTags(tags: Readonly<Record<string, string>>): Promise<void> {
  const client = getMlflowClient();
  const experimentId = await client.getActiveExperimentId();
  for (const [key, value] of Object.entries(tags)) await client.setExperimentTag(experimentId, key, value);
}

export async function deleteExperimentTag(key: string): Promise<void> {
  const client = getMlflowClient();
  await client.deleteExperimentTag(await client.getActiveExperimentId(), key);
}

export async function createExperiment(name: string, options: CreateExperimentOptions = {}): Promise<string> {
  return await getMlflowClient().createExperiment(name, options);
}

export async function registerModel(
  modelUri: string,
  name: string,
  options: RegisterModelOptions = {},
): Promise<ModelVersion> {
  return await getMlflowClient().registerModel(modelUri, name, options);
}

export async function deleteExperiment(experimentId: string): Promise<void> {
  await getMlflowClient().deleteExperiment(experimentId);
}

export async function restoreExperiment(experimentId: string): Promise<void> {
  await getMlflowClient().restoreExperiment(experimentId);
}

export async function getExperiment(experimentId: string): Promise<Experiment> {
  return await getMlflowClient().getExperiment(experimentId);
}

export async function getExperimentByName(name: string): Promise<Experiment> {
  return await getMlflowClient().getExperimentByName(name);
}

export async function searchExperiments(options: SearchExperimentsOptions = {}): Promise<Page<Experiment>> {
  return await getMlflowClient().searchExperiments(options);
}

export async function searchRuns(options: FluentSearchRunsOptions = {}): Promise<Page<Run>> {
  const client = getMlflowClient();
  const {
    experimentIds: requestedExperimentIds,
    experimentNames,
    searchAllExperiments,
    ...searchOptions
  } = options;
  const idsSpecified = requestedExperimentIds !== undefined && requestedExperimentIds.length > 0;
  const namesSpecified = experimentNames !== undefined && experimentNames.length > 0;
  if (idsSpecified && namesSpecified) {
    throw new TypeError("Specify experimentIds or experimentNames, not both.");
  }

  let experimentIds: string[];
  if (requestedExperimentIds !== undefined && requestedExperimentIds.length > 0) {
    experimentIds = requestedExperimentIds;
  } else if (experimentNames !== undefined && experimentNames.length > 0) {
    const experiments = await Promise.all(experimentNames.map(async (name) => await client.getExperimentByName(name)));
    experimentIds = [...new Set(experiments.map((experiment) => experiment.experiment_id))];
  } else if (searchAllExperiments === true) {
    experimentIds = await allActiveExperimentIds(client);
  } else {
    experimentIds = [await client.getActiveExperimentId()];
  }

  return await client.searchRuns({ ...searchOptions, experimentIds });
}

export async function loadTable(
  artifactFile: string,
  options: LoadMlflowTableOptions = {},
): Promise<MlflowTableRows> {
  const client = getMlflowClient();
  return await client.loadTable(await client.getActiveExperimentId(), artifactFile, options);
}

export async function getRun(runId: string): Promise<Run> {
  return await getMlflowClient().getRun(runId);
}

export async function deleteRun(runId: string): Promise<void> {
  await getMlflowClient().deleteRun(runId);
}

export async function restoreRun(runId: string): Promise<void> {
  await getMlflowClient().restoreRun(runId);
}

export async function initializeLoggedModel(
  options: FluentCreateLoggedModelOptions = {},
): Promise<LoggedModel> {
  const client = getMlflowClient();
  const { experimentId, ...modelOptions } = options;
  const model = await client.createLoggedModel(
    experimentId ?? await client.getActiveExperimentId(),
    withActiveRunAsModelSource(modelOptions),
  );
  recordLastLoggedModelId(model.info.model_id);
  return model;
}

export async function createExternalModel(
  options: FluentCreateLoggedModelOptions = {},
): Promise<LoggedModel> {
  const client = getMlflowClient();
  const { experimentId, ...modelOptions } = options;
  const model = await client.createExternalModel(
    experimentId ?? await client.getActiveExperimentId(),
    withActiveRunAsModelSource(modelOptions),
  );
  recordLastLoggedModelId(model.info.model_id);
  return model;
}

export async function finalizeLoggedModel(
  modelId: string,
  status: Exclude<LoggedModelStatus, "LOGGED_MODEL_PENDING"> | "READY" | "FAILED",
  statusMessage?: string,
): Promise<LoggedModel> {
  const clientStatus = status === "READY"
    ? "LOGGED_MODEL_READY"
    : status === "FAILED"
      ? "LOGGED_MODEL_UPLOAD_FAILED"
      : status;
  return await getMlflowClient().finalizeLoggedModel(modelId, clientStatus, statusMessage);
}

export async function getLoggedModel(modelId: string, options: { allowDeleted?: boolean } = {}): Promise<LoggedModel> {
  return await getMlflowClient().getLoggedModel(modelId, options);
}

export async function searchLoggedModels(options: FluentSearchLoggedModelsOptions = {}): Promise<Page<LoggedModel>> {
  const client = getMlflowClient();
  const { experimentIds, ...searchOptions } = options;
  const selectedExperimentIds = experimentIds !== undefined && experimentIds.length > 0
    ? experimentIds
    : [await client.getActiveExperimentId()];
  return await client.searchLoggedModels({ ...searchOptions, experimentIds: selectedExperimentIds });
}

export async function lastLoggedModel(): Promise<LoggedModel | undefined> {
  const modelId = getLastLoggedModelId();
  return modelId === undefined ? undefined : await getMlflowClient().getLoggedModel(modelId);
}

export async function setLoggedModelTags(modelId: string, tags: Readonly<Record<string, string>>): Promise<void> {
  const entries = Object.entries(tags).map(([key, value]) => ({ key, value }));
  if (entries.some((entry) => typeof entry.value !== "string")) throw new TypeError("Tag values must be strings.");
  await getMlflowClient().setLoggedModelTags(modelId, entries);
}

export async function deleteLoggedModelTag(modelId: string, key: string): Promise<void> {
  await getMlflowClient().deleteLoggedModelTag(modelId, key);
}

export async function logModelParams(
  params: Readonly<Record<string, string | number | boolean>>,
  modelId?: string,
): Promise<void> {
  const selectedModelId = modelId ?? getActiveModelId();
  if (selectedModelId === undefined) throw new Error("logModelParams requires a model ID or an active model.");
  const entries = Object.entries(params).map(([key, value]) => ({ key, value: String(value) }));
  await getMlflowClient().logLoggedModelParams(selectedModelId, entries);
}

export async function withActiveModel<T>(
  selection: ActiveModelSelection,
  work: (model: LoggedModel) => T | Promise<T>,
): Promise<T> {
  const client = getMlflowClient();
  return await clientContext.run(client, async () => await client.withActiveModel(selection, work));
}

export async function logMlflowModel(options: FluentLogMlflowModelOptions): Promise<LoggedModel> {
  const client = getMlflowClient();
  const { experimentId, modelDirectory, modelType, name, registeredModelName, signature, inputExample, ...modelOptions } = options;
  const model = await client.logMlflowModel(
    experimentId ?? await client.getActiveExperimentId(),
    {
      modelDirectory,
      ...(modelType === undefined ? {} : { modelType }),
      ...(name === undefined ? {} : { name }),
      ...(registeredModelName === undefined ? {} : { registeredModelName }),
      ...loggedModelMetadataOptions(modelOptions),
      ...(signature === undefined ? {} : { signature }),
      ...(inputExample === undefined ? {} : { inputExample }),
    },
  );
  recordLastLoggedModelId(model.info.model_id);
  return model;
}

export async function logTypeScriptModel(options: FluentLogMlflowTypeScriptModelOptions): Promise<LoggedModel> {
  const client = getMlflowClient();
  const { experimentId, modelDirectory, name, registeredModelName, signature, inputExample, ...modelOptions } = options;
  const model = await client.logTypeScriptModel(
    experimentId ?? await client.getActiveExperimentId(),
    {
      modelDirectory,
      ...(name === undefined ? {} : { name }),
      ...(registeredModelName === undefined ? {} : { registeredModelName }),
      ...loggedModelMetadataOptions(modelOptions),
      ...(signature === undefined ? {} : { signature }),
      ...(inputExample === undefined ? {} : { inputExample }),
    },
  );
  recordLastLoggedModelId(model.info.model_id);
  return model;
}

export async function activeRun(): Promise<Run | undefined> {
  const runId = getActiveRunId();
  return runId === undefined ? undefined : await getMlflowClient().getRun(runId);
}

export async function lastActiveRun(): Promise<Run | undefined> {
  const runId = getLastActiveRunId();
  return runId === undefined ? undefined : await getMlflowClient().getRun(runId);
}

export async function getArtifactUri(artifactPath?: string): Promise<string> {
  const run = await getMlflowClient().getRun(await getOrStartRunId());
  return artifactPath === undefined
    ? run.info.artifact_uri
    : appendMlflowUriPath(run.info.artifact_uri, artifactPath);
}

export function withRun<T>(work: (run: Run) => T | Promise<T>, options?: WithRunOptions): Promise<T>;
export function withRun<T>(options: WithRunOptions, work: (run: Run) => T | Promise<T>): Promise<T>;
export function withRun<T>(experimentId: string, work: (run: Run) => T | Promise<T>, options?: WithRunOptions): Promise<T>;
export function withRun<T>(experimentId: string, options: WithRunOptions, work: (run: Run) => T | Promise<T>): Promise<T>;
export async function withRun<T>(
  experimentIdOrWorkOrOptions: string | WithRunOptions | ((run: Run) => T | Promise<T>),
  workOrOptions?: WithRunOptions | ((run: Run) => T | Promise<T>),
  optionsOrWork?: WithRunOptions | ((run: Run) => T | Promise<T>),
): Promise<T> {
  const client = getMlflowClient();
  return await clientContext.run(client, async () => {
    if (typeof experimentIdOrWorkOrOptions === "string") {
      if (typeof workOrOptions === "function") {
        return await client.withRun(experimentIdOrWorkOrOptions, workOrOptions, optionsOrWork as WithRunOptions | undefined);
      }
      if (typeof optionsOrWork !== "function") throw new TypeError("withRun requires a callback.");
      return await client.withRun(experimentIdOrWorkOrOptions, workOrOptions ?? {}, optionsOrWork);
    }
    if (typeof experimentIdOrWorkOrOptions === "function") {
      return await client.withRun(experimentIdOrWorkOrOptions, workOrOptions as WithRunOptions | undefined);
    }
    if (typeof workOrOptions !== "function") throw new TypeError("withRun requires a callback.");
    return await client.withRun(experimentIdOrWorkOrOptions, workOrOptions);
  });
}

export async function withActiveRun<T>(runId: string, work: (run: Run) => T | Promise<T>): Promise<T> {
  const client = getMlflowClient();
  return await clientContext.run(client, async () => await client.withActiveRun(runId, work));
}

export function startRun(options: StartRunOptions = {}): Promise<Run> {
  const client = getMlflowClient();
  clientContext.enterWith(client);
  return client.startRun(options);
}

export async function endRun(status?: EndRunStatus): Promise<void> {
  await getMlflowClient().endRun(status);
}

export function logMetric(runId: string, key: string, value: number, options?: LogMetricOptions): Promise<void>;
export function logMetric(key: string, value: number, options?: LogMetricOptions): Promise<void>;
export async function logMetric(
  runIdOrKey: string,
  keyOrValue: string | number,
  valueOrOptions?: number | LogMetricOptions,
  options?: LogMetricOptions,
): Promise<void> {
  const client = getMlflowClient();
  if (typeof keyOrValue === "string") {
    if (typeof valueOrOptions !== "number") throw new TypeError("logMetric requires a numeric value.");
    await client.logMetric(runIdOrKey, keyOrValue, valueOrOptions, options);
    return;
  }
  const runId = await getOrStartRunId();
  await client.logMetric(runId, runIdOrKey, keyOrValue, valueOrOptions as LogMetricOptions | undefined);
}

export function logMetrics(runId: string, metrics: Readonly<Record<string, number>>, options?: LogMetricOptions): Promise<void>;
export function logMetrics(metrics: Readonly<Record<string, number>>, options?: LogMetricOptions): Promise<void>;
export async function logMetrics(
  runIdOrMetrics: string | Readonly<Record<string, number>>,
  metricsOrOptions?: Readonly<Record<string, number>> | LogMetricOptions,
  options?: LogMetricOptions,
): Promise<void> {
  const client = getMlflowClient();
  if (typeof runIdOrMetrics === "string") {
    if (metricsOrOptions === undefined || typeof metricsOrOptions !== "object" || metricsOrOptions === null) {
      throw new TypeError("logMetrics requires a record of metric values.");
    }
    await client.logMetrics(runIdOrMetrics, metricsOrOptions as Readonly<Record<string, number>>, options);
  } else {
    const runId = await getOrStartRunId();
    await client.logMetrics(runId, runIdOrMetrics, metricsOrOptions as LogMetricOptions | undefined);
  }
}

export function logParam(runId: string, key: string, value: string | number | boolean): Promise<void>;
export function logParam(key: string, value: string | number | boolean): Promise<void>;
export async function logParam(
  runIdOrKey: string,
  keyOrValue: string | number | boolean,
  value?: string | number | boolean,
): Promise<void> {
  const client = getMlflowClient();
  if (value === undefined) {
    const runId = await getOrStartRunId();
    await client.logParam(runId, runIdOrKey, keyOrValue);
  } else {
    await client.logParam(runIdOrKey, String(keyOrValue), value);
  }
}

export function logParams(runId: string, params: Readonly<Record<string, string | number | boolean>>): Promise<void>;
export function logParams(params: Readonly<Record<string, string | number | boolean>>): Promise<void>;
export async function logParams(
  runIdOrParams: string | Readonly<Record<string, string | number | boolean>>,
  params?: Readonly<Record<string, string | number | boolean>>,
): Promise<void> {
  if (typeof runIdOrParams === "string") {
    if (params === undefined) throw new TypeError("logParams requires a record of parameter values.");
    await getMlflowClient().logParams(runIdOrParams, params);
  } else {
    const runId = await getOrStartRunId();
    await getMlflowClient().logParams(runId, runIdOrParams);
  }
}

export function logBatch(runId: string, data: LogBatchData): Promise<void>;
export function logBatch(data: LogBatchData): Promise<void>;
export async function logBatch(runIdOrData: string | LogBatchData, data?: LogBatchData): Promise<void> {
  if (typeof runIdOrData === "string") {
    if (data === undefined) throw new TypeError("logBatch requires batch data.");
    await getMlflowClient().logBatch(runIdOrData, data);
  } else {
    const runId = await getOrStartRunId();
    await getMlflowClient().logBatch(runId, runIdOrData);
  }
}

export async function setTag(key: string, value: string): Promise<void> {
  const runId = await getOrStartRunId();
  await getMlflowClient().setTag(runId, key, value);
}

export async function setRunTag(runId: string, key: string, value: string): Promise<void> {
  await getMlflowClient().setTag(runId, key, value);
}

export async function deleteTag(key: string): Promise<void> {
  const runId = await getOrStartRunId();
  await getMlflowClient().deleteTag(runId, key);
}

export async function deleteRunTag(runId: string, key: string): Promise<void> {
  await getMlflowClient().deleteTag(runId, key);
}

export function setTags(runId: string, tags: Readonly<Record<string, string>>): Promise<void>;
export function setTags(tags: Readonly<Record<string, string>>): Promise<void>;
export async function setTags(
  runIdOrTags: string | Readonly<Record<string, string>>,
  tags?: Readonly<Record<string, string>>,
): Promise<void> {
  if (typeof runIdOrTags === "string") {
    if (tags === undefined) throw new TypeError("setTags requires a record of tag values.");
    await getMlflowClient().setTags(runIdOrTags, tags);
  } else {
    const runId = await getOrStartRunId();
    await getMlflowClient().setTags(runId, runIdOrTags);
  }
}

export async function logInputs(options: LogRunInputsOptions = {}): Promise<void> {
  await getMlflowClient().logInputs(await getOrStartRunId(), options);
}

export async function logInput(options: LogInputOptions = {}): Promise<void> {
  const client = getMlflowClient();
  const { dataset, context, tags, model } = options;
  const datasetTags = Object.entries(tags ?? {}).map(([key, value]) => ({ key, value }));
  const hasContext = Boolean(context);
  if ((hasContext || datasetTags.length > 0) && dataset === undefined) {
    throw new TypeError("dataset must be specified when context or dataset tags are supplied.");
  }

  const datasets = dataset === undefined
    ? undefined
    : [{
        dataset,
        tags: [
          ...datasetTags,
          ...(hasContext ? [{ key: "mlflow.data.context", value: context! }] : []),
        ],
      }];
  const models: ModelInput[] | undefined = model === undefined ? undefined : [model];
  await client.logInputs(await getOrStartRunId(), {
    ...(datasets === undefined ? {} : { datasets }),
    ...(models === undefined ? {} : { models }),
  });
}

export async function logOutputs(models: ModelOutput[]): Promise<void> {
  await getMlflowClient().logOutputs(await getOrStartRunId(), models);
}

export function logImage(runId: string, image: MlflowImageData, options: LogImageOptions): Promise<void>;
export function logImage(image: MlflowImageData, options: LogImageOptions): Promise<void>;
export async function logImage(
  runIdOrImage: string | MlflowImageData,
  imageOrOptions: MlflowImageData | LogImageOptions,
  options?: LogImageOptions,
): Promise<void> {
  if (options === undefined) {
    await getMlflowClient().logImage(
      await getOrStartRunId(),
      runIdOrImage as MlflowImageData,
      imageOrOptions as LogImageOptions,
    );
  } else {
    await getMlflowClient().logImage(runIdOrImage as string, imageOrOptions as MlflowImageData, options);
  }
}

export function logText(runId: string, text: string, artifactFile: string): Promise<void>;
export function logText(text: string, artifactFile: string): Promise<void>;
export async function logText(runIdOrText: string, textOrArtifactFile: string, artifactFile?: string): Promise<void> {
  const client = getMlflowClient();
  if (artifactFile === undefined) {
    await client.logText(await getOrStartRunId(), runIdOrText, textOrArtifactFile);
  }
  else await client.logText(runIdOrText, textOrArtifactFile, artifactFile);
}

export function logDict(runId: string, dictionary: Readonly<Record<string, unknown>>, artifactFile: string): Promise<void>;
export function logDict(dictionary: Readonly<Record<string, unknown>>, artifactFile: string): Promise<void>;
export async function logDict(
  runIdOrDictionary: string | Readonly<Record<string, unknown>>,
  dictionaryOrArtifactFile: Readonly<Record<string, unknown>> | string,
  artifactFile?: string,
): Promise<void> {
  const client = getMlflowClient();
  if (artifactFile === undefined) {
    await client.logDict(
      await getOrStartRunId(),
      runIdOrDictionary as Readonly<Record<string, unknown>>,
      dictionaryOrArtifactFile as string,
    );
  } else {
    await client.logDict(runIdOrDictionary as string, dictionaryOrArtifactFile as Readonly<Record<string, unknown>>, artifactFile);
  }
}

export function logTable(runId: string, data: MlflowTableData, artifactFile: string): Promise<void>;
export function logTable(data: MlflowTableData, artifactFile: string): Promise<void>;
export async function logTable(
  runIdOrData: string | MlflowTableData,
  dataOrArtifactFile: MlflowTableData | string,
  artifactFile?: string,
): Promise<void> {
  const client = getMlflowClient();
  if (artifactFile === undefined) {
    await client.logTable(
      await getOrStartRunId(),
      runIdOrData as MlflowTableData,
      dataOrArtifactFile as string,
    );
  } else {
    await client.logTable(runIdOrData as string, dataOrArtifactFile as MlflowTableData, artifactFile);
  }
}

export async function logArtifact(localPath: string, artifactPath?: string, runId?: string): Promise<void> {
  const targetRunId = runId ?? await getOrStartRunId();
  await getMlflowClient().logArtifact(targetRunId, localPath, artifactPath);
}

export async function logArtifacts(localDirectory: string, artifactPath?: string, runId?: string): Promise<void> {
  const targetRunId = runId ?? await getOrStartRunId();
  await getMlflowClient().logArtifacts(targetRunId, localDirectory, artifactPath);
}

export function logStream(runId: string, stream: MlflowArtifactStream, artifactFile: string, contentType?: string): Promise<void>;
export function logStream(stream: MlflowArtifactStream, artifactFile: string, contentType?: string): Promise<void>;
export async function logStream(
  runIdOrStream: string | MlflowArtifactStream,
  streamOrArtifactFile: MlflowArtifactStream | string,
  artifactFileOrContentType?: string,
  contentType?: string,
): Promise<void> {
  const client = getMlflowClient();
  if (typeof runIdOrStream === "string") {
    if (artifactFileOrContentType === undefined) throw new TypeError("logStream requires an artifact file path.");
    await client.logStream(runIdOrStream, streamOrArtifactFile as MlflowArtifactStream, artifactFileOrContentType, contentType);
  } else {
    await client.logStream(
      await getOrStartRunId(),
      runIdOrStream,
      streamOrArtifactFile as string,
      artifactFileOrContentType,
    );
  }
}

export async function downloadArtifacts(artifactPath: string, destinationDirectory?: string): Promise<string> {
  return await getMlflowClient().downloadArtifacts(requireActiveRunId("downloadArtifacts"), artifactPath, destinationDirectory);
}

function requireActiveRunId(operation: string): string {
  const runId = getActiveRunId();
  if (runId === undefined) throw new Error(`${operation} requires an active run context.`);
  return runId;
}

async function getOrStartRunId(): Promise<string> {
  const runId = getActiveRunId();
  if (runId !== undefined) return runId;
  const pending = getPendingActiveRun();
  return (await (pending ?? startRun())).info.run_id;
}

function withActiveRunAsModelSource(
  options: Omit<FluentCreateLoggedModelOptions, "experimentId">,
): CreateLoggedModelOptions {
  return {
    ...(options.name === undefined ? {} : { name: options.name }),
    ...(options.modelType === undefined ? {} : { modelType: options.modelType }),
    ...loggedModelMetadataOptions(options),
  };
}

function loggedModelMetadataOptions(
  options: Pick<FluentCreateLoggedModelOptions, "sourceRunId" | "params" | "tags">,
): Pick<CreateLoggedModelOptions, "sourceRunId" | "params" | "tags"> {
  const sourceRunId = options.sourceRunId ?? getActiveRunId();
  return {
    ...(sourceRunId === undefined ? {} : { sourceRunId }),
    ...(options.params === undefined
      ? {}
      : { params: Object.entries(options.params).map(([key, value]) => ({ key, value: String(value) })) }),
    ...(options.tags === undefined
      ? {}
      : { tags: Object.entries(options.tags).map(([key, value]) => ({ key, value })) }),
  };
}

async function allActiveExperimentIds(client: MlflowClient): Promise<string[]> {
  const experimentIds: string[] = [];
  const seenPageTokens = new Set<string>();
  let pageToken: string | undefined;
  do {
    const page = await client.searchExperiments({
      maxResults: 1_000,
      ...(pageToken === undefined ? {} : { pageToken }),
    });
    experimentIds.push(...page.items.map((experiment) => experiment.experiment_id));
    pageToken = page.nextPageToken;
    if (pageToken !== undefined) {
      if (seenPageTokens.has(pageToken)) throw new Error("Experiment search returned a repeated page token.");
      seenPageTokens.add(pageToken);
    }
  } while (pageToken !== undefined);
  return experimentIds;
}

function optionsFromEnvironment(): MlflowClientOptions {
  const options: MlflowClientOptions = {
    trackingUri: process.env.MLFLOW_TRACKING_URI?.trim() || "http://127.0.0.1:5000",
  };
  if (process.env.MLFLOW_TRACKING_TOKEN !== undefined) options.token = process.env.MLFLOW_TRACKING_TOKEN;
  if (process.env.MLFLOW_TRACKING_USERNAME !== undefined) options.username = process.env.MLFLOW_TRACKING_USERNAME;
  if (process.env.MLFLOW_TRACKING_PASSWORD !== undefined) options.password = process.env.MLFLOW_TRACKING_PASSWORD;
  if (process.env.MLFLOW_WORKSPACE !== undefined) options.workspace = process.env.MLFLOW_WORKSPACE;
  return options;
}
