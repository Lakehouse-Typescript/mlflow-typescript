import { stringify as stringifyYaml } from "yaml";
import type { ColumnSource } from "hyparquet-writer";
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
  const columnData = table.columns.map((name) => makeParquetColumn(name, table.rows.map((row) => row[name])));
  const { parquetWriteBuffer } = await import("hyparquet-writer");
  return parquetWriteBuffer({ columnData });
}

export async function parseMlflowParquetTable(bytes: Uint8Array): Promise<MlflowTableRows> {
  const file = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const [{ parquetReadObjects, parquetMetadata, parquetSchema }, { compressors }] = await Promise.all([
    import("hyparquet"),
    import("hyparquet-compressors"),
  ]);
  const metadata = parquetMetadata(file);
  const columns = parquetSchema(metadata).children.map((column) => column.element.name);
  const rows = await parquetReadObjects({ file, metadata, compressors, rowFormat: "object" });
  return { columns, rows: rows.map((row) => ({ ...row })) };
}

function makeParquetColumn(name: string, values: unknown[]): ColumnSource {
  const presentValues = values.filter((value) => value !== null && value !== undefined);
  if (presentValues.length === 0) return { name, data: values.map(() => null), type: "STRING" };

  if (presentValues.every((value) => value instanceof Date)) {
    return { name, data: values.map((value) => value === null || value === undefined ? null : value as Date), type: "TIMESTAMP" };
  }
  if (presentValues.every((value) => typeof value === "string")) {
    return { name, data: values.map((value) => value === undefined ? null : value), type: "STRING" };
  }
  if (presentValues.every((value) => typeof value === "boolean")) {
    return { name, data: values.map((value) => value === undefined ? null : value), type: "BOOLEAN" };
  }
  if (presentValues.every((value) => typeof value === "number")) {
    return { name, data: values.map((value) => value === undefined ? null : value) };
  }
  if (presentValues.every((value) => typeof value === "bigint")) {
    return { name, data: values.map((value) => value === undefined ? null : value as bigint), type: "INT64" };
  }

  return {
    name,
    data: values.map((value) => value === null || value === undefined ? null : JSON.stringify(normalizeJsonValue(value))),
    type: "STRING",
  };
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
