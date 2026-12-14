import type { MlflowMcpStatus, MlflowMcpTransportType } from "../types.js";
import { invalidParameter } from "./service-error.js";

export interface MlflowSemanticVersion {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
  build: string[];
}

const statusTransitions: Record<MlflowMcpStatus, readonly MlflowMcpStatus[]> = {
  draft: ["active", "deleted"],
  active: ["draft", "deprecated"],
  deprecated: ["active", "deleted"],
  deleted: [],
};

export type McpRegistrySearchDomain = "server" | "version" | "endpoint";

export interface McpSqlFragment {
  sql: string;
  parameters: unknown[];
}

interface McpFilterCondition {
  field: string;
  operator: string;
  values: string[];
  isTag: boolean;
}

const numericMcpFields: Record<McpRegistrySearchDomain, readonly string[]> = {
  server: ["created_at", "last_updated_at"],
  version: ["created_at", "last_updated_at"],
  endpoint: ["created_at", "last_updated_at"],
};

const mcpFilterFields: Record<McpRegistrySearchDomain, Record<string, string>> = {
  server: {
    name: "s.name",
    display_name: "s.display_name",
    status: mcpResolvedStatusExpression("s.workspace", "s.name"),
    has_access_endpoints: `EXISTS (SELECT 1 FROM mcp_access_endpoints e JOIN mcp_server_versions ev ON ev.workspace = e.workspace AND ev.name = e.server_name AND ev.version = ${mcpResolvedEndpointVersionExpression("e")} AND ev.status <> 'deleted' WHERE e.workspace = s.workspace AND e.server_name = s.name)`,
    created_at: "s.created_at",
    last_updated_at: "s.last_updated_at",
  },
  version: {
    name: "v.name",
    version: "v.version",
    status: "v.status",
    created_at: "v.created_at",
    last_updated_at: "v.last_updated_at",
  },
  endpoint: {
    id: "e.id",
    server_name: "e.server_name",
    transport_type: "e.transport_type",
    status: "ev.status",
    created_at: "e.created_at",
    last_updated_at: "e.last_updated_at",
  },
};

const mcpOrderFields: Record<McpRegistrySearchDomain, Record<string, string>> = {
  server: { name: "s.name", created_at: "s.created_at", last_updated_at: "s.last_updated_at" },
  version: {
    created_at: "v.created_at",
    last_updated_at: "v.last_updated_at",
  },
  endpoint: {
    id: "e.id",
    server_name: "e.server_name",
    created_at: "e.created_at",
    last_updated_at: "e.last_updated_at",
  },
};

export function validateMcpServerName(name: string): string {
  const [namespace, slug, ...extra] = name.split("/");
  const namespacePattern = /^[a-zA-Z0-9][a-zA-Z0-9.-]*[a-zA-Z0-9]$/;
  const slugPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]*[a-zA-Z0-9]$/;
  if (
    extra.length > 0 || namespace === undefined || slug === undefined ||
    !namespacePattern.test(namespace) || !slugPattern.test(slug) ||
    ["aliases", "endpoints", "tags", "versions"].includes(slug)
  ) {
    throw invalidParameter("Invalid MCP server name. Expected '<reverse-dns namespace>/<server slug>' such as 'com.example/server-name'.");
  }
  return name;
}

