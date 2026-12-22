import { isMap, parseDocument } from "yaml";
import type {
  MlflowDataFrameSplit,
  MlflowDataType,
  MlflowInputExample,
  MlflowModelColumnSpec,
  MlflowModelSchemaSpec,
  MlflowModelSchemaType,
  MlflowModelSignature,
  MlflowModelTensorSpec,
  MlflowParameterSpec,
} from "./types.js";

const dataTypes = new Set<MlflowDataType>([
  "boolean",
  "integer",
  "long",
  "float",
  "double",
  "string",
  "binary",
  "datetime",
]);

const standardInputExamplePaths = new Set(["input_example.json", "serving_input_example.json"]);

export interface SerializedMlflowSignature {
  inputs: string | null;
  outputs: string | null;
  params: string | null;
}

export interface PreparedMlflowInputExample {
  metadata: Record<string, unknown>;
  inputExampleJson: string;
  servingInputJson: string;
}

export interface PatchedMlflowModelFile {
  contents: string;
  obsoleteInputExamplePaths: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function json(value: unknown, label: string): string {
  try {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) throw new Error("value is not JSON serializable");
    return encoded;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new TypeError(`${label} must be JSON serializable: ${detail}`, { cause: error });
  }
}

function serializeNestedSchemaType(type: MlflowModelSchemaType, label: string): Record<string, unknown> {
  if (typeof type === "string") {
    if (!dataTypes.has(type)) throw new TypeError(`${label} has unsupported MLflow data type '${type}'.`);
    return { type };
  }
  return serializeSchemaType(type, label) as Record<string, unknown>;
}

function serializeSchemaType(type: MlflowModelSchemaType, label: string): string | Record<string, unknown> {
  if (typeof type === "string") {
    if (!dataTypes.has(type)) throw new TypeError(`${label} has unsupported MLflow data type '${type}'.`);
    return type;
  }

  if (!isRecord(type)) throw new TypeError(`${label} must be an MLflow schema type.`);
  const descriptor = type as unknown as Record<string, unknown>;
  if (typeof descriptor.type !== "string") {
    throw new TypeError(`${label} must be an MLflow data type or a structured MLflow schema type.`);
  }

  switch (descriptor.type) {
    case "array":
      if (!("items" in descriptor)) throw new TypeError(`${label} array types must include 'items'.`);
      return { type: "array", items: serializeNestedSchemaType(descriptor.items as MlflowModelSchemaType, `${label}.items`) };
    case "map":
      if (!("values" in descriptor)) throw new TypeError(`${label} map types must include 'values'.`);
      return { type: "map", values: serializeNestedSchemaType(descriptor.values as MlflowModelSchemaType, `${label}.values`) };
    case "object": {
      if (!isRecord(descriptor.properties) || Object.keys(descriptor.properties).length === 0) {
        throw new TypeError(`${label} object types must include at least one property.`);
      }
      const properties: Record<string, unknown> = {};
      for (const [name, property] of Object.entries(descriptor.properties)) {
        if (!name || !isRecord(property) || !("type" in property)) {
          throw new TypeError(`${label} object properties must have a name and type.`);
        }
        if (property.required !== undefined && typeof property.required !== "boolean") {
          throw new TypeError(`${label}.${name}.required must be a boolean.`);
        }
        properties[name] = {
          ...serializeNestedSchemaType(property.type as MlflowModelSchemaType, `${label}.${name}.type`),
          required: property.required ?? true,
        };
      }
      return { type: "object", properties };
    }
    case "any":
    case "sparkml_vector":
      return { type: descriptor.type };
    default:
      throw new TypeError(`${label} has unsupported MLflow schema type '${descriptor.type}'.`);
  }
}

function isTensorSpec(spec: MlflowModelSchemaSpec): spec is MlflowModelTensorSpec {
  return isRecord(spec) && "tensor-spec" in spec;
}

function validateSchemaName(name: unknown, label: string): void {
  if (name !== undefined && (typeof name !== "string" || name.length === 0)) {
    throw new TypeError(`${label}.name must be a non-empty string when provided.`);
  }
}

function serializeColumnSpec(spec: MlflowModelColumnSpec, index: number): Record<string, unknown> {
  const label = `signature column ${index}`;
  validateSchemaName(spec.name, label);
  if (spec.required !== undefined && typeof spec.required !== "boolean") {
    throw new TypeError(`${label}.required must be a boolean.`);
  }
  const type = serializeSchemaType(spec.type, `${label}.type`);
  return {
    ...(typeof type === "string" ? { type } : type),
    ...(spec.name === undefined ? {} : { name: spec.name }),
    required: spec.required ?? true,
  };
}

