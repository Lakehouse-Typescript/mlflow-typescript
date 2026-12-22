import { lookup as dnsLookup } from "node:dns/promises";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { request as httpRequest, type RequestOptions as HttpRequestOptions } from "node:http";
import { request as httpsRequest, type RequestOptions as HttpsRequestOptions } from "node:https";
import { BlockList, isIP } from "node:net";
import { dirname, resolve } from "node:path";
import type { LookupAddress } from "node:dns";
import type { LookupFunction } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import type { MlflowWebhookEventInput, MlflowWebhookEventName, MlflowWebhookTestResult } from "../types.js";
import { invalidParameter } from "./service-error.js";

const supportedWebhookEvents = [
  "registered_model.created",
  "model_version.created",
  "model_version_tag.set",
  "model_version_tag.deleted",
  "model_version_alias.created",
  "model_version_alias.deleted",
  "prompt.created",
  "prompt_version.created",
  "prompt_tag.set",
  "prompt_tag.deleted",
  "prompt_version_tag.set",
  "prompt_version_tag.deleted",
  "prompt_alias.created",
  "prompt_alias.deleted",
  "budget_policy.exceeded",
] as const satisfies readonly MlflowWebhookEventName[];

const eventActions: Record<string, readonly string[]> = {
  registered_model: ["created"],
  model_version: ["created"],
  model_version_tag: ["set", "deleted"],
  model_version_alias: ["created", "deleted"],
  prompt: ["created"],
  prompt_version: ["created"],
  prompt_tag: ["set", "deleted"],
  prompt_version_tag: ["set", "deleted"],
  prompt_alias: ["created", "deleted"],
  budget_policy: ["exceeded"],
};

const maximumUrlLength = 4096;
const maximumResponseBytes = 64 * 1024;
const requestTimeoutMs = 10_000;
const maximumAttempts = 3;
const maximumQueuedDeliveries = 1000;
const blockedAddressRanges: Array<[string, number, "ipv4" | "ipv6"]> = [
  ["0.0.0.0", 8, "ipv4"],
  ["10.0.0.0", 8, "ipv4"],
  ["100.64.0.0", 10, "ipv4"],
  ["127.0.0.0", 8, "ipv4"],
  ["169.254.0.0", 16, "ipv4"],
  ["172.16.0.0", 12, "ipv4"],
  ["192.0.0.0", 24, "ipv4"],
  ["192.0.2.0", 24, "ipv4"],
  ["192.88.99.0", 24, "ipv4"],
  ["192.168.0.0", 16, "ipv4"],
  ["198.18.0.0", 15, "ipv4"],
  ["198.51.100.0", 24, "ipv4"],
  ["203.0.113.0", 24, "ipv4"],
  ["224.0.0.0", 4, "ipv4"],
  ["240.0.0.0", 4, "ipv4"],
  ["::", 128, "ipv6"],
  ["::1", 128, "ipv6"],
  ["::ffff:0:0", 96, "ipv6"],
  ["64:ff9b::", 96, "ipv6"],
  ["64:ff9b:1::", 48, "ipv6"],
  ["100::", 64, "ipv6"],
  ["2001::", 23, "ipv6"],
  ["2001:db8::", 32, "ipv6"],
  ["2002::", 16, "ipv6"],
  ["3fff::", 20, "ipv6"],
  ["fc00::", 7, "ipv6"],
  ["fe80::", 10, "ipv6"],
  ["ff00::", 8, "ipv6"],
];
const blockedAddresses = new BlockList();
for (const [subnet, prefix, family] of blockedAddressRanges) blockedAddresses.addSubnet(subnet, prefix, family);
const globalIpv6Addresses = new BlockList();
globalIpv6Addresses.addSubnet("2000::", 3, "ipv6");

export const mlflowWebhookEvents = supportedWebhookEvents;

export interface MlflowWebhookDeliveryTarget {
  webhook_id: string;
  url: string;
  secret: string | null;
}

