import { AsyncLocalStorage } from "node:async_hooks";

const activeModelContext = new AsyncLocalStorage<string | null>();

export function getActiveModelId(): string | undefined {
  const contextModelId = activeModelContext.getStore();
  if (contextModelId !== undefined) return contextModelId ?? undefined;
  const configuredModelId = process.env.MLFLOW_ACTIVE_MODEL_ID?.trim()
    || process.env._MLFLOW_ACTIVE_MODEL_ID?.trim();
  return configuredModelId || undefined;
}

export function setActiveModel(modelId: string): void {
  const normalizedModelId = validateModelId(modelId);
  activeModelContext.enterWith(normalizedModelId);
}

export function clearActiveModel(): void {
  activeModelContext.enterWith(null);
}

export function withActiveModelContext<T>(modelId: string, work: () => T): T {
  return activeModelContext.run(validateModelId(modelId), work);
}

function validateModelId(modelId: string): string {
  if (typeof modelId !== "string" || modelId.trim().length === 0) {
    throw new TypeError("Active model ID must not be empty.");
  }
  return modelId.trim();
}