function serializeTensorSpec(spec: MlflowModelTensorSpec, index: number): Record<string, unknown> {
  const label = `signature tensor ${index}`;
  validateSchemaName(spec.name, label);
  if (!isRecord(spec["tensor-spec"]) || typeof spec["tensor-spec"].dtype !== "string" || !spec["tensor-spec"].dtype) {
    throw new TypeError(`${label} must define a tensor-spec with a dtype and shape.`);
  }
  const shape = spec["tensor-spec"].shape;
  if (!Array.isArray(shape) || shape.some((dimension) => !Number.isInteger(dimension) || dimension < -1)) {
    throw new TypeError(`${label}.tensor-spec.shape must contain integers greater than or equal to -1.`);
  }
  return {
    type: "tensor",
    "tensor-spec": { dtype: spec["tensor-spec"].dtype, shape },
    ...(spec.name === undefined ? {} : { name: spec.name }),
  };
}

function serializeSchema(specs: MlflowModelSchemaSpec[] | undefined, label: string): string | null {
  if (specs === undefined) return null;
  if (!Array.isArray(specs) || specs.length === 0) throw new TypeError(`${label} must contain at least one schema spec.`);
  if (specs.some((spec) => !isRecord(spec))) throw new TypeError(`${label} entries must be schema objects.`);

  const tensors = specs.map(isTensorSpec);
  if (tensors.some(Boolean) && !tensors.every(Boolean)) {
    throw new TypeError(`${label} cannot mix column and tensor specs.`);
  }

  const names = specs.map((spec) => spec.name);
  if (names.some((name) => name === undefined) && names.some((name) => name !== undefined)) {
    throw new TypeError(`${label} must use either all named specs or all unnamed specs.`);
  }
  if (new Set(names.filter((name): name is string => name !== undefined)).size !== names.filter((name) => name !== undefined).length) {
    throw new TypeError(`${label} spec names must be unique.`);
  }

  if (tensors.every(Boolean) && specs.length > 1 && names.some((name) => name === undefined)) {
    throw new TypeError(`${label} must name each tensor when it contains multiple tensors.`);
  }
  if (!tensors.some(Boolean) && names.every((name) => name === undefined) && specs.some((spec) => !isTensorSpec(spec) && spec.required === false)) {
    throw new TypeError(`${label} unnamed columns must all be required.`);
  }

  return json(specs.map((spec, index) => isTensorSpec(spec)
    ? serializeTensorSpec(spec, index)
    : serializeColumnSpec(spec, index)), label);
}

function serializeParameterSpec(spec: MlflowParameterSpec, index: number): Record<string, unknown> {
  const label = `signature parameter ${index}`;
  if (!isRecord(spec)) throw new TypeError(`${label} must be an object.`);
  if (!spec.name || typeof spec.name !== "string") throw new TypeError(`${label}.name must be a non-empty string.`);
  if (spec.default === undefined) throw new TypeError(`${label}.default must be provided.`);
  const shape = spec.shape ?? null;
  if (shape !== null && !(Array.isArray(shape) && shape.length === 1 && shape[0] === -1)) {
    throw new TypeError(`${label}.shape must be null or [-1].`);
  }
  if (spec.type === "binary") throw new TypeError(`${label} cannot use the binary data type.`);
  const serializedType = serializeSchemaType(spec.type, `${label}.type`);
  if (typeof serializedType === "string") {
    return { name: spec.name, default: spec.default, shape, type: serializedType };
  }
  if (serializedType.type !== "object") throw new TypeError(`${label}.type must be a data type or object schema.`);
  return { name: spec.name, default: spec.default, shape, ...serializedType };
}