export function normalizeWebhookEvent(value: MlflowWebhookEventInput): MlflowWebhookEventName {
  let entity: string;
  let action: string;
  if (typeof value === "string") {
    const parts = value.toLowerCase().split(".");
    if (parts.length !== 2) throw invalidParameter(`Invalid webhook event '${value}'.`);
    [entity, action] = parts as [string, string];
  } else if (typeof value === "object" && value !== null && typeof value.entity === "string" && typeof value.action === "string") {
    entity = value.entity.toLowerCase();
    action = value.action.toLowerCase();
  } else {
    throw invalidParameter("Each webhook event must be an event name or an entity/action object.");
  }
  if (!eventActions[entity]?.includes(action)) {
    throw invalidParameter(`Unsupported webhook event '${entity}.${action}'.`);
  }
  return `${entity}.${action}` as MlflowWebhookEventName;
}

export function normalizeWebhookEvents(values: unknown): MlflowWebhookEventName[] {
  if (!Array.isArray(values)) throw invalidParameter("'events' must be an array.");
  const result: MlflowWebhookEventName[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const event = normalizeWebhookEvent(value as MlflowWebhookEventInput);
    if (!seen.has(event)) {
      seen.add(event);
      result.push(event);
    }
  }
  return result;
}

export function webhookEventDescriptor(event: MlflowWebhookEventName): { entity: string; action: string } {
  const [entity, action] = event.split(".");
  return { entity: (entity ?? "").toUpperCase(), action: (action ?? "").toUpperCase() };
}

export function webhookEventName(event: MlflowWebhookEventName | { entity: string; action: string }): MlflowWebhookEventName {
  return normalizeWebhookEvent(event);
}

export function validateWebhookMetadata(input: { name?: string; url?: string; events?: MlflowWebhookEventInput[]; status?: string }): void {
  if (input.name !== undefined && (input.name.trim().length === 0 || input.name.length > 256)) {
    throw invalidParameter("Webhook name must contain between 1 and 256 characters.");
  }
  if (input.url !== undefined) {
    if (input.url.length > maximumUrlLength) throw invalidParameter("Webhook URL is too long.");
    const url = parseWebhookUrl(input.url);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw invalidParameter("Webhook URLs must use HTTP or HTTPS.");
    }
  }
  if (input.events !== undefined) normalizeWebhookEvents(input.events);
  if (input.status !== undefined && input.status !== "ACTIVE" && input.status !== "DISABLED") {
    throw invalidParameter("Webhook status must be ACTIVE or DISABLED.");
  }
}

export async function validateWebhookUrl(urlValue: string, allowPrivateIps = false): Promise<void> {
  const url = parseWebhookUrl(urlValue);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw invalidParameter("Webhook URLs must use HTTP or HTTPS.");
  }
  const hostname = cleanHostname(url.hostname);
  let addresses: LookupAddress[];
  try {
    const literalFamily = isIP(hostname);
    addresses = literalFamily === 0
      ? await dnsLookup(hostname, { all: true, verbatim: true })
      : [{ address: hostname, family: literalFamily }];
  } catch {
    throw invalidParameter("Webhook host could not be resolved.");
  }
  if (addresses.length === 0) throw invalidParameter("Webhook host did not resolve to an address.");
  if (!allowPrivateIps && addresses.some((address) => !isPublicAddress(address.address))) {
    throw invalidParameter("Webhook hosts must resolve only to public IP addresses.");
  }
}

export class WebhookSecretVault {
  private readonly key: Buffer;

  constructor(databasePath: string, configuredKey?: string, configuredKeyPath?: string) {
    if (configuredKey !== undefined) {
      if (configuredKey.length === 0) throw invalidParameter("Webhook secret encryption key cannot be empty.");
      this.key = createHash("sha256").update(configuredKey, "utf8").digest();
      return;
    }
    if (databasePath === ":memory:" && configuredKeyPath === undefined) {
      this.key = randomBytes(32);
      return;
    }
    const isRemoteDatabase = databasePath.startsWith("postgres://")
      || databasePath.startsWith("postgresql://")
      || databasePath.startsWith("mysql://")
      || databasePath.startsWith("mssql://")
      || databasePath.startsWith("mssql+tedious://");
    const keyPath = configuredKeyPath === undefined
      ? (isRemoteDatabase ? resolve("./mlflow-webhook-key") : `${databasePath}.webhook-key`)
      : resolve(configuredKeyPath);
    mkdirSync(dirname(resolve(keyPath)), { recursive: true });
    if (existsSync(keyPath)) {
      const key = readFileSync(keyPath);
      if (key.byteLength !== 32) throw new Error(`Webhook key file must contain exactly 32 bytes: ${keyPath}`);
      this.key = key;
      return;
    }
    const generated = randomBytes(32);
    let fileDescriptor: number | undefined;
    try {
      fileDescriptor = openSync(keyPath, "wx", 0o600);
      writeFileSync(fileDescriptor, generated);
      closeSync(fileDescriptor);
      fileDescriptor = undefined;
      this.key = generated;
    } catch (error) {
      if (fileDescriptor !== undefined) closeSync(fileDescriptor);
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const key = readFileSync(keyPath);
      if (key.byteLength !== 32) throw new Error(`Webhook key file must contain exactly 32 bytes: ${keyPath}`);
      this.key = key;
    }
  }

