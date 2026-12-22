import { readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import type { MlflowGatewayModelInfo, MlflowGatewayProviderConfig } from "../types.js";
import { invalidParameter } from "./service-error.js";

interface CatalogSnapshot {
  providers: Record<string, MlflowGatewayModelInfo[]>;
  sources: Record<string, string[]>;
}

interface ProviderConfigSnapshot {
  auth_modes: Record<string, MlflowGatewayProviderConfig>;
  credential_env_vars: Record<string, string[]>;
}

let catalog: CatalogSnapshot | undefined;
let configs: ProviderConfigSnapshot | undefined;
const remoteCache = new Map<string, { expires: number; value: Promise<unknown> }>();
const aliases: Record<string, string> = { "amazon-bedrock": "bedrock", "databricks-model-serving": "databricks" };
const modes = new Set(["chat", "completion", "embedding", "evaluation", "responses", null]);

function snapshots(): [CatalogSnapshot, ProviderConfigSnapshot] {
  catalog ??= JSON.parse(readFileSync(new URL("../../data/gateway-model-catalog.json", import.meta.url), "utf8")) as CatalogSnapshot;
  configs ??= JSON.parse(readFileSync(new URL("../../data/gateway-provider-config.json", import.meta.url), "utf8")) as ProviderConfigSnapshot;
  return [catalog, configs];
}

function normalizeProvider(name: string): string {
  const lower = name.toLowerCase();
  return Object.hasOwn(aliases, lower) ? aliases[lower]! : lower;
}

export function isGatewayProviderAllowed(provider: string): boolean {
  const allowed = (process.env.MLFLOW_GATEWAY_ALLOWED_PROVIDERS ?? "").split(",")
    .map((entry) => entry.trim()).filter(Boolean).map(normalizeProvider);
  return allowed.length === 0 || allowed.includes(normalizeProvider(provider));
}

export function assertGatewayProviderAllowed(provider: string): void {
  if (!isGatewayProviderAllowed(provider)) {
    throw invalidParameter(`Provider '${provider}' is not allowed by the current gateway provider policy.`);
  }
}

export function listGatewayProviders(): string[] {
  const [data] = snapshots();
  return Object.keys(data.sources).filter(isGatewayProviderAllowed).sort();
}

export function gatewayProviderConfig(provider: string | undefined): MlflowGatewayProviderConfig & { env_credentials_available: boolean } {
  if (!provider) throw invalidParameter("Provider parameter is required.");
  assertGatewayProviderAllowed(provider);
  const normalized = normalizeProvider(provider);
  const name = normalized === "bedrock_converse" ? "bedrock" : normalized;
  const [_, config] = snapshots();
  const title = name.replace(/[a-z0-9]+/g, (word) => word[0]!.toUpperCase() + word.slice(1).toLowerCase());
  const specific = Object.hasOwn(config.auth_modes, name) ? config.auth_modes[name] : undefined;
  const generic: MlflowGatewayProviderConfig = {
    default_mode: "api_key",
    auth_modes: [{
      mode: "api_key", display_name: "API Key", description: `Use ${title} API Key`,
      secret_fields: [{ name: "api_key", type: "string", description: `${title} API Key`, required: true }],
      config_fields: [{ name: "api_base", type: "string", description: `${title} API Base URL`, required: false }],
    }],
  };
  const variables = Object.hasOwn(config.credential_env_vars, name) ? config.credential_env_vars[name] : undefined;
  return { ...(specific ?? generic), env_credentials_available: variables?.some((key) => Boolean(process.env[key])) ?? false };
}

export async function listGatewayModels(provider?: string): Promise<MlflowGatewayModelInfo[]> {
  const [data] = snapshots();
  const selected = provider ? [normalizeProvider(provider)] : listGatewayProviders();
  const names = selected.filter((name) => isGatewayProviderAllowed(name) && Object.hasOwn(data.sources, name));
  const uri = process.env.MLFLOW_MODEL_CATALOG_URI;
  const results: MlflowGatewayModelInfo[][] = new Array(names.length);
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(8, names.length) }, async () => {
    for (;;) {
      const current = index++;
      const name = names[current];
      if (name === undefined) return;
      const models = new Map<string, MlflowGatewayModelInfo>();
      for (const source of data.sources[name] ?? []) {
        const remote = uri ? await loadRemoteCatalog(uri, source) : undefined;
        const entries = remote === undefined ? data.providers[source] ?? [] : catalogModels(remote, name);
        for (const model of entries) if (!models.has(model.model)) models.set(model.model, model);
      }
      results[current] = [...models.values()];
    }
  }));
  return results.flat();
}

