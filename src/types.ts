export type ExperimentLifecycleStage = "active" | "deleted";

export type RunStatus = "RUNNING" | "SCHEDULED" | "FINISHED" | "FAILED" | "KILLED";

export type ViewType = "ACTIVE_ONLY" | "DELETED_ONLY" | "ALL";

export interface ExperimentTag {
  key: string;
  value: string;
}

export interface RunTag {
  key: string;
  value: string;
}

export interface ModelVersionTag {
  key: string;
  value: string;
}

export interface RegisteredModelTag {
  key: string;
  value: string;
}

export interface RegisteredModelAlias {
  alias: string;
  version: string;
}

export type MlflowSkillStatus = "draft" | "active" | "deprecated" | "deleted";
export type MlflowSkillSourceType = "git" | "oci" | "zip" | "mlflow";
export type MlflowSkillRemoteSourceType = Exclude<MlflowSkillSourceType, "mlflow">;
export type MlflowSkillInitialStatus = "draft" | "active";

export interface MlflowSkillIcon {
  src: string;
  sizes?: string[];
  mimeType?: string;
  theme?: "light" | "dark";
  [key: string]: unknown;
}

export interface MlflowSkillAlias {
  alias: string;
  version: number;
}

export interface MlflowSkill {
  name: string;
  organization: string;
  workspace: string | null;
  description: string | null;
  icons: MlflowSkillIcon[] | null;
  status: MlflowSkillStatus | null;
  latest_version: number | null;
  source_type: MlflowSkillSourceType | null;
  aliases: MlflowSkillAlias[];
  tags: Record<string, string>;
  created_by: string | null;
  last_updated_by: string | null;
  creation_timestamp: number;
  last_updated_timestamp: number;
}

export interface CreateMlflowSkillOptions {
  organization?: string;
  description?: string | null;
  icons?: MlflowSkillIcon[] | null;
}

export interface MlflowSkillVersion {
  name: string;
  version: number;
  organization: string;
  workspace: string | null;
  source_type: MlflowSkillSourceType | null;
  source: string | null;
  ref: string | null;
  subpath: string | null;
  digest: string | null;
  status: MlflowSkillStatus;
  aliases: string[];
  tags: Record<string, string>;
  created_by: string | null;
  last_updated_by: string | null;
  creation_timestamp: number;
  last_updated_timestamp: number;
}

export interface SearchMlflowSkillsOptions {
  filterString?: string;
  maxResults?: number;
  orderBy?: string[];
  pageToken?: string;
}

export interface CreateMlflowSkillVersionOptions {
  organization?: string;
  sourceType?: MlflowSkillRemoteSourceType;
  source: string;
  ref?: string;
  subpath?: string;
  digest?: string;
  status?: MlflowSkillInitialStatus;
}

export interface UploadMlflowSkillArchiveOptions {
  organization?: string;
  digest?: string;
  status?: MlflowSkillInitialStatus;
}

export interface PullMlflowSkillOptions {
  maxContentBytes?: number;
}

export interface CreateMlflowSkillBulkRegistration {
  name: string;
  sourceType?: MlflowSkillRemoteSourceType;
  source: string;
  ref?: string;
  subpath?: string;
  digest: string;
  status?: MlflowSkillInitialStatus;
}

export interface BulkRegisterMlflowSkillsOptions {
  organization?: string;
  skills: CreateMlflowSkillBulkRegistration[];
}

export interface UpdateMlflowSkillOptions {
  description?: string | null;
  icons?: MlflowSkillIcon[] | null;
}

export interface UpdateMlflowSkillVersionOptions {
  status?: MlflowSkillStatus;
}

export interface ModelParam {
  name: string;
  value: string;
}

export interface ModelMetric extends MetricWithRunId {
  model_id: string;
  step: number;
}

export interface Experiment {
  experiment_id: string;
  name: string;
  artifact_location: string;
  lifecycle_stage: ExperimentLifecycleStage;
  creation_time?: number;
  last_update_time?: number;
  tags?: ExperimentTag[];
  effective_trace_archival_retention?: string;
}

export interface Metric {
  key: string;
  value: number;
  timestamp: number;
  step?: number;
  model_id?: string;
  dataset_name?: string;
  dataset_digest?: string;
}

export interface MetricWithRunId extends Metric {
  run_id: string;
}

export interface MetricHistoryBulkIntervalOptions {
  maxResults?: number;
  startStep?: number;
  endStep?: number;
}

export interface MetricHistoryBulkOptions {
  maxResults?: number;
}

export type TraceMetricViewType = "TRACES" | "SPANS" | "ASSESSMENTS";
export type TraceMetricAggregationType = "COUNT" | "SUM" | "AVG" | "MIN" | "MAX" | "PERCENTILE";

export interface TraceMetricAggregation {
  aggregation_type: TraceMetricAggregationType;
  percentile_value?: number;
}

export interface TraceMetricDataPoint {
  metric_name: string;
  dimensions: Record<string, string>;
  values: Record<string, number>;
}

export interface QueryTraceMetricsOptions {
  experimentIds: string[];
  viewType: TraceMetricViewType;
  metricName: string;
  aggregations: TraceMetricAggregation[];
  dimensions?: string[];
  filters?: string[];
  timeIntervalSeconds?: number;
  startTimeMs?: number;
  endTimeMs?: number;
  maxResults?: number;
  pageToken?: string;
}

export type MlflowLabelSchemaType = "FEEDBACK" | "EXPECTATION";

export type MlflowLabelSchemaInput =
  | { pass_fail: { positive_label?: string; negative_label?: string } }
  | { categorical: { options: string[]; multi_select?: boolean } }
  | { numeric: { min_value?: number; max_value?: number } }
  | { text: { max_length?: number } };

export interface MlflowLabelSchema {
  schema_id: string;
  experiment_id: string;
  name: string;
  type: MlflowLabelSchemaType;
  instruction?: string;
  enable_comment: boolean;
  input: MlflowLabelSchemaInput;
  created_by?: string;
  created_at: number;
  last_updated_at: number;
  is_default: boolean;
}

export interface CreateLabelSchemaOptions {
  experimentId: string;
  name: string;
  type: MlflowLabelSchemaType;
  input: MlflowLabelSchemaInput;
  instruction?: string;
  enableComment?: boolean;
}

export interface UpdateLabelSchemaOptions {
  name?: string;
  instruction?: string;
  enableComment?: boolean;
  input?: MlflowLabelSchemaInput;
}

export interface ListLabelSchemasOptions {
  maxResults?: number;
  pageToken?: string;
}

export type MlflowReviewQueueType = "USER" | "CUSTOM";
export type MlflowReviewItemType = "TRACE";
export type MlflowReviewQueueStatus = "PENDING" | "COMPLETE" | "DECLINED";

export interface MlflowReviewQueue {
  queue_id: string;
  experiment_id: string;
  name: string;
  queue_type: MlflowReviewQueueType;
  created_by?: string;
  creation_time_ms: number;
  last_update_time_ms: number;
  users: string[];
  schema_ids: string[];
}

export interface MlflowReviewQueueItem {
  queue_id: string;
  item_type: MlflowReviewItemType;
  item_id: string;
  status: MlflowReviewQueueStatus;
  completed_by?: string;
  completed_time_ms?: number;
  creation_time_ms: number;
  last_update_time_ms: number;
}

export interface CreateMlflowReviewQueueOptions {
  experimentId: string;
  name: string;
  queueType: MlflowReviewQueueType;
  users?: string[];
  schemaIds?: string[];
}

