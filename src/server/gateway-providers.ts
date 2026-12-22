import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { request as httpRequest, type IncomingMessage, type RequestOptions as HttpRequestOptions } from "node:http";
import { request as httpsRequest, type RequestOptions as HttpsRequestOptions } from "node:https";
import { Readable } from "node:stream";
import type { IncomingHttpHeaders } from "node:http";
import type { MlflowGatewayRuntimeEndpoint, MlflowGatewayRuntimeModel } from "./gateway.js";
import { cleanHostname, isPublicAddress, resolvePublicAddresses } from "./webhooks.js";
import { invalidParameter, MlflowServiceError } from "./service-error.js";
import { assertGatewayProviderAllowed } from "./gateway-catalog.js";
import type { LookupAddress } from "node:dns";
import type { LookupFunction } from "node:net";

export type MlflowGatewayInvocationKind = "chat" | "embeddings" | "responses" | "responses-compact" | "anthropic-messages";
export type MlflowGatewayInvocationStyle = "mlflow" | "openai" | "anthropic";

export interface MlflowGatewayInvocation {
  kind: MlflowGatewayInvocationKind;
  style: MlflowGatewayInvocationStyle;
  payload: Record<string, unknown>;
  headers: IncomingHttpHeaders;
}

export interface MlflowGatewayProviderOptions {
  allowPrivateTargets?: boolean;
  allowedSchemes?: string[];
  signal?: AbortSignal;
  beforeAttempt?: (model: MlflowGatewayRuntimeModel) => Promise<void>;
}

export interface MlflowGatewayProviderResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: Readable;
  model: MlflowGatewayRuntimeModel;
}

interface ProviderFamily {
  kind: "openai" | "anthropic";
  baseUrl: string;
  supportsResponsesApi: boolean;
}

interface ProviderPlan {
  url: URL;
  body: string;
  headers: Record<string, string>;
  model: MlflowGatewayRuntimeModel;
  translateAnthropicChat: boolean;
  stream: boolean;
}

interface UpstreamResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: IncomingMessage;
}

const maximumBufferedErrorBytes = 2 * 1024 * 1024;
const maximumBufferedResponseBytes = 32 * 1024 * 1024;
const providerTimeoutMs = 120_000;

export async function invokeMlflowGateway(
  endpoint: MlflowGatewayRuntimeEndpoint,
  invocation: MlflowGatewayInvocation,
  options: MlflowGatewayProviderOptions = {},
): Promise<MlflowGatewayProviderResponse> {
  const candidates = routeCandidates(endpoint);
  if (candidates.length === 0) throw new MlflowServiceError("INVALID_STATE", 400, "The gateway endpoint has no configured models.");
  let lastError: unknown;
  for (let index = 0; index < candidates.length; index += 1) {
    options.signal?.throwIfAborted();
    const model = candidates[index]!;
    const plan = createProviderPlan(model, invocation);
    try {
      await options.beforeAttempt?.(model);
      const upstream = await requestProvider(plan, options);
      const shouldRetry = isRetryableStatus(upstream.statusCode) && index + 1 < candidates.length;
      if (shouldRetry) {
        await readBounded(upstream.body, maximumBufferedErrorBytes);
        continue;
      }
      if (upstream.statusCode >= 400) {
        const body = await readBounded(upstream.body, maximumBufferedErrorBytes);
        return { statusCode: upstream.statusCode, headers: upstream.headers, body: Readable.from([body]), model };
      }
      if (plan.translateAnthropicChat) {
        if (plan.stream || isEventStream(upstream.headers["content-type"])) {
          return {
            statusCode: upstream.statusCode,
            headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" },
            body: Readable.from(translateAnthropicStream(upstream.body)),
            model,
          };
        }
        const bytes = await readBounded(upstream.body, maximumBufferedResponseBytes);
        return {
          statusCode: upstream.statusCode,
          headers: { "content-type": "application/json; charset=utf-8" },
          body: Readable.from([JSON.stringify(anthropicChatResponse(JSON.parse(bytes.toString("utf8")) as Record<string, unknown>))]),
          model,
        };
      }
      return { statusCode: upstream.statusCode, headers: upstream.headers, body: upstream.body, model };
    } catch (error) {
      options.signal?.throwIfAborted();
      lastError = error;
      if (error instanceof MlflowServiceError) throw error;
      if (index + 1 >= candidates.length) {
        throw new MlflowServiceError("INTERNAL_ERROR", 502, "The configured Gateway provider could not be reached.");
      }
    }
  }
  if (lastError !== undefined) throw new MlflowServiceError("INTERNAL_ERROR", 502, "The configured Gateway provider could not be reached.");
  throw new MlflowServiceError("INTERNAL_ERROR", 502, "The Gateway could not complete the provider request.");
}

