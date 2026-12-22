import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const releaseUrl = "https://api.github.com/repos/mlflow/mlflow/releases/tags/model-catalog%2Flatest";
const sourceUrl = "https://github.com/mlflow/mlflow/releases/tag/model-catalog%2Flatest";
const keys = ["input_per_million_tokens", "output_per_million_tokens", "cache_read_per_million_tokens", "cache_write_per_million_tokens", "cache_write_1hr_per_million_tokens"];
const localDirectory = process.argv[2];

async function fetchJson(url) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, { headers: { "User-Agent": "mlflow-typescript-catalog" }, signal: AbortSignal.timeout(30000) });
      if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
      return await response.json();
    } catch (error) {
      if (attempt === 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, (attempt + 1) * 1000));
    }
  }
}

const release = localDirectory === undefined ? await fetchJson(releaseUrl) : undefined;
const assets = localDirectory === undefined
  ? release.assets.filter((asset) => /^[a-z0-9_-]+\.json$/.test(asset.name)).map((asset) => ({ name: asset.name, url: asset.browser_download_url }))
  : (await readdir(localDirectory)).filter((name) => /^[a-z0-9_-]+\.json$/.test(name)).map((name) => ({ name }));
assets.sort((a, b) => a.name.localeCompare(b.name, "en"));
const catalogs = new Map();
let next = 0;
await Promise.all(Array.from({ length: 10 }, async () => {
  while (next < assets.length) {
    const asset = assets[next++];
    const catalog = localDirectory === undefined ? await fetchJson(asset.url) : JSON.parse(await readFile(join(localDirectory, asset.name), "utf8"));
    const models = Object.create(null);
    for (const [name, model] of Object.entries(catalog.models ?? {}).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
      const rates = keys.map((key) => Number.isFinite(model.pricing?.[key]) && model.pricing[key] >= 0 ? model.pricing[key] : null);
      if (rates.some((rate) => rate !== null)) models[name] = rates;
    }
    catalogs.set(asset.name.slice(0, -5), models);
  }
}));
const providers = Object.fromEntries([...catalogs].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
const content = JSON.stringify({ source: sourceUrl, providers }) + "\n";
const directory = fileURLToPath(new URL("../data/", import.meta.url));
await mkdir(directory, { recursive: true });
await writeFile(join(directory, "model-prices.json"), content);
process.stdout.write(`${Object.keys(providers).length} providers, SHA-256 ${createHash("sha256").update(content).digest("hex")}\n`);
