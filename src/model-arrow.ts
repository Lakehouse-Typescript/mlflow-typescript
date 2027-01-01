import type { DataType, RecordBatch, Table } from "arrow-typescript";
import { selectModelColumns, type ModelInputs } from "./model-inputs.js";
import { arrowFile, localTable } from "./arrow-media.js";

const fileMagic = Buffer.from("ARROW1");

function invalid(message: string): Error {
  return Object.assign(new Error(message), { statusCode: 400 });
}

type RunEncoded = { readonly kind: "runEndEncoded"; readonly fields: readonly [unknown, { readonly type: DataType }] };

function valueKind(type: DataType | RunEncoded): string {
  if (typeof type === "string") return type;
  return type.kind === "runEndEncoded" ? valueKind(type.fields[1].type) : type.kind;
}

function validateColumn(table: Table, position: number, type: unknown): void {
  const { name, type: physical } = table.schema.fields[position]!;
  const expected = typeof type === "string" ? type : (type as { type: string }).type;
  const kind = valueKind(physical);
  if (kind === "null" || expected === "any") return;

  const integer = /^(?:u?int(?:8|16)|int32)$/.test(kind);
  const numeric = integer || kind === "uint32";
  const mismatch = () => invalid(`Arrow column '${name}' has type ${kind}. Expected ${expected}.`);
  switch (expected) {
    case "boolean": if (kind === "bool") return; break;
    case "string": if (["utf8", "utf8View", "largeUtf8"].includes(kind)) return; break;
    case "datetime": if (["date32", "date64", "timestamp"].includes(kind)) return; break;
    case "binary": if (["binary", "largeBinary", "binaryView", "fixedSizeBinary"].includes(kind)) return; break;
    case "integer": if (integer) return; break;
    case "long":
      if (numeric || kind === "int64") return;
      if (kind !== "uint64") break;
      for (const batch of table.batches) {
        for (const value of batch.columns[position]!) {
          if (typeof value === "bigint" && value > 0x7fff_ffff_ffff_ffffn) {
            throw invalid(`Arrow column '${name}' exceeds the signed 64-bit range.`);
          }
        }
      }
      return;
    case "float": case "double":
      if (numeric) return;
      if (!["float16", "float32", "float64"].includes(kind)) break;
      for (const batch of table.batches) {
        for (const value of batch.columns[position]!) {
          if (value !== null && !Number.isFinite(value)) throw invalid(`Arrow column '${name}' must contain finite numbers.`);
        }
      }
      return;
    default: throw invalid(`Arrow input requires a scalar or any signature for '${name}'.`);
  }
  throw mismatch();
}

function project(table: Table, schema: ModelInputs | undefined): Table {
  if (schema === undefined) return table;
  if (schema.kind !== "columns") throw invalid("Arrow input requires a column signature.");
  const names = table.schema.fields.map((field) => field.name);
  const selected = selectModelColumns(schema.columns, names);
  for (const { position, column } of selected) validateColumn(table, position, column.type);
  if (selected.length === names.length && selected.every(({ position }, i) => position === i)) return table;
  return table.select(selected.map(({ name }) => name));
}

interface ArrowInvocation {
  inputs: Table;
  encode(result: unknown): Uint8Array | undefined;
}

export async function arrowInvocation(
  body: unknown, mediaType: string, signature: ModelInputs | undefined, bodyLimit: number,
): Promise<ArrowInvocation> {
  if (!Buffer.isBuffer(body) || body.length === 0) throw invalid("Expected an Arrow IPC body.");
  const file = mediaType === arrowFile;
  if (file !== body.subarray(0, fileMagic.length).equals(fileMagic)) {
    throw invalid("Arrow IPC format does not match Content-Type.");
  }
  const arrow = await import("arrow-typescript").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
    throw Object.assign(new Error("Install arrow-typescript to serve Arrow IPC requests."), { statusCode: 415 });
  });
  let table: Table;
  try {
    table = arrow.tableFromIPC(body, { maxBodyBytes: bodyLimit, maxMetadataBytes: bodyLimit, maxDecodedBytes: bodyLimit });
  } catch {
    throw invalid("Expected a valid Arrow IPC payload within the configured body limit.");
  }

  return {
    inputs: project(table, signature),
    encode(result) {
      if (!result || typeof result !== "object" || !("getChildAt" in result)
        || typeof result.getChildAt !== "function" || !("schema" in result)) return;
      const output = localTable(result as Table | RecordBatch, arrow.Table);
      return arrow.tableToIPC(output, file ? "file" : "stream");
    },
  };
}