export interface ListMlflowReviewQueuesOptions {
  experimentId: string;
  user?: string;
  itemId?: string;
  maxResults?: number;
  pageToken?: string;
}

export interface UpdateMlflowReviewQueueOptions {
  name?: string;
  newOwner?: string;
  users?: string[];
  schemaIds?: string[];
}

export interface AddMlflowReviewQueueItemsOptions {
  itemIds: string[];
  itemType?: MlflowReviewItemType;
}

export interface ListMlflowReviewQueueItemsOptions {
  status?: MlflowReviewQueueStatus;
  maxResults?: number;
  pageToken?: string;
}

export interface SetMlflowReviewQueueItemStatusOptions {
  status: MlflowReviewQueueStatus;
  completedBy?: string;
}

export type MlflowIssueStatus = "pending" | "rejected" | "resolved";
export type MlflowIssueSeverity = "not_an_issue" | "low" | "medium" | "high";

export interface MlflowIssue {
  issue_id: string;
  experiment_id: string;
  name: string;
  description: string;
  status: MlflowIssueStatus;
  severity?: MlflowIssueSeverity;
  root_causes?: string[];
  source_run_id?: string;
  created_timestamp: number;
  last_updated_timestamp: number;
  created_by?: string;
  categories?: string[];
  trace_count?: number;
  last_seen_timestamp?: number;
  last_updated_by?: string;
  metadata?: Record<string, string>;
}

export interface CreateMlflowIssueOptions {
  experimentId: string;
  name: string;
  description: string;
  status?: MlflowIssueStatus;
  severity?: MlflowIssueSeverity;
  rootCauses?: string[];
  sourceRunId?: string;
  categories?: string[];
  createdBy?: string;
  issueId?: string;
  lastSeenTimestamp?: number;
  metadata?: Record<string, string>;
}

export interface UpdateMlflowIssueOptions {
  name?: string;
  description?: string;
  status?: MlflowIssueStatus;
  severity?: MlflowIssueSeverity;
  categories?: string[];
  lastSeenTimestamp?: number;
  lastUpdatedBy?: string;
  metadata?: Record<string, string>;
  deleteMetadataKeys?: string[];
}

export interface SearchMlflowIssuesOptions {
  experimentId?: string;
  filterString?: string;
  maxResults?: number;
  pageToken?: string;
  includeTraceCount?: boolean;
  name?: string;
  statuses?: MlflowIssueStatus[];
  severities?: MlflowIssueSeverity[];
  categories?: string[];
  orderBy?: string[];
  includeTotalCount?: boolean;
  view?: "basic" | "full";
}

export interface MlflowIssuePage extends Page<MlflowIssue> {
  totalCount?: number;
}

export type MlflowIssueDetectionStatus = "running" | "succeeded" | "failed" | "canceled";

export interface MlflowIssueDetectionRun {
  run_id: string;
  experiment_id: string;
  status: MlflowIssueDetectionStatus;
  start_time: number;
  end_time?: number;
  error_message?: string;
}

export interface MlflowIssueDetectionSchedule {
  schedule_id: string;
  experiment_id: string;
  model: string;
  filter_string?: string;
  interval_seconds: number;
  enabled: boolean;
  next_run_time_ms: number;
  last_run_time_ms?: number;
  last_error_message?: string;
  creation_timestamp_ms: number;
  last_update_timestamp_ms: number;
}

export interface CreateMlflowIssueDetectionScheduleOptions {
  experimentId: string;
  model: string;
  intervalSeconds: number;
  filterString?: string;
}

export interface UpdateMlflowIssueDetectionScheduleOptions {
  model?: string;
  intervalSeconds?: number;
  filterString?: string | null;
  enabled?: boolean;
}

export interface DetectMlflowIssuesOptions {
  experimentId: string;
  model: string;
  filterString?: string;
  traceIds?: string[];
  idempotencyToken?: string;
}

export interface InvokeMlflowIssueDetectionOptions {
  experimentId: string;
  traceIds: string[];
  categories: string[];
  provider: string;
  instructions?: string;
  model?: string;
  secretId?: string;
  endpointName?: string;
}

export interface MlflowIssueDetectionJob {
  job_id: string;
  run_id: string;
}

export interface MlflowIssueFinding {
  name: string;
  description: string;
  traceIds: string[];
  existingIssueId?: string;
  severity?: MlflowIssueSeverity;
  categories?: string[];
  rootCauses?: string[];
  rationale?: string;
  traceRationales?: Record<string, string>;
  metadata?: Record<string, string>;
  sourceType?: "LLM_JUDGE" | "CODE";
}

export interface MlflowIssueDetectionContext {
  experimentId: string;
  model: string;
  traces: MlflowTrace[];
  issues: MlflowIssue[];
  signal: AbortSignal;
  categories?: string[];
  instructions?: string;
}

export type MlflowIssueDetector = (
  context: MlflowIssueDetectionContext,
) => MlflowIssueFinding[] | Promise<MlflowIssueFinding[]>;

export interface Param {
  key: string;
  value: string;
}

export interface RunInfo {
  run_id: string;
  run_uuid?: string;
  run_name?: string;
  experiment_id: string;
  source_type?: string;
  source_name?: string;
  entry_point_name?: string;
  user_id?: string;
  status: RunStatus;
  start_time: number;
  end_time?: number | null;
  deleted_time?: number | null;
  source_version?: string;
  artifact_uri: string;
  lifecycle_stage: ExperimentLifecycleStage;
  [key: string]: unknown;
}

export interface RunData {
  metrics: Metric[];
  params: Param[];
  tags: RunTag[];
}

export interface Run {
  info: RunInfo;
  data: RunData;
  inputs?: RunInputs;
  outputs?: RunOutputs;
}

export interface Dataset {
  name: string;
  digest: string;
  source_type: string;
  source: string;
  schema?: string;
  profile?: string;
}

export interface DatasetInputTag {
  key: string;
  value: string;
}

export interface DatasetInput {
  dataset: Dataset;
  tags?: DatasetInputTag[];
}

export interface DatasetSummary {
  experiment_id: string;
  name: string;
  digest: string;
  context?: string;
}

export interface MlflowEvaluationRecord {
  inputs: Record<string, unknown>;
  expectations?: Record<string, unknown>;
  outputs?: unknown;
  datasetRecordId?: string;
}

export interface MlflowEvaluationPredictionContext {
  index: number;
  traceId: string;
  runId: string;
}

export interface MlflowEvaluationScorerContext extends MlflowEvaluationPredictionContext {
  inputs: Record<string, unknown>;
  expectations?: Record<string, unknown>;
  outputs: unknown;
  row: MlflowEvaluationRecord;
}

export interface MlflowEvaluationScorerResult {
  value: TraceAssessmentValue;
  rationale?: string;
}

export interface MlflowEvaluationScorer {
  name: string;
  score: (context: MlflowEvaluationScorerContext) => TraceAssessmentValue | MlflowEvaluationScorerResult | Promise<TraceAssessmentValue | MlflowEvaluationScorerResult>;
}

export interface MlflowTraceEvaluationScorerContext {
  index: number;
  traceId: string;
  trace: MlflowTrace;
}

export interface MlflowTraceEvaluationScorer {
  name: string;
  score: (context: MlflowTraceEvaluationScorerContext) => TraceAssessmentValue | MlflowEvaluationScorerResult | Promise<TraceAssessmentValue | MlflowEvaluationScorerResult>;
}

