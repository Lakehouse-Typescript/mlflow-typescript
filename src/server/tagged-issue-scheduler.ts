import type { Experiment, MlflowIssueDetector } from "../types.js";
import { setTimeout as delay } from "node:timers/promises";
import { randomInt } from "node:crypto";
import type { MlflowIssueDetectionService } from "./issue-detection.js";
import {
  issueCheckpointTag, issueScheduleFilterTag, issueScheduleFingerprint, issueSchedulePollMs, issueSchedulePrioritiesTag,
  issueScheduleStateTag, issueScheduleTag, latestTaggedIssueFireTime, nextTaggedIssueFireTime,
  parseIssueSchedulePriorities, parseTaggedIssueSchedule, parseTaggedIssueScheduleState,
  syncTaggedIssueScheduleState,
} from "./issue-schedule-tags.js";
import type { TaggedIssueSchedule } from "./issue-schedule-tags.js";
import type { MlflowStore } from "./store.js";

const lookback = { hourly: 3_600_000, daily: 86_400_000, weekly: 604_800_000 };
const maxLookback = 8 * 86_400_000;
const newestTimeTag = "mlflow.issueDetection.windowNewestTimeMs";
const newestIdTag = "mlflow.issueDetection.windowNewestTraceId";

interface SchedulerOptions {
  authorize: (experimentId: string, rawSchedule: string, schedule: TaggedIssueSchedule, fingerprint: string) => Promise<string | undefined>;
  detector: (schedule: TaggedIssueSchedule, settings: { categories: string[]; instructions: string }, userId: string | undefined,
    authorize: () => Promise<string | undefined>) => Promise<MlflowIssueDetector>;
  reportError: (error: unknown) => void;
}

export function experimentTag(experiment: Experiment, key: string): string | undefined {
  return experiment.tags?.find((tag) => tag.key === key)?.value;
}

export class MlflowTaggedIssueScheduler {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  private closing = false;
  private readonly stop = new AbortController();
  private readonly monitors = new Set<Promise<void>>();

  constructor(
    private readonly store: MlflowStore,
    private readonly detection: MlflowIssueDetectionService,
    private readonly options: SchedulerOptions,
  ) {}

  start(): void {
    if (this.closing || this.timer !== undefined) return;
    this.timer = setInterval(() => this.kick(), issueSchedulePollMs);
    this.timer.unref();
    setImmediate(() => this.kick());
  }

  private kick(): void {
    if (!this.closing) void this.runOnce().catch(this.options.reportError);
  }

  runOnce(now = Date.now()): Promise<void> {
    if (this.closing) return Promise.resolve();
    if (this.running !== undefined) return this.running;
    const task = this.dispatch(now).finally(() => { if (this.running === task) this.running = undefined; });
    this.running = task;
    return task;
  }

  async close(): Promise<void> {
    this.closing = true;
    this.stop.abort();
    if (this.timer !== undefined) clearInterval(this.timer);
    await this.running?.catch(() => undefined);
    await Promise.allSettled(this.monitors);
  }

  async sync(experimentId: string, now = Date.now()): Promise<number | null> {
    const experiment = await this.store.getExperiment(experimentId);
    const raw = experimentTag(experiment, issueScheduleTag);
    const schedule = parseTaggedIssueSchedule(raw, experimentTag(experiment, issueScheduleFilterTag));
    if (raw === undefined || schedule === undefined) return null;
    const expected = experimentTag(experiment, issueScheduleStateTag);
    const current = parseTaggedIssueScheduleState(expected);
    const next = syncTaggedIssueScheduleState(schedule, current, now);
    if (next !== current && !(await this.store.compareIssueScheduleState(experimentId, raw, expected, JSON.stringify(next)))) {
      return await this.sync(experimentId, now);
    }
    return next.nextFireTimeMs ?? nextTaggedIssueFireTime(schedule, next.lastFireTimeMs);
  }

  private async dispatch(now: number): Promise<void> {
    await this.store.ready;
    const experiments = await this.store.listTaggedIssueScheduleExperiments();
    for (let index = experiments.length - 1; index > 0; index--) {
      const selected = randomInt(index + 1);
      [experiments[index], experiments[selected]] = [experiments[selected]!, experiments[index]!];
    }
    for (const experiment of experiments.slice(0, 500)) {
      if (this.closing) return;
      try { await this.dispatchExperiment(experiment, now); } catch (error) { this.options.reportError(error); }
    }
  }

