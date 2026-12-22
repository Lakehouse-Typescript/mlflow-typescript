import { Buffer } from "node:buffer";
import type { OtlpKeyValue, OtlpSpan, OtlpSpanLink } from "./types.js";
import { invalidParameter } from "./server/service-error.js";

export interface ParsedOtlpSpan {
  span: OtlpSpan;
  resourceAttributes: OtlpKeyValue[];
  scope: { name?: string; version?: string; attributes: OtlpKeyValue[] };
}

export function parseOtlpJson(payload: unknown): ParsedOtlpSpan[] {
  const request = asRecord(payload, "OTLP JSON request must be an object.");
  const resourceSpans = optionalArray(request.resourceSpans, "'resourceSpans' must be an array.");
  const result: ParsedOtlpSpan[] = [];

  for (const resourceSpanValue of resourceSpans) {
    const resourceSpan = asRecord(resourceSpanValue, "Each resourceSpans entry must be an object.");
    const resource = resourceSpan.resource === undefined
      ? {}
      : asRecord(resourceSpan.resource, "'resource' must be an object.");
    const resourceAttributes = parseJsonKeyValues(resource.attributes, "resource attributes");
    const scopeValues = resourceSpan.scopeSpans ?? resourceSpan.instrumentationLibrarySpans;
    const scopeSpans = optionalArray(scopeValues, "'scopeSpans' must be an array.");

    for (const scopeSpanValue of scopeSpans) {
      const scopeSpan = asRecord(scopeSpanValue, "Each scopeSpans entry must be an object.");
      const scopeValue = scopeSpan.scope ?? scopeSpan.instrumentationLibrary;
      const scopeRecord = scopeValue === undefined ? {} : asRecord(scopeValue, "'scope' must be an object.");
      const scope: ParsedOtlpSpan["scope"] = {
        attributes: parseJsonKeyValues(scopeRecord.attributes, "scope attributes"),
      };
      if (typeof scopeRecord.name === "string") scope.name = scopeRecord.name;
      if (typeof scopeRecord.version === "string") scope.version = scopeRecord.version;

      const spans = optionalArray(scopeSpan.spans, "'spans' must be an array.");
      for (const spanValue of spans) {
        const span = normalizeJsonSpan(spanValue);
        result.push({ span, resourceAttributes, scope });
      }
    }
  }

  return result;
}

export function parseMlflowTraceData(payload: unknown, expectedTraceId: string): OtlpSpan[] {
  const traceData = asRecord(payload, "MLflow trace artifact must contain an object.");
  const spanValues = optionalArray(traceData.spans, "MLflow trace artifact 'spans' must be an array.");
  const expectedId = expectedTraceId.startsWith("tr-") ? expectedTraceId.slice(3) : expectedTraceId;
  return spanValues.map((value) => {
    const input = asRecord(value, "Each MLflow trace span must be an object.");
    const context = input.context === undefined ? {} : asRecord(input.context, "MLflow span 'context' must be an object.");
    const traceId = decodeMlflowId(input.traceId ?? input.trace_id ?? context.traceId ?? context.trace_id, 32, "trace ID");
    if (traceId !== expectedId.toLowerCase()) throw invalidParameter("MLflow trace artifact contains a span for a different trace.");
    const spanId = decodeMlflowId(input.spanId ?? input.span_id ?? context.spanId ?? context.span_id, 16, "span ID");
    const rawParentId = input.parentSpanId ?? input.parent_span_id ?? input.parentId ?? input.parent_id;
    const parentSpanId = rawParentId === undefined || rawParentId === null || rawParentId === ""
      ? undefined
      : decodeMlflowId(rawParentId, 16, "parent span ID");
    const status = input.status === undefined
      ? (input.status_code === undefined ? undefined : {
        code: mlflowStatusCode(input.status_code),
        ...(typeof input.status_message === "string" ? { message: input.status_message } : {}),
      })
      : normalizeMlflowStatus(input.status, input.status_message);
    const startTimeUnixNano = normalizeMlflowTimestamp(
      input.startTimeUnixNano ?? input.start_time_unix_nano ?? input.start_time,
      "span start time",
    );
    const endTimeUnixNano = normalizeMlflowTimestamp(
      input.endTimeUnixNano ?? input.end_time_unix_nano ?? input.end_time,
      "span end time",
    );
    const normalized: Record<string, unknown> = {
      ...input,
      traceId,
      spanId,
      name: input.name === undefined ? "" : requiredString(input.name, "span name"),
      startTimeUnixNano,
      endTimeUnixNano,
      attributes: normalizeMlflowAttributes(input.attributes),
    };
    for (const legacyKey of ["trace_id", "span_id", "parent_span_id", "parentId", "parent_id", "context", "start_time", "start_time_unix_nano", "end_time", "end_time_unix_nano", "status_code", "status_message"]) {
      delete normalized[legacyKey];
    }
    if (parentSpanId === undefined) delete normalized.parentSpanId;
    else normalized.parentSpanId = parentSpanId;
    if (status === undefined) delete normalized.status;
    else normalized.status = status;
    if (input.kind !== undefined) normalized.kind = normalizeMlflowSpanKind(input.kind);
    if (input.events !== undefined) normalized.events = normalizeMlflowSpanEvents(input.events);
    if (input.links !== undefined) normalized.links = normalizeMlflowSpanLinks(input.links);
    return normalizeJsonSpan(normalized);
  });
}

