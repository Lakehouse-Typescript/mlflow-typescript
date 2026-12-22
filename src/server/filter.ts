import { invalidParameter } from "./service-error.js";

export type SearchDomain = "experiment" | "run" | "registeredModel" | "modelVersion" | "loggedModel" | "evaluationDataset" | "skill" | "skillVersion";

export interface MetricDatasetFilter {
  datasetName: string;
  datasetDigest?: string;
}

export interface SqlFragment {
  sql: string;
  parameters: unknown[];
}

interface Condition {
  scope?: string;
  key: string;
  operator: string;
  value: string | number | boolean | string[] | null;
}

const FIELD_MAPS: Record<SearchDomain, Record<string, string>> = {
  experiment: {
    experiment_id: "e.experiment_id",
    name: "e.name",
    artifact_location: "e.artifact_location",
    lifecycle_stage: "e.lifecycle_stage",
    creation_time: "e.creation_time",
    last_update_time: "e.last_update_time",
  },
  run: {
    run_id: "r.run_id",
    run_name: "r.run_name",
    experiment_id: "r.experiment_id",
    user_id: "r.user_id",
    status: "r.status",
    start_time: "r.start_time",
    end_time: "r.end_time",
    artifact_uri: "r.artifact_uri",
    lifecycle_stage: "r.lifecycle_stage",
  },
  registeredModel: {
    name: "m.name",
    description: "m.description",
    creation_timestamp: "m.creation_timestamp",
    last_updated_timestamp: "m.last_updated_timestamp",
  },
  modelVersion: {
    name: "v.name",
    version: "v.version",
    version_number: "v.version",
    description: "v.description",
    source: "v.source",
    source_path: "v.source",
    run_id: "v.run_id",
    status: "v.status",
    current_stage: "v.current_stage",
    creation_timestamp: "v.creation_timestamp",
    last_updated_timestamp: "v.last_updated_timestamp",
  },
  loggedModel: {
    model_id: "m.model_id",
    experiment_id: "m.experiment_id",
    name: "m.name",
    creation_timestamp_ms: "m.creation_timestamp_ms",
    last_updated_timestamp_ms: "m.last_updated_timestamp_ms",
    artifact_uri: "m.artifact_uri",
    model_type: "m.model_type",
    source_run_id: "m.source_run_id",
    status: "m.status",
  },
  evaluationDataset: {
    dataset_id: "d.dataset_id",
    name: "d.name",
    digest: "d.digest",
    created_time: "d.created_time",
    last_update_time: "d.last_update_time",
    created_by: "d.created_by",
    last_updated_by: "d.last_updated_by",
  },
  skill: {
    name: "s.name",
    organization: "s.organization",
    description: "s.description",
    status: "s.status",
    source_type: "s.source_type",
    created_at: "s.created_at",
    last_updated_at: "s.last_updated_at",
  },
  skillVersion: {
    name: "v.name",
    organization: "v.organization",
    version: "v.version",
    source_type: "v.source_type",
    digest: "v.digest",
    status: "v.status",
    created_at: "v.created_at",
    last_updated_at: "v.last_updated_at",
  },
};

const CONDITION_PATTERN = /^(?:(attributes|metrics|params|tags)\s*\.\s*)?("(?:[^"]|"")*"|`(?:[^`]|``)*`|[A-Za-z_][A-Za-z0-9_.-]*)\s*(<=|>=|!=|=|<|>|ILIKE|LIKE)\s*(?:'((?:[^']|'')*)'|(-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)|([A-Za-z_][A-Za-z0-9_-]*))$/i;
const ORDER_PATTERN = /^(?:(attributes|metrics|params|tags)\s*\.\s*)?("(?:[^"]|"")*"|`(?:[^`]|``)*`|[A-Za-z_][A-Za-z0-9_.-]*)(?:\s+(ASC|DESC))?$/i;

