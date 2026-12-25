import { createHash, randomBytes } from "node:crypto";
import type { MlflowClient } from "./client.js";
import type {
  MlflowEvaluateOptions,
  MlflowEvaluationPredictionContext,
  MlflowEvaluationDataset,
  MlflowEvaluationRecord,
  MlflowEvaluationResult,
  MlflowEvaluationRowResult,
  MlflowEvaluationScorerResult,
  MlflowEvaluateTracesOptions,
  MlflowTraceEvaluationRowResult,
  MlflowTraceEvaluationScorerContext,
  TraceAssessmentValue,
} from "./types.js";

interface PredictedRow {
  index: number;
  traceId: string;
  spanId: string;
  record: MlflowEvaluationRecord;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  outputs?: unknown;
  predictionError?: string;
}

interface NormalizedScore {
  value: TraceAssessmentValue;
  rationale?: string;
}

export async function evaluateMlflow(
  client: MlflowClient,
  options: MlflowEvaluateOptions,
  registeredDataset?: MlflowEvaluationDataset,
): Promise<MlflowEvaluationResult> {
  validateOptions(options);
  const records = snapshotRecords(options.data, options.predictFn !== undefined);
  const datasetName = options.datasetName?.trim() || registeredDataset?.name || "evaluation-dataset";
  const datasetDigest = registeredDataset?.digest ?? createHash("sha256").update(stableJson(records)).digest("hex");
  const maxConcurrency = Math.min(options.maxConcurrency ?? 5, records.length);
  const traceBatchSize = options.traceBatchSize ?? 100;

  return client.withRun(options.experimentId, async (run) => {
    await client.logInputs(run.info.run_id, {
      datasets: [{
        dataset: {
          name: datasetName,
          digest: datasetDigest,
          source_type: registeredDataset?.source_type ?? "IN_MEMORY",
          source: registeredDataset?.source ?? (registeredDataset === undefined
            ? `in-memory:${datasetDigest}`
            : `mlflow-dataset:${registeredDataset.dataset_id}`),
          ...(registeredDataset?.schema === undefined ? {} : { schema: registeredDataset.schema }),
          ...(registeredDataset?.profile === undefined ? {} : { profile: registeredDataset.profile }),
        },
        tags: [
          { key: "mlflow.data.context", value: "evaluation" },
          ...(registeredDataset === undefined ? [] : [{ key: "mlflow.dataset.id", value: registeredDataset.dataset_id }]),
        ],
      }],
    });

    const predictedRows = await mapConcurrent(records, maxConcurrency, async (record, index): Promise<PredictedRow> => {
      const traceId = randomBytes(16).toString("hex");
      const spanId = randomBytes(8).toString("hex");
      const startTimeUnixNano = (BigInt(Date.now()) * 1_000_000n).toString();
      let outputs: unknown;
      let predictionError: string | undefined;

      try {
        if (options.predictFn === undefined) {
          outputs = record.outputs;
        } else {
          const context: MlflowEvaluationPredictionContext = {
            index,
            traceId: `tr-${traceId}`,
            runId: run.info.run_id,
          };
          outputs = await options.predictFn(record.inputs, context);
        }
        if (outputs === undefined) throw new TypeError("The prediction output must be JSON serializable.");
        stableJson(outputs);
      } catch (error) {
        predictionError = errorMessage(error);
      }

      const endTimeUnixNano = (BigInt(Date.now()) * 1_000_000n).toString();
      return {
        index,
        traceId: `tr-${traceId}`,
        spanId,
        record,
        startTimeUnixNano,
        endTimeUnixNano,
        ...(predictionError === undefined ? { outputs } : { predictionError }),
      };
    });

    for (let offset = 0; offset < predictedRows.length; offset += traceBatchSize) {
      const batch = predictedRows.slice(offset, offset + traceBatchSize);
      await client.exportTraces(options.experimentId, JSON.stringify(createOtlpPayload(batch, registeredDataset?.dataset_id)), {
        runId: run.info.run_id,
        contentType: "application/json",
      });
    }

    const rows = await mapConcurrent(predictedRows, maxConcurrency, async (predicted): Promise<MlflowEvaluationRowResult> => {
      if (predicted.record.expectations !== undefined) {
        await client.createAssessment({
          trace_id: predicted.traceId,
          span_id: predicted.spanId,
          assessment_name: "expectations",
          source: { source_type: "CODE", source_id: "evaluation-dataset" },
          expectation: {
            serialized_value: {
              serialization_format: "JSON",
              value: stableJson(predicted.record.expectations),
            },
          },
        });
      }

      const scores: Record<string, TraceAssessmentValue> = Object.create(null) as Record<string, TraceAssessmentValue>;
      const scorerErrors: Record<string, string> = Object.create(null) as Record<string, string>;

      for (const scorer of options.scorers) {
        try {
          if (predicted.predictionError !== undefined) throw new PredictionError(predicted.predictionError);
          const context = {
            index: predicted.index,
            traceId: predicted.traceId,
            runId: run.info.run_id,
            inputs: predicted.record.inputs,
            outputs: predicted.outputs,
            row: predicted.record,
            ...(predicted.record.expectations === undefined ? {} : { expectations: predicted.record.expectations }),
          };
          const score = normalizeScore(await scorer.score(context));
          await client.createAssessment({
            trace_id: predicted.traceId,
            span_id: predicted.spanId,
            assessment_name: scorer.name,
            source: { source_type: "CODE", source_id: scorer.name },
            feedback: { value: score.value },
            ...(score.rationale === undefined ? {} : { rationale: score.rationale }),
          });
          scores[scorer.name] = score.value;
        } catch (error) {
          const message = errorMessage(error);
          const predictionFailed = error instanceof PredictionError;
          scorerErrors[scorer.name] = message;
          await client.createAssessment({
            trace_id: predicted.traceId,
            span_id: predicted.spanId,
            assessment_name: scorer.name,
            source: { source_type: "CODE", source_id: scorer.name },
            feedback: {
              value: null,
              error: {
                error_code: predictionFailed ? "PREDICTION_ERROR" : "SCORER_ERROR",
                error_message: message,
              },
            },
          });
        }
      }

      return {
        index: predicted.index,
        traceId: predicted.traceId,
        ...(predicted.record.datasetRecordId === undefined ? {} : { datasetRecordId: predicted.record.datasetRecordId }),
        inputs: predicted.record.inputs,
        ...(predicted.record.expectations === undefined ? {} : { expectations: predicted.record.expectations }),
        ...(predicted.predictionError === undefined ? { outputs: predicted.outputs } : { predictionError: predicted.predictionError }),
        scores,
        scorerErrors,
      };
    });

    const metrics = aggregateMetrics(rows, options.scorers.map((scorer) => scorer.name));
    for (const [key, value] of Object.entries(metrics)) {
      await client.logMetric(run.info.run_id, key, value, {
        datasetName,
        datasetDigest,
      });
    }

    const result: MlflowEvaluationResult = {
      runId: run.info.run_id,
      ...(registeredDataset === undefined ? {} : { datasetId: registeredDataset.dataset_id }),
      datasetName,
      datasetDigest,
      metrics,
      rows,
    };
    await client.uploadArtifact(run.info.run_id, "evaluation/results.json", JSON.stringify(result, null, 2), "application/json");
    return result;
  }, { runName: options.runName ?? "evaluation" });
}

