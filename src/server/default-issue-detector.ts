import { createHash } from "node:crypto";
import type { MlflowIssue, MlflowIssueDetector, MlflowIssueFinding, MlflowTrace, OtlpSpan } from "../types.js";
import { otlpAttributeValue } from "./otlp.js";

interface TraceError {
  errorType: string;
  operation: string;
  fingerprint?: string;
  traceId: string;
}

interface ErrorGroup {
  name: string;
  errorType: string;
  operation: string;
  fingerprint?: string;
  traceIds: Set<string>;
}

export const defaultMlflowIssueDetector: MlflowIssueDetector = ({ traces, issues, signal }) => {
  const groups = new Map<string, ErrorGroup>();
  for (const trace of traces) {
    if (signal.aborted) return [];
    const error = traceError(trace);
    if (error === undefined) continue;
    const key = `${error.errorType}\u0000${error.operation}\u0000${error.fingerprint ?? ""}`;
    let group = groups.get(key);
    if (group === undefined) {
      group = {
        name: boundedText(`${error.errorType} in ${error.operation}${error.fingerprint === undefined ? "" : ` (${error.fingerprint})`}`, 250),
        errorType: error.errorType,
        operation: error.operation,
        ...(error.fingerprint === undefined ? {} : { fingerprint: error.fingerprint }),
        traceIds: new Set(),
      };
      groups.set(key, group);
    }
    group.traceIds.add(error.traceId);
  }

  return [...groups.values()]
    .sort((left, right) => right.traceIds.size - left.traceIds.size || compareText(left.name, right.name))
    .slice(0, 100)
    .map((group) => findingForGroup(group, issues));
};

function traceError(trace: MlflowTrace): TraceError | undefined {
  const failedSpans = trace.spans.filter(isErrorSpan);
  const span = failedSpans.at(-1);
  if (span === undefined && trace.trace_info.state !== "ERROR") return undefined;

  const exceptionEvent = span === undefined ? undefined : (span.events ?? []).find((event) => event.name === "exception");
  const errorType = normalizeMlflowIssueFacet(firstText(
    span === undefined ? undefined : attributeText(span, "error.type"),
    span === undefined ? undefined : attributeText(span, "exception.type"),
    exceptionEvent === undefined ? undefined : eventAttributeText(exceptionEvent, "exception.type"),
    span?.status?.code === 2 ? "SpanError" : undefined,
    "TraceError",
  ) ?? "TraceError", "TraceError", 80);
  const operation = normalizeMlflowIssueOperation(span?.name || trace.trace_info.trace_metadata["mlflow.traceName"] || "trace");
  const message = firstText(
    span === undefined ? undefined : attributeText(span, "error.message"),
    span === undefined ? undefined : attributeText(span, "exception.message"),
    exceptionEvent === undefined ? undefined : eventAttributeText(exceptionEvent, "exception.message"),
    span?.status?.message,
  );
  const normalizedMessage = message === undefined ? undefined : normalizeMlflowIssueErrorMessage(message);
  const fingerprint = normalizedMessage === undefined || normalizedMessage.length === 0
    ? undefined
    : createHash("sha256").update(`${errorType}\u0000${normalizedMessage}`).digest("hex").slice(0, 12);

  return {
    errorType,
    operation,
    ...(fingerprint === undefined ? {} : { fingerprint }),
    traceId: trace.trace_info.trace_id,
  };
}

function isErrorSpan(span: OtlpSpan): boolean {
  return span.status?.code === 2
    || attributeText(span, "error.type") !== undefined
    || attributeText(span, "exception.type") !== undefined
    || (span.events ?? []).some((event) => event.name === "exception");
}

function attributeText(span: OtlpSpan, key: string): string | undefined {
  const entry = span.attributes.find((attribute) => attribute.key === key);
  if (entry === undefined) return undefined;
  const value = otlpAttributeValue(entry.value);
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
    ? firstText(String(value))
    : undefined;
}

function eventAttributeText(event: Record<string, unknown>, key: string): string | undefined {
  if (!Array.isArray(event.attributes)) return undefined;
  const attributes = event.attributes as Array<{ key?: unknown; value?: unknown }>;
  const entry = attributes.find((attribute) => attribute.key === key);
  if (entry === undefined) return undefined;
  const value = otlpAttributeValue(entry.value);
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
    ? firstText(String(value))
    : undefined;
}

function findingForGroup(group: ErrorGroup, issues: MlflowIssue[]): MlflowIssueFinding {
  const existingIssue = issues.find((issue) => issue.name === group.name && issue.status !== "resolved");
  const cause = `${group.errorType} in ${group.operation}`;
  return {
    name: group.name,
    description: `Trace errors share the same operation and error signature${group.fingerprint === undefined ? "." : ` (${group.fingerprint}).`}`,
    traceIds: [...group.traceIds],
    ...(existingIssue === undefined ? {} : { existingIssueId: existingIssue.issue_id }),
    severity: "medium",
    categories: ["operational", "trace_error"],
    rootCauses: [cause],
    rationale: "Grouped by span operation, error type, and a fingerprint of the normalized error message.",
    traceRationales: Object.fromEntries([...group.traceIds].map((traceId) => [traceId, cause])),
    metadata: {
      detector: "builtin:trace-errors",
      error_type: group.errorType,
      operation: group.operation,
      ...(group.fingerprint === undefined ? {} : { error_fingerprint: group.fingerprint }),
    },
    sourceType: "CODE",
  };
}

export function normalizeMlflowIssueOperation(value: string): string {
  const normalized = sanitizeFacet(value)
    .replace(/\/\d+(?=\/|$)/g, "/:id")
    .replace(/\b\d+\b/g, ":n");
  return boundedText(normalized || "trace", 100);
}

export function normalizeMlflowIssueErrorMessage(value: string): string {
  return value.slice(0, 4_096)
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\b(?:bearer|api[_ -]?key|token|password|secret)\b\s*(?:[:=]|\bis\b)?\s*[^\s,;]+/gi, "<redacted>")
    .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, "<email>")
    .replace(/https?:\/\/[^\s]+/gi, "<url>")
    .replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, "<id>")
    .replace(/\b[0-9a-f]{16,}\b/gi, "<id>")
    .replace(/\b\d+(?:\.\d+)?\b/g, "<number>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 1_000);
}

export function normalizeMlflowIssueFacet(value: string, fallback: string, maxLength: number): string {
  return boundedText(sanitizeFacet(value), maxLength) || fallback;
}

function sanitizeFacet(value: string): string {
  return value
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\b((?:bearer|api[_ -]?key|token|password|secret))\b\s*(?:[:=]|\bis\b)?\s*[^\s,;]+/gi, "$1=<redacted>")
    .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, "<email>")
    .replace(/https?:\/\/[^\s]+/gi, "<url>")
    .replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, ":id")
    .replace(/\b[0-9a-f]{16,}\b/gi, ":id")
    .replace(/\s+/g, " ")
    .trim();
}

function boundedText(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : value.slice(0, maxLength - 1).trimEnd() + "…";
}

function firstText(...values: Array<string | undefined>): string | undefined {
  return values.find((value) => value !== undefined && value.trim().length > 0)?.trim();
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
