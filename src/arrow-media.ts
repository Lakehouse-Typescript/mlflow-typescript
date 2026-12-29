import type { RecordBatch, Table } from "arrow-typescript";

export const arrowStream = "application/vnd.apache.arrow.stream";
export const arrowFile = "application/vnd.apache.arrow.file";

// A downloaded artifact and the host may resolve separate copies of the Arrow package.
// The IPC writer checks table identity, so reuse the original batches in a local table.
export function localTable(value: Table | RecordBatch, LocalTable: typeof Table): Table | RecordBatch {
  if ("batches" in value && value.constructor !== LocalTable) {
    return new LocalTable(value.schema, value.batches, value.fileMetadata);
  }
  return value;
}
