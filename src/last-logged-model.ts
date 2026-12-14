import { AsyncLocalStorage } from "node:async_hooks";

interface LastLoggedModelContext {
  parent?: LastLoggedModelContext;
  lastLoggedModelId?: string;
  lastLoggedModelSequence?: number;
}

const lastLoggedModelContext = new AsyncLocalStorage<LastLoggedModelContext>();
let fallbackLastLoggedModelId: string | undefined;
let loggedModelSequence = 0;

export function getLastLoggedModelId(): string | undefined {
  let context = lastLoggedModelContext.getStore();
  let modelId = fallbackLastLoggedModelId;
  let sequence = -1;
  while (context !== undefined) {
    if (context.lastLoggedModelSequence !== undefined && context.lastLoggedModelSequence > sequence) {
      modelId = context.lastLoggedModelId;
      sequence = context.lastLoggedModelSequence;
    }
    context = context.parent;
  }
  return modelId;
}

export function recordLastLoggedModelId(modelId: string): void {
  const normalizedModelId = modelId.trim();
  if (normalizedModelId.length === 0) throw new TypeError("Last logged model ID must not be empty.");
  const sequence = ++loggedModelSequence;
  let context = lastLoggedModelContext.getStore();
  if (context === undefined) {
    fallbackLastLoggedModelId = normalizedModelId;
    lastLoggedModelContext.enterWith({
      lastLoggedModelId: normalizedModelId,
      lastLoggedModelSequence: sequence,
    });
    return;
  }
  while (context !== undefined) {
    if ((context.lastLoggedModelSequence ?? -1) < sequence) {
      context.lastLoggedModelId = normalizedModelId;
      context.lastLoggedModelSequence = sequence;
    }
    context = context.parent;
  }
}
