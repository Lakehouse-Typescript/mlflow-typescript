import { createHash } from "node:crypto";
import type { OtlpSpan, TraceAssessment } from "../types.js";
import type { MlflowDatabase } from "./database.js";
import { otlpAttributeValue } from "./otlp.js";

export function spanAttributeKeyHash(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

export function assessmentSearchValues(assessment: TraceAssessment): [string, string, number | null] {
  const kind = assessment.feedback !== undefined ? "feedback" : assessment.expectation !== undefined ? "expectation" : "issue";
  const value = assessment.feedback?.value ?? assessment.expectation?.value ?? assessment.issue ?? null;
  return [kind, JSON.stringify(value), typeof value === "number" && Number.isFinite(value) ? value : null];
}

export async function indexSpanAttributes(db: MlflowDatabase, traceId: string, span: OtlpSpan): Promise<void> {
  await db.prepare("DELETE FROM trace_span_search_attributes WHERE trace_id = ? AND span_id = ?").run(traceId, span.spanId);
  const attributes = new Map<string, unknown>();
  for (const entry of span.attributes) {
    const value = otlpAttributeValue(entry.value);
    if (value !== undefined) attributes.set(entry.key, value);
  }
  const entries = [...attributes];
  for (let offset = 0; offset < entries.length; offset += 100) {
    const batch = entries.slice(offset, offset + 100);
    const insert = db.prepare(`
      INSERT INTO trace_span_search_attributes (trace_id, span_id, key_hash, attribute_key, attribute_value)
      VALUES ${batch.map(() => "(?, ?, ?, ?, ?)").join(", ")}
    `);
    await insert.run(...batch.flatMap(([key, value]) => [
      traceId, span.spanId, spanAttributeKeyHash(key), key, typeof value === "string" ? value : JSON.stringify(value),
    ]));
  }
  await db.prepare("UPDATE trace_spans SET search_index_version = 1 WHERE trace_id = ? AND span_id = ?").run(traceId, span.spanId);
}

export async function initializeTraceSearchIndex(db: MlflowDatabase): Promise<void> {
  const text = db.dialect === "mssql" ? "NVARCHAR(MAX)" : "TEXT";
  const numeric = db.dialect === "mssql" ? "FLOAT" : "REAL";
  for (const [table, columns] of [
    ["trace_spans", [["search_index_version", "INTEGER NOT NULL DEFAULT 0"]]],
    ["trace_assessments", [["search_type", text], ["search_value_json", text], ["search_numeric_value", numeric]]],
  ] as const) {
    const existing = db.dialect === "sqlite"
      ? await db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>()
      : await db.prepare("SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ?").all<{ name: string }>(table);
    for (const [name, declaration] of columns) {
      if (existing.some((column) => column.name === name)) continue;
      try {
        await db.exec(`ALTER TABLE ${table} ADD ${db.dialect === "mssql" ? "" : "COLUMN "}${name} ${declaration}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!/duplicate column|already exists|specified more than once|column names in each table must be unique/i.test(message)) throw error;
      }
    }
  }
  while (true) {
    const rows = await db.prepare("SELECT trace_id, span_json FROM trace_spans WHERE search_index_version = 0 ORDER BY trace_id, span_id LIMIT 500").all<{ trace_id: string; span_json: string }>();
    if (rows.length === 0) break;
    const transaction = db.transaction(async () => {
      for (const row of rows) await indexSpanAttributes(db, row.trace_id, JSON.parse(row.span_json) as OtlpSpan);
    });
    await transaction();
  }
  while (true) {
    const rows = await db.prepare("SELECT assessment_id, assessment_json FROM trace_assessments WHERE search_type IS NULL ORDER BY assessment_id LIMIT 500").all<{ assessment_id: string; assessment_json: string }>();
    if (rows.length === 0) break;
    const transaction = db.transaction(async () => {
      for (const row of rows) {
        const values = assessmentSearchValues(JSON.parse(row.assessment_json) as TraceAssessment);
        await db.prepare("UPDATE trace_assessments SET search_type = ?, search_value_json = ?, search_numeric_value = ? WHERE assessment_id = ?").run(...values, row.assessment_id);
      }
    });
    await transaction();
  }
}