export interface MlflowEvaluateTracesOptions {
  traceIds: readonly string[];
  scorers: readonly MlflowTraceEvaluationScorer[];
  maxConcurrency?: number;
}

export interface MlflowTraceEvaluationRowResult {
  index: number;
  traceId: string;
  scores: Record<string, TraceAssessmentValue>;
  scorerErrors: Record<string, string>;
}

export interface MlflowEvaluateOptions {
  experimentId: string;
  data: readonly MlflowEvaluationRecord[];
  scorers: readonly MlflowEvaluationScorer[];
  predictFn?: (inputs: Record<string, unknown>, context: MlflowEvaluationPredictionContext) => unknown | Promise<unknown>;
  datasetName?: string;
  runName?: string;
  maxConcurrency?: number;
  traceBatchSize?: number;
}

export interface MlflowEvaluateDatasetOptions extends Omit<MlflowEvaluateOptions, "data" | "datasetName"> {
  datasetId: string;
}

export interface MlflowEvaluationRowResult {
  index: number;
  traceId: string;
  datasetRecordId?: string;
  inputs: Record<string, unknown>;
  expectations?: Record<string, unknown>;
  outputs?: unknown;
  scores: Record<string, TraceAssessmentValue>;
  scorerErrors: Record<string, string>;
  predictionError?: string;
}

export interface MlflowEvaluationResult {
  runId: string;
  datasetId?: string;
  datasetName: string;
  datasetDigest: string;
  metrics: Record<string, number>;
  rows: MlflowEvaluationRowResult[];
}

export interface MlflowEvaluationDataset {
  dataset_id: string;
  name: string;
  tags: Record<string, string>;
  digest: string;
  created_time: number;
  last_update_time: number;
  created_by: string;
  last_updated_by: string;
  experiment_ids: string[];
  schema?: string;
  profile?: string;
  source_type?: string;
  source?: string;
}

export interface MlflowEvaluationDatasetRecord {
  dataset_record_id: string;
  dataset_id: string;
  inputs: Record<string, unknown>;
  expectations?: Record<string, unknown>;
  tags: Record<string, unknown>;
  source?: unknown;
  source_id?: string;
  source_type?: string;
  created_time: number;
  last_update_time: number;
  created_by: string;
  last_updated_by: string;
  outputs?: unknown;
}

export interface MlflowEvaluationDatasetRecordInput {
  inputs: Record<string, unknown>;
  expectations?: Record<string, unknown>;
  tags?: Record<string, unknown>;
  source?: unknown;
  source_id?: string;
  source_type?: string;
  outputs?: unknown;
}

export interface CreateEvaluationDatasetOptions {
  name: string;
  experimentIds?: string[];
  tags?: Record<string, string>;
  schema?: string;
  profile?: string;
  sourceType?: string;
  source?: string;
  createdBy?: string;
}

export interface SearchEvaluationDatasetsOptions {
  experimentIds?: string[];
  filter?: string;
  orderBy?: string[];
  maxResults?: number;
  pageToken?: string;
}

export interface GetEvaluationDatasetOptions {
  pageToken?: string;
}

export interface GetEvaluationDatasetRecordsOptions {
  maxResults?: number;
  pageToken?: string;
}

export interface MlflowPromptChatMessage {
  role: string;
  content: unknown;
  [key: string]: unknown;
}

export type MlflowPromptTemplate = string | MlflowPromptChatMessage[];

export interface MlflowPrompt {
  name: string;
  description: string;
  tags: Record<string, string>;
  creation_time: number;
  last_update_time: number;
  latest_version: number | null;
}

export interface MlflowPromptVersionData {
  name: string;
  version: number;
  template: MlflowPromptTemplate;
  description: string;
  commit_message: string;
  tags: Record<string, string>;
  creation_time: number;
  aliases: string[];
  model_config?: Record<string, unknown>;
  response_format?: Record<string, unknown>;
}

export type MlflowPromptOptimizationStatus =
  | "JOB_STATUS_PENDING"
  | "JOB_STATUS_IN_PROGRESS"
  | "JOB_STATUS_COMPLETED"
  | "JOB_STATUS_FAILED"
  | "JOB_STATUS_CANCELED"
  | "JOB_STATUS_NEEDS_RECOVERY";

export interface MlflowPromptOptimizationConfig {
  optimizer_type: "OPTIMIZER_TYPE_GEPA" | "OPTIMIZER_TYPE_METAPROMPT";
  dataset_id: string;
  scorers: string[];
  optimizer_config_json: string;
}

export interface MlflowPromptOptimizationTag {
  key: string;
  value: string;
}

export interface MlflowPromptOptimizationScore {
  key: string;
  value: number;
}

export interface MlflowPromptOptimizationProgress {
  phase?: string;
  completed?: number;
  total?: number;
  unit?: string;
}

export interface MlflowPromptOptimizationJobState {
  status: MlflowPromptOptimizationStatus;
  error_message?: string;
  metadata?: Array<{ key: string; value: string }>;
  status_message?: string;
  progress?: MlflowPromptOptimizationProgress;
  progress_updated_at?: number;
}

export interface MlflowJob {
  status: "PENDING" | "RUNNING" | "SUCCEEDED" | "FAILED" | "TIMEOUT" | "CANCELED" | "NEEDS_RECOVERY";
  result: unknown;
  error_message: string | null;
  status_details: Record<string, unknown> | null;
  status_message: string | null;
  progress: MlflowPromptOptimizationProgress | null;
  progress_updated_at: number | null;
}

export interface InvokeMlflowScorerOptions {
  experimentId: string;
  serializedScorer: string;
  traceIds: string[];
  scorerName?: string;
  scorerVersion?: number;
  logAssessments?: boolean;
}

export interface MlflowScorerInvocationJob {
  job_id: string;
  trace_ids: string[];
}

export interface InvokeMlflowGenaiEvaluationOptions {
  experimentId: string;
  traceIds: string[];
  serializedScorers: string[];
  scorerVersions?: Array<number | null>;
}

export interface MlflowGenaiEvaluationJob {
  job_id: string;
  run_id: string;
}

export interface MlflowPromptOptimizationJob {
  job_id: string;
  run_id?: string;
  state: MlflowPromptOptimizationJobState;
  experiment_id: string;
  source_prompt_uri: string;
  optimized_prompt_uri?: string;
  config: MlflowPromptOptimizationConfig;
  creation_timestamp_ms: number;
  completion_timestamp_ms?: number;
  tags: MlflowPromptOptimizationTag[];
  initial_eval_scores?: MlflowPromptOptimizationScore[];
  final_eval_scores?: MlflowPromptOptimizationScore[];
}

export interface CreateMlflowPromptOptimizationJobOptions {
  experimentId: string;
  sourcePromptUri: string;
  config: MlflowPromptOptimizationConfig;
  tags?: MlflowPromptOptimizationTag[];
}

export interface MlflowPromptOptimizationContext {
  job: MlflowPromptOptimizationJob;
  sourcePrompt: MlflowPromptVersionData;
  dataset: MlflowEvaluationDataset;
  listDatasetRecords(options?: { maxResults?: number; pageToken?: string }): Promise<{
    records: MlflowEvaluationDatasetRecord[];
    next_page_token?: string;
  }>;
  signal: AbortSignal;
  reportProgress(
    progress: MlflowPromptOptimizationProgress,
    statusMessage?: string,
  ): Promise<void>;
}