export function parseMcpSemanticVersion(value: unknown): MlflowSemanticVersion {
  if (typeof value !== "string" || value.length === 0 || value.length > 128) {
    throw invalidParameter("'server_json.version' must be a semantic version string.");
  }
  const match = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-((?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(value);
  if (match === null) throw invalidParameter(`Invalid semantic version '${value}'.`);
  const prerelease = match[4]?.split(".") ?? [];
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if ([major, minor, patch].some((component) => !Number.isSafeInteger(component) || component > 2_147_483_647)) {
    throw invalidParameter(`Invalid semantic version '${value}': numeric components must be at most 2147483647.`);
  }
  return { major, minor, patch, prerelease, build: match[5]?.split(".") ?? [] };
}

export function compareMcpSemanticVersions(left: string, right: string): number {
  const a = parseMcpSemanticVersion(left);
  const b = parseMcpSemanticVersion(right);
  for (const key of ["major", "minor", "patch"] as const) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  }
  if (a.prerelease.length === 0 || b.prerelease.length === 0) {
    if (a.prerelease.length !== b.prerelease.length) return a.prerelease.length === 0 ? 1 : -1;
    return 0;
  }
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = a.prerelease[index];
    const rightPart = b.prerelease[index];
    if (leftPart === undefined || rightPart === undefined) {
      if (leftPart !== rightPart) return leftPart === undefined ? -1 : 1;
      continue;
    }
    const leftNumeric = /^\d+$/.test(leftPart);
    const rightNumeric = /^\d+$/.test(rightPart);
    if (leftNumeric && rightNumeric) {
      const leftNumber = BigInt(leftPart);
      const rightNumber = BigInt(rightPart);
      if (leftNumber !== rightNumber) return leftNumber < rightNumber ? -1 : 1;
    } else if (leftNumeric !== rightNumeric) {
      return leftNumeric ? -1 : 1;
    } else if (leftPart !== rightPart) {
      return leftPart < rightPart ? -1 : 1;
    }
  }
  return 0;
}

export function encodeMcpPrereleaseSortKey(version: MlflowSemanticVersion): string {
  if (version.prerelease.length === 0) return "2";
  return version.prerelease.map((identifier) => {
    if (/^\d+$/.test(identifier)) return `0${String(identifier.length).padStart(3, "0")}${identifier}`;
    return `1${[...identifier].map((character) => String(character.charCodeAt(0)).padStart(3, "0")).join("")}000`;
  }).join("");
}

export function validateMcpStatus(value: unknown): MlflowMcpStatus {
  if (typeof value !== "string" || !["draft", "active", "deprecated", "deleted"].includes(value)) {
    throw invalidParameter("MCP status must be draft, active, deprecated, or deleted.");
  }
  return value as MlflowMcpStatus;
}

export function validateMcpInitialStatus(value: unknown): MlflowMcpStatus {
  const status = value === undefined || value === null ? "draft" : validateMcpStatus(value);
  if (status === "deleted") throw invalidParameter("A new MCP server version cannot have status 'deleted'.");
  return status;
}

export function validateMcpStatusTransition(current: MlflowMcpStatus, next: MlflowMcpStatus): void {
  if (!statusTransitions[current].includes(next)) {
    throw invalidParameter(`Invalid status transition from '${current}' to '${next}'. Allowed transitions: ${statusTransitions[current].join(", ") || "none"}.`);
  }
}

export function validateMcpTransportType(value: unknown): MlflowMcpTransportType {
  if (value === undefined || value === null) return "streamable-http";
  if (value !== "streamable-http" && value !== "sse") {
    throw invalidParameter("MCP transport_type must be 'streamable-http' or 'sse'.");
  }
  return value;
}

export function validateMcpEndpointUrl(value: string): string {
  if (value.trim().length === 0) throw invalidParameter("MCP access endpoint url cannot be empty or just whitespace.");
  return value;
}

export function mcpLatestVersionExpression(workspaceExpression: string, nameExpression: string): string {
  return `(SELECT latest.version FROM mcp_server_versions latest WHERE latest.workspace = ${workspaceExpression} AND latest.name = ${nameExpression} AND latest.status <> 'deleted' ORDER BY CASE WHEN latest.status = 'active' THEN 0 ELSE 1 END, latest.version_major DESC, latest.version_minor DESC, latest.version_patch DESC, latest.version_prerelease_sort_key DESC, latest.created_at DESC, latest.version DESC LIMIT 1)`;
}