export function serializeMlflowSignature(signature: MlflowModelSignature): SerializedMlflowSignature {
  if (typeof signature !== "object" || signature === null || Array.isArray(signature)) {
    throw new TypeError("signature must be an object.");
  }
  const modelSignature = signature as MlflowModelSignature;
  if (modelSignature.params !== undefined && !Array.isArray(modelSignature.params)) {
    throw new TypeError("signature.params must be an array.");
  }
  if (
    modelSignature.inputs === undefined &&
    modelSignature.outputs === undefined &&
    (modelSignature.params === undefined || modelSignature.params.length === 0)
  ) {
    throw new TypeError("signature must define inputs, outputs, or params.");
  }
  const parameterNames = (modelSignature.params ?? []).map((parameter) => {
    if (!isRecord(parameter) || typeof parameter.name !== "string") throw new TypeError("signature.params entries must have a name.");
    return parameter.name;
  });
  if (new Set(parameterNames).size !== parameterNames.length) throw new TypeError("signature parameter names must be unique.");
  return {
    inputs: serializeSchema(modelSignature.inputs, "signature.inputs"),
    outputs: serializeSchema(modelSignature.outputs, "signature.outputs"),
    params: modelSignature.params === undefined || modelSignature.params.length === 0
      ? null
      : json(modelSignature.params.map(serializeParameterSpec), "signature.params"),
  };
}

function validateDataFrameSplit(data: MlflowDataFrameSplit): void {
  if (!isRecord(data) || !Array.isArray(data.columns) || !Array.isArray(data.data)) {
    throw new TypeError("A dataframe input example must use split format with columns and data arrays.");
  }
  if (data.data.some((row) => !Array.isArray(row) || row.length !== data.columns.length)) {
    throw new TypeError("Every dataframe split row must contain one value for each column.");
  }
  if (data.index !== undefined && (!Array.isArray(data.index) || data.index.length !== data.data.length)) {
    throw new TypeError("A dataframe split index must contain one value for each row.");
  }
}

export function prepareMlflowInputExample(example: MlflowInputExample): PreparedMlflowInputExample {
  if (!isRecord(example) || (example.type !== "dataframe" && example.type !== "json_object" && example.type !== "ndarray")) {
    throw new TypeError("inputExample.type must be 'dataframe', 'json_object', or 'ndarray'.");
  }
  if (example.type === "dataframe") validateDataFrameSplit(example.data);
  if (example.params !== undefined && !isRecord(example.params)) {
    throw new TypeError("inputExample.params must be an object when provided.");
  }

  const metadata: Record<string, unknown> = {
    artifact_path: "input_example.json",
    serving_input_path: "serving_input_example.json",
    type: example.type,
  };
  if (example.type === "dataframe") metadata.pandas_orient = "split";
  if (example.params !== undefined) metadata.params = "true";

  const inputData = example.params === undefined ? example.data : { data: example.data, params: example.params };
  const servingInput = example.servingInput === undefined
    ? {
        ...(example.type === "dataframe" ? { dataframe_split: example.data } : { inputs: example.data }),
        ...(example.params === undefined ? {} : { params: example.params }),
      }
    : example.servingInput;

  return {
    metadata,
    inputExampleJson: json(inputData, "inputExample.data"),
    servingInputJson: JSON.stringify(JSON.parse(json(servingInput, "inputExample.servingInput")), null, 2),
  };
}

function existingExampleArtifactPaths(document: ReturnType<typeof parseDocument>): string[] {
  return ["artifact_path", "serving_input_path"].flatMap((field) => {
    const value = document.getIn(["saved_input_example_info", field]);
    return typeof value === "string" && standardInputExamplePaths.has(value) ? [value] : [];
  });
}

export function patchMlflowModelFile(
  contents: string,
  patch: {
    signature: SerializedMlflowSignature | null | undefined;
    inputExample: PreparedMlflowInputExample | null | undefined;
  },
): PatchedMlflowModelFile {
  const document = parseDocument(contents, { logLevel: "error" });
  if (document.errors.length > 0) {
    throw new TypeError(`MLmodel is not valid YAML: ${document.errors[0]?.message ?? "parse error"}.`);
  }
  if (!isMap(document.contents)) throw new TypeError("MLmodel must contain a YAML mapping at its root.");
  const flavors = document.get("flavors", true);
  if (flavors !== undefined && !isMap(flavors)) throw new TypeError("MLmodel.flavors must be a YAML mapping when present.");

  const previousExamplePaths = patch.inputExample === null ? existingExampleArtifactPaths(document) : [];
  if (patch.signature !== undefined) {
    if (patch.signature === null) document.delete("signature");
    else document.set("signature", patch.signature);
  }
  if (patch.inputExample !== undefined) {
    if (patch.inputExample === null) document.delete("saved_input_example_info");
    else document.set("saved_input_example_info", patch.inputExample.metadata);
  }

  return {
    contents: document.toString(),
    obsoleteInputExamplePaths: [...new Set(previousExamplePaths)],
  };
}