export interface MlflowPromptOptimizationResult {
  template: MlflowPromptTemplate;
  description?: string;
  commitMessage?: string;
  tags?: Record<string, string>;
  modelConfig?: Record<string, unknown>;
  responseFormat?: Record<string, unknown>;
  initialEvalScores?: Record<string, number>;
  finalEvalScores?: Record<string, number>;
}

export type MlflowPromptOptimizer = (
  context: MlflowPromptOptimizationContext,
) => MlflowPromptOptimizationResult | Promise<MlflowPromptOptimizationResult>;

export type MlflowMcpStatus = "draft" | "active" | "deprecated" | "deleted";
export type MlflowMcpTransportType = "streamable-http" | "sse";

export interface MlflowMcpIcon {
  src: string;
  sizes?: string[];
  mimeType?: string;
  theme?: "light" | "dark";
  source?: "server" | "version";
}

export interface MlflowMcpTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: Record<string, unknown>;
  icons?: MlflowMcpIcon[];
  execution?: Record<string, unknown>;
}

export interface MlflowMcpAlias {
  alias: string;
  version: string;
}

export interface MlflowMcpServerVersion {
  name: string;
  version: string;
  server_json: Record<string, unknown>;
  workspace: string | null;
  status: MlflowMcpStatus;
  tools: MlflowMcpTool[] | null;
  aliases: string[];
  tags: Record<string, string>;
  connect_options: Record<string, { hidden?: boolean }>;
  source: string | null;
  created_by: string | null;
  last_updated_by: string | null;
  creation_timestamp: number;
  last_updated_timestamp: number;
}

export interface MlflowMcpAccessEndpoint {
  id: string;
  server_name: string;
  url: string;
  transport_type: MlflowMcpTransportType;
  workspace: string | null;
  tools: MlflowMcpTool[] | null;
  server_version: string | null;
  server_alias: string | null;
  resolved_version: MlflowMcpServerVersion | null;
  created_by: string | null;
  last_updated_by: string | null;
  creation_timestamp: number;
  last_updated_timestamp: number;
}

export type MlflowMcpAccessEndpointSummary = Omit<MlflowMcpAccessEndpoint, "tools">;

export interface MlflowMcpServer {
  name: string;
  display_name: string | null;
  description: string | null;
  icons: MlflowMcpIcon[] | null;
  workspace: string | null;
  status: MlflowMcpStatus | null;
  access_endpoints: MlflowMcpAccessEndpointSummary[];
  latest_version: string | null;
  aliases: MlflowMcpAlias[];
  tags: Record<string, string>;
  created_by: string | null;
  last_updated_by: string | null;
  creation_timestamp: number;
  last_updated_timestamp: number;
}

export interface CreateMlflowMcpServerOptions {
  description?: string | null;
  icons?: MlflowMcpIcon[] | null;
}

export interface UpdateMlflowMcpServerOptions {
  displayName?: string | null;
  description?: string | null;
  icons?: MlflowMcpIcon[] | null;
}

export interface CreateMlflowMcpServerVersionOptions {
  status?: MlflowMcpStatus;
  source?: string | null;
  tools?: MlflowMcpTool[] | null;
  connectOptions?: Record<string, { hidden?: boolean }> | null;
}

export interface UpdateMlflowMcpServerVersionOptions {
  status?: MlflowMcpStatus;
  tools?: MlflowMcpTool[] | null;
  connectOptions?: Record<string, { hidden?: boolean }> | null;
}

export interface CreateMlflowMcpAccessEndpointOptions {
  serverVersion?: string;
  serverAlias?: string;
  url: string;
  transportType?: MlflowMcpTransportType;
}

export interface UpdateMlflowMcpAccessEndpointOptions {
  serverVersion?: string | null;
  serverAlias?: string | null;
  url?: string;
  transportType?: MlflowMcpTransportType;
}

export interface SearchMlflowMcpRegistryOptions {
  filterString?: string;
  maxResults?: number;
  orderBy?: string[];
  pageToken?: string;
}

export interface SearchMlflowMcpAccessEndpointsOptions extends SearchMlflowMcpRegistryOptions {
  serverName?: string;
  serverVersion?: string;
  serverAlias?: string;
}

export type MlflowWebhookEventName =
  | "registered_model.created"
  | "model_version.created"
  | "model_version_tag.set"
  | "model_version_tag.deleted"
  | "model_version_alias.created"
  | "model_version_alias.deleted"
  | "prompt.created"
  | "prompt_version.created"
  | "prompt_tag.set"
  | "prompt_tag.deleted"
  | "prompt_version_tag.set"
  | "prompt_version_tag.deleted"
  | "prompt_alias.created"
  | "prompt_alias.deleted"
  | "budget_policy.exceeded";

export interface MlflowWebhookEvent {
  entity: string;
  action: string;
}

export type MlflowWebhookEventInput = MlflowWebhookEventName | MlflowWebhookEvent;
export type MlflowWebhookStatus = "ACTIVE" | "DISABLED";

export interface MlflowWebhook {
  webhook_id: string;
  name: string;
  description?: string;
  url: string;
  events: MlflowWebhookEvent[];
  status: MlflowWebhookStatus;
  creation_timestamp: number;
  last_updated_timestamp: number;
}

export interface CreateMlflowWebhookOptions {
  name: string;
  url: string;
  events: MlflowWebhookEventInput[];
  description?: string;
  secret?: string;
  status?: MlflowWebhookStatus;
}

export interface UpdateMlflowWebhookOptions {
  name?: string;
  description?: string;
  url?: string;
  events?: MlflowWebhookEventInput[];
  secret?: string;
  status?: MlflowWebhookStatus;
}

export interface ListMlflowWebhooksOptions {
  maxResults?: number;
  pageToken?: string;
}

export interface MlflowWebhookTestResult {
  success: boolean;
  response_status?: number;
  response_body?: string;
  error_message?: string;
}

export type MlflowGatewayValueMap = Record<string, string>;
export type MlflowGatewayRoutingStrategy = "REQUEST_BASED_TRAFFIC_SPLIT" | "FALLBACK";
export type MlflowGatewayModelLinkageType = "PRIMARY" | "FALLBACK";

export interface MlflowGatewayFallbackConfig {
  strategy?: "SEQUENTIAL";
  max_attempts?: number;
}

export interface MlflowGatewayModelInfo {
  model: string;
  provider: string | null;
  mode: string | null;
  supports_function_calling: boolean;
  supports_vision: boolean;
  supports_reasoning: boolean;
  supports_prompt_caching: boolean;
  supports_response_schema: boolean;
  max_input_tokens: number | null;
  max_output_tokens: number | null;
  input_cost_per_token: number | null;
  output_cost_per_token: number | null;
  modality: Record<string, unknown> | null;
  deprecation_date: string | null;
  last_updated_at: string | null;
}

export interface MlflowGatewayProviderField {
  name: string;
  type: string;
  description: string;
  required: boolean;
  default?: string | null;
}

export interface MlflowGatewayProviderConfig {
  default_mode: string;
  auth_modes: Array<{
    mode: string;
    display_name: string;
    description: string;
    secret_fields: MlflowGatewayProviderField[];
    config_fields: MlflowGatewayProviderField[];
  }>;
}

export interface MlflowGatewayProviderConfigResponse extends MlflowGatewayProviderConfig {
  env_credentials_available: boolean;
}

export interface MlflowGatewaySecretsConfig {
  secrets_available: boolean;
  using_default_passphrase: boolean;
}