export function parseOtlpProtobuf(payload: Uint8Array): ParsedOtlpSpan[] {
  const request = readFields(Buffer.from(payload));
  const result: ParsedOtlpSpan[] = [];
  for (const resourceSpan of bytesFields(request, 1)) {
    const resourceFields = readFields(resourceSpan);
    const resourceBytes = optionalBytesField(resourceFields, 1);
    const resourceAttributes = resourceBytes === undefined ? [] : parseProtoKeyValues(readFields(resourceBytes), 1);

    for (const scopeSpan of bytesFields(resourceFields, 2)) {
      const scopeFields = readFields(scopeSpan);
      const scopeBytes = optionalBytesField(scopeFields, 1);
      const scopeRecord: ParsedOtlpSpan["scope"] = { attributes: [] };
      if (scopeBytes !== undefined) {
        const decodedScope = readFields(scopeBytes);
        const name = optionalStringField(decodedScope, 1);
        const version = optionalStringField(decodedScope, 2);
        if (name !== undefined) scopeRecord.name = name;
        if (version !== undefined) scopeRecord.version = version;
        scopeRecord.attributes = parseProtoKeyValues(decodedScope, 3);
      }

      for (const spanBytes of bytesFields(scopeFields, 2)) {
        result.push({ span: parseProtoSpan(spanBytes), resourceAttributes, scope: scopeRecord });
      }
    }
  }
  return result;
}

export function otlpAttributeValue(value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (Object.hasOwn(record, "stringValue")) return record.stringValue;
  if (Object.hasOwn(record, "boolValue")) return record.boolValue;
  if (Object.hasOwn(record, "intValue")) return record.intValue;
  if (Object.hasOwn(record, "doubleValue")) return record.doubleValue;
  if (Object.hasOwn(record, "bytesValue")) return record.bytesValue;
  if (typeof record.arrayValue === "object" && record.arrayValue !== null) {
    const values = (record.arrayValue as Record<string, unknown>).values;
    return Array.isArray(values) ? values.map(otlpAttributeValue) : [];
  }
  if (typeof record.kvlistValue === "object" && record.kvlistValue !== null) {
    const values = (record.kvlistValue as Record<string, unknown>).values;
    if (!Array.isArray(values)) return {};
    return Object.fromEntries(values.flatMap((entry) => {
      if (typeof entry !== "object" || entry === null) return [];
      const keyValue = entry as Record<string, unknown>;
      return typeof keyValue.key === "string" ? [[keyValue.key, otlpAttributeValue(keyValue.value)]] : [];
    }));
  }
  return undefined;
}

