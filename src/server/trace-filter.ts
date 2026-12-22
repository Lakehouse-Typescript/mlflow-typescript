import { invalidParameter } from "./service-error.js";
import { parseQuotedStringList, type SqlFragment } from "./filter.js";
import { spanAttributeKeyHash } from "./trace-search-index.js";

interface TraceCondition {
  scope?: string;
  key: string;
  operator: string;
  value?: string | number | boolean | string[];
}

const CONDITION_PATTERN = /^(?:(trace|attribute|attributes|tag|tags|metadata|request_metadata|span|feedback|expectation|issue)\s*\.\s*)?((?:attributes\.)?(?:"(?:[^"]|"")*"|`(?:[^`]|``)*`|[A-Za-z_][A-Za-z0-9_.-]*))\s*(IS\s+NOT\s+NULL|IS\s+NULL|NOT\s+IN|IN|RLIKE|ILIKE|LIKE|<=|>=|!=|=|<|>)\s*(.*?)$/i;
const ORDER_PATTERN = /^(?:(trace|attribute|attributes|tag|tags|metadata|request_metadata)\s*\.\s*)?("(?:[^"]|"")*"|`(?:[^`]|``)*`|[A-Za-z_][A-Za-z0-9_.-]*)(?:\s+(ASC|DESC))?$/i;

const TRACE_FIELDS: Record<string, string> = {
  trace_id: "t.trace_id",
  request_id: "t.trace_id",
  experiment_id: "t.experiment_id",
  client_request_id: "t.client_request_id",
  name: "t.name",
  status: "t.status",
  timestamp_ms: "t.timestamp_ms",
  timestamp: "t.timestamp_ms",
  execution_time_ms: "t.execution_time_ms",
  execution_time: "t.execution_time_ms",
  end_time_ms: "(t.timestamp_ms + COALESCE(t.execution_time_ms, 0))",
  end_time: "(t.timestamp_ms + COALESCE(t.execution_time_ms, 0))",
  run_id: "COALESCE(t.run_id, (SELECT run_meta.value FROM trace_metadata run_meta WHERE run_meta.trace_id = t.trace_id AND run_meta.key = 'run_id'))",
  request_preview: "t.request_preview",
  response_preview: "t.response_preview",
};

export function compileTraceFilter(filter: string | undefined, experimentIds?: readonly string[]): SqlFragment {
  if (filter === undefined || filter.trim().length === 0) return { sql: "1 = 1", parameters: [] };
  const parameters: unknown[] = [];
  const fragments: string[] = [];
  const spanFragments: string[] = [];
  const spanParameters: unknown[] = [];
  for (const source of splitAnd(filter)) {
    const condition = parseCondition(source);
    if (condition.scope === "span" || ((condition.scope === undefined || condition.scope === "trace") && condition.key === "text")) {
      spanFragments.push(compileSpanCondition(condition, spanParameters));
    } else {
      fragments.push(compileCondition(condition, parameters, experimentIds));
    }
  }
  if (spanFragments.length > 0) {
    fragments.push(`EXISTS (SELECT 1 FROM trace_spans ts WHERE ts.trace_id = t.trace_id AND ${spanFragments.join(" AND ")})`);
    parameters.push(...spanParameters);
  }
  return { sql: fragments.join(" AND "), parameters };
}

export function compileTraceOrderBy(orderBy: string[] | undefined): SqlFragment {
  if (orderBy === undefined || orderBy.length === 0) {
    return { sql: "t.timestamp_ms DESC, t.trace_id ASC", parameters: [] };
  }
  const parameters: unknown[] = [];
  const observed = new Set<string>();
  const clauses = orderBy.map((entry) => {
    const match = ORDER_PATTERN.exec(entry.trim());
    if (match === null) throw invalidParameter("Invalid trace order_by expression '" + entry + "'.");
    const scope = match[1]?.toLowerCase() ?? "trace";
    const key = unquoteIdentifier(match[2]!);
    const tag = scope === "tag" || scope === "tags";
    const metadata = scope === "metadata" || scope === "request_metadata";
    const field = tag || metadata
      ? `(SELECT tv.value FROM ${tag ? "trace_tags" : "trace_metadata"} tv WHERE tv.trace_id = t.trace_id AND tv.key = ?)`
      : Object.hasOwn(TRACE_FIELDS, key) ? TRACE_FIELDS[key] : undefined;
    if (field === undefined) throw invalidParameter("Unknown trace order_by field '" + entry + "'.");
    const identity = `${tag ? "tag" : metadata ? "metadata" : "trace"}.${key}`;
    if (observed.has(identity)) throw invalidParameter("Trace order_by fields must be unique.");
    observed.add(identity);
    const direction = match[3]?.toUpperCase() ?? "ASC";
    if (tag || metadata) {
      parameters.push(key, key);
      return `CASE WHEN ${field} IS NULL THEN 1 ELSE 0 END ASC, ${field} ${direction}`;
    }
    return `${field} ${direction}`;
  });
  if (!["timestamp", "timestamp_ms"].some((key) => observed.has(`trace.${key}`))) clauses.push("t.timestamp_ms DESC");
  if (!["request_id", "trace_id"].some((key) => observed.has(`trace.${key}`))) clauses.push("t.trace_id ASC");
  return { sql: clauses.join(", "), parameters };
}