const LIST_CONDITION_PATTERN = /^(?:(attributes|metrics|params|tags)\s*\.\s*)?("(?:[^"]|"")*"|\x60(?:[^\x60]|\x60\x60)*\x60|[A-Za-z_][A-Za-z0-9_.-]*)\s*(NOT\s+IN|IN)\s*\(([\s\S]*)\)$/i;
const NULL_CONDITION_PATTERN = /^(?:(attributes|metrics|params|tags)\s*\.\s*)?("(?:[^"]|"")*"|\x60(?:[^\x60]|\x60\x60)*\x60|[A-Za-z_][A-Za-z0-9_.-]*)\s*(IS\s+NOT\s+NULL|IS\s+NULL)$/i;
const LIST_FILTER_FIELDS: Partial<Record<SearchDomain, readonly string[]>> = {
  experiment: ["experiment_id"],
  run: ["run_id"],
  modelVersion: ["name", "run_id"],
};

export function compileFilter(domain: SearchDomain, filter: string | undefined, metricDatasets?: MetricDatasetFilter[]): SqlFragment {
  const conditions = filter === undefined || filter.trim().length === 0 ? [] : splitAnd(filter).map(parseCondition);
  const parameters: unknown[] = [];
  const fragments = conditions.map((condition) => compileCondition(domain, condition, parameters, metricDatasets));
  if (domain === "loggedModel" && metricDatasets !== undefined && metricDatasets.length > 0 && !conditions.some((condition) => condition.scope === "metrics")) {
    const datasetSql = compileMetricDatasetClause("fm", metricDatasets, parameters);
    fragments.push(`EXISTS (SELECT 1 FROM metrics fm WHERE fm.model_id = m.model_id${datasetSql})`);
  }
  if (fragments.length === 0) return { sql: "1 = 1", parameters };
  return { sql: fragments.join(" AND "), parameters };
}

export function compileOrderBy(domain: SearchDomain, orderBy: string[] | undefined, fallback: string): SqlFragment {
  if (orderBy === undefined || orderBy.length === 0) return { sql: fallback, parameters: [] };
  const parameters: unknown[] = [];
  const clauses = orderBy.map((entry) => {
    const match = ORDER_PATTERN.exec(entry.trim());
    if (match === null) throw invalidParameter(`Invalid order_by expression '${entry}'.`);
    const scope = match[1]?.toLowerCase();
    const key = unquoteIdentifier(match[2]!);
    const direction = match[3]?.toUpperCase() ?? "ASC";

    if (scope === "metrics" || scope === "params" || scope === "tags") {
      const metadata = metadataExpression(domain, scope);
      parameters.push(key, key);
      return `CASE WHEN ${metadata} IS NULL THEN 1 ELSE 0 END ASC, ${metadata} ${direction}`;
    }

    const field = FIELD_MAPS[domain][key];
    if (field === undefined || (domain === "modelVersion" && key === "source_path")) {
      throw invalidParameter(`Unknown order_by field '${entry}'.`);
    }
    return `CASE WHEN ${field} IS NULL THEN 1 ELSE 0 END ASC, ${field} ${direction}`;
  });

  return { sql: clauses.join(", "), parameters };
}

function splitAnd(source: string): string[] {
  const result: string[] = [];
  let start = 0;
  let quote: "'" | "\"" | "`" | undefined;

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]!;
    if (quote !== undefined) {
      if (character === quote) {
        if (source[index + 1] === quote && quote !== "'") index += 1;
        else if (quote === "'" && source[index + 1] === "'") index += 1;
        else quote = undefined;
      }
      continue;
    }
    if (character === "'" || character === "\"" || character === "`") {
      quote = character;
      continue;
    }
    if (
      source.slice(index, index + 3).toUpperCase() === "AND" &&
      (index === 0 || /\s/.test(source[index - 1]!)) &&
      (index + 3 === source.length || /\s/.test(source[index + 3]!))
    ) {
      result.push(source.slice(start, index).trim());
      index += 2;
      start = index + 1;
    }
  }

  result.push(source.slice(start).trim());
  if (result.some((part) => part.length === 0)) throw invalidParameter("Filter contains an empty condition.");
  return result;
}