function normalizeJsonSpan(value: unknown): OtlpSpan {
  const input = asRecord(value, "Each span must be an object.");
  const traceId = normalizeHexId(input.traceId, 32, "traceId");
  const spanId = normalizeHexId(input.spanId, 16, "spanId");
  const parentSpanId = input.parentSpanId === undefined || input.parentSpanId === ""
    ? undefined
    : normalizeHexId(input.parentSpanId, 16, "parentSpanId");
  const name = input.name === undefined ? "" : requiredString(input.name, "span name");
  const startTimeUnixNano = normalizeUint64(input.startTimeUnixNano, "startTimeUnixNano");
  const endTimeUnixNano = normalizeUint64(input.endTimeUnixNano, "endTimeUnixNano");
  if (BigInt(endTimeUnixNano) < BigInt(startTimeUnixNano)) {
    throw invalidParameter("Span endTimeUnixNano must be greater than or equal to startTimeUnixNano.");
  }

  const span: OtlpSpan = {
    ...input,
    traceId,
    spanId,
    name,
    startTimeUnixNano,
    endTimeUnixNano,
    attributes: parseJsonKeyValues(input.attributes, "span attributes"),
  };
  if (input.kind !== undefined) span.kind = normalizeEnum(input.kind, "span kind", {
    SPAN_KIND_UNSPECIFIED: 0,
    SPAN_KIND_INTERNAL: 1,
    SPAN_KIND_SERVER: 2,
    SPAN_KIND_CLIENT: 3,
    SPAN_KIND_PRODUCER: 4,
    SPAN_KIND_CONSUMER: 5,
  });
  if (parentSpanId !== undefined) span.parentSpanId = parentSpanId;
  else delete span.parentSpanId;
  if (input.events !== undefined) {
    const entries = optionalArray(input.events, "Span 'events' must be an array.");
    span.events = entries.map((entry) => asRecord(entry, "Each span event must be an object."));
  }
  if (input.links !== undefined) span.links = normalizeMlflowSpanLinks(input.links);
  if (input.status !== undefined) {
    const status = asRecord(input.status, "Span 'status' must be an object.");
    const normalizedStatus: { code?: number; message?: string } = {};
    if (status.code !== undefined) normalizedStatus.code = normalizeEnum(status.code, "status code", {
      STATUS_CODE_UNSET: 0,
      STATUS_CODE_OK: 1,
      STATUS_CODE_ERROR: 2,
    });
    if (status.message !== undefined) normalizedStatus.message = requiredString(status.message, "status message");
    span.status = normalizedStatus;
  }
  return span;
}

function decodeMlflowId(value: unknown, hexLength: number, name: string): string {
  if (typeof value !== "string" || value.length === 0) throw invalidParameter(`MLflow ${name} is missing.`);
  let normalized = value.trim();
  if (name === "trace ID" && normalized.toLowerCase().startsWith("tr-")) normalized = normalized.slice(3);
  if (normalized.toLowerCase().startsWith("0x")) normalized = normalized.slice(2);
  if (/^[a-f\d]+$/i.test(normalized) && normalized.length <= hexLength) {
    const hex = normalized.toLowerCase().padStart(hexLength, "0");
    if (!/^0+$/.test(hex)) return hex;
  }
  try {
    const encoded = normalized.replaceAll("-", "+").replaceAll("_", "/");
    const bytes = Buffer.from(encoded, "base64");
    const hex = bytes.toString("hex");
    if (bytes.length * 2 === hexLength && !/^0+$/.test(hex)) return hex;
  } catch {
    // The shared validation below reports malformed IDs consistently.
  }
  throw invalidParameter(`MLflow ${name} must encode ${hexLength / 2} non-zero bytes.`);
}

function normalizeMlflowTimestamp(value: unknown, name: string): string {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) value = String(value);
  if (typeof value !== "string" || !/^\d+$/.test(value)) throw invalidParameter(`MLflow ${name} must be a non-negative integer.`);
  return normalizeUint64(value, name);
}

function normalizeMlflowStatus(value: unknown, legacyMessage: unknown): { code?: number; message?: string } {
  const status = asRecord(value, "MLflow span 'status' must be an object.");
  const code = status.code ?? status.status_code;
  const message = status.message ?? status.description ?? legacyMessage;
  return {
    ...(code === undefined ? {} : { code: mlflowStatusCode(code) }),
    ...(typeof message === "string" ? { message } : {}),
  };
}

function mlflowStatusCode(value: unknown): number {
  if (typeof value === "number") return requiredInteger(value, "span status code");
  if (typeof value !== "string") throw invalidParameter("MLflow span status code is invalid.");
  const normalized = value.toUpperCase();
  if (normalized === "STATUS_CODE_UNSET" || normalized === "UNSET" || normalized === "UNSPECIFIED") return 0;
  if (normalized === "STATUS_CODE_OK" || normalized === "OK") return 1;
  if (normalized === "STATUS_CODE_ERROR" || normalized === "ERROR") return 2;
  throw invalidParameter("MLflow span status code is invalid.");
}