export interface MlflowGatewaySecret {
  secret_id: string;
  secret_name: string;
  masked_values: MlflowGatewayValueMap;
  created_at: number;
  last_updated_at: number;
  provider?: string;
  created_by?: string;
  last_updated_by?: string;
  auth_config: MlflowGatewayValueMap;
}

export interface CreateMlflowGatewaySecretOptions {
  secret_name: string;
  secret_value: MlflowGatewayValueMap;
  provider?: string;
  auth_config?: MlflowGatewayValueMap;
  created_by?: string;
}

export interface UpdateMlflowGatewaySecretOptions {
  secret_value?: MlflowGatewayValueMap;
  auth_config?: MlflowGatewayValueMap;
  updated_by?: string;
}

export interface MlflowGatewayModelDefinition {
  model_definition_id: string;
  name: string;
  secret_id: string;
  secret_name: string;
  provider: string;
  model_name: string;
  input_cost_per_token?: number;
  output_cost_per_token?: number;
  cache_read_input_token_cost?: number;
  cache_creation_input_token_cost?: number;
  created_at: number;
  last_updated_at: number;
  created_by?: string;
  last_updated_by?: string;
}

export interface CreateMlflowGatewayModelDefinitionOptions {
  name: string;
  secret_id: string;
  provider: string;
  model_name: string;
  input_cost_per_token?: number;
  output_cost_per_token?: number;
  cache_read_input_token_cost?: number;
  cache_creation_input_token_cost?: number;
  created_by?: string;
}

export interface UpdateMlflowGatewayModelDefinitionOptions {
  name?: string;
  secret_id?: string;
  provider?: string;
  model_name?: string;
  input_cost_per_token?: number;
  output_cost_per_token?: number;
  cache_read_input_token_cost?: number;
  cache_creation_input_token_cost?: number;
  updated_by?: string;
}

export interface MlflowGatewayModelConfig {
  model_definition_id: string;
  linkage_type: MlflowGatewayModelLinkageType;
  weight?: number;
  fallback_order?: number;
}

export interface MlflowGatewayModelMapping {
  mapping_id: string;
  endpoint_id: string;
  model_definition_id: string;
  model_definition: MlflowGatewayModelDefinition;
  weight: number;
  created_at: number;
  created_by?: string;
  linkage_type: MlflowGatewayModelLinkageType;
  fallback_order?: number;
}

export interface MlflowGatewayEndpointTag {
  key: string;
  value: string;
}

export interface MlflowGatewayEndpointBinding {
  endpoint_id: string;
  resource_type: string;
  resource_id: string;
  created_at: number;
  last_updated_at: number;
  created_by?: string;
  last_updated_by?: string;
  display_name?: string;
}

export interface MlflowGatewayEndpoint {
  endpoint_id: string;
  name: string;
  created_at: number;
  last_updated_at: number;
  model_mappings: MlflowGatewayModelMapping[];
  tags: MlflowGatewayEndpointTag[];
  created_by?: string;
  last_updated_by?: string;
  routing_strategy: MlflowGatewayRoutingStrategy;
  fallback_config?: MlflowGatewayFallbackConfig;
  experiment_id?: string;
  usage_tracking: boolean;
}

export interface CreateMlflowGatewayEndpointOptions {
  name?: string;
  model_configs: MlflowGatewayModelConfig[];
  created_by?: string;
  routing_strategy?: MlflowGatewayRoutingStrategy;
  fallback_config?: MlflowGatewayFallbackConfig;
  experiment_id?: string;
  usage_tracking?: boolean;
}

export type MlflowGatewayBudgetAction = "ALERT" | "REJECT";
export type MlflowGatewayBudgetTargetScope = "GLOBAL" | "WORKSPACE" | "ENDPOINT" | "USER";
export type MlflowGatewayBudgetDurationUnit = "MINUTES" | "HOURS" | "DAYS" | "WEEKS" | "MONTHS";

export interface MlflowGatewayBudgetDuration {
  unit: MlflowGatewayBudgetDurationUnit;
  value: number;
}

export interface MlflowGatewayBudgetPolicy {
  budget_policy_id: string;
  budget_unit: "USD";
  budget_amount: number;
  duration: MlflowGatewayBudgetDuration;
  target_scope: MlflowGatewayBudgetTargetScope;
  budget_action: MlflowGatewayBudgetAction;
  created_at: number;
  last_updated_at: number;
  workspace?: string;
  target_value?: string;
  created_by?: string;
  last_updated_by?: string;
}

export interface MlflowGatewayBudgetWindow {
  budget_policy_id: string;
  window_start_ms: number;
  window_end_ms: number;
  current_spend: number;
}

export interface CreateMlflowGatewayBudgetPolicyOptions {
  budget_unit?: "USD";
  budget_amount: number;
  duration: MlflowGatewayBudgetDuration;
  target_scope: MlflowGatewayBudgetTargetScope;
  budget_action: MlflowGatewayBudgetAction;
  target_value?: string;
  workspace?: string;
  created_by?: string;
}

export interface UpdateMlflowGatewayBudgetPolicyOptions {
  budget_unit?: "USD";
  budget_amount?: number;
  duration?: MlflowGatewayBudgetDuration;
  target_scope?: MlflowGatewayBudgetTargetScope;
  budget_action?: MlflowGatewayBudgetAction;
  target_value?: string | null;
  workspace?: string;
  updated_by?: string;
}

export interface ListMlflowGatewayBudgetPoliciesOptions {
  maxResults?: number;
  pageToken?: string;
}

export type MlflowGatewayGuardrailStage = "BEFORE" | "AFTER";
export type MlflowGatewayGuardrailAction = "VALIDATION" | "SANITIZATION";

export interface MlflowGatewayGuardrail {
  guardrail_id: string;
  name: string;
  scorer: MlflowScorerVersion;
  stage: MlflowGatewayGuardrailStage;
  action: MlflowGatewayGuardrailAction;
  action_endpoint_id?: string;
  created_at: number;
  last_updated_at: number;
  created_by?: string;
  last_updated_by?: string;
}

export interface MlflowGatewayGuardrailConfig {
  endpoint_id: string;
  guardrail_id: string;
  execution_order: number;
  created_at: number;
  created_by?: string;
  guardrail?: MlflowGatewayGuardrail;
}

export interface CreateMlflowGatewayGuardrailOptions {
  name: string;
  scorer_id: string;
  scorer_version: number;
  stage: MlflowGatewayGuardrailStage;
  action: MlflowGatewayGuardrailAction;
  action_endpoint_id?: string;
  created_by?: string;
}

export interface ListMlflowGatewayGuardrailsOptions {
  maxResults?: number;
  pageToken?: string;
}

export interface AddMlflowGatewayGuardrailOptions {
  endpoint_id: string;
  guardrail_id: string;
  execution_order: number;
  created_by?: string;
}

export interface UpdateMlflowGatewayGuardrailConfigOptions {
  endpoint_id: string;
  guardrail_id: string;
  execution_order: number;
}

export interface UpdateMlflowGatewayEndpointOptions {
  endpoint_id: string;
  name?: string;
  model_configs?: MlflowGatewayModelConfig[];
  updated_by?: string;
  routing_strategy?: MlflowGatewayRoutingStrategy;
  fallback_config?: MlflowGatewayFallbackConfig;
  experiment_id?: string;
  usage_tracking?: boolean;
}

