import type { Dirent } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { parse as parseYaml } from "yaml";
import type { Dataset, DatasetInput, ModelInput, ModelOutput, RunInputs, RunOutputs, TraceAssessment } from "../types.js";
import { MlflowStore } from "./store.js";
import { sqlitePathFromUri } from "./database.js";

export interface FileStoreMigrationOptions {
  source: string;
  target: string;
}

export interface FileStoreMigrationStats {
  experiments: number;
  experimentTags: number;
  runs: number;
  runTags: number;
  params: number;
  metrics: number;
  datasetInputs: number;
  modelInputs: number;
  modelOutputs: number;
  traces: number;
  traceTags: number;
  traceMetadata: number;
  assessments: number;
  loggedModels: number;
  loggedModelParams: number;
  loggedModelTags: number;
  loggedModelMetrics: number;
  registeredModels: number;
  registeredModelTags: number;
  modelVersions: number;
  modelVersionTags: number;
  registeredModelAliases: number;
}

interface ExperimentDirectory {
  path: string;
  id: number;
  isDeleted: boolean;
}

const RESERVED_EXPERIMENT_DIRECTORIES = new Set(["tags", "datasets", "traces", "models", ".trash"]);
const MAX_FINITE_METRIC = 1.7976931348623157e308;

export type FileStoreAutoMigrationResult =
  | { status: "no-file-store" }
  | { status: "database-populated"; source: string }
  | { status: "migrated"; source: string; stats: FileStoreMigrationStats };

class FileStoreMigrationTargetNotEmptyError extends Error {}