export function mcpResolvedStatusExpression(workspaceExpression: string, nameExpression: string): string {
  return `(SELECT latest.status FROM mcp_server_versions latest WHERE latest.workspace = ${workspaceExpression} AND latest.name = ${nameExpression} AND latest.status <> 'deleted' ORDER BY CASE WHEN latest.status = 'active' THEN 0 ELSE 1 END, latest.version_major DESC, latest.version_minor DESC, latest.version_patch DESC, latest.version_prerelease_sort_key DESC, latest.created_at DESC, latest.version DESC LIMIT 1)`;
}

export function mcpResolvedEndpointVersionExpression(endpointAlias: string): string {
  const workspace = `${endpointAlias}.workspace`;
  const name = `${endpointAlias}.server_name`;
  return `(CASE WHEN ${endpointAlias}.server_version IS NOT NULL THEN ${endpointAlias}.server_version WHEN ${endpointAlias}.server_alias = 'latest' THEN ${mcpLatestVersionExpression(workspace, name)} ELSE (SELECT alias.version FROM mcp_server_aliases alias WHERE alias.workspace = ${workspace} AND alias.name = ${name} AND alias.alias = ${endpointAlias}.server_alias LIMIT 1) END)`;
}

export function compileMcpFilter(domain: McpRegistrySearchDomain, filter: string | undefined): McpSqlFragment {
  if (filter === undefined || filter.trim().length === 0) return { sql: "1 = 1", parameters: [] };
  const conditions = splitMcpFilterConditions(filter).map(parseMcpFilterCondition);
  const parameters: unknown[] = [];
  const fragments = conditions.map((condition) => {
    if (condition.isTag) {
      if (domain !== "server") throw invalidParameter("Tag filters are only supported when searching MCP servers.");
      const comparisonParameters: unknown[] = [];
      const comparisonSql = compileMcpComparison("tag.value", condition, comparisonParameters);
      parameters.push(condition.field, ...comparisonParameters);
      return `EXISTS (SELECT 1 FROM mcp_server_tags tag WHERE tag.workspace = s.workspace AND tag.name = s.name AND tag.key = ? AND ${comparisonSql})`;
    }

    const column = mcpFilterFields[domain][condition.field];
    if (column === undefined) throw invalidParameter(`Invalid MCP ${domain} filter field '${condition.field}'.`);
    if (condition.field === "has_access_endpoints") {
      if (condition.operator !== "=" || condition.values.length !== 1 || !["true", "false"].includes(condition.values[0]!.toLowerCase())) {
        throw invalidParameter("has_access_endpoints only supports '= true' or '= false'.");
      }
      parameters.push(condition.values[0]!.toLowerCase() === "true");
      return `${column} = ?`;
    }
    if (domain === "version" && condition.field === "version") {
      if (condition.values.length !== 1 || !["=", "!=", "<", "<=", ">", ">="].includes(condition.operator)) {
        throw invalidParameter("Version filters support semantic comparators '=', '!=', '<', '<=', '>', and '>='.");
      }
      const version = condition.values[0]!;
      if (condition.operator === "=" || condition.operator === "!=") {
        parameters.push(version);
        return `v.version ${condition.operator} ?`;
      }
      const parsed = parseMcpSemanticVersion(version);
      const encoded = encodeMcpPrereleaseSortKey(parsed);
      const operator = condition.operator;
      parameters.push(parsed.major, parsed.minor, parsed.patch, encoded);
      const equalityOperator = "=";
      const strictOperator = operator === ">" || operator === ">=" ? ">" : "<";
      const inclusive = operator === ">=" || operator === "<=";
      const parts = [
        `v.version_major ${strictOperator} ?`,
        `(v.version_major ${equalityOperator} ? AND v.version_minor ${strictOperator} ?)`,
        `(v.version_major ${equalityOperator} ? AND v.version_minor ${equalityOperator} ? AND v.version_patch ${strictOperator} ?)`,
        `(v.version_major ${equalityOperator} ? AND v.version_minor ${equalityOperator} ? AND v.version_patch ${equalityOperator} ? AND v.version_prerelease_sort_key ${strictOperator} ?)`,
      ];
      parameters.splice(parameters.length - 4, 4);
      const expression = parts.join(" OR ");
      const orderedParameters = [
        parsed.major,
        parsed.major, parsed.minor,
        parsed.major, parsed.minor, parsed.patch,
        parsed.major, parsed.minor, parsed.patch, encoded,
      ];
      parameters.push(...orderedParameters);
      if (inclusive) {
        parameters.push(parsed.major, parsed.minor, parsed.patch, encoded);
        return `(${expression} OR (v.version_major = ? AND v.version_minor = ? AND v.version_patch = ? AND v.version_prerelease_sort_key = ?))`;
      }
      return `(${expression})`;
    }
    const numeric = numericMcpFields[domain].includes(condition.field);
    const listFields: Record<McpRegistrySearchDomain, readonly string[]> = {
      server: ["name", "status"],
      version: ["status"],
      endpoint: ["server_name"],
    };
    validateMcpFilterComparator(condition, numeric, listFields[domain].includes(condition.field));
    const sql = compileMcpComparison(column, condition, parameters, numeric);
    return sql;
  });
  return { sql: fragments.length === 0 ? "1 = 1" : fragments.join(" AND "), parameters };
}