export interface ListMlflowGatewayResourcesOptions {
  provider?: string;
  secret_id?: string;
}

export interface ListMlflowGatewayEndpointBindingsOptions {
  resourceType?: string;
  resourceId?: string;
}

export interface PromptVersionReference {
  name: string;
  version: number;
}

export interface MlflowLoggedModelMetadata {
  artifact_path: string;
  flavors: Record<string, unknown>;
  utc_time_created: string;
  run_id: string;
  [key: string]: unknown;
}

export interface MlflowTraceSpanLink {
  traceId: string;
  spanId: string;
  attributes?: Record<string, unknown>;
}

export interface MlflowTraceSpanOptions {
  type?: string;
  attributes?: Record<string, unknown>;
  links?: MlflowTraceSpanLink[];
}

export interface MlflowTraceOptions {
  name: string;
  inputs?: unknown;
  runId?: string;
  modelId?: string;
  startTimeMillis?: number;
  spanType?: string;
  tags?: Record<string, string>;
  attributes?: Record<string, unknown>;
  links?: MlflowTraceSpanLink[];
  failOnExportError?: boolean;
}

export interface MlflowTraceContext {
  traceId: string;
  setAttribute(key: string, value: unknown): void;
  addLink(link: MlflowTraceSpanLink): void;
  span<T>(
    name: string,
    inputs: unknown,
    work: (context: MlflowTraceContext) => T | Promise<T>,
    options?: MlflowTraceSpanOptions,
  ): Promise<T>;
}

export interface RegisterPromptOptions {
  description?: string;
  commitMessage?: string;
  tags?: Record<string, string>;
  modelConfig?: Record<string, unknown>;
  responseFormat?: Record<string, unknown>;
}

export interface SearchPromptsOptions {
  maxResults?: number;
  pageToken?: string;
}

export interface SearchPromptVersionsOptions {
  maxResults?: number;
  pageToken?: string;
}

export interface ModelInput {
  model_id: string;
}

export interface ModelOutput {
  model_id: string;
  step: number;
}

export interface RunInputs {
  dataset_inputs: DatasetInput[];
  model_inputs: ModelInput[];
}

export interface RunOutputs {
  model_outputs: ModelOutput[];
}

export interface FileInfo {
  path: string;
  is_dir: boolean;
  file_size?: number;
  last_modified?: number;
}

export type MlflowTableData =
  | Readonly<Record<string, unknown>>
  | readonly Readonly<Record<string, unknown>>[];

export interface MlflowTableRows {
  columns: string[];
  rows: Array<Record<string, unknown>>;
}

export interface LoadMlflowTableOptions {
  runIds?: readonly string[];
  extraColumns?: readonly string[];
}

export interface MlflowPresignedArtifactUrlResponse {
  presigned_url: string;
  headers: Array<{ key: string; value: string }>;
  file_size?: number;
}

export interface MlflowPresignedArtifactDownloadUrlResponse {
  url: string;
  headers: Array<{ key: string; value: string }>;
  file_size?: number;
}

export interface OtlpKeyValue {
  key: string;
  value?: Record<string, unknown>;
}

export interface OtlpSpanLink {
  traceId: string;
  spanId: string;
  traceState?: string;
  attributes: OtlpKeyValue[];
  droppedAttributesCount?: number;
  flags?: number;
}

export interface OtlpSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  traceState?: string;
  name: string;
  kind?: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: OtlpKeyValue[];
  droppedAttributesCount?: number;
  events?: Record<string, unknown>[];
  droppedEventsCount?: number;
  links?: OtlpSpanLink[];
  droppedLinksCount?: number;
  status?: { code?: number; message?: string };
  flags?: number;
  [key: string]: unknown;
}

export interface TraceTag {
  key: string;
  value: string;
}

export interface TraceMetadataEntry {
  key: string;
  value: string;
}

export interface TraceInfoV2 {
  request_id: string;
  experiment_id: string;
  timestamp_ms: number;
  execution_time_ms: number;
  status: TraceStatus;
  request_metadata: TraceMetadataEntry[];
  tags: TraceTag[];
}

export type TraceStatus = "OK" | "ERROR" | "IN_PROGRESS" | "TRACE_STATUS_UNSPECIFIED";

export type TraceState = "OK" | "ERROR" | "IN_PROGRESS" | "STATE_UNSPECIFIED";

export interface MlflowExperimentTraceLocation {
  type: "MLFLOW_EXPERIMENT";
  mlflow_experiment: { experiment_id: string };
}

export interface TraceInfoV3 {
  trace_id: string;
  client_request_id?: string;
  trace_location: MlflowExperimentTraceLocation;
  request?: string;
  response?: string;
  request_preview?: string;
  response_preview?: string;
  request_time: string;
  execution_duration: string;
  state: TraceState;
  trace_metadata: Record<string, string>;
  assessments: TraceAssessment[];
  tags: Record<string, string>;
}

export interface TraceFilterCorrelationResult {
  npmi: number | "NaN";
  npmi_smoothed: number | "NaN";
  filter1_count: number;
  filter2_count: number;
  joint_count: number;
  total_count: number;
}

export type TraceAssessmentSourceType = "HUMAN" | "LLM_JUDGE" | "CODE";
export type TraceAssessmentValue = null | string | number | boolean | TraceAssessmentValue[] | TraceAssessmentObject;

export interface TraceAssessmentObject {
  [key: string]: TraceAssessmentValue;
}

export interface TraceAssessmentSource {
  source_type: TraceAssessmentSourceType;
  source_id: string;
}

export interface TraceAssessmentError {
  error_code?: string;
  error_message?: string;
  stack_trace?: string;
}

export interface TraceAssessmentFeedback {
  value?: TraceAssessmentValue | null;
  error?: TraceAssessmentError;
}

export interface TraceAssessmentExpectation {
  value?: TraceAssessmentValue;
  serialized_value?: { serialization_format: string; value: string };
}

export interface TraceAssessment {
  assessment_id: string;
  assessment_name: string;
  trace_id: string;
  span_id?: string;
  source: TraceAssessmentSource;
  create_time: string;
  last_update_time: string;
  feedback?: TraceAssessmentFeedback;
  expectation?: TraceAssessmentExpectation;
  issue?: { issue_name: string };
  rationale?: string;
  error?: TraceAssessmentError;
  metadata?: Record<string, string>;
  overrides?: string;
  valid: boolean;
}

export type NewTraceAssessment = Omit<TraceAssessment, "assessment_id" | "create_time" | "last_update_time" | "valid"> & {
  assessment_id?: string;
  create_time?: string;
  last_update_time?: string;
  valid?: boolean;
};

export interface MlflowTrace {
  trace_info: TraceInfoV3;
  spans: OtlpSpan[];
}

export interface RegisteredModel {
  name: string;
  creation_timestamp?: number;
  last_updated_timestamp?: number;
  description?: string;
  deployment_job_id?: string;
  latest_versions?: ModelVersion[];
  tags?: RegisteredModelTag[];
  aliases: RegisteredModelAlias[];
  [key: string]: unknown;
}

export interface ModelVersion {
  name: string;
  version: string;
  creation_timestamp?: number;
  last_updated_timestamp?: number;
  description?: string;
  user_id?: string;
  current_stage?: string;
  source: string;
  run_id?: string;
  status?: string;
  status_message?: string;
  run_link?: string;
  model_id?: string;
  tags?: ModelVersionTag[];
  aliases: string[];
  model_params?: ModelParam[];
  model_metrics?: ModelMetric[];
  [key: string]: unknown;
}

