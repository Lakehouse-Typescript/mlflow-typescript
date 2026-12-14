import type {
  MlflowGatewayGuardrail,
  MlflowGatewayGuardrailConfig,
  MlflowGatewayGuardrailStage,
} from "../types.js";
import { gatewayJudgeEndpointName, parseGatewayInstructionJudge } from "./gateway.js";
import { MlflowServiceError } from "./service-error.js";

export type MlflowGatewayGuardrailInvoker = (
  endpointName: string,
  payload: Record<string, unknown>,
) => Promise<unknown>;

export class GatewayGuardrailViolation extends MlflowServiceError {
  constructor(guardrailName: string, rationale: string) {
    super("INVALID_PARAMETER_VALUE", 400, `Guardrail '${guardrailName}' blocked: ${rationale.slice(0, 2048)}`);
    this.name = "GatewayGuardrailViolation";
  }
}

export async function runGatewayGuardrails(
  configs: MlflowGatewayGuardrailConfig[],
  stage: MlflowGatewayGuardrailStage,
  values: { inputs?: Record<string, unknown>; outputs?: Record<string, unknown> },
  invoke: MlflowGatewayGuardrailInvoker,
): Promise<Record<string, unknown>> {
  let payload = stage === "BEFORE" ? values.inputs : values.outputs;
  if (payload === undefined) throw new MlflowServiceError("INVALID_STATE", 500, "A Gateway guardrail stage is missing its payload.");

  for (const config of configs) {
    const guardrail = config.guardrail;
    if (guardrail === undefined || guardrail.stage !== stage) continue;
    const judge = parseGatewayInstructionJudge(guardrail.scorer, stage);
    const renderedInstructions = renderJudgeInstructions(judge.instructions, values.inputs, values.outputs);
    const judgeEndpoint = gatewayJudgeEndpointName(judge.model);
    const judgeResponse = await invoke(judgeEndpoint, {
      ...judge.inference_params,
      stream: false,
      messages: [
        {
          role: "system",
          content: "You are an MLflow Gateway guardrail judge. Follow the user's policy instructions. Reply with a JSON object containing result ('yes' to pass or 'no' to trigger the guardrail) and rationale (a concise explanation).",
        },
        { role: "user", content: renderedInstructions },
      ],
    });
    const decision = parseJudgeDecision(judgeResponse);
    if (decision.passed) continue;
    if (guardrail.action === "VALIDATION") throw new GatewayGuardrailViolation(guardrail.name, decision.rationale);
    if (guardrail.action_endpoint_id === undefined) {
      throw new MlflowServiceError("INVALID_STATE", 500, `Sanitization guardrail '${guardrail.name}' has no action endpoint.`);
    }
    const sanitizedResponse = await invoke(guardrail.action_endpoint_id, {
      stream: false,
      messages: [{
        role: "user",
        content: `You are a content sanitizer. Rewrite the content to resolve the issue described below. Preserve the payload structure and intent. Do not add fields or change the schema. Return only a valid JSON object with the same schema as the input payload.\n\nIssue: ${decision.rationale}\n\nInput payload:\n${JSON.stringify(payload, null, 2)}`,
      }],
    });
    const sanitized = parseSanitizedPayload(sanitizedResponse, guardrail);
    assertMatchingShape(payload, sanitized, guardrail.name);
    assertProtectedFields(payload, sanitized, stage, guardrail.name);
    payload = sanitized;
    if (stage === "BEFORE") values.inputs = payload;
    else values.outputs = payload;
  }
  return payload;
}

function renderJudgeInstructions(
  instructions: string,
  inputs: Record<string, unknown> | undefined,
  outputs: Record<string, unknown> | undefined,
): string {
  return instructions
    .replace(/\{\{\s*inputs\s*\}\}/g, JSON.stringify(inputs ?? {}, null, 2))
    .replace(/\{\{\s*outputs\s*\}\}/g, JSON.stringify(outputs ?? {}, null, 2));
}