export function compileMcpOrderBy(domain: McpRegistrySearchDomain, orderBy: string[] | undefined): string {
  const observed = new Set<string>();
  const clauses: string[] = [];
  for (const entry of orderBy ?? []) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*(?:\s+(ASC|DESC))?$/i.exec(entry.trim());
    if (match === null) throw invalidParameter(`Invalid order_by expression '${entry}'.`);
    const field = match[1]!;
    const direction = (match[2] ?? "ASC").toUpperCase();
    if (observed.has(field)) throw invalidParameter(`Duplicate order_by field '${field}'.`);
    observed.add(field);
    if (domain === "version" && field === "version") {
      clauses.push(...["version_major", "version_minor", "version_patch", "version_prerelease_sort_key"].map((key) => `v.${key} ${direction}`));
      continue;
    }
    const column = mcpOrderFields[domain][field];
    if (column === undefined) throw invalidParameter(`Invalid MCP ${domain} order_by field '${field}'.`);
    clauses.push(`${column} ${direction}`);
  }
  if (domain === "server" && !observed.has("name")) clauses.push("s.name ASC");
  if (domain === "version") {
    if (!observed.has("created_at")) clauses.push("v.created_at ASC");
    if (!observed.has("version")) clauses.push("v.version ASC");
  }
  if (domain === "endpoint" && !observed.has("id")) clauses.push("e.id ASC");
  return clauses.length === 0 ? "1" : clauses.join(", ");
}

function validateMcpFilterComparator(condition: McpFilterCondition, numeric: boolean, listSupported: boolean): void {
  const comparators = numeric
    ? ["=", "!=", "<", "<=", ">", ">="]
    : ["=", "!=", "LIKE", "ILIKE", ...(listSupported ? ["IN", "NOT IN"] : [])];
  if (!comparators.includes(condition.operator)) {
    throw invalidParameter(`Invalid MCP filter comparator '${condition.operator}' for '${condition.field}'.`);
  }
  if ((condition.operator === "IN" || condition.operator === "NOT IN") && (!listSupported || condition.values.length === 0)) {
    throw invalidParameter(`'${condition.operator}' is not supported for MCP filter field '${condition.field}'.`);
  }
}

function compileMcpComparison(column: string, condition: McpFilterCondition, parameters: unknown[], numeric = false): string {
  const values = condition.values.map((value) => {
    if (!numeric) return value;
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) throw invalidParameter(`MCP filter field '${condition.field}' requires a numeric value.`);
    return parsed;
  });
  if (condition.operator === "IN" || condition.operator === "NOT IN") {
    parameters.push(...values);
    return `${column} ${condition.operator} (${values.map(() => "?").join(", ")})`;
  }
  if (values.length !== 1) throw invalidParameter(`MCP filter field '${condition.field}' requires one value.`);
  const value = values[0];
  if (condition.operator === "ILIKE") {
    parameters.push(value);
    return `LOWER(${column}) LIKE LOWER(?)`;
  }
  parameters.push(value);
  return `${column} ${condition.operator} ?`;
}

