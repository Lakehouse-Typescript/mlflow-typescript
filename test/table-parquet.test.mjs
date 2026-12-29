import assert from "node:assert/strict";
import test from "node:test";
import { readParquetLayout, writeParquet } from "parquet-typescript";
import {
  mergeMlflowTableRows, normalizeMlflowTableData, parseMlflowParquetTable, serializeMlflowParquetTable,
} from "../dist/table-artifacts.js";

test("Parquet artifacts preserve split table order, nullable columns, dates and exact IDs on append", async () => {
  const old = normalizeMlflowTableData([
    { id: 9007199254740993n, score: -0, when: new Date(-1), active: true, other: null, ["__proto__"]: "literal" },
    { id: -9223372036854775808n, score: 4294967296, when: null, active: false },
  ]);
  const table = mergeMlflowTableRows(old, normalizeMlflowTableData([{ score: 2.5, payload: { count: 7n } }]));
  const bytes = new Uint8Array(await serializeMlflowParquetTable(table));
  assert.equal((await readParquetLayout(bytes)).tree.children[1].element.type, "DOUBLE");
  const padded = new Uint8Array(bytes.length + 12);
  padded.set(bytes, 7);
  const decoded = await parseMlflowParquetTable(padded.subarray(7, 7 + bytes.length));
  assert.deepEqual(decoded.columns, table.columns);
  assert.deepEqual(decoded.rows, [
    { ...old.rows[0], payload: null },
    { ...old.rows[1], other: null, ["__proto__"]: null, payload: null },
    { id: null, score: 2.5, when: null, active: null, other: null, ["__proto__"]: null, payload: '{"count":"7"}' },
  ]);
  const roundTrip = await serializeMlflowParquetTable(decoded);
  assert.deepEqual(await parseMlflowParquetTable(new Uint8Array(roundTrip)), decoded);
});

test("Parquet dates, timestamps and raw integers stay distinct before the epoch", async () => {
  const bytes = writeParquet([
    { name: "day", type: "date" }, { name: "us", type: "timestamp" },
    { name: "ns", type: "timestamptz_ns" }, { name: "count", type: "long" },
  ], [{ day: -1, us: -1n, ns: -1000001n, count: -1n }]);
  const { rows } = await parseMlflowParquetTable(bytes);
  assert.deepEqual(rows, [{ day: new Date(-86400000), us: new Date(-1), ns: new Date(-2), count: -1n }]);
});

test("Empty Parquet tables keep their declared fields and reject missing schemas", async () => {
  const table = { columns: ["a", "b"], rows: [] };
  const bytes = await serializeMlflowParquetTable(table);
  assert.deepEqual(await parseMlflowParquetTable(new Uint8Array(bytes)), table);
  await assert.rejects(serializeMlflowParquetTable({ columns: [], rows: [] }), /at least one/);
  await assert.rejects(serializeMlflowParquetTable({ columns: ["d"], rows: [{ d: new Date(NaN) }] }), /invalid Date/);
});
