import { validateModelTypeDefinition, validateModelValue } from "./model-parameters.js";

type InputFormat = "dataframe_split" | "dataframe_records" | "instances" | "inputs" | "raw" | "csv";
interface Column { name?: string; required: boolean; type: unknown }
interface Tensor { name?: string; dtype: string; shape: number[] }
export type ModelInputs = { kind: "columns"; columns: Column[] } | { kind: "tensors"; tensors: Tensor[] };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalid(message = "Input does not match the model signature."): Error & { statusCode: number } {
  return Object.assign(new Error(message), { statusCode: 400 });
}

export function parseModelInputs(signature: unknown): ModelInputs | undefined {
  if (!record(signature) || signature.inputs == null) return undefined;
  let specs: unknown = signature.inputs;
  if (typeof specs === "string") {
    try { specs = JSON.parse(specs) as unknown; }
    catch { throw new TypeError("MLmodel.signature.inputs must contain a JSON array."); }
  }
  if (!Array.isArray(specs) || specs.length === 0 || specs.some((spec) => !record(spec))) {
    throw new TypeError("MLmodel.signature.inputs must contain input specifications.");
  }
  const named = specs.filter((spec) => spec.name != null);
  if (named.some((spec) => typeof spec.name !== "string" || spec.name.length === 0)
    || (named.length !== 0 && named.length !== specs.length)
    || new Set(named.map((spec) => spec.name)).size !== named.length) {
    throw new TypeError("Model inputs must use unique names or be entirely unnamed.");
  }
  const tensors = specs.filter((spec) => spec.type === "tensor");
  if (tensors.length > 0) {
    if (tensors.length !== specs.length || (tensors.length > 1 && named.length === 0)) {
      throw new TypeError("Model inputs must use column specifications or named tensors.");
    }
    return { kind: "tensors", tensors: tensors.map((spec) => {
      const tensor = spec["tensor-spec"];
      if (!record(tensor) || typeof tensor.dtype !== "string" || !Array.isArray(tensor.shape)
        || tensor.shape.some((dim) => !Number.isSafeInteger(dim) || dim < -1)) {
        throw new TypeError("Invalid model tensor specification.");
      }
      return { ...(spec.name == null ? {} : { name: spec.name as string }), dtype: tensor.dtype, shape: tensor.shape as number[] };
    }) };
  }
  return { kind: "columns", columns: specs.map((spec) => {
    if (spec.required !== undefined && typeof spec.required !== "boolean") throw new TypeError("Invalid model input requirement.");
    const type = typeof spec.type === "string" ? spec : spec.type;
    try { validateModelTypeDefinition(type, String(spec.name ?? "input")); }
    catch (error) { throw new TypeError("Invalid model input type.", { cause: error }); }
    return { ...(spec.name == null ? {} : { name: spec.name as string }), required: spec.required !== false, type };
  }) };
}

export function selectModelColumns<T extends string | number>(columns: Column[], names: T[]) {
  const positions = new Map<string | number, number>();
  names.forEach((name, index) => positions.set(name, index));
  if (positions.size !== names.length) throw invalid("Input column names must be unique.");
  return columns.flatMap((column, index) => {
    const position = column.name === undefined ? index : positions.get(column.name);
    if (position === undefined || position >= names.length) {
      if (column.required) throw invalid(`Required model input '${column.name ?? index}' is missing.`);
      return [];
    }
    return [{ position, column, name: names[position]! }];
  });
}

