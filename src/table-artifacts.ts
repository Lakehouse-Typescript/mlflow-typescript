import { stringify as stringifyYaml } from "yaml";
import type { ParquetField } from "parquet-typescript";
import type { MlflowTableData, MlflowTableRows } from "./types.js";

export function serializeMlflowDictionary(
  dictionary: Readonly<Record<string, unknown>>,
  artifactFile: string,
): { body: string; contentType: string } {
  const extension = artifactFile.slice(artifactFile.lastIndexOf(".")).toLowerCase();
  if (extension === ".yml" || extension === ".yaml") {
    return { body: stringifyYaml(dictionary), contentType: "application/yaml" };
  }
  const body = JSON.stringify(dictionary, null, 2);
  if (body === undefined) throw new TypeError("dictionary must be JSON-serializable.");
  return { body, contentType: "application/json" };
}

export function normalizeMlflowTableData(data: MlflowTableData): MlflowTableRows {
  if (Array.isArray(data)) {
    const rows = data.map((row, index) => {
      if (!isRecord(row)) throw new TypeError(`Table row ${index} must be an object.`);
      return { ...row };
    });
    return { columns: collectColumns(rows), rows };
  }
  if (!isRecord(data)) throw new TypeError("Table data must be an object or an array of row objects.");

  const columns = Object.keys(data);
  if (columns.length === 0) return { columns: [], rows: [] };
  const values = columns.map((column) => data[column]);
  const arrayColumns = values.map(Array.isArray);
  if (arrayColumns.some(Boolean) && !arrayColumns.every(Boolean)) {
    throw new TypeError("Table data cannot mix column arrays and scalar values.");
  }
  if (!arrayColumns.some(Boolean)) return { columns, rows: [{ ...data }] };

  const columnValues = values as readonly unknown[][];
  const rowCount = columnValues[0]?.length ?? 0;
  for (let index = 1; index < columnValues.length; index += 1) {
    if (columnValues[index]?.length !== rowCount) {
      throw new TypeError("Table columns must all contain the same number of values.");
    }
  }
  const rows = Array.from({ length: rowCount }, (_unused, rowIndex) => Object.fromEntries(
    columns.map((column, columnIndex) => [column, columnValues[columnIndex]?.[rowIndex]]),
  ));
  return { columns, rows };
}

export function mergeMlflowTableRows(existing: MlflowTableRows, incoming: MlflowTableRows): MlflowTableRows {
  const columns = [...existing.columns, ...incoming.columns.filter((column) => !existing.columns.includes(column))];
  return { columns, rows: [...existing.rows, ...incoming.rows] };
}

export function serializeMlflowJsonTable(table: MlflowTableRows): string {
  const data = table.rows.map((row) => table.columns.map((column) => normalizeJsonValue(row[column])));
  return JSON.stringify({ columns: table.columns, data }, null, 2);
}

export function parseMlflowJsonTable(text: string): MlflowTableRows {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed) || !Array.isArray(parsed.columns) || !parsed.columns.every((column) => typeof column === "string") || !Array.isArray(parsed.data)) {
    throw new TypeError("Existing table artifact is not an MLflow split-orientation JSON table.");
  }
  const columns = parsed.columns as string[];
  const rows = parsed.data.map((row, rowIndex) => {
    if (!Array.isArray(row) || row.length !== columns.length) {
      throw new TypeError(`Existing table artifact row ${rowIndex} does not match its columns.`);
    }
    return Object.fromEntries(columns.map((column, index) => [column, row[index]]));
  });
  return { columns, rows };
}

export async function serializeMlflowParquetTable(table: MlflowTableRows): Promise<ArrayBuffer> {
  if (table.columns.length === 0) throw new TypeError("Parquet tables must contain at least one column.");
  const { writeParquet } = await import("parquet-typescript");
  const columns = table.columns.map((name) => inferParquetColumn(name, table.rows));
  const rows = table.rows.map((row) => Object.fromEntries(columns.map(({ field, json }) => {
    const { name, type } = field;
    const value = Object.hasOwn(row, name) ? row[name] : null;
    if (value == null) return [name, null];
    if (json) return [name, JSON.stringify(normalizeJsonValue(value))];
    if (type === "timestamptz" && value instanceof Date) {
      if (!Number.isFinite(value.valueOf())) throw new TypeError("Table values cannot contain an invalid Date.");
      return [name, BigInt(value.valueOf()) * 1000n];
    }
    return [name, value];
  })));
  const bytes = writeParquet(columns.map(({ field }) => field), rows, { compression: "snappy" });
  return bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? bytes.buffer : Uint8Array.from(bytes).buffer;
}

export async function parseMlflowParquetTable(bytes: Uint8Array): Promise<MlflowTableRows> {
  const { readParquetLayout, readParquet } = await import("parquet-typescript");
  const { tree } = await readParquetLayout(bytes);
  const columns = tree.children.map(({ element }) => element.name);
  const rows = await readParquet(bytes);
  for (const { element } of tree.children) {
    const { name, logical_type: logical, converted_type: converted } = element;
    if (logical?.type === "DATE" || converted === "DATE") {
      for (const row of rows) if (typeof row[name] === "number") row[name] = new Date(row[name] * 86400000);
    } else if (logical?.type === "TIMESTAMP" || converted === "TIMESTAMP_MILLIS" || converted === "TIMESTAMP_MICROS") {
      // The reader normalizes millisecond and microsecond columns to microseconds.
      const scale = logical?.type === "TIMESTAMP" && logical.unit === "NANOS" ? 1000000n : 1000n;
      for (const row of rows) {
        const value = row[name];
        if (typeof value === "bigint") row[name] = new Date(Number(value / scale - (value % scale < 0n ? 1n : 0n)));
      }
    }
  }
  return { columns, rows };
}

function inferParquetColumn(name: string, rows: MlflowTableRows["rows"]): { field: ParquetField; json: boolean } {
  let type: ParquetField["type"] | undefined;
  for (const row of rows) {
    const value = Object.hasOwn(row, name) ? row[name] : null;
    if (value == null) continue;
    const next = typeof value === "number"
      ? Number.isInteger(value) && value >= -2147483648 && value <= 2147483647 && !Object.is(value, -0) ? "int" : "double"
      : typeof value === "bigint" ? "long"
        : typeof value === "boolean" ? "boolean"
          : typeof value === "string" ? "string"
            : value instanceof Date ? "timestamptz" : undefined;
    if ((type === "int" && next === "double") || (type === "double" && next === "int")) {
      type = "double";
    } else if (!next || (type && type !== next)) {
      return { field: { name, type: "string" }, json: true };
    } else {
      type = next;
    }
  }
  return { field: { name, type: type ?? "string" }, json: false };
}

function collectColumns(rows: readonly Record<string, unknown>[]): string[] {
  const columns: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    for (const column of Object.keys(row)) {
      if (seen.has(column)) continue;
      seen.add(column);
      columns.push(column);
    }
  }
  return columns;
}

function normalizeJsonValue(value: unknown, ancestors = new Set<object>()): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "function" || typeof value === "symbol") {
    throw new TypeError("Table values must be JSON-serializable.");
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.valueOf())) throw new TypeError("Table values cannot contain an invalid Date.");
    return value.toISOString();
  }
  if (typeof value !== "object") return value;
  if (ancestors.has(value)) throw new TypeError("Table values cannot contain circular references.");
  ancestors.add(value);
  try {
    if (Array.isArray(value)) return value.map((entry) => normalizeJsonValue(entry, ancestors));
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, normalizeJsonValue(entry, ancestors)]));
  } finally {
    ancestors.delete(value);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