  encrypt(secret: string): string | null {
    if (secret.length === 0) return null;
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
    return `v1:${iv.toString("base64")}:${cipher.getAuthTag().toString("base64")}:${ciphertext.toString("base64")}`;
  }

  decrypt(value: string | null): string | null {
    if (value === null) return null;
    const [version, ivText, tagText, ciphertextText] = value.split(":");
    if (version !== "v1" || ivText === undefined || tagText === undefined || ciphertextText === undefined) {
      throw new Error("Webhook secret has an unsupported encrypted format.");
    }
    const decipher = createDecipheriv("aes-256-gcm", this.key, Buffer.from(ivText, "base64"));
    decipher.setAuthTag(Buffer.from(tagText, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(ciphertextText, "base64")), decipher.final()]).toString("utf8");
  }
}

export class MlflowWebhookDispatcher {
  private readonly queue: Array<{ target: MlflowWebhookDeliveryTarget; event: MlflowWebhookEventName; data: Record<string, unknown> }> = [];
  private readonly active = new Set<Promise<void>>();
  private lookupTail: Promise<void> = Promise.resolve();
  private readonly concurrency: number;
  private closed = false;

  constructor(
    private readonly findTargets: (event: MlflowWebhookEventName) => MlflowWebhookDeliveryTarget[] | Promise<MlflowWebhookDeliveryTarget[]>,
    private readonly onError: (message: string, error?: unknown) => void,
    private readonly allowPrivateIps = false,
    concurrency = 4,
  ) {
    this.concurrency = concurrency;
  }

  dispatch(event: MlflowWebhookEventName, data: Record<string, unknown>): void {
    if (this.closed) return;
    this.lookupTail = this.lookupTail.then(async () => {
      if (this.closed) return;
      const targets = await this.findTargets(event);
      for (const target of targets) {
        if (this.queue.length + this.active.size >= maximumQueuedDeliveries) {
          this.onError(`Webhook delivery queue is full; event ${event} was skipped for webhook ${target.webhook_id}.`);
          continue;
        }
        this.queue.push({ target, event, data });
      }
      this.pump();
    }).catch((error: unknown) => this.onError(`Unable to find webhook subscriptions for event ${event}.`, error));
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.lookupTail;
    const dropped = this.queue.length;
    this.queue.length = 0;
    if (dropped > 0) this.onError(`Server shutdown discarded ${dropped} queued webhook deliveries.`);
    await Promise.allSettled(this.active);
  }

  private pump(): void {
    while (!this.closed && this.active.size < this.concurrency && this.queue.length > 0) {
      const task = this.queue.shift()!;
      let delivery: Promise<void>;
      delivery = deliverWebhook(task.target, task.event, task.data, this.allowPrivateIps)
        .then((result) => {
          if (!result.success) this.onError(`Webhook delivery failed for webhook ${task.target.webhook_id}${result.response_status === undefined ? "" : ` with HTTP ${result.response_status}`}.`);
        })
        .catch((error: unknown) => this.onError(`Webhook delivery failed for webhook ${task.target.webhook_id}.`, error))
        .finally(() => {
          this.active.delete(delivery);
          this.pump();
        });
      this.active.add(delivery);
    }
  }
}