export function routeCandidates(endpoint: MlflowGatewayRuntimeEndpoint): MlflowGatewayRuntimeModel[] {
  const primary = endpoint.models.filter((item) => item.mapping.linkage_type === "PRIMARY");
  if (endpoint.endpoint.routing_strategy !== "FALLBACK") {
    const totalWeight = primary.reduce((total, item) => total + item.mapping.weight, 0);
    if (totalWeight <= 0) return [];
    let target = Math.random() * totalWeight;
    for (const model of primary) {
      target -= model.mapping.weight;
      if (target < 0) return [model];
    }
    return primary.length === 0 ? [] : [primary[primary.length - 1]!];
  }
  const fallback = endpoint.models
    .filter((item) => item.mapping.linkage_type === "FALLBACK")
    .sort((left, right) => (left.mapping.fallback_order ?? 0) - (right.mapping.fallback_order ?? 0));
  const maximumAttempts = endpoint.endpoint.fallback_config?.max_attempts;
  const models = [...primary, ...fallback];
  return maximumAttempts === undefined ? models : models.slice(0, maximumAttempts);
}

function createProviderPlan(model: MlflowGatewayRuntimeModel, invocation: MlflowGatewayInvocation): ProviderPlan {
  const family = providerFamily(model);
  const provider = model.definition.provider.toLowerCase();
  if (invocation.style === "anthropic" && family.kind !== "anthropic") {
    throw invalidParameter("The selected endpoint model does not use the Anthropic Messages API.");
  }
  if (invocation.style === "openai" && family.kind !== "openai") {
    throw invalidParameter("The selected endpoint model does not use an OpenAI-compatible API.");
  }
  if (invocation.kind === "anthropic-messages" && family.kind !== "anthropic") {
    throw invalidParameter("The selected endpoint model does not use the Anthropic Messages API.");
  }
  if ((invocation.kind === "responses" || invocation.kind === "responses-compact") && !family.supportsResponsesApi) {
    throw invalidParameter("The selected endpoint model does not support the OpenAI Responses API.");
  }
  if (invocation.kind === "embeddings" && family.kind === "anthropic") {
    throw invalidParameter("The Anthropic provider does not support embeddings.");
  }

  const rawAnthropic = invocation.kind === "anthropic-messages";
  const translateAnthropicChat = invocation.style === "mlflow"
    && invocation.kind === "chat"
    && family.kind === "anthropic";
  const path = rawAnthropic
    ? "messages"
    : invocation.kind === "embeddings"
      ? "embeddings"
      : invocation.kind === "responses"
        ? "responses"
        : invocation.kind === "responses-compact"
          ? "responses/compact"
          : "chat/completions";
  const url = appendProviderPath(family.baseUrl, path);
  const stream = invocation.payload.stream === true;
  const body = rawAnthropic
    ? replaceModel(invocation.payload, model.definition.model_name)
    : translateAnthropicChat
      ? openAiChatToAnthropic(invocation.payload, model.definition.model_name)
      : includeOpenAiStreamUsage(
        replaceModel(invocation.payload, model.definition.model_name),
        invocation.kind,
        stream,
      );
  const apiKey = findCredential(model.secret_values, [
    "api_key",
    "token",
    "access_token",
    provider === "gemini"
      ? "gemini_api_key"
      : family.kind === "openai" ? "openai_api_key" : "anthropic_api_key",
  ]);
  if (apiKey === undefined) throw invalidParameter("The model definition secret must contain an API key or token.");
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: stream ? "text/event-stream, application/json" : "application/json",
  };
  if (family.kind === "anthropic") {
    headers["x-api-key"] = apiKey;
    headers["anthropic-version"] = invocation.headers["anthropic-version"]?.toString()
      ?? model.auth_config.anthropic_version
      ?? "2023-06-01";
    copyHeader(invocation.headers, headers, "anthropic-beta");
  } else {
    headers.authorization = "Bearer " + apiKey;
    copyHeader(invocation.headers, headers, "openai-organization");
    copyHeader(invocation.headers, headers, "openai-project");
    copyHeader(invocation.headers, headers, "openai-beta");
  }
  return {
    url,
    body: JSON.stringify(body),
    headers,
    model,
    translateAnthropicChat,
    stream,
  };
}

