import { readFileSync } from "node:fs";
import { readFile as readFileAsync, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const defaultCatalog = "https://github.com/mlflow/mlflow/releases/download/model-catalog%2Flatest";
const priceKeys = ["input_per_million_tokens", "output_per_million_tokens", "cache_read_per_million_tokens", "cache_write_per_million_tokens", "cache_write_1hr_per_million_tokens"] as const;
type Rates = Array<number | null>;
type ProviderCatalog = Record<string, Rates>;
type Catalog = Record<string, ProviderCatalog>;

function ownRate(catalog: ProviderCatalog | undefined, name: string): Rates | undefined {
  return catalog !== undefined && Object.hasOwn(catalog, name) ? catalog[name] : undefined;
}

export interface TraceTokenUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_creation_input_tokens_above_1hr?: number;
}

export interface TraceCost {
  input_cost: number;
  output_cost: number;
  total_cost: number;
}

let bundled: Catalog | undefined;
function bundledCatalog(): Catalog {
  if (bundled === undefined) {
    const data = JSON.parse(readFileSync(new URL("../../data/model-prices.json", import.meta.url), "utf8")) as { providers: Catalog };
    bundled = data.providers;
  }
  return bundled;
}

function catalogRates(value: unknown): ProviderCatalog | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const models = (value as Record<string, unknown>).models;
  if (models === null || typeof models !== "object" || Array.isArray(models)) return undefined;
  const result: ProviderCatalog = Object.create(null) as ProviderCatalog;
  for (const [name, entry] of Object.entries(models)) {
    if (entry === null || typeof entry !== "object") continue;
    const pricing = (entry as Record<string, unknown>).pricing;
    if (pricing === null || typeof pricing !== "object") continue;
    const rates = priceKeys.map((key) => {
      const rate = (pricing as Record<string, unknown>)[key];
      return typeof rate === "number" && Number.isFinite(rate) && rate >= 0 ? rate : null;
    });
    if (rates[0] !== null || rates[1] !== null) result[name] = rates;
  }
  return result;
}

export function calculateTokenCost(rates: Rates, usage: TraceTokenUsage): TraceCost | undefined {
  const counts = [usage.input_tokens ?? 0, usage.output_tokens ?? 0, usage.cache_read_input_tokens ?? 0,
    usage.cache_creation_input_tokens ?? 0, usage.cache_creation_input_tokens_above_1hr ?? 0];
  if (counts.some((value) => !Number.isFinite(value) || value < 0)) return undefined;
  let [input = 0, output = 0, read = 0, write = 0, write1h = 0] = counts;
  if (input === 0 && output === 0) return undefined;
  if (input < read + write) input += read + write;
  const [inputRate = null, outputRate = null, readRate = null, writeRate = null, write1hRate = null] = rates;
  const base = inputRate ?? 0;
  const extended = Math.min(write1h, write);
  const inputCost = Math.max(input - read - write, 0) * (base / 1_000_000)
    + read * ((readRate ?? base) / 1_000_000)
    + (write - extended) * ((writeRate ?? base) / 1_000_000)
    + extended * ((write1hRate ?? writeRate ?? base) / 1_000_000);
  const outputCost = output * ((outputRate ?? 0) / 1_000_000);
  const total = inputCost + outputCost;
  return Number.isFinite(total) ? { input_cost: inputCost, output_cost: outputCost, total_cost: total } : undefined;
}

export class ModelPriceCatalog {
  private readonly cache = new Map<string, { expires: number; value: Promise<ProviderCatalog | undefined> }>();

  async calculate(model: string | undefined, usage: TraceTokenUsage | undefined, provider?: string): Promise<TraceCost | undefined> {
    if (!model || usage === undefined || /^(gateway|endpoints):\//.test(model)) return undefined;
    if (!(usage.input_tokens || usage.output_tokens)) return undefined;
    const hint = /^(databricks-|databricks\/)/.test(model) ? "databricks" : provider?.toLowerCase();
    const name = model.includes("/") ? model.slice(model.indexOf("/") + 1) : model;
    const defaults = bundledCatalog();
    let rates: Rates | undefined;
    if (hint && /^[a-z0-9_-]+$/.test(hint)) {
      const uri = process.env.MLFLOW_MODEL_CATALOG_URI ?? defaultCatalog;
      const remote = uri !== "" ? await this.loadProvider(uri, hint) : undefined;
      const providerCatalog = remote !== undefined && Object.keys(remote).length > 0
        ? remote : Object.hasOwn(defaults, hint) ? defaults[hint] : undefined;
      rates = ownRate(providerCatalog, name);
    }
    if (rates === undefined) {
      for (const catalog of Object.values(defaults)) {
        const candidate = ownRate(catalog, name);
        if (candidate === undefined) continue;
        rates ??= candidate;
        if (candidate[0]) { rates = candidate; break; }
      }
    }
    return rates === undefined ? undefined : calculateTokenCost(rates, usage);
  }

  private async loadProvider(uri: string, provider: string): Promise<ProviderCatalog | undefined> {
    const key = `${uri}\0${provider}`;
    const existing = this.cache.get(key);
    if (existing !== undefined && existing.expires > Date.now()) {
      this.cache.delete(key);
      this.cache.set(key, existing);
      return await existing.value;
    }
    this.cache.delete(key);
    const ttlValue = Number(process.env.MLFLOW_MODEL_CATALOG_CACHE_TTL ?? 86400);
    const ttl = Number.isFinite(ttlValue) ? Math.max(0, ttlValue) * 1000 : 86400000;
    const value = this.readProvider(uri, provider);
    const entry = { expires: Date.now() + ttl, value };
    if (ttl > 0) {
      this.cache.set(key, entry);
      while (this.cache.size > 256) this.cache.delete(this.cache.keys().next().value!);
    }
    const result = await value;
    if (result === undefined && this.cache.get(key) === entry) entry.expires = Date.now() + Math.min(ttl, 60000);
    return result;
  }

  private async readProvider(uri: string, provider: string): Promise<ProviderCatalog | undefined> {
    try {
      const base = new URL(uri);
      let content: string;
      if (base.protocol === "file:") {
        const path = join(fileURLToPath(base), `${provider}.json`);
        if ((await stat(path)).size > 16 * 1024 * 1024) return undefined;
        content = await readFileAsync(path, "utf8");
      } else if (base.protocol === "https:" || base.protocol === "http:") {
        const response = await fetch(`${uri.replace(/\/+$/, "")}/${provider}.json`, { signal: AbortSignal.timeout(5000) });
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
      return catalogRates(JSON.parse(content) as unknown);
    } catch { return undefined; }
  }
}