  private async dispatchExperiment(experiment: Experiment, now: number): Promise<void> {
    const id = experiment.experiment_id;
    const raw = experimentTag(experiment, issueScheduleTag);
    const schedule = parseTaggedIssueSchedule(raw, experimentTag(experiment, issueScheduleFilterTag));
    if (raw === undefined || schedule === undefined) return;
    const fingerprint = issueScheduleFingerprint(raw, experimentTag(experiment, issueScheduleFilterTag),
      experimentTag(experiment, issueSchedulePrioritiesTag));
    await this.options.authorize(id, raw, schedule, fingerprint);
    const expected = experimentTag(experiment, issueScheduleStateTag);
    const state = parseTaggedIssueScheduleState(expected);
    if (state === undefined || state.timing !== schedule.timing) {
      const anchor = state === undefined ? now : now - issueSchedulePollMs;
      const next = syncTaggedIssueScheduleState(schedule, state, anchor);
      await this.store.compareIssueScheduleState(id, raw, expected, JSON.stringify(next));
      return;
    }
    if (state.lastRunId !== undefined) await this.advanceCheckpoint(id, state.lastRunId);
    if (schedule.paused) return;
    const nextFire = nextTaggedIssueFireTime(schedule, state.lastFireTimeMs);
    if (nextFire > now) return;
    const fire = Math.max(nextFire, latestTaggedIssueFireTime(schedule, now) ?? nextFire);
    await this.store.failInterruptedIssueDetectionRuns();
    const active = await this.store.db.prepare(
      "SELECT run_id FROM issue_detection_runs WHERE experiment_id = ? AND status = 'running' LIMIT 1",
    ).get(id);
    if (active !== undefined) return;
    const claimed = { ...state, lastFireTimeMs: fire, lastDispatchedAtMs: now,
      nextFireTimeMs: nextTaggedIssueFireTime(schedule, fire) };
    const claimedRaw = JSON.stringify(claimed);
    if (!(await this.store.compareIssueScheduleState(id, raw, expected, claimedRaw))) return;

    const checkpoint = parseCheckpoint(experimentTag(experiment, issueCheckpointTag));
    const lower = Math.max(checkpoint ?? fire - lookback[schedule.cadence], fire - maxLookback);
    const window = "timestamp_ms > " + lower + " AND timestamp_ms <= " + fire;
    const newest = (await this.store.searchTraces({ experimentIds: [id], maxResults: 1, filter: window })).traces[0];
    const settings = parseIssueSchedulePriorities(experimentTag(experiment, issueSchedulePrioritiesTag));
    const authorizedDetector: MlflowIssueDetector = async (context) => {
      const authorize = () => this.options.authorize(id, raw, schedule, fingerprint);
      const userId = await authorize();
      if (context.traces.length === 0) return [];
      const detector = await this.options.detector(schedule, settings, userId, authorize);
      return await detector({ ...context, ...settings });
    };
    const model = schedule.model === undefined ? "openai:/gpt-5-mini" : "endpointName" in schedule.model
      ? "gateway:/" + schedule.model.endpointName : schedule.model.provider + ":/" + schedule.model.model;
    const run = await this.detection.start({
      experimentId: id, model, filterString: [window, schedule.filter].filter(Boolean).join(" AND "),
      idempotencyToken: "tag-schedule:" + id + ":" + fire,
    }, authorizedDetector, undefined, true);
    if (newest !== undefined) {
      const time = Date.parse(newest.request_time);
      if (Number.isSafeInteger(time)) {
        await this.store.setRunTag(run.run_id, newestTimeTag, String(time));
        await this.store.setRunTag(run.run_id, newestIdTag, newest.trace_id);
      }
    }
    if (await this.store.compareIssueScheduleState(id, raw, claimedRaw, JSON.stringify({ ...claimed, lastRunId: run.run_id }))) {
      const monitor = this.monitorCheckpoint(id, run.run_id).catch((error: unknown) => {
        if (!this.stop.signal.aborted) this.options.reportError(error);
      }).finally(() => this.monitors.delete(monitor));
      this.monitors.add(monitor);
    }
  }

  private async monitorCheckpoint(experimentId: string, runId: string): Promise<void> {
    while (!this.stop.signal.aborted) {
      const run = await this.detection.get(runId);
      if (run.status !== "running") {
        if (run.status === "succeeded") await this.advanceCheckpoint(experimentId, runId);
        return;
      }
      await delay(1000, undefined, { signal: this.stop.signal, ref: false });
    }
  }

  private async advanceCheckpoint(experimentId: string, runId: string): Promise<void> {
    let run;
    try { run = await this.store.getRun(runId); } catch { return; }
    if (run.info.experiment_id !== experimentId || run.info.status !== "FINISHED") return;
    const tags = new Map(run.data.tags.map((tag) => [tag.key, tag.value]));
    const time = Number(tags.get(newestTimeTag));
    const traceId = tags.get(newestIdTag);
    if (!Number.isSafeInteger(time) || traceId === undefined) return;
    await this.store.advanceIssueScheduleCheckpoint(experimentId, time, traceId, runId);
  }
}

function parseCheckpoint(raw: string | undefined): number | undefined {
  try {
    const value = JSON.parse(raw ?? "null") as { version?: unknown; lastScannedTraceTimeMs?: unknown } | null;
    return value?.version === 1 && Number.isSafeInteger(value.lastScannedTraceTimeMs)
      ? Number(value.lastScannedTraceTimeMs) : undefined;
  } catch { return undefined; }
}