function providerFamily(model: MlflowGatewayRuntimeModel): ProviderFamily {
  const provider = model.definition.provider.toLowerCase();
  assertGatewayProviderAllowed(provider);
  const configuredBase = model.auth_config.api_base;
  if (provider === "anthropic") {
    return { kind: "anthropic", baseUrl: configuredBase ?? "https://api.anthropic.com/v1", supportsResponsesApi: false };
  }
  if (provider === "openai") {
    return { kind: "openai", baseUrl: configuredBase ?? "https://api.openai.com/v1", supportsResponsesApi: true };
  }
  if (provider === "gemini") {
    return {
      kind: "openai",
      baseUrl: configuredBase ?? "https://generativelanguage.googleapis.com/v1beta/openai",
      supportsResponsesApi: false,
    };
  }
  if (configuredBase !== undefined && configuredBase.length > 0) {
    return { kind: "openai", baseUrl: configuredBase, supportsResponsesApi: true };
  }
  throw invalidParameter("Provider '" + model.definition.provider + "' requires an OpenAI-compatible auth_config.api_base.");
}

function replaceModel(payload: Record<string, unknown>, modelName: string): Record<string, unknown> {
  return { ...payload, model: modelName };
}

function includeOpenAiStreamUsage(
  payload: Record<string, unknown>,
  kind: MlflowGatewayInvocationKind,
  stream: boolean,
): Record<string, unknown> {
  if (!stream || kind !== "chat") return payload;
  const configured = typeof payload.stream_options === "object" && payload.stream_options !== null && !Array.isArray(payload.stream_options)
    ? payload.stream_options as Record<string, unknown>
    : {};
  return { ...payload, stream_options: { ...configured, include_usage: true } };
}

