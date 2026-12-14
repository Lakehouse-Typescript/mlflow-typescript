import { invalidParameter } from "./service-error.js";
import type { SqlFragment } from "./filter.js";

interface TraceCondition {
  scope?: string;
  key: string;
  operator: string;
  value?: string | number | boolean;
}

const CONDITION_PATTERN = /^(?:(trace|tag|tags|metadata|span)\s*\.\s*)?("(?:[^"]|"")*"|`(?:[^`]|``)*`|[A-Za-z_][A-Za-z0-9_.-]*)\s*(IS\s+NOT\s+NULL|IS\s+NULL|RLIKE|ILIKE|LIKE|<=|>=|!=|=|<|>)\s*(?:'((?:[^']|'')*)'|"((?:[^"]|"")*)"|(-?(?:\d+(?:\.\d*)?|\.\d+))|([A-Za-z_][A-Za-z0-9_-]*))?$/i;
const ORDER_PATTERN = /^(?:trace\s*\.\s*)?("(?:[^"]|"")*"|`(?:[^`]|``)*`|[A-Za-z_][A-Za-z0-9_.-]*)(?:\s+(ASC|DESC))?$/i;

const TRACE_FIELDS: Record<string, string> = {
  trace_id: "t.trace_id",
  request_id: "t.trace_id",
  client_request_id: "t.client_request_id",
  name: "t.name",
  status: "t.status",
  timestamp_ms: "t.timestamp_ms",
  execution_time_ms: "t.execution_time_ms",
  end_time_ms: "(t.timestamp_ms + t.execution_time_ms)",
  run_id: "COALESCE(t.run_id, (SELECT run_meta.value FROM trace_metadata run_meta WHERE run_meta.trace_id = t.trace_id AND run_meta.key = 'run_id'))",
  request_preview: "t.request_preview",
  response_preview: "t.response_preview",
};

export function compileTraceFilter(filter: string | undefined): SqlFragment {
  if (filter === undefined || filter.trim().length === 0) return { sql: "1 = 1", parameters: [] };
  const parameters: unknown[] = [];
  const fragments = splitAnd(filter).map((source) => compileCondition(parseCondition(source), parameters));
  return { sql: fragments.join(" AND "), parameters };
}

export function compileTraceOrderBy(orderBy: string[] | undefined): SqlFragment {
  if (orderBy === undefined || orderBy.length === 0) {
    return { sql: "t.timestamp_ms DESC, t.trace_id ASC", parameters: [] };
  }
  const clauses = orderBy.map((entry) => {
    const match = ORDER_PATTERN.exec(entry.trim());
    if (match === null) throw invalidParameter("Invalid trace order_by expression '" + entry + "'.");
    const key = unquoteIdentifier(match[1]!);
    const field = Object.hasOwn(TRACE_FIELDS, key) ? TRACE_FIELDS[key] : undefined;
    if (field === undefined) throw invalidParameter("Unknown trace order_by field '" + entry + "'.");
    const direction = match[2]?.toUpperCase() ?? "ASC";
    return field + " " + direction;
  });
  return { sql: clauses.join(", "), parameters: [] };
}

function compileCondition(condition: TraceCondition, parameters: unknown[]): string {
  const scope = condition.scope ?? "trace";
  if (scope === "trace" && condition.key === "run_id" && condition.operator === "=") {
    if (typeof condition.value !== "string") throw invalidParameter("Trace run_id filters require a quoted string value.");
    const runField = TRACE_FIELDS.run_id!;
    parameters.push(condition.value, condition.value, condition.value);
    return `(${runField} = ? OR EXISTS (
      SELECT 1 FROM trace_metadata run_source
      WHERE run_source.trace_id = t.trace_id AND run_source.key = 'mlflow.sourceRun' AND run_source.value = ?
    ) OR EXISTS (
      SELECT 1 FROM entity_associations run_link
      WHERE run_link.source_type = 'trace' AND run_link.source_id = t.trace_id
        AND run_link.destination_type = 'run' AND run_link.destination_id = ?
    ))`;
  }
  if (scope === "trace" && condition.key === "prompt") {
    if (condition.operator !== "=") throw invalidParameter("Trace prompt filters support only the '=' operator.");
    if (typeof condition.value !== "string") throw invalidParameter("Trace prompt filters require a quoted name/version value.");
    const separator = condition.value.lastIndexOf("/");
    const name = condition.value.slice(0, separator);
    const version = condition.value.slice(separator + 1);
    if (separator < 1 || name.includes("/") || !/^[1-9]\d*$/.test(version) || !Number.isSafeInteger(Number(version))) {
      throw invalidParameter("Trace prompt filters must use the format 'name/version' with a positive integer version.");
    }
    parameters.push(condition.value);
    return `EXISTS (
      SELECT 1 FROM entity_associations prompt_link
      WHERE prompt_link.source_type = 'trace' AND prompt_link.source_id = t.trace_id
        AND prompt_link.destination_type = 'prompt_version' AND prompt_link.destination_id = ?
    )`;
  }
  if (scope === "tag" || scope === "tags" || scope === "metadata") {
    const table = scope === "metadata" ? "trace_metadata" : "trace_tags";
    const alias = scope === "metadata" ? "tm" : "tt";
    if (condition.operator === "IS NULL" || condition.operator === "IS NOT NULL") {
      parameters.push(condition.key);
      const exists = "EXISTS (SELECT 1 FROM " + table + " " + alias + " WHERE " + alias + ".trace_id = t.trace_id AND " + alias + ".key = ? )";
      return condition.operator === "IS NULL" ? "NOT " + exists : exists;
    }
    if (condition.value === undefined || typeof condition.value !== "string") {
      throw invalidParameter(scope + " filters require a quoted string value.");
    }
    const valueParameters: unknown[] = [];
    const comparedValue = compareValue(alias + ".value", condition.operator, condition.value, valueParameters);
    parameters.push(condition.key, ...valueParameters);
    return "EXISTS (SELECT 1 FROM " + table + " " + alias + " WHERE " + alias + ".trace_id = t.trace_id AND " + alias + ".key = ? AND " + comparedValue + ")";
  }

  if (scope === "span") {
    const spanField = condition.key === "name" ? "ts.name" : condition.key === "type" ? "ts.span_type" : undefined;
    if (spanField === undefined) throw invalidParameter("Unknown trace span filter field '" + condition.key + "'.");
    if (condition.value === undefined) {
      if (condition.operator !== "IS NULL" && condition.operator !== "IS NOT NULL") throw invalidParameter("Trace span filters require a comparison value.");
      const exists = "EXISTS (SELECT 1 FROM trace_spans ts WHERE ts.trace_id = t.trace_id AND " + spanField + " IS NOT NULL)";
      return condition.operator === "IS NULL" ? "NOT " + exists : exists;
    }
    if (typeof condition.value !== "string") throw invalidParameter("Trace span filters require a quoted string value.");
    const comparedValue = compareValue(spanField, condition.operator, condition.value, parameters);
    return "EXISTS (SELECT 1 FROM trace_spans ts WHERE ts.trace_id = t.trace_id AND " + comparedValue + ")";
  }

  const field = Object.hasOwn(TRACE_FIELDS, condition.key) ? TRACE_FIELDS[condition.key] : undefined;
  if (field === undefined && condition.key !== "text") {
    throw invalidParameter("Unknown trace filter field '" + condition.key + "'.");
  }
  if (condition.key === "text") {
    if (condition.operator !== "LIKE" || typeof condition.value !== "string") {
      throw invalidParameter("trace.text supports LIKE with a quoted string value.");
    }
    parameters.push(condition.value);
    return "EXISTS (SELECT 1 FROM trace_spans ts WHERE ts.trace_id = t.trace_id AND ts.span_json LIKE ? )";
  }
  if (field === undefined) throw invalidParameter("Unknown trace filter field '" + condition.key + "'.");
  if (condition.value === undefined) {
    if (condition.operator !== "IS NULL" && condition.operator !== "IS NOT NULL") throw invalidParameter("Trace filters require a comparison value.");
    return field + " " + condition.operator;
  }
  if (["timestamp_ms", "execution_time_ms", "end_time_ms"].includes(condition.key)) {
    if (typeof condition.value !== "number" || ["LIKE", "ILIKE", "RLIKE"].includes(condition.operator)) {
      throw invalidParameter("Trace time filters require a numeric comparison.");
    }
    parameters.push(condition.value);
    return field + " " + condition.operator + " ?";
  }
  if (typeof condition.value !== "string") throw invalidParameter("Trace string filters require a quoted string value.");
  return compareValue(field, condition.operator, condition.value, parameters);
}

function compareValue(field: string, operator: string, value: string, parameters: unknown[]): string {
  if (operator === "IS NULL" || operator === "IS NOT NULL") return field + " " + operator;
  if (operator === "RLIKE") {
    try {
      new RegExp(value);
    } catch {
      throw invalidParameter("Trace filter contains an invalid regular expression.");
    }
    parameters.push(value);
    return field + " REGEXP ?";
  }
  if (!["=", "!=", "LIKE", "ILIKE"].includes(operator)) {
    throw invalidParameter("Trace string filters support =, !=, LIKE, ILIKE, and RLIKE.");
  }
  parameters.push(value);
  if (operator === "ILIKE") return "LOWER(" + field + ") LIKE LOWER(?)";
  return field + " " + operator + " ?";
}

function splitAnd(source: string): string[] {
  const result: string[] = [];
  let start = 0;
  let quote: "'" | "\"" | "`" | undefined;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]!;
    if (quote !== undefined) {
      if (character === quote) {
        if (source[index + 1] === quote) index += 1;
        else quote = undefined;
      }
      continue;
    }
    if (character === "'" || character === "\"" || character === "`") {
      quote = character;
      continue;
    }
    if (source.slice(index, index + 3).toUpperCase() === "AND" &&
      (index === 0 || /\s/.test(source[index - 1]!)) &&
      (index + 3 === source.length || /\s/.test(source[index + 3]!))) {
      result.push(source.slice(start, index).trim());
      index += 2;
      start = index + 1;
    }
  }
  result.push(source.slice(start).trim());
  if (result.some((item) => item.length === 0)) throw invalidParameter("Trace filter contains an empty condition.");
  return result;
}

