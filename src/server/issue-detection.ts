import { randomInt, randomUUID } from "node:crypto";
import type {
  DetectMlflowIssuesOptions,
  MlflowIssue,
  MlflowIssueDetectionRun,
  MlflowIssueDetector,
  MlflowIssueFinding,
  MlflowIssueDetectionSchedule,
  MlflowIssueSeverity,
  MlflowTrace,
  CreateMlflowIssueDetectionScheduleOptions,
  UpdateMlflowIssueDetectionScheduleOptions,
} from "../types.js";
import { invalidParameter, MlflowServiceError } from "./service-error.js";
import { MlflowStore } from "./store.js";
import type { CreateIssueDetectionRunOptions } from "./store.js";
import { compileTraceFilter } from "./trace-filter.js";

const candidateTraceLimit = 500;
const sampledSessionLimit = 100;
const findingLimit = 100;
const leaseMs = 60_000;

interface ScheduledDetection {
  run: MlflowIssueDetectionRun;
  request: CreateIssueDetectionRunOptions;
  controller: AbortController;
  detector?: MlflowIssueDetector;
  scheduleContext?: { scheduleId: string; lastRunTimeMs: number };
  task?: Promise<void>;
}

interface NormalizedFinding extends MlflowIssueFinding {
  traceIds: string[];
  severity?: MlflowIssueSeverity;
  sourceType: "LLM_JUDGE" | "CODE";
}

export class MlflowIssueDetectionService {
  private readonly owner = randomUUID();
  private readonly active = new Map<string, ScheduledDetection>();
  private readonly queue: ScheduledDetection[] = [];
  private running = 0;
  private closing = false;
  private pumpScheduled = false;
  private schedulePump: Promise<void> | undefined;
  private readonly scheduleTimer: ReturnType<typeof setInterval>;
  private readonly leaseTimer: ReturnType<typeof setInterval>;
  private leaseMaintenance: Promise<void> | undefined;

