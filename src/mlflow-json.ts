const int64Fields = new Set([
  "start_time_unix_nano", "end_time_unix_nano", "time_unix_nano", "int_value",
  "startTimeUnixNano", "endTimeUnixNano", "timeUnixNano", "intValue",
]);

export function serializeMlflowJson(value: unknown): string {
  const serialized = JSON.stringify(encodeMetricSpecialValues(value));
  if (serialized === undefined) throw new TypeError("The request body is not JSON serializable.");
  return serialized;
}

export function parseMlflowJson(value: string): unknown {
  return decodeMetricSpecialValues(parseJsonWithInt64(value));
}

export function parseJsonWithInt64(value: string): unknown {
  // MLflow can emit protobuf int64 fields as JSON numbers. Preserve their
  // original digits before JavaScript rounds them to a double.
  const parseWithSource = JSON.parse as (text: string, reviver: (
    key: string, entry: unknown, context?: { source?: string },
  ) => unknown) => unknown;
  return parseWithSource(value, (key, entry, context) => {
    if (int64Fields.has(key) && typeof entry === "number" && !Number.isSafeInteger(entry)
      && context?.source !== undefined && /^-?\d+$/.test(context.source)) return context.source;
    return entry;
  });
}

export function encodeMetricSpecialValues(value: unknown): unknown {
  return mapMetricValues(value, (metricValue) => {
    if (typeof metricValue !== "number" || Number.isFinite(metricValue)) return metricValue;
    if (Number.isNaN(metricValue)) return "NaN";
    return metricValue > 0 ? "Infinity" : "-Infinity";
  });
}

export function decodeMetricSpecialValues(value: unknown): unknown {
  return mapMetricValues(value, (metricValue) => {
    if (metricValue === "NaN") return Number.NaN;
    if (metricValue === "Infinity") return Number.POSITIVE_INFINITY;
    if (metricValue === "-Infinity") return Number.NEGATIVE_INFINITY;
    return metricValue;
  });
}

function mapMetricValues(value: unknown, mapValue: (value: unknown) => unknown): unknown {
  if (Array.isArray(value)) {
    let changed = false;
    const mapped = value.map((entry) => {
      const result = mapMetricValues(entry, mapValue);
      if (result !== entry) changed = true;
      return result;
    });
    return changed ? mapped : value;
  }
  if (!isPlainObject(value)) return value;

  const isMetric = typeof value.key === "string"
    && Object.hasOwn(value, "value")
    && (typeof value.timestamp === "number" || (typeof value.timestamp === "string" && /^\d+$/.test(value.timestamp)));
  let changed = false;
  const mapped: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    const result = isMetric && key === "value" ? mapValue(entry) : mapMetricValues(entry, mapValue);
    if (result !== entry) changed = true;
    mapped[key] = result;
  }
  return changed ? mapped : value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