export async function evaluateMlflowTraces(
  client: MlflowClient,
  options: MlflowEvaluateTracesOptions,
): Promise<MlflowTraceEvaluationRowResult[]> {
  validateTraceEvaluationOptions(options);
  const concurrency = Math.min(options.maxConcurrency ?? 5, options.traceIds.length);

  return mapConcurrent(options.traceIds, concurrency, async (traceId, index) => {
    const trace = await client.getTrace(traceId);
    const scores: Record<string, TraceAssessmentValue> = Object.create(null) as Record<string, TraceAssessmentValue>;
    const scorerErrors: Record<string, string> = Object.create(null) as Record<string, string>;

    for (const scorer of options.scorers) {
      try {
        const context: MlflowTraceEvaluationScorerContext = { index, traceId, trace };
        const score = normalizeScore(await scorer.score(context));
        await client.createAssessment({
          trace_id: traceId,
          assessment_name: scorer.name,
          source: { source_type: "CODE", source_id: scorer.name },
          feedback: { value: score.value },
          ...(score.rationale === undefined ? {} : { rationale: score.rationale }),
        });
        scores[scorer.name] = score.value;
      } catch (error) {
        const message = errorMessage(error);
        scorerErrors[scorer.name] = message;
        await client.createAssessment({
          trace_id: traceId,
          assessment_name: scorer.name,
          source: { source_type: "CODE", source_id: scorer.name },
          feedback: {
            value: null,
            error: { error_code: "SCORER_ERROR", error_message: message },
          },
        });
      }
    }

    return { index, traceId, scores, scorerErrors };
  });
}

