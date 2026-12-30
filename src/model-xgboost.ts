import type { ModelInputs } from "./model-inputs.js";
import type { MlflowModelInputFormat, MlflowModelPredictor } from "./model-server.js";

export type XGBoostLoader = (
  data: Uint8Array, modelClass: string, inputNames?: readonly string[],
) => { predict(input: unknown): unknown };

function invalid(message: string) {
  return Object.assign(new TypeError(message), { statusCode: 400 });
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function split(names: unknown, rows: unknown) {
  if (!Array.isArray(rows) || !rows.every(Array.isArray)) throw invalid("Expected a matrix of XGBoost input rows.");
  if (names === undefined) return rows;
  if (!Array.isArray(names) || new Set(names).size !== names.length || rows.some((row) => row.length !== names.length)) {
    throw invalid("Expected one value for each distinct XGBoost input column.");
  }
  if (names.every((name, i) => name === i)) return rows;
  if (!names.every((name) => typeof name === "string")) throw invalid("Expected named columns or consecutive positions.");
  return { columns: Object.fromEntries(names.map((name, i) => [name, rows.map((row) => row[i])])) };
}

// Only Arrow tables come from the IPC decoder. Translate JSON objects to records or
// named columns so the model never interprets a feature called "shape" as a matrix.
function matrix(input: unknown, format: MlflowModelInputFormat, names: readonly string[] | undefined) {
  if (format === "arrow") return input;
  if (format === "csv" && Array.isArray(input)) return split(input[0], input.slice(1));
  if (format === "dataframe_split") {
    if (!record(input)) throw invalid("Expected a dataframe_split object.");
    return split(input.columns, input.data);
  }
  if (record(input)) {
    if (format === "inputs" && Object.values(input).every(Array.isArray)) return { columns: input };
    return [input];
  }
  if (Array.isArray(input)) {
    if (input.every(record) || input.every(Array.isArray)) return input;
    if (format === "inputs" && names?.length === 1) return { columns: { [names[0]!]: input } };
  }
  throw invalid("Expected XGBoost rows or named input columns.");
}

export function xgboostPredictor(
  loader: XGBoostLoader, data: Uint8Array, modelClass: string, schema: ModelInputs | undefined,
): MlflowModelPredictor {
  const names = schema?.kind === "columns" && schema.columns.every((column) => column.name !== undefined)
    ? schema.columns.map((column) => column.name!) : undefined;
  const model = loader(data, modelClass, names);
  if (typeof model?.predict !== "function") throw new TypeError("The XGBoost loader must return a model with predict().");
  return {
    predict(input, context) {
      try {
        return model.predict(matrix(input, context.inputFormat, names));
      } catch (error) {
        if (error instanceof Error && "code" in error && (error.code === "ERR_INVALID_DATA" || error.code === "ERR_FEATURE_MISMATCH")) {
          throw invalid(error.message);
        }
        throw error;
      }
    },
  };
}
