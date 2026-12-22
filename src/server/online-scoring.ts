import { normalizeScore } from "../evaluation.js";
import type { MlflowOnlineScorer, MlflowScorerVersion } from "../types.js";
import { invalidParameter, MlflowServiceError } from "./service-error.js";
import { MlflowStore, type OnlineScoringTask } from "./store.js";

export class MlflowOnlineScoringService {
  private readonly scorers: Map<string, MlflowOnlineScorer>;
  private readonly controller = new AbortController();
  private readonly timer: ReturnType<typeof setInterval> | undefined;
  private running: Promise<void> | undefined;

  constructor(
    private readonly store: MlflowStore,
    scorers: readonly MlflowOnlineScorer[],
    private readonly reportError: (error: unknown) => void,
    intervalMs = 5_000,
    private readonly completionBufferMs = 300_000,
  ) {
    if (!Number.isSafeInteger(intervalMs) || intervalMs < 1_000 || intervalMs > 3_600_000) {
      throw invalidParameter("onlineScoringIntervalMs must be an integer between 1000 and 3600000.");
    }
    this.scorers = new Map();
    for (const scorer of scorers) {
      if (!scorer.experimentId || !scorer.name || typeof scorer.score !== "function") {
        throw invalidParameter("Online scorers require an experiment ID, a name, and a score function.");
      }
      const key = this.key(scorer.experimentId, scorer.name);
      if (this.scorers.has(key)) throw invalidParameter("Online scorer names must be unique within an experiment.");
      this.scorers.set(key, scorer);
    }
    if (this.scorers.size > 1000) throw invalidParameter("At most 1000 online scorers may be configured.");
    if (this.scorers.size > 0) {
      this.timer = setInterval(() => { void this.runOnce().catch(this.reportError); }, intervalMs);
      this.timer.unref();
    }
  }

  hasScorer(experimentId: string, name: string): boolean {
    return this.scorers.has(this.key(experimentId, name));
  }

  getScorer(experimentId: string, name: string): MlflowOnlineScorer | undefined {
    return this.scorers.get(this.key(experimentId, name));
  }

  runOnce(): Promise<void> {
    if (this.controller.signal.aborted) return Promise.resolve();
    if (this.running !== undefined) return this.running;
    const task = this.process();
    this.running = task;
    void task.finally(() => { if (this.running === task) this.running = undefined; }).catch(() => undefined);
    return task;
  }

  async close(): Promise<void> {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.controller.abort();
    await this.running?.catch(this.reportError);
  }

  private key(experimentId: string, name: string): string {
    return JSON.stringify([experimentId, name]);
  }

  private async process(): Promise<void> {
    await this.store.ready;
    const errors: unknown[] = [];
    for (const scorer of this.scorers.values()) {
      if (this.controller.signal.aborted) break;
      try {
        await this.processScorer(scorer);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 0) throw new AggregateError(errors, "Online scoring could not process every scorer.");
  }

  private async processScorer(scorer: MlflowOnlineScorer): Promise<void> {
    let version: MlflowScorerVersion;
    try {
      version = await this.store.getScorer(scorer.experimentId, scorer.name);
    } catch (error) {
      if (error instanceof MlflowServiceError && error.errorCode === "RESOURCE_DOES_NOT_EXIST") return;
      throw error;
    }
    const config = (await this.store.getOnlineScoringConfigs([version.scorer_id]))[0];
    if (config === undefined || config.sample_rate === 0) return;
    await this.store.enqueueOnlineScoring(config.online_scoring_config_id, this.completionBufferMs);
    const worker = async (): Promise<void> => {
      for (let count = 0; count < 10 && !this.controller.signal.aborted; count++) {
        const task = await this.store.claimOnlineScoringTask(config);
        if (task === undefined) break;
        await this.score(task, scorer, version);
      }
    };
    const results = await Promise.allSettled([worker(), worker()]);
    const errors = results.flatMap((result) => result.status === "rejected" ? [result.reason as unknown] : []);
    if (errors.length > 0) throw new AggregateError(errors, "Online scoring workers failed.");
  }

  private async score(task: OnlineScoringTask, scorer: MlflowOnlineScorer, version: MlflowScorerVersion): Promise<void> {
    const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(30_000)]);
    const source = { source_type: "CODE", source_id: version.scorer_id };
    try {
      const trace = await this.store.getTrace(task.traceId);
      signal.throwIfAborted();
      const result = await withAbort(Promise.resolve().then(() =>
        scorer.score({ traceId: task.traceId, trace, scorer: version, signal })), signal);
      const score = normalizeScore(result);
      if (score.value === null) throw new TypeError("Online scorer returned a null value.");
      await this.store.finishOnlineScoringTask(task, {
        assessment_name: scorer.name,
        source,
        feedback: { value: score.value },
        ...(score.rationale === undefined ? {} : { rationale: score.rationale }),
      });
    } catch (error) {
      const interrupted = this.controller.signal.aborted;
      const message = error instanceof Error ? error.message : String(error);
      if (task.attempts >= 3 && !interrupted) {
        try {
          await this.store.finishOnlineScoringTask(task, {
            assessment_name: scorer.name,
            source,
            feedback: { value: null, error: { error_code: "SCORER_ERROR", error_message: message.slice(0, 1000) } },
          });
          return;
        } catch (writeError) {
          this.reportError(writeError);
        }
      }
      await this.store.releaseOnlineScoringTask(task, message, interrupted);
    }
  }
}

async function withAbort<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let abort: (() => void) | undefined;
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([task, cancelled]);
  } finally {
    if (abort !== undefined) signal.removeEventListener("abort", abort);
  }
}
