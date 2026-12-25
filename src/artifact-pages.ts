import { MlflowError } from "./errors.js";

export function checkArtifactToken(seen: Set<string>, token: string): void {
  if (seen.has(token)) throw new MlflowError("Artifact listing returned a repeated page token.");
  seen.add(token);
}