export async function migrateFileStoreToSqlite(options: FileStoreMigrationOptions): Promise<FileStoreMigrationStats> {
  const source = await resolveFileStoreRoot(options.source);
  const targetPath = sqlitePathFromUri(options.target);
  if (targetPath === ":memory:") throw new Error("The migration target must be a persistent SQLite database path.");
  const stats: FileStoreMigrationStats = {
    experiments: 0,
    experimentTags: 0,
    runs: 0,
    runTags: 0,
    params: 0,
    metrics: 0,
    datasetInputs: 0,
    modelInputs: 0,
    modelOutputs: 0,
    traces: 0,
    traceTags: 0,
    traceMetadata: 0,
    assessments: 0,
    loggedModels: 0,
    loggedModelParams: 0,
    loggedModelTags: 0,
    loggedModelMetrics: 0,
    registeredModels: 0,
    registeredModelTags: 0,
    modelVersions: 0,
    modelVersionTags: 0,
    registeredModelAliases: 0,
  };

  const store = new MlflowStore({
    backendStoreUri: options.target,
    artifactRoot: source,
    webhookSecretEncryptionKey: "mlflow-file-store-migration",
  });
  try {
    await store.ready;
    await assertEmptyTarget(store);
    const experiments = await listExperimentDirectories(source);
    const insertExperiment = store.db.prepare(`
      INSERT INTO experiments (experiment_id, name, artifact_location, lifecycle_stage, creation_time, last_update_time)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const updateDefaultExperiment = store.db.prepare(`
      UPDATE experiments
      SET name = ?, artifact_location = ?, lifecycle_stage = ?, creation_time = ?, last_update_time = ?
      WHERE experiment_id = 0
    `);
    const insertExperimentTag = store.db.prepare(
      "INSERT INTO experiment_tags (experiment_id, key, value) VALUES (?, ?, ?)",
    );
    const insertRun = store.db.prepare(`
      INSERT INTO runs (
        run_id, experiment_id, run_name, source_type, source_name, entry_point_name, user_id,
        status, start_time, end_time, deleted_time, source_version, artifact_uri, lifecycle_stage
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertRunTag = store.db.prepare("INSERT INTO run_tags (run_id, key, value) VALUES (?, ?, ?)");
    const insertParam = store.db.prepare("INSERT INTO params (run_id, key, value) VALUES (?, ?, ?)");
    const insertMetric = store.db.prepare(`
      INSERT INTO metrics (run_id, key, value, is_nan, timestamp, step, model_id, dataset_name, dataset_digest)
      VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL)
    `);
    const insertRunIo = store.db.prepare(
      "INSERT INTO run_io (run_id, inputs_json, outputs_json) VALUES (?, ?, ?)",
    );

    const transaction = store.db.transaction(async () => {
      for (const experiment of experiments) {
        const metadata = await readYamlObject(join(experiment.path, "meta.yaml"));
        const name = requiredString(metadata.name, "experiment name", experiment.path);
        const artifactLocation = requiredString(metadata.artifact_location, "artifact_location", experiment.path);
        const lifecycleStage = lifecycleStageValue(metadata.lifecycle_stage, experiment.isDeleted, experiment.path);
        const creationTime = requiredInteger(metadata.creation_time, "creation_time", experiment.path);
        const lastUpdateTime = requiredInteger(metadata.last_update_time, "last_update_time", experiment.path);
        const values = [experiment.id, name, artifactLocation, lifecycleStage, creationTime, lastUpdateTime] as const;
        if (experiment.id === 0) await updateDefaultExperiment.run(...values.slice(1));
        else await insertExperiment.run(...values);
        stats.experiments += 1;

        const experimentTags = await readTextFiles(join(experiment.path, "tags"));
        for (const [key, value] of experimentTags) {
          await insertExperimentTag.run(experiment.id, key, value);
          stats.experimentTags += 1;
        }

        const datasets = await readExperimentDatasets(experiment.path);
        for (const runDirectory of await listRunDirectories(experiment.path)) {
          const runMetadata = await readYamlObject(join(runDirectory, "meta.yaml"));
          const runId = stringValue(runMetadata.run_uuid ?? runMetadata.run_id, runDirectory.split(sep).at(-1)!);
          const runTags = await readTextFiles(join(runDirectory, "tags"));
          const runName = stringValue(
            runMetadata.run_name ?? runMetadata.name ?? runTags.get("mlflow.runName"),
            "",
          );
          const runLifecycleStage = lifecycleStageValue(
            runMetadata.lifecycle_stage,
            experiment.isDeleted,
            runDirectory,
          );
          const sourceType = typeof runMetadata.source_type === "string" ? runMetadata.source_type : "LOCAL";
          const runStatus = statusValue(runMetadata.status, runDirectory);
          await insertRun.run(
            runId,
            experiment.id,
            runName.length === 0 ? null : runName,
            sourceType,
            stringValue(runMetadata.source_name, ""),
            stringValue(runMetadata.entry_point_name, ""),
            stringValue(runMetadata.user_id, ""),
            runStatus,
            requiredInteger(runMetadata.start_time, "start_time", runDirectory),
            optionalInteger(runMetadata.end_time, "end_time", runDirectory),
            optionalInteger(runMetadata.deleted_time, "deleted_time", runDirectory),
            stringValue(runMetadata.source_version, ""),
            requiredString(runMetadata.artifact_uri, "artifact_uri", runDirectory),
            runLifecycleStage,
          );
          stats.runs += 1;

          for (const [key, value] of runTags) {
            await insertRunTag.run(runId, key, value);
            stats.runTags += 1;
          }
          for (const [key, value] of await readTextFiles(join(runDirectory, "params"))) {
            await insertParam.run(runId, key, value);
            stats.params += 1;
          }
          for (const [key, lines] of await readMetricFiles(join(runDirectory, "metrics"))) {
            for (const line of lines) {
              if (line.trim().length === 0) continue;
              const metric = parseMetricLine(line, key, runDirectory);
              await insertMetric.run(
                runId,
                key,
                metric.value,
                metric.isNan ? 1 : 0,
                metric.timestamp,
                metric.step,
              );
              stats.metrics += 1;
            }
          }

          const runIo = await readRunIo(runDirectory, datasets);
          if (runIo.inputs.dataset_inputs.length > 0 || runIo.inputs.model_inputs.length > 0
            || runIo.outputs.model_outputs.length > 0) {
            await insertRunIo.run(runId, JSON.stringify(runIo.inputs), JSON.stringify(runIo.outputs));
          }
          stats.datasetInputs += runIo.inputs.dataset_inputs.length;
          stats.modelInputs += runIo.inputs.model_inputs.length;
          stats.modelOutputs += runIo.outputs.model_outputs.length;
        }

        await migrateLoggedModels(experiment.path, store, stats);
        await migrateTraces(experiment.path, experiment.id, store, stats);
      }

      await migrateRegisteredModels(source, store, stats);
    });
    await transaction();
    return stats;
  } finally {
    await store.close();
  }
}

export async function autoMigrateFileStoreToSqlite(
  options: FileStoreMigrationOptions,
): Promise<FileStoreAutoMigrationResult> {
  const source = await findFileStoreRoot(options.source);
  if (source === undefined) return { status: "no-file-store" };
  try {
    const stats = await migrateFileStoreToSqlite({ source, target: options.target });
    return { status: "migrated", source, stats };
  } catch (error) {
    if (error instanceof FileStoreMigrationTargetNotEmptyError) {
      return { status: "database-populated", source };
    }
    throw error;
  }
}

async function resolveFileStoreRoot(sourcePath: string): Promise<string> {
  const root = await findFileStoreRoot(sourcePath);
  if (root !== undefined) return root;
  const supplied = resolve(sourcePath);
  throw new Error(`No MLflow FileStore metadata was found in '${supplied}' or its mlruns/ directory.`);
}

async function findFileStoreRoot(sourcePath: string): Promise<string | undefined> {
  const supplied = resolve(sourcePath);
  const candidates = [supplied, join(supplied, "mlruns")];
  for (const candidate of candidates) {
    const experiments = await listExperimentDirectories(candidate);
    if (experiments.length > 0) return candidate;
  }
  for (const candidate of candidates) {
    const models = await listSubdirectories(join(candidate, "models"));
    for (const model of models) {
      if (await awaitFileExists(join(candidate, "models", model, "meta.yaml"))) return candidate;
    }
  }
  return undefined;
}

async function listExperimentDirectories(root: string): Promise<ExperimentDirectory[]> {
  const result: ExperimentDirectory[] = [];
  const seenIds = new Set<number>();
  for (const [parent, isDeleted] of [[root, false], [join(root, ".trash"), true]] as const) {
    for (const name of await listSubdirectories(parent)) {
      if (!/^\d+$/.test(name)) continue;
      const id = Number(name);
      if (!Number.isSafeInteger(id)) throw new Error(`Experiment ID '${name}' is outside the supported integer range.`);
      const directory = join(parent, name);
      if (!(await awaitFileExists(join(directory, "meta.yaml")))) continue;
      if (seenIds.has(id)) throw new Error(`Experiment ID '${id}' appears in both the live store and .trash/.`);
      seenIds.add(id);
      result.push({ path: directory, id, isDeleted });
    }
  }
  return result.sort((left, right) => left.id - right.id);
}

async function listRunDirectories(experimentDirectory: string): Promise<string[]> {
  const runs: string[] = [];
  for (const name of await listSubdirectories(experimentDirectory)) {
    if (RESERVED_EXPERIMENT_DIRECTORIES.has(name)) continue;
    const directory = join(experimentDirectory, name);
    if (await awaitFileExists(join(directory, "meta.yaml"))) runs.push(directory);
  }
  return runs.sort();
}

async function readExperimentDatasets(experimentDirectory: string): Promise<Map<string, Dataset>> {
  const datasets = new Map<string, Dataset>();
  const datasetsDirectory = join(experimentDirectory, "datasets");
  for (const directoryName of await listSubdirectories(datasetsDirectory)) {
    const metadataPath = join(datasetsDirectory, directoryName, "meta.yaml");
    if (!(await awaitFileExists(metadataPath))) continue;
    const metadata = await readYamlObject(metadataPath);
    const dataset: Dataset = {
      name: stringValue(metadata.name, ""),
      digest: stringValue(metadata.digest, ""),
      source_type: stringValue(metadata.source_type, ""),
      source: stringValue(metadata.source, ""),
      ...(yamlValueAsString(metadata.schema) === undefined ? {} : { schema: yamlValueAsString(metadata.schema)! }),
      ...(yamlValueAsString(metadata.profile) === undefined ? {} : { profile: yamlValueAsString(metadata.profile)! }),
    };
    datasets.set(directoryName, dataset);
    if (typeof metadata.dataset_uuid === "string") datasets.set(metadata.dataset_uuid, dataset);
  }
  return datasets;
}

async function readRunIo(
  runDirectory: string,
  datasets: Map<string, Dataset>,
): Promise<{ inputs: RunInputs; outputs: RunOutputs }> {
  const inputs: RunInputs = { dataset_inputs: [], model_inputs: [] };
  const outputs: RunOutputs = { model_outputs: [] };
  const inputsDirectory = join(runDirectory, "inputs");
  for (const inputDirectory of await listSubdirectories(inputsDirectory)) {
    const metadataPath = join(inputsDirectory, inputDirectory, "meta.yaml");
    if (!(await awaitFileExists(metadataPath))) continue;
    const metadata = await readYamlObject(metadataPath);
    const sourceType = stringValue(metadata.source_type, "DATASET");
    const sourceId = requiredString(metadata.source_id, "source_id", metadataPath);
    if (sourceType === "DATASET") {
      const dataset = datasets.get(sourceId);
      if (dataset === undefined) throw new Error(`Run input '${sourceId}' in '${metadataPath}' has no matching experiment dataset.`);
      const tags = isRecord(metadata.tags)
        ? Object.entries(metadata.tags).map(([key, value]) => ({ key, value: stringValue(value, String(value)) }))
        : [];
      const input: DatasetInput = { dataset, ...(tags.length === 0 ? {} : { tags }) };
      inputs.dataset_inputs.push(input);
    } else if (sourceType === "MODEL") {
      const input: ModelInput = { model_id: sourceId };
      inputs.model_inputs.push(input);
    } else {
      throw new Error(`Run input source type '${sourceType}' in '${metadataPath}' is not recognized.`);
    }
  }

  const outputsDirectory = join(runDirectory, "outputs");
  for (const modelDirectory of await listSubdirectories(outputsDirectory)) {
    const metadataPath = join(outputsDirectory, modelDirectory, "meta.yaml");
    if (!(await awaitFileExists(metadataPath))) continue;
    const metadata = await readYamlObject(metadataPath);
    const output: ModelOutput = {
      model_id: stringValue(metadata.model_id, modelDirectory),
      step: optionalInteger(metadata.step, "step", metadataPath) ?? 0,
    };
    outputs.model_outputs.push(output);
  }
  return { inputs, outputs };
}

async function migrateLoggedModels(
  experimentDirectory: string,
  store: MlflowStore,
  stats: FileStoreMigrationStats,
): Promise<void> {
  const modelsDirectory = join(experimentDirectory, "models");
  const insertModel = store.db.prepare(`
    INSERT INTO logged_models (
      model_id, experiment_id, name, artifact_uri, creation_timestamp_ms, last_updated_timestamp_ms,
      model_type, source_run_id, status, status_message, lifecycle_stage
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertParam = store.db.prepare("INSERT INTO logged_model_params (model_id, key, value) VALUES (?, ?, ?)");
  const insertTag = store.db.prepare("INSERT INTO logged_model_tags (model_id, key, value) VALUES (?, ?, ?)");
  const insertMetric = store.db.prepare(`
    INSERT INTO metrics (run_id, key, value, is_nan, timestamp, step, model_id, dataset_name, dataset_digest)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const experimentDirectoryName = experimentDirectory.split(sep).at(-1)!;
  const experimentId = Number(experimentDirectoryName);
  for (const modelDirectory of await listSubdirectories(modelsDirectory)) {
    const modelPath = join(modelsDirectory, modelDirectory);
    const metadataPath = join(modelPath, "meta.yaml");
    if (!(await awaitFileExists(metadataPath))) continue;
    const metadata = await readYamlObject(metadataPath);
    const modelId = stringValue(metadata.model_id, modelDirectory);
    const creationTime = optionalInteger(metadata.creation_timestamp, "creation_timestamp", modelPath) ?? 0;
    const lastUpdateTime = optionalInteger(metadata.last_updated_timestamp, "last_updated_timestamp", modelPath) ?? creationTime;
    await insertModel.run(
      modelId,
      experimentId,
      stringValue(metadata.name, ""),
      requiredString(metadata.artifact_location ?? metadata.artifact_uri, "artifact_location", modelPath),
      creationTime,
      lastUpdateTime,
      nullableString(metadata.model_type),
      nullableString(metadata.source_run_id),
      loggedModelStatusValue(metadata.status, modelPath),
      stringValue(metadata.status_message, ""),
      lifecycleStageValue(metadata.lifecycle_stage, false, modelPath),
    );
    stats.loggedModels += 1;

    for (const [key, value] of await readTextFiles(join(modelPath, "params"))) {
      await insertParam.run(modelId, key, value);
      stats.loggedModelParams += 1;
    }
    for (const [key, value] of await readTextFiles(join(modelPath, "tags"))) {
      await insertTag.run(modelId, key, value);
      stats.loggedModelTags += 1;
    }
    for (const [key, lines] of await readMetricFiles(join(modelPath, "metrics"))) {
      for (const line of lines) {
        if (line.trim().length === 0) continue;
        const metric = parseLoggedModelMetricLine(line, key, modelPath);
        await insertMetric.run(
          metric.runId,
          key,
          metric.value,
          metric.isNan ? 1 : 0,
          metric.timestamp,
          metric.step,
          modelId,
          metric.datasetName,
          metric.datasetDigest,
        );
        stats.loggedModelMetrics += 1;
      }
    }
  }
}

async function migrateTraces(
  experimentDirectory: string,
  experimentId: number,
  store: MlflowStore,
  stats: FileStoreMigrationStats,
): Promise<void> {
  const tracesDirectory = join(experimentDirectory, "traces");
  const insertTrace = store.db.prepare(`
    INSERT INTO traces (
      trace_id, experiment_id, run_id, client_request_id, name, timestamp_ms,
      execution_time_ms, status, request_preview, response_preview, creation_time, last_update_time
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertTag = store.db.prepare("INSERT INTO trace_tags (trace_id, key, value) VALUES (?, ?, ?)");
  const insertMetadata = store.db.prepare("INSERT INTO trace_metadata (trace_id, key, value) VALUES (?, ?, ?)");
  const insertAssessment = store.db.prepare(`
    INSERT INTO trace_assessments (
      assessment_id, trace_id, assessment_name, create_time, last_update_time, valid, overrides, assessment_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const traceDirectory of await listSubdirectories(tracesDirectory)) {
    const tracePath = join(tracesDirectory, traceDirectory);
    const infoPath = join(tracePath, "trace_info.yaml");
    if (!(await awaitFileExists(infoPath))) continue;
    const metadata = await readYamlObject(infoPath);
    const traceId = normalizeFileStoreTraceId(
      stringValue(metadata.trace_id ?? metadata.request_id, traceDirectory),
      infoPath,
    );
    const tags = await readTextFiles(join(tracePath, "tags"));
    const requestMetadata = await readTextFiles(join(tracePath, "request_metadata"));
    const name = tags.get("mlflow.traceName") ?? requestMetadata.get("mlflow.traceName")
      ?? stringValue(metadata.name, "trace");
    tags.delete("mlflow.traceName");
    requestMetadata.delete("mlflow.traceName");
    const timestamp = traceTimestamp(metadata);
    const traceRunId = nullableString(metadata.run_id);
    if (traceRunId !== null && await store.db.prepare("SELECT 1 FROM runs WHERE run_id = ?").get(traceRunId) === undefined) {
      throw new Error(`Trace '${traceId}' in '${infoPath}' references run '${traceRunId}' that was not migrated.`);
    }
    await insertTrace.run(
      traceId,
      experimentId,
      traceRunId,
      nullableString(metadata.client_request_id),
      name,
      timestamp,
      optionalInteger(metadata.execution_time_ms ?? metadata.execution_duration_ms, "execution_time_ms", infoPath) ?? 0,
      stringValue(metadata.status ?? metadata.state, "OK"),
      nullableString(metadata.request_preview),
      nullableString(metadata.response_preview),
      timestamp,
      timestamp,
    );
    stats.traces += 1;
    for (const [key, value] of tags) {
      await insertTag.run(traceId, key, value);
      stats.traceTags += 1;
    }
    for (const [key, value] of requestMetadata) {
      await insertMetadata.run(traceId, key, value);
      stats.traceMetadata += 1;
    }

    const assessmentsDirectory = join(tracePath, "assessments");
    for (const filename of await listFiles(assessmentsDirectory)) {
      if (!filename.endsWith(".yaml")) continue;
      const assessmentPath = join(assessmentsDirectory, filename);
      const assessmentMetadata = await readYamlObject(assessmentPath);
      const assessmentId = stringValue(assessmentMetadata.assessment_id, filename.slice(0, -5));
      const assessmentName = stringValue(assessmentMetadata.assessment_name ?? assessmentMetadata.name, "");
      const createdAt = timestampText(assessmentMetadata.create_time, timestamp);
      const updatedAt = timestampText(assessmentMetadata.last_update_time, timestamp);
      const assessment: TraceAssessment = {
        ...assessmentMetadata,
        assessment_id: assessmentId,
        assessment_name: assessmentName,
        trace_id: traceId,
        source: traceAssessmentSource(assessmentMetadata.source, assessmentPath),
        create_time: createdAt,
        last_update_time: updatedAt,
        valid: typeof assessmentMetadata.valid === "boolean" ? assessmentMetadata.valid : true,
        ...(typeof assessmentMetadata.overrides === "string" ? { overrides: assessmentMetadata.overrides } : {}),
      };
      await insertAssessment.run(
        assessment.assessment_id,
        traceId,
        assessment.assessment_name,
        assessment.create_time,
        assessment.last_update_time,
        assessment.valid ? 1 : 0,
        assessment.overrides ?? null,
        JSON.stringify(assessment),
      );
      stats.assessments += 1;
    }
  }
}

async function migrateRegisteredModels(
  source: string,
  store: MlflowStore,
  stats: FileStoreMigrationStats,
): Promise<void> {
  const insertModel = store.db.prepare(`
    INSERT INTO registered_models (name, description, deployment_job_id, creation_timestamp, last_updated_timestamp)
    VALUES (?, ?, ?, ?, ?)
  `);
  const insertModelTag = store.db.prepare(
    "INSERT INTO registered_model_tags (model_name, key, value) VALUES (?, ?, ?)",
  );
  const insertVersion = store.db.prepare(`
    INSERT INTO model_versions (
      name, version, creation_timestamp, last_updated_timestamp, last_stage_transition_timestamp,
      description, source, storage_location, run_id, status, status_message, current_stage, run_link, model_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertVersionTag = store.db.prepare(
    "INSERT INTO model_version_tags (version_id, key, value) VALUES (?, ?, ?)",
  );
  const insertAlias = store.db.prepare(
    "INSERT INTO model_aliases (model_name, alias, version) VALUES (?, ?, ?)",
  );

  for (const modelDirectory of await listSubdirectories(join(source, "models"))) {
    const modelPath = join(source, "models", modelDirectory);
    if (!(await awaitFileExists(join(modelPath, "meta.yaml")))) continue;
    const metadata = await readYamlObject(join(modelPath, "meta.yaml"));
    const name = stringValue(metadata.name, modelDirectory);
    const creationTime = optionalInteger(metadata.creation_timestamp, "creation_timestamp", modelPath) ?? 0;
    const lastUpdateTime = optionalInteger(metadata.last_updated_timestamp, "last_updated_timestamp", modelPath) ?? creationTime;
    await insertModel.run(
      name,
      stringValue(metadata.description, ""),
      nullableString(metadata.deployment_job_id),
      creationTime,
      lastUpdateTime,
    );
    stats.registeredModels += 1;

    for (const [key, value] of await readTextFiles(join(modelPath, "tags"))) {
      await insertModelTag.run(name, key, value);
      stats.registeredModelTags += 1;
    }

    for (const versionDirectory of await listSubdirectories(modelPath)) {
      if (!versionDirectory.startsWith("version-")) continue;
      const versionPath = join(modelPath, versionDirectory);
      if (!(await awaitFileExists(join(versionPath, "meta.yaml")))) continue;
      const versionMetadata = await readYamlObject(join(versionPath, "meta.yaml"));
      const version = requiredInteger(versionMetadata.version, "version", versionPath);
      const versionCreationTime = optionalInteger(versionMetadata.creation_timestamp, "creation_timestamp", versionPath) ?? creationTime;
      const versionLastUpdateTime = optionalInteger(versionMetadata.last_updated_timestamp, "last_updated_timestamp", versionPath) ?? versionCreationTime;
      const inserted = await insertVersion.run(
        name,
        version,
        versionCreationTime,
        versionLastUpdateTime,
        optionalInteger(versionMetadata.last_stage_transition_timestamp, "last_stage_transition_timestamp", versionPath) ?? versionCreationTime,
        stringValue(versionMetadata.description, ""),
        stringValue(versionMetadata.source ?? versionMetadata.storage_location, ""),
        nullableString(versionMetadata.storage_location),
        nullableString(versionMetadata.run_id),
        stringValue(versionMetadata.status, "READY"),
        stringValue(versionMetadata.status_message, ""),
        stringValue(versionMetadata.current_stage, "None"),
        stringValue(versionMetadata.run_link, ""),
        nullableString(versionMetadata.model_id),
      );
      stats.modelVersions += 1;
      for (const [key, value] of await readTextFiles(join(versionPath, "tags"))) {
        await insertVersionTag.run(Number(inserted.lastInsertRowid), key, value);
        stats.modelVersionTags += 1;
      }
    }

    const aliasDirectory = join(modelPath, "aliases");
    for (const alias of await listFiles(aliasDirectory)) {
      const value = (await readFile(join(aliasDirectory, alias), "utf8")).trim();
      const version = Number(value);
      if (!Number.isSafeInteger(version) || version < 1) {
        throw new Error(`Registered model alias '${alias}' in '${aliasDirectory}' must contain a positive version number.`);
      }
      await insertAlias.run(name, alias, version);
      stats.registeredModelAliases += 1;
    }
  }
}

async function assertEmptyTarget(store: MlflowStore): Promise<void> {
  const tables = await store.db.prepare(`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name
  `).all() as Array<{ name: string }>;
  const populated: string[] = [];
  for (const { name } of tables) {
    if (name === "experiments") {
      const row = await store.db.prepare(`
        SELECT COUNT(*) AS count FROM experiments WHERE experiment_id <> 0
      `).get() as { count: number };
      const baseline = await store.db.prepare(`
        SELECT name, artifact_location, lifecycle_stage FROM experiments WHERE experiment_id = 0
      `).get() as { name: string; artifact_location: string; lifecycle_stage: string } | undefined;
      if (Number(row.count) !== 0 || baseline?.name !== "Default"
        || baseline.artifact_location !== "mlflow-artifacts:/0" || baseline.lifecycle_stage !== "active") {
        populated.push(name);
      }
      continue;
    }
    if (name === "workspaces") {
      const rows = await store.db.prepare(`
        SELECT COUNT(*) AS count FROM workspaces
        WHERE name <> 'default' OR description <> '' OR default_artifact_root IS NOT NULL
          OR trace_archival_config_json IS NOT NULL
      `).get() as { count: number };
      if (Number(rows.count) !== 0) populated.push(name);
      continue;
    }
    const result = await store.db.prepare(`SELECT COUNT(*) AS count FROM "${name.replaceAll('"', '""')}"`).get() as { count: number };
    if (Number(result.count) !== 0) populated.push(name);
  }
  if (populated.length > 0) {
    throw new FileStoreMigrationTargetNotEmptyError(
      `The SQLite target contains data in ${populated.join(", ")}. Choose an empty SQLite database.`,
    );
  }
}

async function readYamlObject(path: string): Promise<Record<string, unknown>> {
  const content = await readFile(path, "utf8");
  let value: unknown;
  try {
    value = parseYaml(content);
  } catch (error) {
    throw new Error(`Unable to parse FileStore metadata '${path}': ${errorMessage(error)}`);
  }
  if (!isRecord(value)) throw new Error(`FileStore metadata '${path}' must contain a YAML object.`);
  return value;
}

async function readTextFiles(root: string): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  for (const path of await listFilesRecursively(root)) {
    result.set(relative(root, path).split(sep).join("/"), await readFile(path, "utf8"));
  }
  return result;
}

async function readMetricFiles(root: string): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>();
  for (const path of await listFilesRecursively(root)) {
    result.set(relative(root, path).split(sep).join("/"), (await readFile(path, "utf8")).split(/\r?\n/));
  }
  return result;
}

async function listFilesRecursively(root: string): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await readDirectory(root)) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) result.push(...await listFilesRecursively(path));
    else if (entry.isFile()) result.push(path);
  }
  return result.sort();
}