function compileCondition(condition: TraceCondition, parameters: unknown[], experimentIds?: readonly string[]): string {
  const scope = condition.scope ?? "trace";
  if (scope === "trace" && condition.key === "name" && (condition.operator === "IN" || condition.operator === "NOT IN")) {
    throw invalidParameter("Trace name filters do not support IN or NOT IN.");
  }
  if (scope === "feedback" || scope === "expectation") {
    const { operator, value } = condition;
    parameters.push(scope, condition.key);
    const sourceScope = experimentIds === undefined ? "source_trace.experiment_id = t.experiment_id"
      : experimentIds.length === 0 ? "1 = 0" : `source_trace.experiment_id IN (${experimentIds.map(() => "?").join(", ")})`;
    if (experimentIds !== undefined) parameters.push(...experimentIds);
    const base = `ta.valid = 1 AND ta.search_type = ? AND ta.assessment_name = ? AND (
      ta.trace_id = t.trace_id OR (${sourceScope} AND ta.assessment_json LIKE '%"mlflow.trace.session":%' AND EXISTS (
        SELECT 1 FROM trace_metadata source_session JOIN trace_metadata target_session
          ON target_session.key = 'mlflow.trace.session' AND target_session.trace_id = t.trace_id
        WHERE source_session.trace_id = ta.trace_id AND source_session.key = 'mlflow.trace.session'
          AND source_session.value = target_session.value
      ))
    )`;
    const from = "FROM trace_assessments ta JOIN traces source_trace ON source_trace.trace_id = ta.trace_id";
    if (operator === "IS NULL" || operator === "IS NOT NULL") {
      return `${operator === "IS NULL" ? "NOT " : ""}EXISTS (SELECT 1 ${from} WHERE ${base})`;
    }
    let comparison: string;
    if (["<", "<=", ">", ">="].includes(operator)) {
      if (typeof value !== "number") throw invalidParameter("Assessment numeric comparisons require a number.");
      parameters.push(value);
      comparison = `ta.search_numeric_value ${operator} ?`;
    } else if (operator === "=" || operator === "!=") {
      if (typeof value !== "string") throw invalidParameter("Assessment equality filters require a quoted string.");
      parameters.push(value, JSON.stringify(value));
      comparison = operator === "="
        ? "(ta.search_value_json = ? OR ta.search_value_json = ?)"
        : "(ta.search_value_json != ? AND ta.search_value_json != ?)";
    } else {
      if (typeof value !== "string") throw invalidParameter("Assessment pattern filters require a string.");
      comparison = compareValue("ta.search_value_json", operator, value, parameters);
    }
    return `EXISTS (SELECT 1 ${from} WHERE ${base} AND ${comparison})`;
  }
  if (scope === "issue") {
    if (condition.key !== "id" || condition.operator !== "=" || typeof condition.value !== "string") {
      throw invalidParameter("Issue filters require issue.id = 'issue-id'.");
    }
    parameters.push(condition.value);
    return "EXISTS (SELECT 1 FROM trace_assessments ta WHERE ta.trace_id = t.trace_id AND ta.search_type = 'issue' AND ta.assessment_name = ?)";
  }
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
  if (["timestamp", "timestamp_ms", "execution_time", "execution_time_ms", "end_time", "end_time_ms"].includes(condition.key)) {
    if (typeof condition.value !== "number" || ["LIKE", "ILIKE", "RLIKE"].includes(condition.operator)) {
      throw invalidParameter("Trace time filters require a numeric comparison.");
    }
    parameters.push(condition.value);
    return field + " " + condition.operator + " ?";
  }
  if (Array.isArray(condition.value)) return compareList(field, condition.operator, condition.value, parameters);
  if (typeof condition.value !== "string") throw invalidParameter("Trace string filters require a quoted string value.");
  return compareValue(field, condition.operator, condition.value, parameters);
}