function openAiChatToAnthropic(payload: Record<string, unknown>, modelName: string): Record<string, unknown> {
  if (!Array.isArray(payload.messages)) throw invalidParameter("Chat invocations must include a messages array.");
  const system: unknown[] = [];
  const messages: Array<Record<string, unknown>> = [];
  for (const value of payload.messages) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw invalidParameter("Each chat message must be an object.");
    }
    const message = value as Record<string, unknown>;
    const role = message.role;
    if (role === "system" || role === "developer") {
      const content = anthropicContent(message.content);
      if (Array.isArray(content)) system.push(...content);
      else system.push({ type: "text", text: String(content ?? "") });
      continue;
    }
    if (role === "tool") {
      messages.push({
        role: "user",
        content: [{
          type: "tool_result",
          tool_use_id: requiredString(message.tool_call_id, "tool_call_id"),
          content: message.content ?? "",
        }],
      });
      continue;
    }
    if (role !== "user" && role !== "assistant") throw invalidParameter("Chat messages must use system, developer, user, assistant, or tool roles.");
    const content = anthropicContent(message.content);
    const blocks: unknown[] = Array.isArray(content)
      ? content
      : content === null || content === undefined ? [] : [{ type: "text", text: content }];
    if (Array.isArray(message.tool_calls)) {
      for (const toolCall of message.tool_calls) blocks.push(openAiToolCallToAnthropic(toolCall));
    }
    messages.push({ role, content: blocks });
  }
  const result: Record<string, unknown> = {
    model: modelName,
    messages,
    max_tokens: payload.max_tokens ?? payload.max_completion_tokens ?? 1024,
  };
  if (system.length > 0) result.system = system;
  for (const key of [
    "temperature",
    "top_p",
    "top_k",
    "stream",
    "metadata",
    "thinking",
    "service_tier",
  ]) {
    if (payload[key] !== undefined) result[key] = payload[key];
  }
  if (payload.stop !== undefined) result.stop_sequences = payload.stop;
  if (Array.isArray(payload.tools)) result.tools = payload.tools.map(openAiToolToAnthropic);
  if (payload.tool_choice !== undefined) result.tool_choice = openAiToolChoiceToAnthropic(payload.tool_choice);
  for (const [key, value] of Object.entries(payload)) {
    if (["model", "messages", "max_tokens", "max_completion_tokens", "stop", "temperature", "top_p", "top_k", "stream", "metadata", "thinking", "service_tier", "tools", "tool_choice", "logprobs", "top_logprobs", "frequency_penalty", "presence_penalty"].includes(key)) continue;
    if (result[key] === undefined) result[key] = value;
  }
  return result;
}

function anthropicContent(value: unknown): unknown {
  if (typeof value === "string" || value === null || value === undefined) return value;
  if (!Array.isArray(value)) throw invalidParameter("Message content must be a string or an array.");
  return value.map((part) => {
    if (typeof part !== "object" || part === null || Array.isArray(part)) return part;
    const item = part as Record<string, unknown>;
    if (item.type === "text") return { type: "text", text: item.text ?? "" };
    if (item.type === "image_url") {
      const imageUrl = typeof item.image_url === "string"
        ? item.image_url
        : typeof item.image_url === "object" && item.image_url !== null
          ? (item.image_url as Record<string, unknown>).url
          : undefined;
      if (typeof imageUrl === "string" && imageUrl.startsWith("data:")) {
        const match = /^data:([^;]+);base64,(.+)$/.exec(imageUrl);
        if (match !== null) return { type: "image", source: { type: "base64", media_type: match[1], data: match[2] } };
      }
      if (typeof imageUrl === "string") return { type: "image", source: { type: "url", url: imageUrl } };
    }
    return item;
  });
}

function openAiToolCallToAnthropic(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalidParameter("Each tool call must be an object.");
  const toolCall = value as Record<string, unknown>;
  const fn = toolCall.function;
  if (typeof fn !== "object" || fn === null || Array.isArray(fn)) throw invalidParameter("Tool calls must include a function object.");
  const functionValue = fn as Record<string, unknown>;
  let input: unknown = {};
  if (typeof functionValue.arguments === "string" && functionValue.arguments.length > 0) {
    try {
      input = JSON.parse(functionValue.arguments) as unknown;
    } catch {
      throw invalidParameter("Tool call arguments must contain valid JSON.");
    }
  }
  return {
    type: "tool_use",
    id: requiredString(toolCall.id, "tool_call.id"),
    name: requiredString(functionValue.name, "tool_call.function.name"),
    input,
  };
}

function openAiToolToAnthropic(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalidParameter("Each tool must be an object.");
  const tool = value as Record<string, unknown>;
  const fn = tool.function;
  if (typeof fn !== "object" || fn === null || Array.isArray(fn)) throw invalidParameter("Tools must include a function object.");
  const functionValue = fn as Record<string, unknown>;
  return {
    name: requiredString(functionValue.name, "tool.function.name"),
    ...(typeof functionValue.description === "string" ? { description: functionValue.description } : {}),
    input_schema: functionValue.parameters ?? { type: "object", properties: {} },
  };
}