async function listSubdirectories(root: string): Promise<string[]> {
  return (await readDirectory(root)).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
}

async function listFiles(root: string): Promise<string[]> {
  return (await readDirectory(root)).filter((entry) => entry.isFile()).map((entry) => entry.name).sort();
}

async function readDirectory(root: string): Promise<Dirent[]> {
  try {
    return await readdir(root, { withFileTypes: true, encoding: "utf8" });
  } catch (error) {
    if (isMissingPath(error)) return [];
    throw error;
  }
}

async function awaitFileExists(path: string): Promise<boolean> {
  try {
    await readFile(path);
    return true;
  } catch (error) {
    if (isMissingPath(error)) return false;
    throw error;
  }
}

function parseMetricLine(line: string, key: string, runDirectory: string): { timestamp: number; value: number; isNan: boolean; step: number } {
  const [timestampRaw, valueRaw, stepRaw = "0"] = line.trim().split(/\s+/);
  const location = `metric '${key}' in '${runDirectory}'`;
  const timestamp = requiredInteger(timestampRaw, "timestamp", location);
  const value = Number(valueRaw);
  if (valueRaw === undefined || Number.isNaN(value) && valueRaw.toLowerCase() !== "nan") {
    throw new Error(`Malformed ${location}: '${line}'.`);
  }
  const isNan = Number.isNaN(value);
  const storedValue = isNan ? 0 : value === Number.POSITIVE_INFINITY ? MAX_FINITE_METRIC
    : value === Number.NEGATIVE_INFINITY ? -MAX_FINITE_METRIC : value;
  return { timestamp, value: storedValue, isNan, step: requiredInteger(stepRaw, "step", location) };
}

