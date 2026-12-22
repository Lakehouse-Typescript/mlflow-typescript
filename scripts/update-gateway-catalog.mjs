import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const directory = process.argv[2];
if (!directory) throw new Error("Pass the directory containing MLflow model catalog JSON files.");

const files = (await readdir(directory)).filter((name) => /^[a-z0-9_-]+\.json$/.test(name))
  .sort((a, b) => a.slice(0, -5) < b.slice(0, -5) ? -1 : a.slice(0, -5) > b.slice(0, -5) ? 1 : 0);
const providers = Object.create(null);
const sources = Object.create(null);
const modes = new Set(["chat", "completion", "embedding", "evaluation", "responses", null]);

for (const file of files) {
  const source = file.slice(0, -5);
  if (source === "bedrock_converse") continue;
  const provider = source.startsWith("vertex_ai-") ? "vertex_ai" : source;
  (sources[provider] ??= []).push(source);
  const catalog = JSON.parse(await readFile(join(directory, file), "utf8"));
  const models = providers[source] = Object.create(null);
  for (const [name, entry] of Object.entries(catalog.models ?? {})) {
    const mode = entry.mode ?? null;
    const model = name.startsWith(`${provider}/`) ? name.slice(provider.length + 1) : name;
    if (!modes.has(mode) || model.startsWith("ft:") || Object.hasOwn(models, model)) continue;
    const capabilities = entry.capabilities ?? {};
    const pricing = entry.pricing ?? {};
    const context = entry.context_window ?? {};
    const perToken = (value) => typeof value === "number" ? value / 1_000_000 : null;
    models[model] = {
      model, provider, mode,
      supports_function_calling: capabilities.function_calling ?? false,
      supports_vision: capabilities.vision ?? false,
      supports_reasoning: capabilities.reasoning ?? false,
      supports_prompt_caching: capabilities.prompt_caching ?? false,
      supports_response_schema: capabilities.response_schema ?? false,
      max_input_tokens: context.max_input ?? null,
      max_output_tokens: context.max_output ?? null,
      input_cost_per_token: perToken(pricing.input_per_million_tokens),
      output_cost_per_token: perToken(pricing.output_per_million_tokens),
      modality: pricing.modality ?? null,
      deprecation_date: entry.deprecation_date ?? null,
      last_updated_at: entry.last_updated_at ?? null,
    };
  }
}

const result = Object.fromEntries(Object.entries(providers).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  .map(([provider, models]) => [provider, Object.values(models)]));
const output = fileURLToPath(new URL("../data/gateway-model-catalog.json", import.meta.url));
await writeFile(output, JSON.stringify({ providers: result, sources }) + "\n");
process.stdout.write(`${Object.keys(result).length} providers, ${Object.values(result).flat().length} models\n`);