function validateOptions(options: MlflowEvaluateOptions): void {
  if (options.experimentId.trim().length === 0) throw new TypeError("experimentId must not be empty.");
  if (!Array.isArray(options.data) || options.data.length === 0) throw new TypeError("Evaluation data must contain at least one row.");
  if (!Array.isArray(options.scorers) || options.scorers.length === 0) throw new TypeError("Evaluation requires at least one scorer.");
  if (options.datasetName !== undefined && options.datasetName.trim().length === 0) throw new TypeError("datasetName must not be empty.");
  if (options.runName !== undefined && options.runName.trim().length === 0) throw new TypeError("runName must not be empty.");
  if (options.maxConcurrency !== undefined && (!Number.isSafeInteger(options.maxConcurrency) || options.maxConcurrency < 1)) {
    throw new TypeError("maxConcurrency must be a positive safe integer.");
  }
  if (options.traceBatchSize !== undefined && (!Number.isSafeInteger(options.traceBatchSize) || options.traceBatchSize < 1 || options.traceBatchSize > 1000)) {
    throw new TypeError("traceBatchSize must be an integer from 1 to 1000.");
  }

  const scorerNames = new Set<string>();
  for (const scorer of options.scorers) {
    if (!/^[A-Za-z0-9_-]+$/.test(scorer.name)) {
      throw new TypeError("Scorer names must contain only letters, numbers, underscores, and hyphens.");
    }
    if (scorerNames.has(scorer.name)) throw new TypeError(`Scorer name '${scorer.name}' is duplicated.`);
    if (typeof scorer.score !== "function") throw new TypeError(`Scorer '${scorer.name}' must provide a score function.`);
    scorerNames.add(scorer.name);
  }
}

function validateTraceEvaluationOptions(options: MlflowEvaluateTracesOptions): void {
  if (!Array.isArray(options.traceIds) || options.traceIds.length === 0) {
    throw new TypeError("Trace evaluation requires at least one trace ID.");
  }
  const traceIds = new Set<string>();
  for (const traceId of options.traceIds) {
    if (typeof traceId !== "string" || traceId.trim().length === 0) {
      throw new TypeError("Trace IDs must be non-empty strings.");
    }
    if (traceIds.has(traceId)) throw new TypeError(`Trace ID '${traceId}' is duplicated.`);
    traceIds.add(traceId);
  }
  if (!Array.isArray(options.scorers) || options.scorers.length === 0) {
    throw new TypeError("Trace evaluation requires at least one scorer.");
  }
  if (options.maxConcurrency !== undefined && (!Number.isSafeInteger(options.maxConcurrency) || options.maxConcurrency < 1)) {
    throw new TypeError("maxConcurrency must be a positive safe integer.");
  }

  const scorerNames = new Set<string>();
  for (const scorer of options.scorers) {
    if (!/^[A-Za-z0-9_-]+$/.test(scorer.name)) {
      throw new TypeError("Scorer names must contain only letters, numbers, underscores, and hyphens.");
    }
    if (scorerNames.has(scorer.name)) throw new TypeError(`Scorer name '${scorer.name}' is duplicated.`);
    if (typeof scorer.score !== "function") throw new TypeError(`Scorer '${scorer.name}' must provide a score function.`);
    scorerNames.add(scorer.name);
  }
}

function snapshotRecords(data: readonly MlflowEvaluationRecord[], predictFnProvided: boolean): MlflowEvaluationRecord[] {
  const serialized = stableJson(data);
  const records = JSON.parse(serialized) as unknown;
  if (!Array.isArray(records)) throw new TypeError("Evaluation data must be an array.");
  for (const [index, row] of records.entries()) {
    if (!isRecord(row)) throw new TypeError(`Evaluation row ${index} must be an object.`);
    if (!isRecord(row.inputs)) throw new TypeError(`Evaluation row ${index} must provide inputs as an object.`);
    if (row.expectations !== undefined && !isRecord(row.expectations)) {
      throw new TypeError(`Evaluation row ${index} expectations must be an object.`);
    }
    if (row.datasetRecordId !== undefined && (typeof row.datasetRecordId !== "string" || row.datasetRecordId.trim().length === 0)) {
      throw new TypeError(`Evaluation row ${index} datasetRecordId must be a non-empty string when provided.`);
    }
    if (!predictFnProvided && !Object.hasOwn(row, "outputs")) {
      throw new TypeError(`Evaluation row ${index} must include outputs when predictFn is not provided.`);
    }
  }
  return records as MlflowEvaluationRecord[];
}

