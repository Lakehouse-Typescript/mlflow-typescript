import type { MlflowJob, MlflowPromptOptimizationJob } from "../types.js";

export function promptOptimizationJobStatus(job: MlflowPromptOptimizationJob): MlflowJob {
  const statuses = {
    JOB_STATUS_PENDING: "PENDING",
    JOB_STATUS_IN_PROGRESS: "RUNNING",
    JOB_STATUS_COMPLETED: "SUCCEEDED",
    JOB_STATUS_FAILED: "FAILED",
    JOB_STATUS_CANCELED: "CANCELED",
    JOB_STATUS_NEEDS_RECOVERY: "NEEDS_RECOVERY",
  } as const;
  const status = statuses[job.state.status];
  const result = status === "SUCCEEDED" ? {
    run_id: job.run_id ?? null,
    source_prompt_uri: job.source_prompt_uri,
    optimized_prompt_uri: job.optimized_prompt_uri ?? null,
    optimizer_name: job.config.optimizer_type === "OPTIMIZER_TYPE_GEPA" ? "GepaPromptOptimizer" : "MetaPromptOptimizer",
    initial_eval_score: job.initial_eval_scores?.find((score) => score.key === "aggregate")?.value ?? null,
    final_eval_score: job.final_eval_scores?.find((score) => score.key === "aggregate")?.value ?? null,
    dataset_id: job.config.dataset_id,
    scorer_names: job.config.scorers,
  } : null;
  return {
    status,
    result,
    error_message: job.state.error_message ?? null,
    status_details: null,
    status_message: job.state.status_message ?? null,
    progress: job.state.progress ?? null,
    progress_updated_at: job.state.progress_updated_at ?? null,
  };
}