  constructor(
    private readonly store: MlflowStore,
    private readonly detector?: MlflowIssueDetector,
    private readonly concurrency = 2,
  ) {
    if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 32) {
      throw invalidParameter("issueDetectionConcurrency must be an integer between 1 and 32.");
    }
    this.scheduleTimer = setInterval(() => this.queueSchedulePump(), 5_000);
    this.scheduleTimer.unref();
    this.leaseTimer = setInterval(() => {
      if (this.closing || this.leaseMaintenance !== undefined) return;
      const task = this.maintainLeases().catch(() => undefined).finally(() => {
        if (this.leaseMaintenance === task) this.leaseMaintenance = undefined;
      });
      this.leaseMaintenance = task;
    }, 5_000);
    this.leaseTimer.unref();
  }

  private async maintainLeases(): Promise<void> {
    await this.store.ready;
    if (this.active.size > 0) {
      const owned = await this.store.renewIssueDetectionLeases(this.owner, leaseMs);
      for (const [id, job] of this.active) if (!owned.has(id)) job.controller.abort();
    }
    await this.store.failInterruptedIssueDetectionRuns();
  }

  async createSchedule(options: CreateMlflowIssueDetectionScheduleOptions): Promise<MlflowIssueDetectionSchedule> {
    if (this.detector === undefined) {
      throw new MlflowServiceError("NOT_IMPLEMENTED", 501, "Configure an issue detector before creating detection schedules.");
    }
    if (this.closing) throw new MlflowServiceError("INVALID_STATE", 503, "Issue detection is shutting down.");
    return await this.store.createIssueDetectionSchedule(options);
  }

  listSchedules(experimentId: string): Promise<MlflowIssueDetectionSchedule[]> {
    return this.store.listIssueDetectionSchedules(experimentId);
  }

  getSchedule(scheduleId: string): Promise<MlflowIssueDetectionSchedule> {
    return this.store.getIssueDetectionSchedule(scheduleId);
  }

  updateSchedule(
    scheduleId: string,
    options: UpdateMlflowIssueDetectionScheduleOptions,
  ): Promise<MlflowIssueDetectionSchedule> {
    return this.store.updateIssueDetectionSchedule(scheduleId, options);
  }

  deleteSchedule(scheduleId: string): Promise<void> {
    return this.store.deleteIssueDetectionSchedule(scheduleId);
  }

  async start(options: DetectMlflowIssuesOptions, detector?: MlflowIssueDetector, uiCategories?: string[], exclusive = false): Promise<MlflowIssueDetectionRun> {
    return await this.startWithScheduleContext(options, undefined, detector, uiCategories, exclusive);
  }

  private async startWithScheduleContext(
    options: DetectMlflowIssuesOptions,
    scheduleContext?: { scheduleId: string; lastRunTimeMs: number },
    detector?: MlflowIssueDetector,
    uiCategories?: string[],
    exclusive = false,
  ): Promise<MlflowIssueDetectionRun> {
    if (detector === undefined && this.detector === undefined) {
      throw new MlflowServiceError("NOT_IMPLEMENTED", 501, "Configure an issue detector to start issue detection runs.");
    }
    if (this.closing) throw new MlflowServiceError("INVALID_STATE", 503, "Issue detection is shutting down.");
    if (options.traceIds !== undefined && options.traceIds.length > 500) {
      throw invalidParameter("trace_ids must contain at most 500 nonempty strings.");
    }
    await this.store.getExperiment(options.experimentId);
    if (options.filterString !== undefined) compileTraceFilter(options.filterString);
    const uniqueTraceIds = options.traceIds === undefined ? undefined : [...new Set(options.traceIds)];
    if (options.filterString !== undefined && uniqueTraceIds !== undefined && uniqueTraceIds.length > 0) {
      throw invalidParameter("Set at most one of 'filter_string' and 'trace_ids'.");
    }
    let traceIds = uniqueTraceIds;
    if (uniqueTraceIds !== undefined && uniqueTraceIds.length > 0) {
      const traceInfos = await this.store.batchGetTraceInfos(uniqueTraceIds, [options.experimentId]);
      if (traceInfos.length !== uniqueTraceIds.length) {
        throw invalidParameter("Every trace_id must belong to the requested experiment.");
      }
      traceIds = traceInfos.map((trace) => trace.trace_id);
    }
    const request: CreateIssueDetectionRunOptions = {
      experimentId: options.experimentId,
      model: options.model,
      ownerId: this.owner,
      leaseUntil: Date.now() + leaseMs,
      ...(options.filterString === undefined ? {} : { filterString: options.filterString }),
      ...(traceIds === undefined ? {} : { traceIds }),
      ...(options.idempotencyToken === undefined ? {} : { idempotencyToken: options.idempotencyToken }),
      ...(uiCategories === undefined ? {} : { uiCategories }),
      ...(exclusive ? { exclusive: true } : {}),
    };
    const created = await this.store.createIssueDetectionRun(request);
    if (created.created) this.schedule(created.issueDetectionRun, request, scheduleContext, detector);
    return created.issueDetectionRun;
  }

  async get(runId: string): Promise<MlflowIssueDetectionRun> {
    await this.store.failInterruptedIssueDetectionRuns(runId);
    return await this.store.getIssueDetectionRun(runId);
  }

  async cancel(runId: string): Promise<MlflowIssueDetectionRun> {
    const job = this.active.get(runId);
    job?.controller.abort();
    if (job?.task !== undefined) await job.task;
    return this.store.cancelIssueDetectionRun(runId);
  }

  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    clearInterval(this.scheduleTimer);
    clearInterval(this.leaseTimer);
    await this.leaseMaintenance;
    await this.schedulePump;
    const jobs = [...this.active.values()];
    for (const job of jobs) {
      job.controller.abort();
    }
    this.queue.length = 0;
    await Promise.allSettled(jobs.flatMap((job) => job.task === undefined ? [] : [job.task]));
    await Promise.allSettled(jobs.map((job) => this.store.cancelIssueDetectionRun(job.run.run_id)));
  }

  private queueSchedulePump(): void {
    if (this.closing || this.detector === undefined || this.schedulePump !== undefined) return;
    const task = this.pumpDueSchedules().catch(() => undefined).finally(() => {
      if (this.schedulePump === task) this.schedulePump = undefined;
    });
    this.schedulePump = task;
  }

  private async pumpDueSchedules(): Promise<void> {
    await this.store.ready;
    const due = await this.store.claimDueIssueDetectionSchedules();
    for (const item of due) {
      try {
        const lastRunTimeMs = item.schedule.last_run_time_ms;
        if (lastRunTimeMs === undefined) throw new Error("The claimed schedule has no run timestamp.");
        const run = await this.startWithScheduleContext({
          experimentId: item.schedule.experiment_id,
          model: item.schedule.model,
          ...(item.schedule.filter_string === undefined ? {} : { filterString: item.schedule.filter_string }),
          idempotencyToken: "schedule:" + item.schedule.schedule_id + ":" + item.scheduledTime,
        }, { scheduleId: item.schedule.schedule_id, lastRunTimeMs });
        if (run.status === "failed") {
          await this.store.recordIssueDetectionScheduleError(
            item.schedule.schedule_id,
            run.error_message ?? "Scheduled issue detection failed.",
            lastRunTimeMs,
          );
        }
      } catch (error) {
        const lastRunTimeMs = item.schedule.last_run_time_ms;
        await this.store.recordIssueDetectionScheduleError(
          item.schedule.schedule_id,
          error,
          lastRunTimeMs,
        ).catch(() => undefined);
      }
    }
  }

  private schedule(
    run: MlflowIssueDetectionRun,
    request: CreateIssueDetectionRunOptions,
    scheduleContext?: { scheduleId: string; lastRunTimeMs: number },
    detector?: MlflowIssueDetector,
  ): void {
    const controller = new AbortController();
    const job: ScheduledDetection = { run, request, controller, ...(scheduleContext === undefined ? {} : { scheduleContext }),
      ...(detector === undefined ? {} : { detector }) };
    this.active.set(run.run_id, job);
    this.queue.push(job);
    this.queuePump();
  }

  private queuePump(): void {
    if (this.closing || this.pumpScheduled) return;
    this.pumpScheduled = true;
    setImmediate(() => {
      this.pumpScheduled = false;
      void this.pump().catch(() => undefined);
    });
  }

  private async pump(): Promise<void> {
    if (this.closing) return;
    while (this.running < this.concurrency && this.queue.length > 0) {
      const job = this.queue.shift()!;
      if (job.controller.signal.aborted) {
        this.active.delete(job.run.run_id);
        continue;
      }
      const detector = job.detector ?? this.detector;
      if (detector === undefined) {
        try {
          await this.store.finishIssueDetectionRun(job.run.run_id, "failed", "No issue detector is configured.");
        } finally {
          this.active.delete(job.run.run_id);
        }
        continue;
      }
      this.running += 1;
      job.task = this.execute(job.run, job.request, detector, job.controller.signal)
        .then(async () => {
          if (job.scheduleContext === undefined) return;
          const result = await this.store.getIssueDetectionRun(job.run.run_id).catch(() => undefined);
          if (result?.status === "failed") {
            await this.store.recordIssueDetectionScheduleError(
              job.scheduleContext.scheduleId,
              result.error_message ?? "Scheduled issue detection failed.",
              job.scheduleContext.lastRunTimeMs,
            ).catch(() => undefined);
          }
        })
        .catch(async (error: unknown) => {
          if (job.controller.signal.aborted) return;
          let result: MlflowIssueDetectionRun;
          try {
            result = await this.store.finishIssueDetectionRun(job.run.run_id, "failed", errorMessage(error));
          } catch {
            return;
          }
          if (job.scheduleContext !== undefined && result.status === "failed") {
            await this.store.recordIssueDetectionScheduleError(
              job.scheduleContext.scheduleId,
              result.error_message ?? error,
              job.scheduleContext.lastRunTimeMs,
            ).catch(() => undefined);
          }
        })
        .finally(() => {
          this.active.delete(job.run.run_id);
          this.running -= 1;
          this.queuePump();
        });
    }
  }

  private async execute(
    run: MlflowIssueDetectionRun,
    request: CreateIssueDetectionRunOptions,
    detector: MlflowIssueDetector,
    signal: AbortSignal,
  ): Promise<void> {
    if (!(await this.store.ownsIssueDetectionRun(run.run_id, this.owner))) return;
    const traces = await this.selectTraces(request);
    await this.store.setRunTag(run.run_id, "total_traces", String(traces.length));
    const traceById = new Map(traces.map((trace) => [trace.trace_info.trace_id, trace]));
    const issues = await this.searchMatchCandidates(request.experimentId);
    const findings = normalizeFindings(
      await detector({ experimentId: request.experimentId, model: request.model, traces, issues, signal }),
      traceById,
      issues,
    );
    if (signal.aborted || !(await this.store.ownsIssueDetectionRun(run.run_id, this.owner))) return;

    const issueById = new Map(issues.map((issue) => [issue.issue_id, issue]));
    let newIssueCount = 0;
    for (const finding of findings) {
      if (signal.aborted || !(await this.store.ownsIssueDetectionRun(run.run_id, this.owner))) return;
      const affectedTraces = finding.traceIds.map((traceId) => traceById.get(traceId)!);
      let lastSeenTimestamp = -Infinity;
      for (const trace of affectedTraces) {
        lastSeenTimestamp = Math.max(lastSeenTimestamp, Date.parse(trace.trace_info.request_time));
      }
      const existingIssue = finding.existingIssueId === undefined ? undefined : issueById.get(finding.existingIssueId);
      if (existingIssue === undefined) newIssueCount++;
      const issue = existingIssue === undefined
        ? await this.store.createIssue({
          experimentId: request.experimentId,
          name: finding.name,
          description: finding.description,
          status: "pending",
          ...(finding.severity === undefined ? {} : { severity: finding.severity }),
          ...(finding.rootCauses === undefined ? {} : { rootCauses: finding.rootCauses }),
          ...(finding.categories === undefined ? {} : { categories: finding.categories }),
          ...(finding.metadata === undefined ? {} : { metadata: finding.metadata }),
          sourceRunId: run.run_id,
          createdBy: "issue-detection",
          lastSeenTimestamp,
        })
        : await this.store.updateIssue(existingIssue.issue_id, {
          name: finding.name,
          description: finding.description,
          ...(finding.severity === undefined ? {} : { severity: finding.severity }),
          ...(finding.categories === undefined ? {} : { categories: finding.categories }),
          ...(finding.metadata === undefined ? {} : { metadata: finding.metadata }),
          lastSeenTimestamp,
          lastUpdatedBy: "issue-detection",
        });
      issueById.set(issue.issue_id, issue);
      for (const trace of affectedTraces) {
        const traceId = trace.trace_info.trace_id;
        const rationale = finding.traceRationales?.[traceId] ?? finding.rationale;
        await this.store.createAssessment({
          trace_id: traceId,
          assessment_name: issue.issue_id,
          source: { source_type: finding.sourceType, source_id: request.model },
          issue: { issue_name: issue.name },
          ...(rationale === undefined ? {} : { rationale }),
        });
      }
    }
    if (signal.aborted || !(await this.store.ownsIssueDetectionRun(run.run_id, this.owner))) return;
    const selectedTraceIds = traces.map((trace) => trace.trace_info.trace_id);
    for (let index = 0; index < selectedTraceIds.length; index += 100) {
      if (signal.aborted || !(await this.store.ownsIssueDetectionRun(run.run_id, this.owner))) return;
      await this.store.linkTracesToRun(selectedTraceIds.slice(index, index + 100), run.run_id);
    }
    await this.store.setRunTag(run.run_id, "total_traces_analyzed", String(traces.length));
    await this.store.setRunTag(run.run_id, "issue_count", String(findings.length));
    await this.store.setRunTag(run.run_id, "new_issue_count", String(newIssueCount));
    await this.store.finishIssueDetectionRun(run.run_id, "succeeded");
  }

  private async selectTraces(request: CreateIssueDetectionRunOptions): Promise<MlflowTrace[]> {
    if (request.traceIds !== undefined && request.traceIds.length > 0) {
      const traces = await Promise.all(request.traceIds.map((traceId) => this.store.getTrace(traceId, { allowPartial: true })));
      if (traces.some((trace) => trace.trace_info.trace_location.mlflow_experiment.experiment_id !== request.experimentId)) {
        throw invalidParameter("Every trace_id must belong to the requested experiment.");
      }
      return traces;
    }

    const result = await this.store.searchTraces({
      experimentIds: [request.experimentId],
      maxResults: candidateTraceLimit,
      orderBy: ["timestamp_ms DESC", "trace_id DESC"],
      ...(request.filterString === undefined ? {} : { filter: request.filterString }),
    });
    const groups = new Map<string, string[]>();
    for (const trace of result.traces) {
      const sessionId = trace.trace_metadata["mlflow.trace.session"] ?? trace.trace_metadata["session.id"];
      const key = sessionId === undefined || sessionId.length === 0 ? `trace:${trace.trace_id}` : `session:${sessionId}`;
      const traceIds = groups.get(key) ?? [];
      traceIds.push(trace.trace_id);
      groups.set(key, traceIds);
    }
    const keys = [...groups.keys()];
    for (let index = keys.length - 1; index > 0; index -= 1) {
      const selected = randomInt(index + 1);
      [keys[index], keys[selected]] = [keys[selected]!, keys[index]!];
    }
    const selectedGroups = new Set(keys.slice(0, sampledSessionLimit));
    const selectedIds = new Set([...selectedGroups].flatMap((key) => groups.get(key) ?? []));
    return Promise.all(result.traces
      .filter((trace) => selectedIds.has(trace.trace_id))
      .map((trace) => this.store.getTrace(trace.trace_id, { allowPartial: true })));
  }

  private async searchMatchCandidates(experimentId: string): Promise<MlflowIssue[]> {
    return (await this.store.searchIssues({
      experimentId,
      statuses: ["pending", "rejected"],
      orderBy: ["last_seen_timestamp DESC"],
      maxResults: 50,
      view: "full",
    })).issues;
  }
}