function parseLoggedModelMetricLine(
  line: string,
  key: string,
  modelDirectory: string,
): { timestamp: number; value: number; isNan: boolean; step: number; runId: string; datasetName: string | null; datasetDigest: string | null } {
  const values = line.trim().split(/\s+/);
  if (values.length !== 4 && values.length !== 6) {
    throw new Error(`Malformed logged model metric '${key}' in '${modelDirectory}': '${line}'.`);
  }
  const [, valueRaw, , runId] = values;
  if (runId === undefined || runId.length === 0) {
    throw new Error(`Logged model metric '${key}' in '${modelDirectory}' must reference a run.`);
  }
  const numericValue = Number(valueRaw);
  if (valueRaw === undefined || Number.isNaN(numericValue) && valueRaw.toLowerCase() !== "nan") {
    throw new Error(`Malformed logged model metric '${key}' in '${modelDirectory}': '${line}'.`);
  }
  const isNan = Number.isNaN(numericValue);
  const value = isNan ? 0 : numericValue === Number.POSITIVE_INFINITY ? MAX_FINITE_METRIC
    : numericValue === Number.NEGATIVE_INFINITY ? -MAX_FINITE_METRIC : numericValue;
  return {
    timestamp: requiredInteger(values[0], "timestamp", modelDirectory),
    value,
    isNan,
    step: requiredInteger(values[2], "step", modelDirectory),
    runId,
    datasetName: values.length === 6 ? values[4]! : null,
    datasetDigest: values.length === 6 ? values[5]! : null,
  };
}