function openAiToolChoiceToAnthropic(value: unknown): unknown {
  if (value === "auto") return { type: "auto" };
  if (value === "required") return { type: "any" };
  if (value === "none") return undefined;
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const choice = value as Record<string, unknown>;
    if (choice.type === "function" && typeof choice.function === "object" && choice.function !== null) {
      const fn = choice.function as Record<string, unknown>;
      return { type: "tool", name: requiredString(fn.name, "tool_choice.function.name") };
    }
  }
  return undefined;
}

function anthropicChatResponse(value: Record<string, unknown>): Record<string, unknown> {
  const content = Array.isArray(value.content) ? value.content : [];
  const text = content.flatMap((block) => {
    if (typeof block !== "object" || block === null || Array.isArray(block)) return [];
    const item = block as Record<string, unknown>;
    return item.type === "text" && typeof item.text === "string" ? [item.text] : [];
  }).join("");
  const toolCalls = content.flatMap((block) => {
    if (typeof block !== "object" || block === null || Array.isArray(block)) return [];
    const item = block as Record<string, unknown>;
    if (item.type !== "tool_use" || typeof item.name !== "string") return [];
    return [{
      id: typeof item.id === "string" ? item.id : "call_" + randomUUID().replaceAll("-", ""),
      type: "function",
      function: { name: item.name, arguments: JSON.stringify(item.input ?? {}) },
    }];
  });
  const usage = typeof value.usage === "object" && value.usage !== null
    ? value.usage as Record<string, unknown>
    : {};
  const promptTokens = numeric(usage.input_tokens);
  const completionTokens = numeric(usage.output_tokens);
  return {
    id: typeof value.id === "string" ? "chatcmpl-" + value.id : "chatcmpl-" + randomUUID().replaceAll("-", ""),
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: typeof value.model === "string" ? value.model : "",
    choices: [{
      index: 0,
      message: {
        role: "assistant",
        content: text.length === 0 ? null : text,
        ...(toolCalls.length === 0 ? {} : { tool_calls: toolCalls }),
      },
      finish_reason: value.stop_reason === "max_tokens"
        ? "length"
        : value.stop_reason === "tool_use" ? "tool_calls" : "stop",
    }],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
      ...(numeric(usage.cache_read_input_tokens) === 0 ? {} : { cache_read_input_tokens: numeric(usage.cache_read_input_tokens) }),
      ...(numeric(usage.cache_creation_input_tokens) === 0 ? {} : { cache_creation_input_tokens: numeric(usage.cache_creation_input_tokens) }),
    },
  };
}