function normalizeMlflowSpanKind(value: unknown): unknown {
  if (typeof value === "number") return value;
  if (typeof value !== "string") throw invalidParameter("MLflow span kind is invalid.");
  const normalized = value.toUpperCase();
  const names: Record<string, number> = {
    SPAN_KIND_UNSPECIFIED: 0,
    SPAN_KIND_INTERNAL: 1,
    SPAN_KIND_SERVER: 2,
    SPAN_KIND_CLIENT: 3,
    SPAN_KIND_PRODUCER: 4,
    SPAN_KIND_CONSUMER: 5,
  };
  if (Object.hasOwn(names, normalized)) return names[normalized];
  return normalizeEnum(value, "span kind", names);
}

function normalizeMlflowAttributes(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) {
    return value.map((entry) => {
      const record = asRecord(entry, "MLflow span attribute must be an object.");
      const key = requiredString(record.key, "span attribute key");
      return { key, value: toOtlpAnyValue(record.value) };
    });
  }
  const attributes = asRecord(value, "MLflow span attributes must be an object.");
  return Object.entries(attributes).map(([key, attribute]) => ({ key, value: toOtlpAnyValue(attribute) }));
}

function toOtlpAnyValue(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)
    && ["stringValue", "boolValue", "intValue", "doubleValue", "bytesValue", "arrayValue", "kvlistValue"]
      .some((key) => Object.hasOwn(value, key))) {
    return value as Record<string, unknown>;
  }
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { boolValue: value };
  if (typeof value === "number") return Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(toOtlpAnyValue) } };
  if (typeof value === "object" && value !== null) {
    return {
      kvlistValue: {
        values: Object.entries(value).map(([key, attribute]) => ({ key, value: toOtlpAnyValue(attribute) })),
      },
    };
  }
  return {};
}

function normalizeMlflowSpanEvents(value: unknown): Record<string, unknown>[] {
  return optionalArray(value, "MLflow span events must be an array.").map((entry) => {
    const event = asRecord(entry, "MLflow span event must be an object.");
    const timestamp = event.timeUnixNano ?? event.time_unix_nano ?? event.timestamp;
    return {
      ...event,
      ...(timestamp === undefined ? {} : { timeUnixNano: normalizeMlflowTimestamp(timestamp, "event time") }),
      attributes: normalizeMlflowAttributes(event.attributes),
    };
  });
}

function normalizeMlflowSpanLinks(value: unknown): OtlpSpanLink[] {
  return optionalArray(value, "MLflow span links must be an array.").map((entry) => {
    const link = asRecord(entry, "MLflow span link must be an object.");
    const context = link.context === undefined ? {} : asRecord(link.context, "MLflow span link context must be an object.");
    const normalized: OtlpSpanLink = {
      traceId: decodeMlflowId(link.traceId ?? link.trace_id ?? context.traceId ?? context.trace_id, 32, "linked trace ID"),
      spanId: decodeMlflowId(link.spanId ?? link.span_id ?? context.spanId ?? context.span_id, 16, "linked span ID"),
      attributes: normalizeMlflowAttributes(link.attributes) as OtlpKeyValue[],
    };
    const traceState = link.traceState ?? link.trace_state ?? context.traceState ?? context.trace_state;
    if (traceState !== undefined) normalized.traceState = requiredString(traceState, "linked span trace state");
    if (typeof link.droppedAttributesCount === "number") normalized.droppedAttributesCount = link.droppedAttributesCount;
    else if (typeof link.dropped_attributes_count === "number") normalized.droppedAttributesCount = link.dropped_attributes_count;
    if (typeof link.flags === "number") normalized.flags = link.flags;
    return normalized;
  });
}