function loggedModelStatusValue(value: unknown, path: string): string {
  if (typeof value === "number") {
    const status = new Map([[1, "LOGGED_MODEL_PENDING"], [2, "LOGGED_MODEL_READY"], [3, "LOGGED_MODEL_UPLOAD_FAILED"]]).get(value);
    if (status !== undefined) return status;
  }
  if (typeof value === "string" && ["LOGGED_MODEL_PENDING", "LOGGED_MODEL_READY", "LOGGED_MODEL_UPLOAD_FAILED"].includes(value)) {
    return value;
  }
  if (value === undefined) return "LOGGED_MODEL_PENDING";
  throw new Error(`Logged model status in '${path}' is not recognized.`);
}

function normalizeFileStoreTraceId(value: string, path: string): string {
  const normalized = value.trim().toLowerCase().startsWith("tr-")
    ? value.trim().toLowerCase()
    : `tr-${value.trim().toLowerCase()}`;
  if (!/^tr-[a-f0-9]{32}$/.test(normalized)) throw new Error(`Trace ID '${value}' in '${path}' is not valid.`);
  return normalized;
}

function traceTimestamp(metadata: Record<string, unknown>): number {
  const raw = metadata.timestamp_ms ?? metadata.request_time;
  if (typeof raw === "number") return requiredInteger(raw, "timestamp", "trace metadata");
  if (typeof raw === "string") {
    const timestamp = Date.parse(raw);
    return Number.isFinite(timestamp) ? timestamp : 0;
  }
  if (isRecord(raw) && raw.seconds !== undefined) {
    const seconds = Number(raw.seconds);
    const nanos = Number(raw.nanos ?? 0);
    if (Number.isFinite(seconds) && Number.isFinite(nanos)) return Math.trunc(seconds * 1000 + nanos / 1_000_000);
  }
  return 0;
}