export interface LoggedModelTag {
  key: string;
  value: string;
}

export interface LoggedModelParameter {
  key: string;
  value: string;
}

export type LoggedModelStatus = "LOGGED_MODEL_PENDING" | "LOGGED_MODEL_READY" | "LOGGED_MODEL_UPLOAD_FAILED";

export interface LoggedModelInfo {
  model_id: string;
  experiment_id: string;
  name: string;
  creation_timestamp_ms: number;
  last_updated_timestamp_ms: number;
  artifact_uri: string;
  status: LoggedModelStatus;
  model_type?: string;
  source_run_id?: string;
  status_message?: string;
  tags: LoggedModelTag[];
  registrations?: Array<{ name: string; version: string }>;
}

export interface LoggedModelData {
  params: LoggedModelParameter[];
  metrics: Metric[];
}

export interface LoggedModel {
  info: LoggedModelInfo;
  data: LoggedModelData;
}

export type MlflowDataType = "boolean" | "integer" | "long" | "float" | "double" | "string" | "binary" | "datetime";

export interface MlflowArraySchemaType {
  type: "array";
  items: MlflowModelSchemaType;
}

export interface MlflowObjectSchemaType {
  type: "object";
  properties: Record<string, MlflowModelPropertySchema>;
}

export interface MlflowMapSchemaType {
  type: "map";
  values: MlflowModelSchemaType;
}

export interface MlflowModelPropertySchema {
  type: MlflowModelSchemaType;
  required?: boolean;
}

export type MlflowModelSchemaType =
  | MlflowDataType
  | MlflowArraySchemaType
  | MlflowObjectSchemaType
  | MlflowMapSchemaType
  | { type: "any" }
  | { type: "sparkml_vector" };

export interface MlflowModelColumnSpec {
  type: MlflowModelSchemaType;
  name?: string;
  required?: boolean;
}

export interface MlflowModelTensorSpec {
  type: "tensor";
  name?: string;
  "tensor-spec": {
    dtype: string;
    shape: number[];
  };
}

export type MlflowModelSchemaSpec = MlflowModelColumnSpec | MlflowModelTensorSpec;

export interface MlflowParameterSpec {
  name: string;
  type: MlflowDataType | MlflowObjectSchemaType;
  default: unknown;
  shape?: number[] | null;
}

export interface MlflowModelSignature {
  inputs?: MlflowModelSchemaSpec[];
  outputs?: MlflowModelSchemaSpec[];
  params?: MlflowParameterSpec[];
}

export interface MlflowDataFrameSplit {
  columns: unknown[];
  data: unknown[][];
  index?: unknown[];
}

export type MlflowInputExample =
  | {
      type: "dataframe";
      data: MlflowDataFrameSplit;
      params?: Record<string, unknown>;
      servingInput?: unknown;
    }
  | {
      type: "json_object" | "ndarray";
      data: unknown;
      params?: Record<string, unknown>;
      servingInput?: unknown;
    };

export interface UpdateLoggedModelMetadataOptions {
  /** Pass null to remove the signature from MLmodel. */
  signature?: MlflowModelSignature | null;
  /** Pass null to remove the input example metadata and its standard example artifacts. */
  inputExample?: MlflowInputExample | null;
}

export interface MultipartUploadCredential {
  url: string;
  part_number: number;
  headers?: Record<string, string> | Array<{ key: string; value: string }>;
}

export interface MultipartUploadPart {
  part_number: number;
  etag: string;
  url: string;
}

export interface MultipartArtifactUploadOptions {
  partSizeBytes?: number;
}

export interface MlflowScorerVersion {
  experiment_id: string;
  scorer_name: string;
  scorer_version: number;
  serialized_scorer: string;
  creation_time: number;
  scorer_id: string;
}

export interface ListScorersOptions {
  experimentId?: string;
  experimentIds?: string[];
}

export interface MlflowOnlineScoringConfig {
  online_scoring_config_id: string;
  scorer_id: string;
  experiment_id: string;
  sample_rate: number;
  filter_string?: string;
}

export interface MlflowOnlineScorer {
  workspace?: string;
  experimentId: string;
  name: string;
  score: (context: { traceId: string; trace: MlflowTrace; scorer: MlflowScorerVersion; signal: AbortSignal }) =>
    TraceAssessmentValue | MlflowEvaluationScorerResult | Promise<TraceAssessmentValue | MlflowEvaluationScorerResult>;
}

export interface Page<T> {
  items: T[];
  nextPageToken?: string;
}

export interface SearchExperimentsOptions {
  filter?: string;
  maxResults?: number;
  orderBy?: string[];
  pageToken?: string;
  viewType?: ViewType;
}

export interface SearchRunsOptions {
  experimentIds?: string[];
  filter?: string;
  maxResults?: number;
  orderBy?: string[];
  pageToken?: string;
  viewType?: ViewType;
}

export type FluentSearchRunsOptions = Omit<SearchRunsOptions, "experimentIds"> & {
  experimentIds?: string[];
  experimentNames?: string[];
  searchAllExperiments?: boolean;
};

export interface SearchTracesOptions {
  experimentIds: string[];
  filter?: string;
  modelId?: string;
  maxResults?: number;
  orderBy?: string[];
  pageToken?: string;
  includeSpans?: boolean;
}

export interface StartTraceV2Options {
  experimentId: string;
  timestampMs?: number;
  modelId?: string;
  runId?: string;
  requestMetadata?: Record<string, string>;
  tags?: Record<string, string>;
}

export interface EndTraceV2Options {
  timestampMs?: number;
  status?: TraceStatus;
  requestMetadata?: Record<string, string>;
  tags?: Record<string, string>;
}

export interface StartTraceV3Options {
  traceId: string;
  experimentId: string;
  modelId?: string;
  runId?: string;
  clientRequestId?: string;
  requestTime?: string;
  executionDuration?: string;
  state?: TraceState;
  requestPreview?: string;
  responsePreview?: string;
  traceMetadata?: Record<string, string>;
  assessments?: TraceAssessment[];
  tags?: Record<string, string>;
}

export interface DeleteTracesOptions {
  requestIds?: string[];
  maxTimestampMillis?: number;
  maxTraces?: number;
}

export interface CreateExperimentOptions {
  artifactLocation?: string;
  tags?: ExperimentTag[];
  traceArchivalRetention?: string;
}

export interface SetExperimentOptions {
  experimentId?: string;
  experimentName?: string;
}

export interface CreateRunOptions {
  runName?: string;
  userId?: string;
  startTime?: number;
  tags?: RunTag[];
}

export interface WithRunOptions extends CreateRunOptions {
  description?: string;
  logSystemMetrics?: boolean;
  nested?: boolean;
  parentRunId?: string;
  runId?: string;
}

export interface StartRunOptions extends WithRunOptions {
  experimentId?: string;
}

export type EndRunStatus = Exclude<RunStatus, "RUNNING" | "SCHEDULED">;

export interface UpdateRunOptions {
  status?: RunStatus;
  endTime?: number;
  runName?: string;
}

export interface LogMetricOptions {
  timestamp?: number;
  step?: number;
  modelId?: string;
  datasetName?: string;
  datasetDigest?: string;
}

export type MlflowImageData = Blob | Uint8Array | ArrayBuffer | string;

export type MlflowArtifactStream = ReadableStream<Uint8Array> | import("node:stream").Readable;