function parseProtoSpan(payload: Buffer): OtlpSpan {
  const fields = readFields(payload);
  const traceId = normalizeHexId(requiredBytesField(fields, 1).toString("hex"), 32, "traceId");
  const spanId = normalizeHexId(requiredBytesField(fields, 2).toString("hex"), 16, "spanId");
  const parentBytes = optionalBytesField(fields, 4);
  const startTimeUnixNano = optionalFixed64Field(fields, 7)?.toString() ?? "0";
  const endTimeUnixNano = optionalFixed64Field(fields, 8)?.toString() ?? "0";
  if (BigInt(endTimeUnixNano) < BigInt(startTimeUnixNano)) {
    throw invalidParameter("Span end_time_unix_nano must be greater than or equal to start_time_unix_nano.");
  }

  const span: OtlpSpan = {
    traceId,
    spanId,
    name: optionalStringField(fields, 5) ?? "",
    startTimeUnixNano,
    endTimeUnixNano,
    attributes: parseProtoKeyValues(fields, 9),
  };
  const parentSpanId = parentBytes === undefined || parentBytes.length === 0
    ? undefined
    : normalizeHexId(parentBytes.toString("hex"), 16, "parentSpanId");
  const traceState = optionalStringField(fields, 3);
  const kind = optionalVarintField(fields, 6);
  const flags = optionalFixed32Field(fields, 16);
  if (parentSpanId !== undefined) span.parentSpanId = parentSpanId;
  if (traceState !== undefined) span.traceState = traceState;
  if (kind !== undefined) span.kind = Number(kind);
  if (flags !== undefined) span.flags = flags;
  const droppedAttributes = optionalVarintField(fields, 10);
  const droppedEvents = optionalVarintField(fields, 12);
  const droppedLinks = optionalVarintField(fields, 14);
  if (droppedAttributes !== undefined) span.droppedAttributesCount = Number(droppedAttributes);
  if (droppedEvents !== undefined) span.droppedEventsCount = Number(droppedEvents);
  if (droppedLinks !== undefined) span.droppedLinksCount = Number(droppedLinks);

  const eventPayloads = bytesFields(fields, 11);
  if (eventPayloads.length > 0) span.events = eventPayloads.map(parseProtoEvent);
  const linkPayloads = bytesFields(fields, 13);
  if (linkPayloads.length > 0) span.links = linkPayloads.map(parseProtoLink);
  const statusBytes = optionalBytesField(fields, 15);
  if (statusBytes !== undefined) {
    const statusFields = readFields(statusBytes);
    const code = optionalVarintField(statusFields, 3);
    const message = optionalStringField(statusFields, 2);
    span.status = {
      ...(code === undefined ? {} : { code: Number(code) }),
      ...(message === undefined ? {} : { message }),
    };
  }
  return span;
}

function parseProtoEvent(payload: Buffer): Record<string, unknown> {
  const fields = readFields(payload);
  const result: Record<string, unknown> = {
    timeUnixNano: optionalFixed64Field(fields, 1)?.toString() ?? "0",
    name: optionalStringField(fields, 2) ?? "",
    attributes: parseProtoKeyValues(fields, 3),
  };
  const droppedCount = optionalVarintField(fields, 4);
  if (droppedCount !== undefined) result.droppedAttributesCount = Number(droppedCount);
  return result;
}

function parseProtoLink(payload: Buffer): OtlpSpanLink {
  const fields = readFields(payload);
  const traceId = normalizeHexId(requiredBytesField(fields, 1).toString("hex"), 32, "link traceId");
  const spanId = normalizeHexId(requiredBytesField(fields, 2).toString("hex"), 16, "link spanId");
  const result: OtlpSpanLink = {
    traceId,
    spanId,
    attributes: parseProtoKeyValues(fields, 4),
  };
  const traceState = optionalStringField(fields, 3);
  const droppedCount = optionalVarintField(fields, 5);
  const flags = optionalFixed32Field(fields, 6);
  if (traceState !== undefined) result.traceState = traceState;
  if (droppedCount !== undefined) result.droppedAttributesCount = Number(droppedCount);
  if (flags !== undefined) result.flags = flags;
  return result;
}

function parseProtoKeyValues(fields: Map<number, WireValue[]>, fieldNumber: number): OtlpKeyValue[] {
  return bytesFields(fields, fieldNumber).map((payload) => {
    const entry = readFields(payload);
    const key = optionalStringField(entry, 1) ?? "";
    const valuePayload = optionalBytesField(entry, 2);
    const result: OtlpKeyValue = { key };
    if (valuePayload !== undefined) result.value = parseProtoAnyValue(valuePayload);
    return result;
  });
}