function normalizeFindings(
  value: unknown,
  traces: Map<string, MlflowTrace>,
  issues: MlflowIssue[],
): NormalizedFinding[] {
  if (!Array.isArray(value) || value.length > findingLimit) {
    throw invalidParameter(`An issue detector must return an array of at most ${findingLimit} findings.`);
  }
  const issueIds = new Set(issues.map((issue) => issue.issue_id));
  const updatedIssueIds = new Set<string>();
  const findings = value.map((entry, index) => {
    if (!isRecord(entry)) throw invalidParameter(`Issue finding ${index} must be an object.`);
    const name = requiredFindingString(entry.name, `Issue finding ${index} name`, 250);
    const description = requiredFindingString(entry.description, `Issue finding ${index} description`, 65_536);
    const traceIds = stringList(entry.traceIds, `Issue finding ${index} traceIds`, 500, 500);
    if (traceIds.length === 0) throw invalidParameter(`Issue finding ${index} must reference at least one trace.`);
    if (traceIds.some((traceId) => !traces.has(traceId))) {
      throw invalidParameter(`Issue finding ${index} references a trace outside this detection run.`);
    }
    const existingIssueId = optionalFindingString(entry.existingIssueId, `Issue finding ${index} existingIssueId`, 36);
    if (existingIssueId !== undefined) {
      if (!issueIds.has(existingIssueId)) throw invalidParameter(`Issue finding ${index} references an issue outside this experiment.`);
      if (updatedIssueIds.has(existingIssueId)) throw invalidParameter(`Issue '${existingIssueId}' appears more than once in detector results.`);
      updatedIssueIds.add(existingIssueId);
    }
    const severity = entry.severity;
    if (severity !== undefined && severity !== "not_an_issue" && severity !== "low" && severity !== "medium" && severity !== "high") {
      throw invalidParameter(`Issue finding ${index} has an unsupported severity.`);
    }
    const categories = entry.categories === undefined ? undefined : stringList(entry.categories, `Issue finding ${index} categories`, 100, 250);
    const rootCauses = entry.rootCauses === undefined ? undefined : stringList(entry.rootCauses, `Issue finding ${index} rootCauses`, 100, 65_536);
    const rationale = optionalFindingString(entry.rationale, `Issue finding ${index} rationale`, 65_536, true);
    const traceRationales = entry.traceRationales === undefined
      ? undefined
      : stringMap(entry.traceRationales, `Issue finding ${index} traceRationales`, traceIds);
    const metadata = entry.metadata === undefined ? undefined : stringMap(entry.metadata, `Issue finding ${index} metadata`);
    const sourceType = (entry.sourceType ?? "LLM_JUDGE") as "LLM_JUDGE" | "CODE";
    if (sourceType !== "LLM_JUDGE" && sourceType !== "CODE") {
      throw invalidParameter(`Issue finding ${index} sourceType must be 'LLM_JUDGE' or 'CODE'.`);
    }
    return {
      name,
      description,
      traceIds: [...new Set(traceIds)],
      sourceType,
      ...(existingIssueId === undefined ? {} : { existingIssueId }),
      ...(severity === undefined ? {} : { severity: severity as MlflowIssueSeverity }),
      ...(categories === undefined ? {} : { categories }),
      ...(rootCauses === undefined ? {} : { rootCauses }),
      ...(rationale === undefined ? {} : { rationale }),
      ...(traceRationales === undefined ? {} : { traceRationales }),
      ...(metadata === undefined ? {} : { metadata }),
    };
  });
  const traceAssessmentCount = findings.reduce((count, finding) => count + finding.traceIds.length, 0);
  if (traceAssessmentCount > 5000) {
    throw invalidParameter("Issue detector results may create at most 5000 trace assessments per run.");
  }
  return findings;
}

