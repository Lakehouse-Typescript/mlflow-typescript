import { Buffer } from "node:buffer";
import type { MlflowTrace, OtlpSpan, TraceInfoV3 } from "./types.js";

// Protobuf JSON represents bytes as base64. The SDK keeps IDs in hexadecimal.
function encodeId(value: string, hexLength: number): string {
  return new RegExp(`^[0-9a-fA-F]{${hexLength}}$`).test(value)
    ? Buffer.from(value, "hex").toString("base64")
    : value;
}

function decodeId(value: string, hexLength: number): string {
  if (new RegExp(`^[0-9a-fA-F]{${hexLength}}$`).test(value)) return value.toLowerCase();
  const bytes = Buffer.from(value, "base64");
  return bytes.length === hexLength / 2 ? bytes.toString("hex") : value;
}

function mapSpanIds(span: OtlpSpan, convert: (value: string, hexLength: number) => string): OtlpSpan {
  return {
    ...span,
    traceId: convert(span.traceId, 32),
    spanId: convert(span.spanId, 16),
    ...(span.parentSpanId === undefined ? {} : { parentSpanId: convert(span.parentSpanId, 16) }),
    ...(span.links === undefined ? {} : {
      links: span.links.map((link) => ({ ...link, traceId: convert(link.traceId, 32), spanId: convert(link.spanId, 16) })),
    }),
  };
}

export function encodeTraceForRest(trace: MlflowTrace): MlflowTrace {
  return { ...trace, spans: trace.spans.map((span) => mapSpanIds(span, encodeId)) };
}

export function decodeTraceInfoFromRest(info: TraceInfoV3): TraceInfoV3 {
  return {
    ...info,
    trace_metadata: info.trace_metadata ?? {},
    tags: info.tags ?? {},
    assessments: info.assessments ?? [],
  };
}

export function decodeTraceFromRest(trace: MlflowTrace): MlflowTrace {
  return {
    ...trace,
    trace_info: decodeTraceInfoFromRest(trace.trace_info),
    spans: (trace.spans ?? []).map((span) => {
      // MLflow's REST server uses protobuf field names and enum names.
      const normalized = camelProtoFields(span) as OtlpSpan;
      const result = mapSpanIds(normalized, decodeId);
      result.startTimeUnixNano = String(result.startTimeUnixNano);
      result.endTimeUnixNano = String(result.endTimeUnixNano);
      if (typeof result.kind === "string") {
        const kinds: Record<string, number> = {
          SPAN_KIND_UNSPECIFIED: 0, SPAN_KIND_INTERNAL: 1, SPAN_KIND_SERVER: 2,
          SPAN_KIND_CLIENT: 3, SPAN_KIND_PRODUCER: 4, SPAN_KIND_CONSUMER: 5,
        };
        const kind = kinds[result.kind];
        if (kind !== undefined) result.kind = kind;
      }
      if (typeof result.status?.code === "string") {
        const codes: Record<string, number> = { STATUS_CODE_UNSET: 0, STATUS_CODE_OK: 1, STATUS_CODE_ERROR: 2 };
        const code = codes[result.status.code];
        if (code !== undefined) result.status.code = code;
      }
      return result;
    }),
  };
}

function camelProtoFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(camelProtoFields);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => {
    const camel = key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
    const converted = camel === "intValue" && typeof entry === "number" ? String(entry) : camelProtoFields(entry);
    return [camel, converted];
  }));
}