function parseProtoAnyValue(payload: Buffer): Record<string, unknown> {
  const fields = readFields(payload);
  const variants: Array<[number, string, (field: WireValue) => unknown]> = [
    [1, "stringValue", (field) => stringFromField(field, "stringValue")],
    [2, "boolValue", (field) => varintFromField(field, "boolValue") !== 0n],
    [3, "intValue", (field) => BigInt.asIntN(64, varintFromField(field, "intValue")).toString()],
    [4, "doubleValue", (field) => fixed64FromField(field, "doubleValue")],
    [5, "arrayValue", (field) => ({ values: bytesFields(readFields(bytesFromField(field, "arrayValue")), 1).map(parseProtoAnyValue) })],
    [6, "kvlistValue", (field) => ({ values: parseProtoKeyValues(readFields(bytesFromField(field, "kvlistValue")), 1) })],
    [7, "bytesValue", (field) => bytesFromField(field, "bytesValue").toString("base64")],
  ];
  for (const [fieldNumber, name, decode] of variants) {
    const value = fields.get(fieldNumber)?.[0];
    if (value !== undefined) return { [name]: decode(value) };
  }
  return {};
}

interface WireValue {
  wire: number;
  value: bigint | number | Buffer;
}

function readFields(payload: Buffer): Map<number, WireValue[]> {
  const result = new Map<number, WireValue[]>();
  let offset = 0;
  while (offset < payload.length) {
    const tag = readVarint(payload, offset);
    offset = tag.offset;
    const fieldNumber = Number(tag.value >> 3n);
    const wire = Number(tag.value & 7n);
    if (fieldNumber === 0 || wire === 3 || wire === 4 || wire > 5) {
      throw invalidParameter("OTLP protobuf request contains an invalid field tag.");
    }

    let value: WireValue["value"];
    if (wire === 0) {
      const decoded = readVarint(payload, offset);
      offset = decoded.offset;
      value = decoded.value;
    } else if (wire === 1) {
      ensureRemaining(payload, offset, 8);
      value = payload.subarray(offset, offset + 8);
      offset += 8;
    } else if (wire === 2) {
      const length = readVarint(payload, offset);
      offset = length.offset;
      if (length.value > BigInt(Number.MAX_SAFE_INTEGER)) throw invalidParameter("OTLP protobuf field is too large.");
      const byteLength = Number(length.value);
      ensureRemaining(payload, offset, byteLength);
      value = payload.subarray(offset, offset + byteLength);
      offset += byteLength;
    } else {
      ensureRemaining(payload, offset, 4);
      value = payload.readUInt32LE(offset);
      offset += 4;
    }

    const entries = result.get(fieldNumber) ?? [];
    entries.push({ wire, value });
    result.set(fieldNumber, entries);
  }
  return result;
}

function readVarint(payload: Buffer, start: number): { value: bigint; offset: number } {
  let value = 0n;
  let shift = 0n;
  let offset = start;
  for (let index = 0; index < 10; index += 1) {
    if (offset >= payload.length) throw invalidParameter("OTLP protobuf request contains a truncated varint.");
    const byte = payload[offset++]!;
    value |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value, offset };
    shift += 7n;
  }
  throw invalidParameter("OTLP protobuf request contains an oversized varint.");
}

function ensureRemaining(payload: Buffer, offset: number, length: number): void {
  if (!Number.isSafeInteger(length) || length < 0 || offset + length > payload.length) {
    throw invalidParameter("OTLP protobuf request contains a truncated field.");
  }
}

function bytesFields(fields: Map<number, WireValue[]>, number: number): Buffer[] {
  return (fields.get(number) ?? []).map((field) => bytesFromField(field, "field " + number));
}

function optionalBytesField(fields: Map<number, WireValue[]>, number: number): Buffer | undefined {
  const field = fields.get(number)?.[0];
  return field === undefined ? undefined : bytesFromField(field, "field " + number);
}

function requiredBytesField(fields: Map<number, WireValue[]>, number: number): Buffer {
  const value = optionalBytesField(fields, number);
  if (value === undefined) throw invalidParameter("OTLP protobuf span is missing field " + number + ".");
  return value;
}