function catalogModels(value: unknown, provider: string): MlflowGatewayModelInfo[] {
  if (!isRecord(value) || !isRecord(value.models)) return [];
  const result: MlflowGatewayModelInfo[] = [];
  const seen = new Set<string>();
  for (const [key, entry] of Object.entries(value.models)) {
    if (!isRecord(entry)) continue;
    if (entry.mode !== undefined && entry.mode !== null && typeof entry.mode !== "string") continue;
    const mode = typeof entry.mode === "string" ? entry.mode : null;
    const model = key.startsWith(`${provider}/`) ? key.slice(provider.length + 1) : key;
    if (!modes.has(mode) || model.startsWith("ft:") || seen.has(model)) continue;
    seen.add(model);
    const caps = isRecord(entry.capabilities) ? entry.capabilities : {};
    const pricing = isRecord(entry.pricing) ? entry.pricing : {};
    const context = isRecord(entry.context_window) ? entry.context_window : {};
    const number = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) ? value : null;
    const perToken = (value: unknown): number | null => { const n = number(value); return n === null ? null : n / 1_000_000; };
    result.push({
      model, provider, mode,
      supports_function_calling: caps.function_calling === true, supports_vision: caps.vision === true,
      supports_reasoning: caps.reasoning === true, supports_prompt_caching: caps.prompt_caching === true,
      supports_response_schema: caps.response_schema === true,
      max_input_tokens: number(context.max_input), max_output_tokens: number(context.max_output),
      input_cost_per_token: perToken(pricing.input_per_million_tokens),
      output_cost_per_token: perToken(pricing.output_per_million_tokens),
      modality: isRecord(pricing.modality) ? pricing.modality : null,
      deprecation_date: typeof entry.deprecation_date === "string" ? entry.deprecation_date : null,
      last_updated_at: typeof entry.last_updated_at === "string" ? entry.last_updated_at : null,
    });
  }
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function loadRemoteCatalog(uri: string, source: string): Promise<unknown> {
  const key = `${uri}\0${source}`;
  const cached = remoteCache.get(key);
  if (cached !== undefined && cached.expires > Date.now()) return await cached.value;
  remoteCache.delete(key);
  const ttlValue = Number(process.env.MLFLOW_MODEL_CATALOG_CACHE_TTL ?? 86400);
  const ttl = Number.isFinite(ttlValue) ? Math.max(0, ttlValue) * 1000 : 86400000;
  const value = readCatalogFile(uri, source);
  const entry = { expires: Date.now() + ttl, value };
  if (ttl > 0) {
    remoteCache.set(key, entry);
    while (remoteCache.size > 256) remoteCache.delete(remoteCache.keys().next().value!);
  }
  const result = await value;
  if (result === undefined) entry.expires = Date.now() + Math.min(ttl, 60000);
  return result;
}

async function readCatalogFile(uri: string, source: string): Promise<unknown> {
  try {
    const base = new URL(uri);
    let content: string;
    if (base.protocol === "file:") {
      const path = join(fileURLToPath(base), `${source}.json`);
      if ((await stat(path)).size > 16 * 1024 * 1024) return undefined;
      content = await readFile(path, "utf8");
    } else if (base.protocol === "http:" || base.protocol === "https:") {
      const response = await fetch(`${uri.replace(/\/+$/, "")}/${source}.json`, { signal: AbortSignal.timeout(5000) });
      if (!response.ok || response.body === null) return undefined;
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > 16 * 1024 * 1024) { await reader.cancel(); return undefined; }
        chunks.push(chunk.value);
      }
      content = Buffer.concat(chunks).toString("utf8");
    } else return undefined;
    const value: unknown = JSON.parse(content);
    return isRecord(value) && isRecord(value.models) ? value : undefined;
  } catch { return undefined; }
}