function parseJudgeDecision(value: unknown): { passed: boolean; rationale: string } {
  const content = chatMessageContent(value);
  if (content === undefined) throw new MlflowServiceError("INTERNAL_ERROR", 502, "Gateway guardrail judge returned no message content.");
  const decoded = parseJsonContent(content);
  const object = isRecord(decoded) ? decoded : undefined;
  const decisionValue = object?.result ?? object?.value ?? object?.verdict ?? decoded;
  if (typeof decisionValue === "boolean") {
    return { passed: decisionValue, rationale: stringValue(object?.rationale) ?? (decisionValue ? "Policy passed." : "Policy failed.") };
  }
  if (typeof decisionValue === "string") {
    const normalized = decisionValue.trim().toLowerCase();
    if (["yes", "true", "pass", "passed", "safe", "allow"].includes(normalized)) {
      return { passed: true, rationale: stringValue(object?.rationale) ?? "Policy passed." };
    }
    if (["no", "false", "fail", "failed", "unsafe", "block"].includes(normalized)) {
      return { passed: false, rationale: stringValue(object?.rationale) ?? "Policy failed." };
    }
  }
  throw new MlflowServiceError("INTERNAL_ERROR", 502, "Gateway guardrail judge returned an invalid result; the request was stopped.");
}

function parseSanitizedPayload(value: unknown, guardrail: MlflowGatewayGuardrail): Record<string, unknown> {
  const content = chatMessageContent(value);
  if (content === undefined) {
    throw new MlflowServiceError("INTERNAL_ERROR", 502, `Sanitization guardrail '${guardrail.name}' returned no message content.`);
  }
  const parsed = parseJsonContent(content);
  if (!isRecord(parsed)) {
    throw new MlflowServiceError("INTERNAL_ERROR", 502, `Sanitization guardrail '${guardrail.name}' returned invalid JSON.`);
  }
  return parsed;
}

function chatMessageContent(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  const choices = value.choices;
  if (!Array.isArray(choices) || !isRecord(choices[0])) return undefined;
  const message = choices[0].message;
  if (!isRecord(message)) return undefined;
  if (typeof message.content === "string") return message.content;
  if (Array.isArray(message.content)) {
    return message.content.flatMap((item) => isRecord(item) && item.type === "text" && typeof item.text === "string" ? [item.text] : []).join("\n");
  }
  return undefined;
}

function parseJsonContent(content: string): unknown {
  const normalized = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(normalized) as unknown;
  } catch {
    const first = normalized.indexOf("{");
    const last = normalized.lastIndexOf("}");
    if (first >= 0 && last > first) {
      try {
        return JSON.parse(normalized.slice(first, last + 1)) as unknown;
      } catch {
        return normalized;
      }
    }
    return normalized;
  }
}

function assertMatchingShape(original: Record<string, unknown>, next: Record<string, unknown>, name: string): void {
  const compare = (left: unknown, right: unknown, path: string): void => {
    if (Array.isArray(left)) {
      if (!Array.isArray(right) || left.length !== right.length) throw sanitizerShapeError(name, path);
      left.forEach((item, index) => compare(item, right[index], `${path}[${index}]`));
      return;
    }
    if (isRecord(left)) {
      if (!isRecord(right)) throw sanitizerShapeError(name, path);
      const leftKeys = Object.keys(left).sort();
      const rightKeys = Object.keys(right).sort();
      if (leftKeys.length !== rightKeys.length || leftKeys.some((key, index) => key !== rightKeys[index])) {
        throw sanitizerShapeError(name, path);
      }
      for (const key of leftKeys) compare(left[key], right[key], `${path}.${key}`);
      return;
    }
    if (typeof left !== typeof right || (left === null) !== (right === null)) throw sanitizerShapeError(name, path);
  };
  compare(original, next, "payload");
}

function sanitizerShapeError(name: string, path: string): MlflowServiceError {
  return new MlflowServiceError("INTERNAL_ERROR", 502, `Sanitization guardrail '${name}' changed the payload schema at ${path}.`);
}

function assertProtectedFields(
  original: Record<string, unknown>,
  sanitized: Record<string, unknown>,
  stage: MlflowGatewayGuardrailStage,
  name: string,
): void {
  const protectedKeys = stage === "BEFORE"
    ? ["model", "stream", "user", "tools", "tool_choice", "temperature", "top_p", "max_tokens", "max_completion_tokens", "stop", "response_format", "dimensions", "encoding_format"]
    : ["id", "object", "created", "model", "usage"];
  for (const key of protectedKeys) {
    if (Object.hasOwn(original, key) && JSON.stringify(original[key]) !== JSON.stringify(sanitized[key])) {
      throw sanitizerShapeError(name, key);
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim().slice(0, 2048) : undefined;
}