function parseCondition(source: string): TraceCondition {
  const match = CONDITION_PATTERN.exec(source);
  if (match === null) throw invalidParameter("Invalid trace filter condition '" + source + "'.");
  const scope = match[1]?.toLowerCase();
  const key = unquoteIdentifier(match[2]!);
  const operator = match[3]!.replace(/\s+/g, " ").toUpperCase();
  if (operator === "IS NULL" || operator === "IS NOT NULL") {
    if (match[4] !== undefined || match[5] !== undefined || match[6] !== undefined || match[7] !== undefined || match[8] !== undefined) {
      throw invalidParameter("IS NULL trace filters do not accept a comparison value.");
    }
    return { ...(scope === undefined ? {} : { scope }), key, operator };
  }
  const singleQuoted = match[4];
  const doubleQuoted = match[5];
  const numberValue = match[6];
  const wordValue = match[7];
  let value: string | number | boolean;
  if (singleQuoted !== undefined) value = singleQuoted.replaceAll("''", "'");
  else if (doubleQuoted !== undefined) value = doubleQuoted.replaceAll('""', '"');
  else if (numberValue !== undefined) {
    value = Number(numberValue);
    if (!Number.isFinite(value)) throw invalidParameter("Trace filter numeric values must be finite.");
  } else if (wordValue?.toLowerCase() === "true") value = true;
  else if (wordValue?.toLowerCase() === "false") value = false;
  else if (wordValue !== undefined) value = wordValue;
  else throw invalidParameter("Trace filter condition '" + source + "' is missing a value.");
  return { ...(scope === undefined ? {} : { scope }), key, operator, value };
}

function unquoteIdentifier(value: string): string {
  if (value.startsWith("`") && value.endsWith("`")) return value.slice(1, -1).replaceAll("``", "`");
  if (value.startsWith('"') && value.endsWith('"')) return value.slice(1, -1).replaceAll('""', '"');
  return value;
}