async function* translateAnthropicStream(source: IncomingMessage): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  let completionId = "chatcmpl-" + randomUUID().replaceAll("-", "");
  let modelName = "";
  let started = false;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadInputTokens = 0;
  let cacheCreationInputTokens = 0;
  for await (const chunk of source) {
    buffer = (buffer + decoder.decode(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk), { stream: true }))
      .replace(/\r\n/g, "\n");
    let boundary = buffer.indexOf("\n\n");
    while (boundary >= 0) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const data = frame.split("\n").find((line) => line.startsWith("data:"));
      if (data !== undefined) {
        const payload = data.slice(5).trim();
        if (payload.length > 0 && payload !== "[DONE]") {
          let event: Record<string, unknown>;
          try {
            event = JSON.parse(payload) as Record<string, unknown>;
          } catch {
            boundary = buffer.indexOf("\n\n");
            continue;
          }
          const type = event.type;
          if (type === "message_start") {
            const message = typeof event.message === "object" && event.message !== null
              ? event.message as Record<string, unknown>
              : {};
            if (typeof message.id === "string") completionId = "chatcmpl-" + message.id;
            if (typeof message.model === "string") modelName = message.model;
            const usage = typeof message.usage === "object" && message.usage !== null
              ? message.usage as Record<string, unknown>
              : {};
            inputTokens = numeric(usage.input_tokens);
            cacheReadInputTokens = numeric(usage.cache_read_input_tokens);
            cacheCreationInputTokens = numeric(usage.cache_creation_input_tokens);
            yield sseChunk(completionId, modelName, { role: "assistant" }, null);
            started = true;
          } else if (type === "content_block_start") {
            if (!started) {
              yield sseChunk(completionId, modelName, { role: "assistant" }, null);
              started = true;
            }
            const block = typeof event.content_block === "object" && event.content_block !== null
              ? event.content_block as Record<string, unknown>
              : {};
            if (block.type === "tool_use") {
              const index = numeric(event.index);
              yield sseChunk(completionId, modelName, {
                tool_calls: [{
                  index,
                  id: typeof block.id === "string" ? block.id : "call_" + index,
                  type: "function",
                  function: { name: typeof block.name === "string" ? block.name : "", arguments: "" },
                }],
              }, null);
            }
          } else if (type === "content_block_delta") {
            const delta = typeof event.delta === "object" && event.delta !== null
              ? event.delta as Record<string, unknown>
              : {};
            if (delta.type === "text_delta" && typeof delta.text === "string") {
              yield sseChunk(completionId, modelName, { content: delta.text }, null);
            } else if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") {
              yield sseChunk(completionId, modelName, {
                tool_calls: [{
                  index: numeric(event.index),
                  function: { arguments: delta.partial_json },
                }],
              }, null);
            }
          } else if (type === "message_delta") {
            const delta = typeof event.delta === "object" && event.delta !== null
              ? event.delta as Record<string, unknown>
              : {};
            const usage = typeof event.usage === "object" && event.usage !== null
              ? event.usage as Record<string, unknown>
              : {};
            outputTokens = numeric(usage.output_tokens);
            const reason = delta.stop_reason === "max_tokens" ? "length" : delta.stop_reason === "tool_use" ? "tool_calls" : "stop";
            yield sseChunk(completionId, modelName, {}, reason, {
              prompt_tokens: inputTokens,
              completion_tokens: outputTokens,
              total_tokens: inputTokens + outputTokens,
              cache_read_input_tokens: cacheReadInputTokens,
              cache_creation_input_tokens: cacheCreationInputTokens,
            });
          } else if (type === "message_stop") {
            yield "data: [DONE]\n\n";
          }
        }
      }
      boundary = buffer.indexOf("\n\n");
    }
  }
  buffer = (buffer + decoder.decode()).replace(/\r\n/g, "\n");
}

function sseChunk(
  id: string,
  model: string,
  delta: Record<string, unknown>,
  finishReason: string | null,
  usage?: Record<string, unknown>,
): string {
  return "data: " + JSON.stringify({
    id,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    ...(usage === undefined ? {} : { usage }),
  }) + "\n\n";
}