function parseCondition(source: string): Condition {
  const listMatch = LIST_CONDITION_PATTERN.exec(source);
  if (listMatch !== null) {
    const scope = listMatch[1]?.toLowerCase();
    const condition: Condition = {
      key: unquoteIdentifier(listMatch[2]!),
      operator: listMatch[3]!.replace(/\s+/g, " ").toUpperCase(),
      value: parseQuotedStringList(listMatch[4]!),
    };
    if (scope !== undefined) condition.scope = scope;
    return condition;
  }

  const nullMatch = NULL_CONDITION_PATTERN.exec(source);
  if (nullMatch !== null) {
    const scope = nullMatch[1]?.toLowerCase();
    const condition: Condition = {
      key: unquoteIdentifier(nullMatch[2]!),
      operator: nullMatch[3]!.replace(/\s+/g, " ").toUpperCase(),
      value: null,
    };
    if (scope !== undefined) condition.scope = scope;
    return condition;
  }

  const match = CONDITION_PATTERN.exec(source);
  if (match === null) throw invalidParameter(`Invalid filter condition '${source}'.`);
  const scope = match[1]?.toLowerCase();
  const key = unquoteIdentifier(match[2]!);
  const operator = match[3]!.toUpperCase();
  const stringValue = match[4];
  const numberValue = match[5];
  const wordValue = match[6];
  let value: string | number | boolean;
  if (stringValue !== undefined) value = stringValue.replaceAll("''", "'");
  else if (numberValue !== undefined) value = Number(numberValue);
  else if (wordValue?.toLowerCase() === "true") value = true;
  else if (wordValue?.toLowerCase() === "false") value = false;
  else if (wordValue !== undefined) value = wordValue;
  else throw invalidParameter(`Filter condition '${source}' is missing a value.`);

  return scope === undefined ? { key, operator, value } : { scope, key, operator, value };
}

export function parseQuotedStringList(source: string): string[] {
  const values: string[] = [];
  let index = 0;
  const skipWhitespace = (): void => {
    while (index < source.length && /\s/.test(source[index]!)) index += 1;
  };

  skipWhitespace();
  while (index < source.length) {
    if (source[index] !== "'" && source[index] !== "\"") {
      throw invalidParameter("IN and NOT IN filters require quoted string values.");
    }
    const quote = source[index]!;
    index += 1;
    let value = "";
    let closed = false;
    while (index < source.length) {
      if (source[index] === quote) {
        if (source[index + 1] === quote) {
          value += quote;
          index += 2;
        } else {
          index += 1;
          closed = true;
          break;
        }
      } else if (source[index] === "\\" && source[index + 1] === quote) {
        value += quote;
        index += 2;
      } else {
        value += source[index]!;
        index += 1;
      }
    }
    if (!closed) throw invalidParameter("IN and NOT IN filters require closed quoted string values.");
    values.push(value);
    skipWhitespace();
    if (index === source.length) break;
    if (source[index] !== ",") throw invalidParameter("IN and NOT IN filters require comma-separated string values.");
    index += 1;
    skipWhitespace();
    if (index === source.length) break;
  }

  if (values.length === 0) throw invalidParameter("IN and NOT IN filters require a non-empty string list.");
  return values;
}

