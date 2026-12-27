import { readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const maxBytes = 16 * 1024 * 1024;

// Gateway discovery and trace pricing read the same provider catalog format.
export async function readCatalogFile(uri: string, provider: string): Promise<unknown> {
  try {
    const base = new URL(uri);
    let content: string;
    if (base.protocol === "file:") {
      const path = join(fileURLToPath(base), `${provider}.json`);
      if ((await stat(path)).size > maxBytes) return undefined;
      content = await readFile(path, "utf8");
    } else if (base.protocol === "http:" || base.protocol === "https:") {
      const response = await fetch(`${uri.replace(/\/+$/, "")}/${provider}.json`, { signal: AbortSignal.timeout(5000) });
      if (!response.ok || !response.body) {
        void response.body?.cancel().catch(() => undefined);
        return undefined;
      }
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > maxBytes) {
            void reader.cancel().catch(() => undefined);
            return undefined;
          }
          if (value.byteLength) chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      content = Buffer.concat(chunks, size).toString("utf8");
    } else return undefined;
    const data: unknown = JSON.parse(content);
    if (typeof data !== "object" || data === null || !("models" in data)) return undefined;
    return data.models !== null && typeof data.models === "object" && !Array.isArray(data.models) ? data : undefined;
  } catch { return undefined; }
}
