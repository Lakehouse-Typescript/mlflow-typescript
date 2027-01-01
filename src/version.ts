import { createRequire } from "node:module";

export function packageVersion(): string {
  return (createRequire(import.meta.url)("../package.json") as { version: string }).version;
}
