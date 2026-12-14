import type {
  MlflowPromptOptimizationJob,
  MlflowPromptOptimizer,
  MlflowPromptVersionData,
  RegisterPromptOptions,
} from "../types.js";
import { MlflowStore } from "./store.js";
import { invalidParameter, MlflowServiceError } from "./service-error.js";

interface ActivePromptOptimization {
  jobId: string;
  controller: AbortController;
  task?: Promise<void>;
}

export class MlflowPromptOptimizationService {
  private readonly active = new Map<string, ActivePromptOptimization>();
  private readonly queue: ActivePromptOptimization[] = [];
  private running = 0;
  private closing = false;
  private pumpScheduled = false;
  private readonly ready: Promise<void>;

  constructor(
    private readonly store: MlflowStore,
    private readonly optimizer?: MlflowPromptOptimizer,
    private readonly concurrency = 2,
  ) {
    if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 32) {
      throw invalidParameter("promptOptimizationConcurrency must be an integer between 1 and 32.");
    }
    this.ready = this.initialize();
  }

  async create(options: Parameters<MlflowStore["createPromptOptimizationJob"]>[0]): Promise<MlflowPromptOptimizationJob> {
    await this.ready;
    if (this.optimizer === undefined) {
      throw new MlflowServiceError("NOT_IMPLEMENTED", 501, "Configure a prompt optimizer to create prompt optimization jobs.");
    }
    if (this.closing) throw new MlflowServiceError("INVALID_STATE", 503, "Prompt optimization is shutting down.");
    const job = await this.store.createPromptOptimizationJob(options);
    this.schedule(job.job_id);
    return job;
  }

  async get(jobId: string): Promise<MlflowPromptOptimizationJob> {
    await this.ready;
    return await this.store.getPromptOptimizationJob(jobId);
  }

  async search(experimentId?: string): Promise<MlflowPromptOptimizationJob[]> {
    await this.ready;
    return await this.store.searchPromptOptimizationJobs(experimentId);
  }

  async cancel(jobId: string): Promise<MlflowPromptOptimizationJob> {
    await this.ready;
    const active = this.active.get(jobId);
    active?.controller.abort();
    return await this.store.cancelPromptOptimizationJob(jobId);
  }

  async delete(jobId: string): Promise<void> {
    await this.ready;
    const active = this.active.get(jobId);
    active?.controller.abort();
    await this.store.deletePromptOptimizationJob(jobId);
  }

  async close(): Promise<void> {
    if (this.closing) return;
    await this.ready;
    this.closing = true;
    const jobs = [...this.active.values()];
    for (const job of jobs) job.controller.abort();
    this.queue.length = 0;
    await Promise.allSettled(jobs.flatMap((job) => job.task === undefined ? [] : [job.task]));
    await Promise.allSettled(jobs.map(async (job) => await this.store.recoverPromptOptimizationJob(job.jobId)));
  }

  private async initialize(): Promise<void> {
    await this.store.ready;
    await this.store.recoverInterruptedPromptOptimizationJobs();
    const pending = await this.store.listPendingPromptOptimizationJobs();
    if (this.optimizer === undefined) {
      await Promise.all(pending.map(async (job) => await this.store.recoverPromptOptimizationJob(job.job_id)));
      return;
    }
    for (const job of pending) this.schedule(job.job_id);
  }

  private schedule(jobId: string): void {
    if (this.active.has(jobId) || this.closing) return;
    const job = { jobId, controller: new AbortController() };
    this.active.set(jobId, job);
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
        this.active.delete(job.jobId);
        continue;
      }
      this.running += 1;
      job.task = this.execute(job)
        .catch(async (error: unknown) => {
          if (job.controller.signal.aborted) return;
          try {
            await this.store.failPromptOptimizationJob(job.jobId, errorMessage(error));
          } catch {
            return;
          }
        })
        .finally(() => {
          this.active.delete(job.jobId);
          this.running -= 1;
          this.queuePump();
        });
    }
  }

  private async execute(active: ActivePromptOptimization): Promise<void> {
    const optimizer = this.optimizer;
    if (optimizer === undefined) throw new MlflowServiceError("NOT_IMPLEMENTED", 501, "No prompt optimizer is configured.");
    let publishedVersion: MlflowPromptVersionData | undefined;
    try {
      const job = await this.store.startPromptOptimizationJob(active.jobId);
      if (job.state.status !== "JOB_STATUS_IN_PROGRESS") return;
      const sourceRef = parsePromptUri(job.source_prompt_uri);
      const sourcePrompt = await this.store.getPromptVersion(sourceRef.name, sourceRef.selector);
      const dataset = await this.store.getEvaluationDataset(job.config.dataset_id);
      const result = await optimizer({
        job,
        sourcePrompt,
        dataset,
        listDatasetRecords: async (options = {}) => await this.store.listEvaluationDatasetRecords(job.config.dataset_id, options),
        signal: active.controller.signal,
        reportProgress: async (progress, statusMessage) => {
          await this.store.updatePromptOptimizationProgress(job.job_id, progress, statusMessage);
        },
      });
      if (active.controller.signal.aborted) return;
      const registerOptions: RegisterPromptOptions = {
        description: result.description ?? sourcePrompt.description,
        commitMessage: result.commitMessage ?? `Optimized from ${job.source_prompt_uri}`,
        tags: { ...sourcePrompt.tags, ...(result.tags ?? {}) },
        ...(result.modelConfig === undefined && sourcePrompt.model_config === undefined
          ? {}
          : { modelConfig: result.modelConfig ?? sourcePrompt.model_config }),
        ...(result.responseFormat === undefined && sourcePrompt.response_format === undefined
          ? {}
          : { responseFormat: result.responseFormat ?? sourcePrompt.response_format }),
      };
      publishedVersion = await this.store.registerPrompt(sourcePrompt.name, result.template, registerOptions);
      const optimizedPromptUri = `prompts:/${publishedVersion.name}/${publishedVersion.version}`;
      const completed = await this.store.completePromptOptimizationJob(
        job.job_id,
        optimizedPromptUri,
        result.initialEvalScores,
        result.finalEvalScores,
      );
      if (completed.state.status !== "JOB_STATUS_COMPLETED") {
        await this.store.deletePromptVersion(publishedVersion.name, publishedVersion.version);
        publishedVersion = undefined;
      }
    } catch (error) {
      if (publishedVersion !== undefined) {
        await this.store.deletePromptVersion(publishedVersion.name, publishedVersion.version).catch(() => undefined);
      }
      throw error;
    }
  }
}

function parsePromptUri(uri: string): { name: string; selector: string | number } {
  const resource = uri.startsWith("prompts:/") ? uri.slice("prompts:/".length) : "";
  const versionMatch = /^([^/@]+)\/(latest|[1-9]\d*)$/.exec(resource);
  if (versionMatch !== null) {
    const selector = versionMatch[2]!;
    return { name: versionMatch[1]!, selector: selector === "latest" ? selector : Number(selector) };
  }
  const aliasMatch = /^([^/@]+)@([^/]+)$/.exec(resource);
  if (aliasMatch !== null) return { name: aliasMatch[1]!, selector: aliasMatch[2]! };
  throw invalidParameter("The prompt optimizer requires a prompt URI in the prompts:/name/version or prompts:/name@alias format.");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