export function applyModelInputs(schema: ModelInputs | undefined, input: unknown, format: InputFormat): unknown {
  if (schema === undefined) return input;
  if (schema.kind === "tensors") return validateTensors(schema.tensors, input, format);
  const columns = schema.columns;
  const named = columns[0]?.name !== undefined;

  const convert = (value: unknown, column: Column, name: string | number) => {
    const result = format === "raw" ? value : castScalarInput(value, column.type, format === "csv");
    validateModelValue(result, column.type, String(name), true);
    return result;
  };
  const project = (names: Array<string | number>, rows: unknown[][]): { names: Array<string | number>; rows: unknown[][] } => {
    if (rows.some((row) => !Array.isArray(row) || row.length !== names.length)) throw invalid();
    const selected = selectModelColumns(columns, names);
    const projected = rows.map((row) => selected.map(({ position, column, name }) =>
      convert(row[position], column, name)));
    return { names: selected.map((entry) => entry.name), rows: projected };
  };

  if (format === "dataframe_split") {
    if (!record(input) || !Array.isArray(input.data) || input.data.some((row) => !Array.isArray(row))) throw invalid();
    const rows = input.data as unknown[][];
    const names = Array.isArray(input.columns) ? input.columns : Array.from({ length: rows[0]?.length ?? 0 }, (_, i) => i);
    if (names.some((name) => typeof name !== "string" && typeof name !== "number")) throw invalid();
    const result = project(names as Array<string | number>, rows);
    return { ...input, columns: result.names, data: result.rows };
  }
  if (format === "csv") {
    if (!Array.isArray(input) || input.length === 0 || !Array.isArray(input[0])) throw invalid();
    const [header, ...rows] = input as string[][];
    const result = project(header!, rows);
    return [result.names, ...result.rows];
  }
  if (Array.isArray(input) && input.every(record)) {
    // A sparse record can introduce a column after the first row.
    const names = new Set<string>();
    const pending = named ? new Set(columns.map(({ name }) => name!)) : undefined;
    for (const row of input) {
      for (const key of Object.keys(row)) {
        if (!pending || pending.delete(key)) names.add(key);
      }
      if (pending ? pending.size === 0 : names.size >= columns.length) break;
    }
    const selected = selectModelColumns(columns, [...names]);
    return input.map((row) => Object.fromEntries(selected.map(({ column, name }) =>
      [name, convert(Object.hasOwn(row, name) ? row[name] : null, column, name)])));
  }
  if (format === "inputs" && named && columns.length === 1 && Array.isArray(input)) {
    const column = columns[0]!;
    return input.map((value) => {
      const converted = castScalarInput(value, column.type, false);
      validateModelValue(converted, column.type, column.name!, true);
      return converted;
    });
  }
  if (record(input)) {
    const names = Object.keys(input);
    const columnar = format !== "raw" && !columns.some((column) => isStructured(column.type))
      && names.every((name) => Array.isArray(input[name]));
    const count = columnar ? (input[names[0] ?? ""] as unknown[] | undefined)?.length ?? 0 : 1;
    if (columnar && names.some((name) => (input[name] as unknown[]).length !== count)) throw invalid();
    return Object.fromEntries(selectModelColumns(columns, names).map(({ column, name }) => {
      const value = input[name];
      return [name, columnar
        ? (value as unknown[]).map((item) => convert(item, column, name))
        : convert(value, column, name)];
    }));
  }
  if (!Array.isArray(input)) {
    const result = project([0], [[input]]);
    return result.rows[0]?.[0];
  }
  const matrix = input.every(Array.isArray);
  const rows = matrix ? input as unknown[][] : input.map((value) => [value]);
  const result = project(Array.from({ length: rows[0]?.length ?? 0 }, (_, i) => i), rows);
  return matrix ? result.rows : result.rows.map((row) => row[0]);
}

function isStructured(type: unknown): boolean {
  return record(type) && ["object", "array", "map", "any", "sparkml_vector"].includes(String(type.type));
}

function castScalarInput(value: unknown, type: unknown, csv: boolean): unknown {
  if (typeof value !== "string" || !record(type)) return value;
  if (csv && value.length === 0) return null;
  if (["integer", "long", "float", "double"].includes(String(type.type))
    && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : value;
  }
  if (type.type === "boolean" && /^(true|false)$/i.test(value)) return value.toLowerCase() === "true";
  return value;
}