function compileSpanCondition(condition: TraceCondition, parameters: unknown[]): string {
  const { key, operator, value } = condition;
  if (key === "text" || key === "content") {
    if (!["LIKE", "ILIKE"].includes(operator) || typeof value !== "string") {
      throw invalidParameter("Span content filters require LIKE or ILIKE and a string.");
    }
    return compareValue("ts.span_json", operator, value, parameters);
  }
  if (key.startsWith("attributes.")) {
    const name = key.slice("attributes.".length);
    if (name.length === 0 || !["=", "!=", "LIKE", "ILIKE", "RLIKE", "IN", "NOT IN"].includes(operator)) {
      throw invalidParameter("Invalid span attribute filter.");
    }
    parameters.push(spanAttributeKeyHash(name));
    const comparison = Array.isArray(value) ? compareList("sa.attribute_value", operator, value, parameters)
      : typeof value === "string" ? compareValue("sa.attribute_value", operator, value, parameters)
        : (() => { throw invalidParameter("Span attribute filters require string values."); })();
    return `EXISTS (SELECT 1 FROM trace_span_search_attributes sa WHERE sa.trace_id = ts.trace_id AND sa.span_id = ts.span_id AND sa.key_hash = ? AND ${comparison})`;
  }
  const field = key === "name" ? "ts.name" : key === "type" ? "ts.span_type"
    : key === "status" ? "(CASE ts.status_code WHEN 1 THEN 'OK' WHEN 2 THEN 'ERROR' ELSE 'UNSET' END)" : undefined;
  if (field === undefined) throw invalidParameter("Unknown trace span filter field '" + key + "'.");
  if (Array.isArray(value)) return compareList(field, operator, value, parameters);
  if (typeof value !== "string") throw invalidParameter("Span filters require a string value.");
  return compareValue(field, operator, value, parameters);
}

function compareList(field: string, operator: string, values: string[], parameters: unknown[]): string {
  if (operator !== "IN" && operator !== "NOT IN") throw invalidParameter("Invalid trace list comparison.");
  parameters.push(...values);
  return `${field} ${operator} (${values.map(() => "?").join(", ")})`;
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
  const rawScope = match[1]?.toLowerCase();
  const scope = rawScope === "attribute" || rawScope === "attributes" ? "trace"
    : rawScope === "tags" ? "tag" : rawScope === "request_metadata" ? "metadata" : rawScope;
  const identifier = match[2]!;
  const key = identifier.startsWith("attributes.")
    ? "attributes." + unquoteIdentifier(identifier.slice("attributes.".length))
    : unquoteIdentifier(identifier);
  const operator = match[3]!.replace(/\s+/g, " ").toUpperCase();
  const sourceValue = match[4]!.trim();
  if (operator === "IS NULL" || operator === "IS NOT NULL") {
    if (sourceValue.length > 0) throw invalidParameter("IS NULL trace filters do not accept a comparison value.");
    return { ...(scope === undefined ? {} : { scope }), key, operator };
  }
  let value: string | number | boolean | string[];
  if (operator === "IN" || operator === "NOT IN") {
    if (!sourceValue.startsWith("(") || !sourceValue.endsWith(")")) throw invalidParameter("Trace IN filters require a parenthesized list.");
    value = parseQuotedStringList(sourceValue.slice(1, -1));
  } else if (/^'(?:[^']|'')*'$/.test(sourceValue)) value = sourceValue.slice(1, -1).replaceAll("''", "'");
  else if (/^"(?:[^"]|"")*"$/.test(sourceValue)) value = sourceValue.slice(1, -1).replaceAll('""', '"');
  else if (/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(sourceValue)) {
    value = Number(sourceValue);
    if (!Number.isFinite(value)) throw invalidParameter("Trace filter numeric values must be finite.");
  } else if (sourceValue.toLowerCase() === "true") value = true;
  else if (sourceValue.toLowerCase() === "false") value = false;
  else if (/^[A-Za-z_][A-Za-z0-9_-]*$/.test(sourceValue)) value = sourceValue;
  else throw invalidParameter("Trace filter condition '" + source + "' is missing a value.");
  return { ...(scope === undefined ? {} : { scope }), key, operator, value };
}

function unquoteIdentifier(value: string): string {
  if (value.startsWith("`") && value.endsWith("`")) return value.slice(1, -1).replaceAll("``", "`");
  if (value.startsWith('"') && value.endsWith('"')) return value.slice(1, -1).replaceAll('""', '"');
  return value;
}