function timestampText(value: unknown, fallbackMilliseconds: number): string {
  if (typeof value === "string" && value.length > 0) return value;
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
  if (isRecord(value) && value.seconds !== undefined) {
    const seconds = Number(value.seconds);
    const nanos = Number(value.nanos ?? 0);
    if (Number.isFinite(seconds) && Number.isFinite(nanos)) {
      const base = new Date(seconds * 1000).toISOString().replace(/\.\d{3}Z$/, "");
      const nanosText = String(Math.max(0, Math.min(999_999_999, Math.trunc(nanos)))).padStart(9, "0");
      return `${base}.${nanosText}Z`;
    }
  }
  return new Date(fallbackMilliseconds).toISOString();
}

function traceAssessmentSource(value: unknown, path: string): TraceAssessment["source"] {
  if (value === undefined) return { source_type: "CODE", source_id: "" };
  if (!isRecord(value) || typeof value.source_id !== "string"
    || (value.source_type !== "HUMAN" && value.source_type !== "LLM_JUDGE" && value.source_type !== "CODE")) {
    throw new Error(`Assessment source in '${path}' is not valid.`);
  }
  return { source_type: value.source_type, source_id: value.source_id };
}

function yamlValueAsString(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  return typeof value === "string" ? value : JSON.stringify(value);
}