function compileCondition(domain: SearchDomain, condition: Condition, parameters: unknown[], metricDatasets?: MetricDatasetFilter[]): string {
  const scope = condition.scope;
  const operator = condition.operator === "ILIKE" ? "LIKE" : condition.operator;
  const insensitive = condition.operator === "ILIKE";

  if (condition.value === null) {
    const supported = (scope === "tags" && (domain === "run" || domain === "experiment"))
      || (scope === "params" && domain === "run");
    if (!supported || !["IS NULL", "IS NOT NULL"].includes(condition.operator)) {
      throw invalidParameter("IS NULL filters are supported for run params and tags, and experiment tags.");
    }
    const table = metadataTable(domain, scope as "params" | "tags");
    parameters.push(condition.key);
    const exists = "EXISTS (SELECT 1 FROM " + table + " ft WHERE " + metadataJoin(domain, "ft") + " AND ft.key = ?)";
    return condition.operator === "IS NULL" ? "NOT " + exists : exists;
  }

  if (Array.isArray(condition.value)) {
    const allowedFields = LIST_FILTER_FIELDS[domain] ?? [];
    const field = FIELD_MAPS[domain][condition.key];
    const allowedScope = scope === undefined || (scope === "attributes" && (domain === "experiment" || domain === "run"));
    if (!allowedScope || field === undefined || !allowedFields.includes(condition.key) ||
      !["IN", "NOT IN"].includes(condition.operator)) {
      throw invalidParameter("IN and NOT IN filters are supported only for experiment_id, run_id, and model-version name.");
    }
    parameters.push(...condition.value);
    return field + " " + condition.operator + " (" + condition.value.map(() => "?").join(", ") + ")";
  }

  if (scope === "metrics") {
    if ((domain !== "run" && domain !== "loggedModel") || typeof condition.value !== "number" || operator === "LIKE") {
      throw invalidParameter("Metric filters require a numeric comparison on runs or logged models.");
    }
    parameters.push(condition.key);
    if (domain === "run") {
      parameters.push(condition.value);
      return `(SELECT fm.value FROM metrics fm WHERE fm.run_id = r.run_id AND fm.key = ? ORDER BY fm.step DESC, fm.timestamp DESC, fm.value DESC, fm.metric_id DESC LIMIT 1) ${operator} ?`;
    }
    const datasetSql = compileMetricDatasetClause("fm", metricDatasets, parameters);
    parameters.push(condition.value);
    if (domain === "loggedModel") {
      return `(SELECT fm.value FROM metrics fm WHERE fm.model_id = m.model_id AND fm.key = ?${datasetSql} ORDER BY fm.step DESC, fm.timestamp DESC, COALESCE(fm.value, 0) DESC, fm.metric_id DESC LIMIT 1) ${operator} ?`;
    }
    return `EXISTS (SELECT 1 FROM metrics fm WHERE fm.model_id = m.model_id AND fm.key = ?${datasetSql} AND fm.value ${operator} ?)`;
  }

  if (scope === "params" || scope === "tags") {
    const table = metadataTable(domain, scope);
    parameters.push(condition.key, String(condition.value));
    const compare = operator === "=" || operator === "!=" || operator === "LIKE";
    if (!compare) throw invalidParameter(`${scope} filters support only =, !=, LIKE, and ILIKE.`);
    const comparedValue = insensitive ? "LOWER(ft.value)" : "ft.value";
    const comparisonParameter = insensitive ? "LOWER(?)" : "?";
    return `EXISTS (SELECT 1 FROM ${table} ft WHERE ${metadataJoin(domain, "ft")} AND ft.key = ? AND ${comparedValue} ${operator} ${comparisonParameter})`;
  }

  const field = FIELD_MAPS[domain][condition.key];
  if (field === undefined) throw invalidParameter(`Unknown ${domain} filter field '${condition.key}'.`);
  parameters.push(condition.value);
  const comparedField = insensitive ? `LOWER(${field})` : field;
  const comparisonParameter = insensitive ? "LOWER(?)" : "?";
  return `${comparedField} ${operator} ${comparisonParameter}`;
}