export async function testWebhook(
  target: MlflowWebhookDeliveryTarget,
  event: MlflowWebhookEventName,
  allowPrivateIps = false,
): Promise<MlflowWebhookTestResult> {
  try {
    const response = await deliverWebhook(target, event, exampleWebhookData(event), allowPrivateIps, true);
    return {
      success: response.success,
      ...(response.response_status === undefined ? {} : { response_status: response.response_status }),
      ...(response.response_body === undefined ? {} : { response_body: response.response_body }),
      ...(response.error_message === undefined ? {} : { error_message: response.error_message }),
    };
  } catch (error) {
    return { success: false, error_message: error instanceof Error ? error.message : String(error) };
  }
}

export function exampleWebhookData(event: MlflowWebhookEventName): Record<string, unknown> {
  const examples: Record<MlflowWebhookEventName, Record<string, unknown>> = {
    "registered_model.created": { name: "example_model", tags: { example_key: "example_value" }, description: "An example registered model" },
    "model_version.created": { name: "example_model", version: "1", source: "models:/123", run_id: "abcd1234abcd5678", tags: { example_key: "example_value" }, description: "An example model version" },
    "model_version_tag.set": { name: "example_model", version: "1", key: "example_key", value: "example_value" },
    "model_version_tag.deleted": { name: "example_model", version: "1", key: "example_key" },
    "model_version_alias.created": { name: "example_model", alias: "example_alias", version: "1" },
    "model_version_alias.deleted": { name: "example_model", alias: "example_alias" },
    "prompt.created": { name: "example_prompt", tags: { example_key: "example_value" }, description: "An example prompt" },
    "prompt_version.created": { name: "example_prompt", version: "1", template: "Hello {{name}}!", tags: { example_key: "example_value" }, description: "An example prompt version" },
    "prompt_tag.set": { name: "example_prompt", key: "example_key", value: "example_value" },
    "prompt_tag.deleted": { name: "example_prompt", key: "example_key" },
    "prompt_version_tag.set": { name: "example_prompt", version: "1", key: "example_key", value: "example_value" },
    "prompt_version_tag.deleted": { name: "example_prompt", version: "1", key: "example_key" },
    "prompt_alias.created": { name: "example_prompt", alias: "example_alias", version: "1" },
    "prompt_alias.deleted": { name: "example_prompt", alias: "example_alias" },
    "budget_policy.exceeded": { name: "example_budget_policy", budget_policy_id: "example-budget-policy" },
  };
  return examples[event];
}

async function deliverWebhook(
  target: MlflowWebhookDeliveryTarget,
  event: MlflowWebhookEventName,
  data: Record<string, unknown>,
  allowPrivateIps: boolean,
  includeResponseBody = false,
): Promise<MlflowWebhookTestResult> {
  const url = parseWebhookUrl(target.url);
  const hostname = cleanHostname(url.hostname);
  const addresses = await resolvePublicAddresses(hostname, allowPrivateIps);
  const [entity, action] = event.split(".");
  const envelope = JSON.stringify({
    entity,
    action,
    timestamp: new Date().toISOString(),
    data,
  });
  const deliveryId = randomUUID();
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-mlflow-delivery-id": deliveryId,
    "x-mlflow-timestamp": timestamp,
  };
  if (target.secret !== null) {
    const signature = createHmac("sha256", target.secret)
      .update(`${deliveryId}.${timestamp}.${envelope}`, "utf8")
      .digest("base64");
    headers["x-mlflow-signature"] = `v1,${signature}`;
  }
  let lastResult: MlflowWebhookTestResult | undefined;
  for (let attempt = 0; attempt < maximumAttempts; attempt += 1) {
    try {
      const result = await sendWebhookRequest(url, addresses, envelope, headers, includeResponseBody);
      lastResult = result;
      const status = result.response_status;
      if (result.success || (status !== undefined && status < 500 && status !== 429) || attempt === maximumAttempts - 1) return result;
    } catch (error) {
      lastResult = { success: false, error_message: error instanceof Error ? error.message : String(error) };
      if (attempt === maximumAttempts - 1) return lastResult;
    }
    await delay(200 * (2 ** attempt));
  }
  return lastResult ?? { success: false, error_message: "Webhook delivery failed." };
}