function validateTensors(tensors: Tensor[], input: unknown, format: InputFormat): unknown {
  const named = tensors[0]?.name !== undefined;
  if ((format === "dataframe_records" || format === "instances") && Array.isArray(input) && input.every(record)) {
    const names = [...new Set(input.flatMap((row) => Object.keys(row)))];
    const rows = input.map((row) => names.map((name) => Object.hasOwn(row, name) ? row[name] : null));
    const projected = validateTensors(tensors, { columns: names, data: rows }, "dataframe_split") as {
      columns: string[]; data: unknown[][];
    };
    return projected.data.map((row) => Object.fromEntries(projected.columns.map((name, index) => [name, row[index]])));
  }
  if (format === "dataframe_split" || format === "csv") {
    let names: unknown[];
    let rows: unknown[][];
    if (format === "csv") {
      if (!Array.isArray(input) || !Array.isArray(input[0])) throw invalid();
      [names, ...rows] = input as unknown[][];
    } else {
      if (!record(input) || !Array.isArray(input.columns) || !Array.isArray(input.data) || input.data.some((row) => !Array.isArray(row))) throw invalid();
      names = input.columns;
      rows = input.data as unknown[][];
    }
    if (rows.some((row) => row.length !== names.length)) throw invalid();
    if (named) {
      const indices = tensors.map((tensor) => {
        const index = names.indexOf(tensor.name);
        if (index < 0) throw invalid(`Required model input '${tensor.name}' is missing.`);
        return index;
      });
      for (let i = 0; i < tensors.length; i++) {
        const tensor = tensors[i]!;
        const values = rows.map((row) => format === "csv" ? csvTensorValue(row[indices[i]!], tensor.dtype) : row[indices[i]!]);
        validateTensor(values, tensor);
      }
      const projected = rows.map((row) => indices.map((index, i) =>
        format === "csv" ? csvTensorValue(row[index], tensors[i]!.dtype) : row[index]));
      const projectedNames = indices.map((index) => names[index]);
      return format === "csv" ? [projectedNames, ...projected] : { ...(input as Record<string, unknown>), columns: projectedNames, data: projected };
    }
    const tensor = tensors[0]!;
    const converted = format === "csv" ? rows.map((row) => row.map((value) => csvTensorValue(value, tensor.dtype))) : rows;
    const singleColumn = names.length === 1 && (tensor.shape.length === 1 || converted.every((row) => Array.isArray(row[0])));
    validateTensor(singleColumn ? converted.map((row) => row[0]) : converted, tensor);
    return format === "csv" ? [names, ...converted] : input;
  }
  if (named) {
    if (tensors.length === 1 && Array.isArray(input)) {
      validateTensor(input, tensors[0]!);
      return input;
    }
    if (!record(input)) throw invalid("Named model tensors require an object.");
    return Object.fromEntries(tensors.map((tensor) => {
      if (!Object.hasOwn(input, tensor.name!)) throw invalid(`Required model input '${tensor.name}' is missing.`);
      validateTensor(input[tensor.name!], tensor);
      return [tensor.name!, input[tensor.name!]];
    }));
  }
  validateTensor(input, tensors[0]!);
  return input;
}

function csvTensorValue(value: unknown, dtype: string): unknown {
  if (typeof value !== "string") return value;
  if (/^(?:u?int|float|double|half)/i.test(dtype) && value.trim() !== "") return Number(value);
  if (/^bool/i.test(dtype) && /^(true|false)$/i.test(value)) return value.toLowerCase() === "true";
  return value;
}

function validateTensor(value: unknown, tensor: Tensor): void {
  const dtype = tensor.dtype.toLowerCase();
  const integer = /^(u?int)(8|16|32|64)$/.exec(dtype);
  const numeric = /^(float(16|32|64|128)?|double|half)$/.test(dtype);
  const boolean = /^(bool|bool_)$/.test(dtype);
  const string = /^(str\d*|str_|string|unicode|<u\d+|s\d+|bytes\d*|bytes_)$/i.test(dtype);
  const datetime = /^datetime64(?:\[[a-z0-9]+\])?$/.test(dtype);
  const duration = /^timedelta64(?:\[[a-z0-9]+\])?$/.test(dtype);
  if (!integer && !numeric && !boolean && !string && !datetime && !duration && dtype !== "object") throw invalid(`Unsupported tensor dtype '${tensor.dtype}'.`);
  const lengths = new Map<number, number>();
  const visit = (item: unknown, depth: number): void => {
    if (depth < tensor.shape.length) {
      if (!Array.isArray(item) || (tensor.shape[depth] !== -1 && item.length !== tensor.shape[depth])) throw invalid("Model tensor shape does not match.");
      if (lengths.has(depth) && lengths.get(depth) !== item.length) throw invalid("Model tensor shape does not match.");
      lengths.set(depth, item.length);
      for (const child of item) visit(child, depth + 1);
      return;
    }
    if (Array.isArray(item)) throw invalid("Model tensor shape does not match.");
    if (integer) {
      const bits = Number(integer[2]);
      const unsigned = integer[1] === "uint";
      const min = unsigned ? 0 : -(2 ** (bits - 1));
      const max = unsigned ? 2 ** bits - 1 : 2 ** (bits - 1) - 1;
      if (typeof item !== "number" || !Number.isSafeInteger(item) || item < min || item > max) throw invalid("Model tensor dtype does not match.");
    } else if ((numeric && (typeof item !== "number" || !Number.isFinite(item)))
      || (boolean && typeof item !== "boolean") || (string && typeof item !== "string")
      || (datetime && (typeof item !== "string" || (item !== "NaT" && !Number.isFinite(Date.parse(item)))))
      || (duration && (typeof item !== "number" || !Number.isSafeInteger(item)))) {
      throw invalid("Model tensor dtype does not match.");
    }
  };
  visit(value, 0);
}