function statusValue(value: unknown, path: string): string {
  if (typeof value === "number") {
    const status = new Map([[1, "RUNNING"], [2, "SCHEDULED"], [3, "FINISHED"], [4, "FAILED"], [5, "KILLED"]]).get(value);
    if (status !== undefined) return status;
  }
  if (typeof value === "string" && ["RUNNING", "SCHEDULED", "FINISHED", "FAILED", "KILLED"].includes(value)) {
    return value;
  }
  if (value === undefined) return "RUNNING";
  throw new Error(`Run status in '${path}' is not a recognized MLflow run status.`);
}

function lifecycleStageValue(value: unknown, inTrash: boolean, path: string): "active" | "deleted" {
  if (value === "active" || value === "deleted") return value;
  if (value === undefined) return inTrash ? "deleted" : "active";
  throw new Error(`Lifecycle stage in '${path}' must be 'active' or 'deleted'.`);
}

function requiredString(value: unknown, name: string, path: string): string {
  if (typeof value !== "string") throw new Error(`FileStore ${name} in '${path}' must be a string.`);
  return value;
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function stringValue(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function requiredInteger(value: unknown, name: string, path: string): number {
  const result = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(result)) throw new Error(`FileStore ${name} in '${path}' must be a safe integer.`);
  return result;
}

function optionalInteger(value: unknown, name: string, path: string): number | null {
  return value === null || value === undefined ? null : requiredInteger(value, name, path);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMissingPath(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