function metadataTable(domain: SearchDomain, scope: "params" | "tags"): string {
  if (scope === "params") {
    if (domain === "run") return "params";
    if (domain === "loggedModel") return "logged_model_params";
    throw invalidParameter("Parameter filters are available for runs and logged models.");
  }
  switch (domain) {
    case "experiment": return "experiment_tags";
    case "run": return "run_tags";
    case "registeredModel": return "registered_model_tags";
    case "modelVersion": return "model_version_tags";
    case "loggedModel": return "logged_model_tags";
    case "evaluationDataset": return "evaluation_dataset_tags";
    case "skill": return "skill_tags";
    case "skillVersion": return "skill_version_tags";
  }
}

function metadataOwnerColumn(domain: SearchDomain, scope: "params" | "tags"): string {
  if (scope === "params") return domain === "loggedModel" ? "model_id" : "run_id";
  switch (domain) {
    case "experiment": return "experiment_id";
    case "run": return "run_id";
    case "registeredModel": return "model_name";
    case "modelVersion": return "version_id";
    case "loggedModel": return "model_id";
    case "evaluationDataset": return "dataset_id";
    case "skill": return "name";
    case "skillVersion": return "name";
  }
}

function ownerExpression(domain: SearchDomain): string {
  switch (domain) {
    case "experiment": return "e.experiment_id";
    case "run": return "r.run_id";
    case "registeredModel": return "m.name";
    case "modelVersion": return "v.version_id";
    case "loggedModel": return "m.model_id";
    case "evaluationDataset": return "d.dataset_id";
    case "skill": return "s.name";
    case "skillVersion": return "v.name";
  }
}

function metadataJoin(domain: SearchDomain, alias: string): string {
  if (domain === "skill") {
    return `${alias}.workspace = s.workspace AND ${alias}.organization = s.organization AND ${alias}.name = s.name`;
  }
  if (domain === "skillVersion") {
    return `${alias}.workspace = v.workspace AND ${alias}.organization = v.organization AND ${alias}.name = v.name AND ${alias}.version = v.version`;
  }
  return `${alias}.${metadataOwnerColumn(domain, "tags")} = ${ownerExpression(domain)}`;
}

function metadataExpression(domain: SearchDomain, scope: "metrics" | "params" | "tags"): string {
  if (scope === "metrics") {
    if (domain === "run") return `(SELECT fm.value FROM metrics fm WHERE fm.run_id = r.run_id AND fm.key = ? ORDER BY fm.step DESC, fm.timestamp DESC, fm.value DESC, fm.metric_id DESC LIMIT 1)`;
    if (domain === "loggedModel") return `(SELECT fm.value FROM metrics fm WHERE fm.model_id = m.model_id AND fm.key = ? ORDER BY fm.step DESC, fm.timestamp DESC, COALESCE(fm.value, 0) DESC, fm.metric_id DESC LIMIT 1)`;
    throw invalidParameter("Metric ordering is available for runs and logged models.");
  }
  const table = metadataTable(domain, scope);
  return `(SELECT ft.value FROM ${table} ft WHERE ${metadataJoin(domain, "ft")} AND ft.key = ? LIMIT 1)`;
}

function compileMetricDatasetClause(alias: string, datasets: MetricDatasetFilter[] | undefined, parameters: unknown[]): string {
  if (datasets === undefined || datasets.length === 0) return "";
  const clauses = datasets.map((dataset) => {
    parameters.push(dataset.datasetName);
    if (dataset.datasetDigest === undefined) return `${alias}.dataset_name = ?`;
    parameters.push(dataset.datasetDigest);
    return `(${alias}.dataset_name = ? AND ${alias}.dataset_digest = ?)`;
  });
  return ` AND (${clauses.join(" OR ")})`;
}

function unquoteIdentifier(identifier: string): string {
  if (identifier.startsWith('"') && identifier.endsWith('"')) return identifier.slice(1, -1).replaceAll('""', '"');
  if (identifier.startsWith("`") && identifier.endsWith("`")) return identifier.slice(1, -1).replaceAll("``", "`");
  return identifier;
}