function createOtlpPayload(rows: PredictedRow[], datasetId?: string): Record<string, unknown> {
  return {
    resourceSpans: [{
      resource: {
        attributes: [{ key: "service.name", value: { stringValue: "mlflow-typescript-evaluation" } }],
      },
      scopeSpans: [{
        scope: { name: "mlflow-typescript", version: "0.2.0" },
        spans: rows.map((row) => ({
          traceId: row.traceId.slice(3),
          spanId: row.spanId,
          name: "evaluate",
          kind: 1,
          startTimeUnixNano: row.startTimeUnixNano,
          endTimeUnixNano: row.endTimeUnixNano,
          attributes: [
            { key: "mlflow.traceName", value: { stringValue: "evaluation" } },
            { key: "mlflow.spanInputs", value: { stringValue: stableJson(row.record.inputs) } },
            ...(datasetId === undefined ? [] : [{ key: "dataset_id", value: { stringValue: datasetId } }]),
            ...(row.record.datasetRecordId === undefined ? [] : [{ key: "dataset_record_id", value: { stringValue: row.record.datasetRecordId } }]),
            ...(row.outputs === undefined ? [] : [{ key: "mlflow.spanOutputs", value: { stringValue: stableJson(row.outputs) } }]),
            ...(row.predictionError === undefined ? [] : [
              { key: "error.type", value: { stringValue: "prediction_error" } },
              { key: "error.message", value: { stringValue: row.predictionError } },
            ]),
          ],
          status: row.predictionError === undefined
            ? { code: 1 }
            : { code: 2, message: row.predictionError },
        })),
      }],
    }],
  };
}

function aggregateMetrics(rows: MlflowEvaluationRowResult[], scorerNames: string[]): Record<string, number> {
  const metrics: Record<string, number> = Object.create(null) as Record<string, number>;
  for (const scorerName of scorerNames) {
    const values = rows.flatMap((row) => {
      const value = row.scores[scorerName];
      if (typeof value === "number") return [value];
      if (typeof value === "boolean") return [Number(value)];
      return [];
    });
    if (values.length === 0) continue;
    metrics[`evaluation.${scorerName}.mean`] = values.reduce((sum, value) => sum + value, 0) / values.length;
    metrics[`evaluation.${scorerName}.count`] = values.length;
  }
  return metrics;
}

export function normalizeScore(result: TraceAssessmentValue | MlflowEvaluationScorerResult): NormalizedScore {
  if (isMlflowEvaluationScorerResult(result)) {
    if (!isAssessmentValue(result.value)) throw new TypeError("Scorer result value must be a supported MLflow assessment value.");
    if (result.rationale !== undefined && typeof result.rationale !== "string") throw new TypeError("Scorer rationale must be a string.");
    return {
      value: result.value,
      ...(result.rationale === undefined ? {} : { rationale: result.rationale }),
    };
  }
  if (!isAssessmentValue(result)) throw new TypeError("Scorer result must be a supported MLflow assessment value.");
  return { value: result };
}

function isMlflowEvaluationScorerResult(value: unknown): value is { value: unknown; rationale?: unknown } {
  return typeof value === "object"
    && value !== null
    && !Array.isArray(value)
    && Object.hasOwn(value, "value")
    && Object.keys(value).every((key) => key === "value" || key === "rationale");
}

function isAssessmentValue(value: unknown, ancestors = new WeakSet<object>(), depth = 0): value is TraceAssessmentValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || depth > 100 || ancestors.has(value)) return false;

  ancestors.add(value);
  try {
    if (Array.isArray(value)) return value.every((item) => isAssessmentValue(item, ancestors, depth + 1));
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return false;
    return Object.values(value).every((item) => isAssessmentValue(item, ancestors, depth + 1));
  } finally {
    ancestors.delete(value);
  }
}

function stableJson(value: unknown): string {
  return JSON.stringify(toJsonValue(value, new WeakSet<object>()));
}

function toJsonValue(value: unknown, ancestors: WeakSet<object>): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Evaluation data must contain finite numbers.");
    return value;
  }
  if (Array.isArray(value)) {
    if (ancestors.has(value)) throw new TypeError("Evaluation data must not contain circular references.");
    ancestors.add(value);
    const result = value.map((item) => toJsonValue(item, ancestors));
    ancestors.delete(value);
    return result;
  }
  if (isRecord(value)) {
    if (ancestors.has(value)) throw new TypeError("Evaluation data must not contain circular references.");
    ancestors.add(value);
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) throw new TypeError("Evaluation data must not contain undefined values.");
      Object.defineProperty(result, key, {
        value: toJsonValue(value[key], ancestors),
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    ancestors.delete(value);
    return result;
  }
  throw new TypeError("Evaluation data and outputs must use JSON-compatible values.");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function mapConcurrent<T, R>(
  values: readonly T[],
  concurrency: number,
  work: (value: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (true) {
      const index = nextIndex++;
      if (index >= values.length) return;
      results[index] = await work(values[index]!, index);
    }
  });
  await Promise.all(workers);
  return results;
}

class PredictionError extends Error {}