async function requestProvider(plan: ProviderPlan, options: MlflowGatewayProviderOptions): Promise<UpstreamResponse> {
  const hostname = cleanHostname(plan.url.hostname);
  let addresses: LookupAddress[];
  try {
    addresses = await resolvePublicAddresses(hostname, options.allowPrivateTargets ?? false);
  } catch {
    throw invalidParameter("The configured provider URL does not resolve to an address allowed by the Gateway network policy.");
  }
  if (addresses.length === 0 || (!(options.allowPrivateTargets ?? false) && addresses.some((entry) => !isPublicAddress(entry.address)))) {
    throw invalidParameter("The configured provider URL resolves to an address blocked by the Gateway network policy.");
  }
  const allowedSchemes = options.allowedSchemes ?? ["https"];
  if (!allowedSchemes.includes(plan.url.protocol.slice(0, -1))) {
    throw invalidParameter("The configured provider URL uses a scheme that is not enabled for the Gateway.");
  }
  const pinnedLookup: LookupFunction = (_host, lookupOptions, callback) => {
    const available = lookupOptions?.family
      ? addresses.filter((item) => item.family === lookupOptions.family)
      : addresses;
    const selected = available[0] ?? addresses[0];
    if (selected === undefined) {
      callback(Object.assign(new Error("Provider host resolved without an address."), { code: "ENOTFOUND" }), "");
      return;
    }
    if (lookupOptions?.all) callback(null, available.length > 0 ? available : [selected]);
    else callback(null, selected.address, selected.family);
  };
  const requestOptions = {
    protocol: plan.url.protocol,
    hostname,
    port: plan.url.port || undefined,
    path: plan.url.pathname + plan.url.search,
    method: "POST",
    headers: {
      ...plan.headers,
      "content-length": Buffer.byteLength(plan.body).toString(),
    },
    lookup: pinnedLookup,
    agent: false,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  };
  return await new Promise<UpstreamResponse>((resolve, reject) => {
    const request = plan.url.protocol === "https:"
      ? httpsRequest(requestOptions as HttpsRequestOptions, (response) => resolve({
        statusCode: response.statusCode ?? 502,
        headers: selectedResponseHeaders(response.headers),
        body: response,
      }))
      : httpRequest(requestOptions as HttpRequestOptions, (response) => resolve({
        statusCode: response.statusCode ?? 502,
        headers: selectedResponseHeaders(response.headers),
        body: response,
      }));
    request.setTimeout(providerTimeoutMs, () => request.destroy(new Error("Provider request timed out.")));
    request.once("error", reject);
    request.end(plan.body);
  });
}

function appendProviderPath(baseValue: string, path: string): URL {
  let base: URL;
  try {
    base = new URL(baseValue);
  } catch {
    throw invalidParameter("The model connection api_base must be an absolute URL.");
  }
  if (base.username.length > 0 || base.password.length > 0 || base.hash.length > 0 || base.search.length > 0) {
    throw invalidParameter("The model connection api_base cannot contain credentials, a query, or a fragment.");
  }
  const prefix = base.pathname.replace(/\/+$/, "");
  base.pathname = prefix + "/" + path.replace(/^\/+/, "");
  return base;
}

function selectedResponseHeaders(headers: IncomingMessage["headers"]): Record<string, string> {
  const names = [
    "content-type",
    "content-encoding",
    "cache-control",
    "retry-after",
    "x-request-id",
    "openai-processing-ms",
    "openai-version",
    "anthropic-ratelimit-requests-limit",
    "anthropic-ratelimit-requests-remaining",
    "anthropic-ratelimit-tokens-limit",
    "anthropic-ratelimit-tokens-remaining",
    "anthropic-ratelimit-tokens-reset",
  ];
  const result: Record<string, string> = {};
  for (const name of names) {
    const value = headers[name];
    if (typeof value === "string") result[name] = value;
  }
  return result;
}

function copyHeader(source: IncomingHttpHeaders, target: Record<string, string>, name: string): void {
  const value = source[name];
  if (typeof value === "string") target[name] = value;
}

function findCredential(values: Record<string, string>, keys: string[]): string | undefined {
  const entries = new Map(Object.entries(values).map(([key, value]) => [key.toLowerCase(), value]));
  for (const key of keys) {
    const value = entries.get(key.toLowerCase());
    if (value !== undefined && value.length > 0) return value;
  }
  return undefined;
}

function isRetryableStatus(statusCode: number): boolean {
  return statusCode === 429 || statusCode >= 500;
}

function isEventStream(value: string | undefined): boolean {
  return value?.toLowerCase().includes("text/event-stream") ?? false;
}

async function readBounded(stream: Readable, maximumBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const value of stream) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
    const remaining = maximumBytes - size;
    if (chunk.byteLength > remaining) {
      if (remaining > 0) {
        chunks.push(chunk.subarray(0, remaining));
        size += remaining;
      }
      continue;
    }
    chunks.push(chunk);
    size += chunk.byteLength;
  }
  return Buffer.concat(chunks, size);
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0) throw invalidParameter(name + " must be a non-empty string.");
  return value;
}

function numeric(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