function requiredFindingString(value: unknown, field: string, maxLength: number): string {
  const result = optionalFindingString(value, field, maxLength);
  if (result === undefined) throw invalidParameter(`${field} must not be empty.`);
  return result;
}

function optionalFindingString(value: unknown, field: string, maxLength: number, allowEmpty = false): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || (!allowEmpty && value.trim().length === 0) || [...value].length > maxLength) {
    throw invalidParameter(`${field} must be a string of at most ${maxLength} characters.`);
  }
  return value;
}

function stringList(value: unknown, field: string, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value) || value.length > maxItems || value.some((item) => typeof item !== "string" || item.trim().length === 0 || [...item].length > maxLength)) {
    throw invalidParameter(`${field} must contain at most ${maxItems} nonempty strings of at most ${maxLength} characters.`);
  }
  return value as string[];
}

function stringMap(value: unknown, field: string, allowedKeys?: string[]): Record<string, string> {
  if (!isRecord(value) || Object.keys(value).length > 100) throw invalidParameter(`${field} must be a string map with at most 100 entries.`);
  const result: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [key, entry] of Object.entries(value)) {
    if (key.length === 0 || key.length > 250 || typeof entry !== "string" || entry.length > 65_536) {
      throw invalidParameter(`${field} must have keys up to 250 characters and values up to 65536 characters.`);
    }
    if (allowedKeys !== undefined && !allowedKeys.includes(key)) {
      throw invalidParameter(`${field} may contain only trace IDs from this finding.`);
    }
    Object.defineProperty(result, key, { value: entry, enumerable: true, configurable: true, writable: true });
  }
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message ? `${error.name}: ${error.message}` : error.name;
  return typeof error === "string" ? error : "Issue detection failed.";
}
