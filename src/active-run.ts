import { AsyncLocalStorage } from "node:async_hooks";
import type { Run } from "./types.js";

export interface ActiveRunContext {
  runId?: string;
  parent?: ActiveRunContext;
  pending?: boolean;
  pendingRun?: Promise<Run>;
  ended?: boolean;
  runSequence?: number;
  lastActiveRunId?: string;
  lastActiveRunSequence?: number;
}

const activeRunContext = new AsyncLocalStorage<ActiveRunContext>();
let runSequence = 0;

export function getActiveRunId(): string | undefined {
  return getActiveRunContext()?.runId;
}

export function getPendingActiveRun(): Promise<Run> | undefined {
  let context = activeRunContext.getStore();
  while (context !== undefined && context.ended === true) context = context.parent;
  return context?.pending === true ? context.pendingRun : undefined;
}

export function getLastActiveRunId(): string | undefined {
  const activeRunId = getActiveRunId();
  if (activeRunId !== undefined) return activeRunId;

  let context = activeRunContext.getStore();
  let lastRunId: string | undefined;
  let lastSequence = -1;
  while (context !== undefined) {
    if (context.lastActiveRunSequence !== undefined && context.lastActiveRunSequence > lastSequence) {
      lastRunId = context.lastActiveRunId;
      lastSequence = context.lastActiveRunSequence;
    }
    context = context.parent;
  }
  return lastRunId;
}

export function getActiveRunContext(): ActiveRunContext | undefined {
  let context = activeRunContext.getStore();
  while (context !== undefined) {
    if (context.ended === true) {
      context = context.parent;
      continue;
    }
    if (context.pending === true) return undefined;
    if (context.runId !== undefined) return context;
    context = context.parent;
  }
  return undefined;
}

export function enterActiveRunContext(): ActiveRunContext {
  const parent = activeRunContext.getStore();
  const context: ActiveRunContext = { ...(parent === undefined ? {} : { parent }), pending: true };
  activeRunContext.enterWith(context);
  return context;
}

export function setActiveRunContextId(context: ActiveRunContext, runId: string): void {
  const normalizedRunId = runId.trim();
  if (normalizedRunId.length === 0) throw new TypeError("Active run ID must not be empty.");
  context.runId = normalizedRunId;
  context.pending = false;
  delete context.pendingRun;
  context.runSequence = ++runSequence;
}

export function recordLastActiveRun(context: ActiveRunContext, runId: string): void {
  const normalizedRunId = runId.trim();
  if (normalizedRunId.length === 0) throw new TypeError("Last active run ID must not be empty.");
  if (context.runId !== normalizedRunId || context.runSequence === undefined) return;

  let candidate: ActiveRunContext | undefined = context;
  while (candidate !== undefined) {
    if ((candidate.lastActiveRunSequence ?? -1) < context.runSequence) {
      candidate.lastActiveRunId = normalizedRunId;
      candidate.lastActiveRunSequence = context.runSequence;
    }
    candidate = candidate.parent;
  }
}

export function endActiveRunContext(context: ActiveRunContext): void {
  context.ended = true;
  context.pending = false;
}

export function withActiveRunContext<T>(runId: string, work: () => T): T {
  const normalizedRunId = runId.trim();
  if (normalizedRunId.length === 0) throw new TypeError("Active run ID must not be empty.");
  const parent = activeRunContext.getStore();
  return activeRunContext.run({ runId: normalizedRunId, ...(parent === undefined ? {} : { parent }) }, work);
}