function bytesFromField(field: WireValue, name: string): Buffer {
  if (field.wire !== 2 || !Buffer.isBuffer(field.value)) throw invalidParameter("OTLP protobuf " + name + " has an invalid wire type.");
  return field.value;
}

function optionalStringField(fields: Map<number, WireValue[]>, number: number): string | undefined {
  const field = fields.get(number)?.[0];
  return field === undefined ? undefined : stringFromField(field, "field " + number);
}

function stringFromField(field: WireValue, name: string): string {
  return bytesFromField(field, name).toString("utf8");
}

function optionalVarintField(fields: Map<number, WireValue[]>, number: number): bigint | undefined {
  const field = fields.get(number)?.[0];
  return field === undefined ? undefined : varintFromField(field, "field " + number);
}

function varintFromField(field: WireValue, name: string): bigint {
  if (field.wire !== 0 || typeof field.value !== "bigint") throw invalidParameter("OTLP protobuf " + name + " has an invalid wire type.");
  return field.value;
}

function optionalFixed64Field(fields: Map<number, WireValue[]>, number: number): bigint | undefined {
  const field = fields.get(number)?.[0];
  if (field === undefined) return undefined;
  if (field.wire !== 1 || !Buffer.isBuffer(field.value) || field.value.byteLength !== 8) {
    throw invalidParameter("OTLP protobuf field " + number + " has an invalid wire type.");
  }
  return field.value.readBigUInt64LE(0);
}

function fixed64FromField(field: WireValue, name: string): number {
  if (field.wire !== 1 || !Buffer.isBuffer(field.value) || field.value.byteLength !== 8) {
    throw invalidParameter("OTLP protobuf " + name + " has an invalid wire type.");
  }
  return field.value.readDoubleLE(0);
}

function optionalFixed32Field(fields: Map<number, WireValue[]>, number: number): number | undefined {
  const field = fields.get(number)?.[0];
  if (field === undefined) return undefined;
  if (field.wire !== 5 || typeof field.value !== "number") throw invalidParameter("OTLP protobuf field " + number + " has an invalid wire type.");
  return field.value;
}

function normalizeHexId(value: unknown, length: number, name: string): string {
  if (typeof value !== "string" || value.length !== length || !/^[a-fA-F0-9]+$/.test(value) || /^0+$/.test(value)) {
    throw invalidParameter("OTLP " + name + " must be a non-zero " + length + "-character hexadecimal ID.");
  }
  return value.toLowerCase();
}

function normalizeUint64(value: unknown, name: string): string {
  try {
    if (typeof value !== "string" && typeof value !== "number") throw new Error();
    if (typeof value === "number" && (!Number.isSafeInteger(value) || value < 0)) throw new Error();
    const parsed = BigInt(value);
    if (parsed < 0n || parsed > 18_446_744_073_709_551_615n) throw new Error();
    return parsed.toString();
  } catch {
    throw invalidParameter("OTLP " + name + " must be an unsigned 64-bit integer.");
  }
}

function parseJsonKeyValues(value: unknown, name: string): OtlpKeyValue[] {
  const entries = optionalArray(value, "'" + name + "' must be an array.");
  return entries.map((entry) => {
    const record = asRecord(entry, "Each " + name + " entry must be an object.");
    const key = requiredString(record.key, name + " key");
    const item: OtlpKeyValue = { key };
    if (record.value !== undefined) item.value = asRecord(record.value, name + " value must be an object.");
    return item;
  });
}

function optionalArray(value: unknown, message: string): unknown[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidParameter(message);
  return value;
}

function asRecord(value: unknown, message: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalidParameter(message);
  return value as Record<string, unknown>;
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== "string") throw invalidParameter("OTLP " + name + " must be a string.");
  return value;
}

function requiredInteger(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw invalidParameter("OTLP " + name + " must be an integer.");
  return value;
}

function normalizeEnum(value: unknown, name: string, names: Record<string, number>): number {
  if (typeof value === "number") return requiredInteger(value, name);
  if (typeof value === "string") {
    const normalized = value.toUpperCase();
    if (Object.hasOwn(names, normalized)) return names[normalized]!;
  }
  throw invalidParameter("OTLP " + name + " is invalid.");
}