export type LogImageOptions =
  | { artifactFile: string; key?: never; step?: never; timestamp?: never }
  | { key: string; artifactFile?: never; step?: number; timestamp?: number };

export interface LogBatchData {
  metrics?: Metric[];
  params?: Param[];
  tags?: RunTag[];
}

export interface MetricHistoryOptions {
  maxResults?: number;
  pageToken?: string;
}

export interface SearchRegisteredModelsOptions {
  filter?: string;
  maxResults?: number;
  orderBy?: string[];
  pageToken?: string;
}

export interface SearchModelVersionsOptions {
  filter?: string;
  maxResults?: number;
  orderBy?: string[];
  pageToken?: string;
}

export interface CreateLoggedModelOptions {
  name?: string;
  modelType?: string;
  sourceRunId?: string;
  params?: LoggedModelParameter[];
  tags?: LoggedModelTag[];
}

export interface FluentCreateLoggedModelOptions {
  experimentId?: string;
  name?: string;
  modelType?: string;
  sourceRunId?: string;
  params?: Readonly<Record<string, string | number | boolean>>;
  tags?: Readonly<Record<string, string>>;
}

export interface FluentLogMlflowModelOptions extends FluentCreateLoggedModelOptions {
  modelDirectory: string;
  registeredModelName?: string;
  signature?: MlflowModelSignature;
  inputExample?: MlflowInputExample;
}

export interface FluentLogMlflowTypeScriptModelOptions extends Omit<FluentCreateLoggedModelOptions, "modelType"> {
  modelDirectory: string;
  registeredModelName?: string;
  signature?: MlflowModelSignature;
  inputExample?: MlflowInputExample;
}

export interface CreateExternalModelOptions extends CreateLoggedModelOptions {}

export interface ActiveModelSelection {
  modelId?: string;
  name?: string;
  experimentId?: string;
}

export interface LogMlflowTypeScriptModelOptions {
  modelDirectory: string;
  name?: string;
  registeredModelName?: string;
  sourceRunId?: string;
  params?: LoggedModelParameter[];
  tags?: LoggedModelTag[];
  signature?: MlflowModelSignature;
  inputExample?: MlflowInputExample;
}

export interface LogMlflowModelOptions {
  modelDirectory: string;
  modelType?: string;
  name?: string;
  registeredModelName?: string;
  sourceRunId?: string;
  params?: LoggedModelParameter[];
  tags?: LoggedModelTag[];
  signature?: MlflowModelSignature;
  inputExample?: MlflowInputExample;
}

export interface LoggedModelDatasetFilter {
  datasetName: string;
  datasetDigest?: string;
}

export interface LoggedModelOrderBy {
  fieldName: string;
  ascending?: boolean;
  datasetName?: string;
  datasetDigest?: string;
}

export interface SearchLoggedModelsOptions {
  experimentIds: string[];
  filter?: string;
  datasets?: LoggedModelDatasetFilter[];
  maxResults?: number;
  orderBy?: LoggedModelOrderBy[];
  pageToken?: string;
}

export interface FluentSearchLoggedModelsOptions extends Omit<SearchLoggedModelsOptions, "experimentIds"> {
  experimentIds?: string[];
}

export interface LogRunInputsOptions {
  datasets?: DatasetInput[];
  models?: ModelInput[];
}

export interface LogInputOptions {
  dataset?: Dataset;
  context?: string;
  tags?: Readonly<Record<string, string>>;
  model?: ModelInput;
}

export interface CreateRegisteredModelOptions {
  description?: string;
  deploymentJobId?: string;
  tags?: RegisteredModelTag[];
}

export interface CreateModelVersionOptions {
  description?: string;
  runId?: string;
  runLink?: string;
  modelId?: string;
  tags?: ModelVersionTag[];
}

export interface RegisterModelOptions {
  description?: string;
  tags?: Readonly<Record<string, string>>;
}

export interface MlflowClientOptions {
  trackingUri: string;
  username?: string;
  password?: string;
  token?: string;
  workspace?: string;
  headers?: HeadersInit;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface MlflowWorkspace {
  name: string;
  description: string;
  default_artifact_root: string | null;
  trace_archival_config?: MlflowTraceArchivalWorkspaceConfig;
  creation_timestamp: number;
  last_update_timestamp: number;
}

export interface MlflowAuthUser {
  id: string;
  username: string;
  is_admin: boolean;
  is_basic_auth?: boolean;
  roles?: MlflowAuthRole[];
}

export type MlflowAuthPermission = "READ" | "USE" | "EDIT" | "MANAGE" | "DENY";

export interface MlflowAuthRolePermission {
  id: number;
  role_id: number;
  resource_type: string;
  resource_pattern: string;
  permission: MlflowAuthPermission;
}

export interface MlflowAuthRole {
  id: number;
  name: string;
  description: string;
  workspace: string;
  permissions: MlflowAuthRolePermission[];
}

export interface MlflowAuthRoleAssignment {
  id: number;
  role_id: number;
  user_id: string;
}

export interface MlflowAuthDirectPermission {
  id: number;
  username: string;
  workspace: string;
  resource_type: string;
  resource_pattern: string;
  permission: MlflowAuthPermission;
  source?: "direct" | "role";
  role_id?: number;
  role_name?: string;
}

export interface MlflowAuthResolvedPermission {
  username: string;
  workspace: string;
  resource_type: string;
  resource_id: string;
  permission: MlflowAuthPermission | "NO_PERMISSIONS";
  allowed: boolean;
}

export interface MlflowTraceArchivalWorkspaceConfig {
  location?: string;
  retention?: string;
}

export interface MlflowTraceArchivalServerConfig {
  enabled: boolean;
  location?: string;
  retention?: string;
  interval_seconds?: number;
  max_traces_per_pass?: number;
  long_retention_allowlist?: Array<string | number>;
}

export interface CreateMlflowWorkspaceOptions {
  name: string;
  description?: string;
  defaultArtifactRoot?: string;
  traceArchivalConfig?: MlflowTraceArchivalWorkspaceConfig;
}

export interface UpdateMlflowWorkspaceOptions {
  description?: string;
  defaultArtifactRoot?: string | null;
  traceArchivalConfig?: MlflowTraceArchivalWorkspaceConfig;
}

export type MlflowWorkspaceAccessRole = "viewer" | "editor" | "admin";

export interface MlflowWorkspaceAccessToken {
  token_id: string;
  workspace_name: string;
  name: string;
  role: MlflowWorkspaceAccessRole;
  created_by: string | null;
  creation_timestamp: number;
}

export interface MlflowWorkspaceAccessTokenWithSecret extends MlflowWorkspaceAccessToken {
  token: string;
}

export interface CreateMlflowWorkspaceAccessTokenOptions {
  name: string;
  role: MlflowWorkspaceAccessRole;
}

export interface MlflowServerInfo {
  store_type: "SqlStore" | null;
  trace_search_regex_supported: boolean;
  workspaces_enabled: boolean;
  trace_archival_enabled: boolean;
  multipart_uploads_enabled: boolean;
  multipart_downloads_enabled: boolean;
  artifact_serving_enabled: boolean;
  presigned_upload_run_id_supported: boolean;
  presigned_upload_model_id_supported: boolean;
  model_artifact_presigned_downloads_supported: boolean;
  artifacts_presigned_only: boolean;
  features_enabled: {
    gateway: boolean;
    tracking_mcp: boolean;
    prompt_optimization: boolean;
    scheduled_issue_detection: boolean;
  };
}