async function sendWebhookRequest(
  url: URL,
  addresses: LookupAddress[],
  payload: string,
  headers: Record<string, string>,
  includeResponseBody: boolean,
): Promise<MlflowWebhookTestResult> {
  const pinnedLookup: LookupFunction = (_hostname, options, callback) => {
    const available = options?.family
      ? addresses.filter((address) => address.family === options.family)
      : addresses;
    const selected = available[0] ?? addresses[0];
    if (selected === undefined) {
      callback(Object.assign(new Error("Webhook host resolved without an address."), { code: "ENOTFOUND" }), "");
      return;
    }
    if (options?.all) callback(null, available.length > 0 ? available : [selected]);
    else callback(null, selected.address, selected.family);
  };
  const requestOptions = {
    protocol: url.protocol,
    hostname: cleanHostname(url.hostname),
    port: url.port || undefined,
    path: `${url.pathname}${url.search}`,
    method: "POST",
    headers: { ...headers, "content-length": Buffer.byteLength(payload).toString() },
    lookup: pinnedLookup,
    agent: false,
  };
  return new Promise((resolve, reject) => {
    const request = url.protocol === "https:"
      ? httpsRequest(requestOptions as HttpsRequestOptions, (response) => {
        readBoundedResponse(response, includeResponseBody).then(resolve, reject);
      })
      : httpRequest(requestOptions as HttpRequestOptions, (response) => {
        readBoundedResponse(response, includeResponseBody).then(resolve, reject);
      });
    request.setTimeout(requestTimeoutMs, () => request.destroy(new Error("Webhook request timed out.")));
    request.once("error", reject);
    request.end(payload);
  });
}

async function readBoundedResponse(response: import("node:http").IncomingMessage, includeBody: boolean): Promise<MlflowWebhookTestResult> {
  const chunks: Buffer[] = [];
  let size = 0;
  let exceededLimit = false;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      const status = response.statusCode ?? 0;
      resolve({
        success: status < 400,
        response_status: status,
        ...(includeBody ? { response_body: Buffer.concat(chunks).toString("utf8") } : {}),
        ...(exceededLimit ? { error_message: "Webhook response exceeded the 64 KiB limit." } : {}),
      });
    };
    response.on("data", (chunk: Buffer | string) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (size + bytes.byteLength > maximumResponseBytes) {
        exceededLimit = true;
        response.destroy();
        return;
      }
      size += bytes.byteLength;
      if (includeBody) chunks.push(bytes);
    });
    response.once("end", finish);
    response.once("error", (error: Error) => {
      if (exceededLimit) finish();
      else if (!settled) reject(error);
    });
    response.once("close", () => {
      if (!response.complete) {
        if (exceededLimit) finish();
        else if (!settled) reject(new Error("Webhook response closed before it was complete."));
      }
    });
  });
}

export async function resolvePublicAddresses(hostname: string, allowPrivateIps: boolean): Promise<LookupAddress[]> {
  let addresses: LookupAddress[];
  try {
    const family = isIP(hostname);
    addresses = family === 0
      ? await dnsLookup(hostname, { all: true, verbatim: true })
      : [{ address: hostname, family }];
  } catch {
    throw new Error("Webhook host could not be resolved.");
  }
  if (addresses.length === 0) throw new Error("Webhook host did not resolve to an address.");
  if (!allowPrivateIps && addresses.some((address) => !isPublicAddress(address.address))) {
    throw new Error("Webhook hosts must resolve only to public IP addresses.");
  }
  return addresses;
}

function parseWebhookUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalidParameter("Webhook URL must be an absolute HTTP or HTTPS URL.");
  }
  if (value.length > maximumUrlLength || url.hostname.length === 0 || url.username.length > 0 || url.password.length > 0 || url.hash.length > 0) {
    throw invalidParameter("Webhook URL must include a host and cannot contain credentials or a fragment.");
  }
  return url;
}

export function cleanHostname(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
}

export function isPublicAddress(value: string): boolean {
  const family = isIP(value);
  if (family === 0) return false;
  if (family === 6 && !globalIpv6Addresses.check(value, "ipv6")) return false;
  return !blockedAddresses.check(value, family === 4 ? "ipv4" : "ipv6");
}