function splitMcpFilterConditions(source: string): string[] {
  const result: string[] = [];
  let start = 0;
  let quote: "'" | "\"" | "`" | undefined;
  let depth = 0;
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
    if (character === "(") depth += 1;
    else if (character === ")") depth -= 1;
    if (
      depth === 0 && source.slice(index, index + 3).toUpperCase() === "AND" &&
      (index === 0 || /\s/.test(source[index - 1]!)) &&
      (index + 3 === source.length || /\s/.test(source[index + 3]!))
    ) {
      result.push(source.slice(start, index).trim());
      index += 2;
      start = index + 1;
    }
  }
  result.push(source.slice(start).trim());
  if (result.some((condition) => condition.length === 0)) throw invalidParameter("MCP filter contains an empty condition.");
  return result;
}

function parseMcpFilterCondition(source: string): McpFilterCondition {
  const match = /^((?:tags\s*\.\s*)?(?:`(?:[^`]|``)*`|"(?:[^"]|"")*"|'(?:[^']|'')*'|[A-Za-z_][A-Za-z0-9_.-]*))\s*(NOT\s+IN|IN|ILIKE|LIKE|!=|>=|<=|=|>|<)\s*(.*?)$/i.exec(source);
  if (match === null) throw invalidParameter(`Invalid MCP filter condition '${source}'.`);
  const rawField = match[1]!.trim();
  const isTag = /^tags\s*\./i.test(rawField);
  const field = unquoteMcpIdentifier(isTag ? rawField.replace(/^tags\s*\.\s*/i, "") : rawField);
  if (field.length === 0) throw invalidParameter(`Invalid MCP filter condition '${source}'.`);
  const operator = match[2]!.toUpperCase();
  const rawValue = match[3]!.trim();
  const values = operator === "IN" ? parseMcpValueList(rawValue) : [parseMcpFilterValue(rawValue)];
  return { field, operator, values, isTag };
}

function parseMcpValueList(source: string): string[] {
  if (!source.startsWith("(") || !source.endsWith(")")) throw invalidParameter("MCP 'IN' filters must use a parenthesized value list.");
  const inner = source.slice(1, -1).trim();
  if (inner.length === 0) throw invalidParameter("MCP 'IN' filters require at least one value.");
  const rawValues: string[] = [];
  let start = 0;
  let quote: "'" | "\"" | "`" | undefined;
  for (let index = 0; index < inner.length; index += 1) {
    const character = inner[index]!;
    if (quote !== undefined) {
      if (character === quote) {
        if (inner[index + 1] === quote) index += 1;
        else quote = undefined;
      }
    } else if (character === "'" || character === "\"" || character === "`") quote = character;
    else if (character === ",") {
      rawValues.push(inner.slice(start, index).trim());
      start = index + 1;
    }
  }
  rawValues.push(inner.slice(start).trim());
  return rawValues.map(parseMcpFilterValue);
}

function parseMcpFilterValue(source: string): string {
  if (source.startsWith("'") && source.endsWith("'")) return source.slice(1, -1).replaceAll("''", "'");
  if (/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(source)) return source;
  if (/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(source)) return source;
  throw invalidParameter(`Invalid MCP filter value '${source}'.`);
}

function unquoteMcpIdentifier(value: string): string {
  const text = value.trim();
  if ((text.startsWith("`") && text.endsWith("`")) || (text.startsWith('"') && text.endsWith('"'))) {
    const delimiter = text[0]!;
    return text.slice(1, -1).replaceAll(`${delimiter}${delimiter}`, delimiter);
  }
  return text;
}
