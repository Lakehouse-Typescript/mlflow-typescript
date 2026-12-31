import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { isAbsolute, posix, relative, resolve, sep } from "node:path";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { gunzipSync, inflateSync } from "node:zlib";
import { parseJsonWithInt64 } from "../mlflow-json.js";
import { issueCheckpointTag, issueScheduleStateTag, issueScheduleTag } from "./issue-schedule-tags.js";
import type { CreateEvaluationDatasetOptions, CreateLoggedModelOptions, CreateMlflowMcpAccessEndpointOptions, CreateMlflowMcpServerOptions, CreateMlflowMcpServerVersionOptions, CreateMlflowSkillBulkRegistration, CreateMlflowWebhookOptions, CreateMlflowWorkspaceOptions, DatasetInput, DatasetSummary, Experiment, ExperimentTag, FileInfo, ListMlflowWebhooksOptions, LoggedModel, LoggedModelDatasetFilter, LoggedModelOrderBy, LoggedModelParameter, LoggedModelStatus, LoggedModelTag, Metric, MetricWithRunId, MlflowEvaluationDataset, MlflowEvaluationDatasetRecord, MlflowEvaluationDatasetRecordInput, MlflowMcpAccessEndpoint, MlflowMcpIcon, MlflowMcpServer, MlflowMcpServerVersion, MlflowMcpStatus, MlflowMcpTool, MlflowMcpTransportType, MlflowPrompt, MlflowPromptTemplate, MlflowPromptVersionData, MlflowScorerVersion, MlflowSkill, MlflowSkillIcon, MlflowSkillInitialStatus, MlflowSkillRemoteSourceType, MlflowSkillSourceType, MlflowSkillStatus, MlflowSkillVersion, MlflowTrace, MlflowWebhook, MlflowWebhookEventInput, MlflowWebhookEventName, MlflowWebhookStatus, MlflowWorkspace, MlflowWorkspaceAccessRole, MlflowWorkspaceAccessToken, MlflowWorkspaceAccessTokenWithSecret, ModelInput, ModelOutput, ModelVersion, ModelVersionTag, OtlpKeyValue, OtlpSpan, QueryTraceMetricsOptions, RegisterPromptOptions, RegisteredModel, Run, RunInfo, RunInputs, RunOutputs, RunTag, SearchEvaluationDatasetsOptions, SearchMlflowMcpAccessEndpointsOptions, SearchMlflowMcpRegistryOptions, SearchMlflowSkillsOptions, SearchPromptVersionsOptions, SearchPromptsOptions, TraceAssessment, TraceAssessmentError, TraceAssessmentExpectation, TraceAssessmentFeedback, TraceAssessmentSource, TraceAssessmentValue, TraceFilterCorrelationResult, TraceInfoV2, TraceInfoV3, TraceMetricDataPoint, TraceMetricViewType, TraceState, TraceStatus, UpdateMlflowWebhookOptions, UpdateMlflowMcpAccessEndpointOptions, UpdateMlflowMcpServerOptions, UpdateMlflowMcpServerVersionOptions } from "../types.js";
import type { AddMlflowReviewQueueItemsOptions, CreateLabelSchemaOptions, CreateMlflowReviewQueueOptions, ListLabelSchemasOptions, ListMlflowReviewQueueItemsOptions, ListMlflowReviewQueuesOptions, MlflowLabelSchema, MlflowLabelSchemaInput, MlflowLabelSchemaType, MlflowReviewQueue, MlflowReviewQueueItem, MlflowReviewQueueStatus, UpdateLabelSchemaOptions, UpdateMlflowReviewQueueOptions } from "../types.js";
import type { CreateMlflowIssueOptions, MlflowIssue, MlflowIssueDetectionRun, MlflowIssueDetectionStatus, MlflowIssueSeverity, MlflowIssueStatus, SearchMlflowIssuesOptions, UpdateMlflowIssueOptions } from "../types.js";
import type { CreateMlflowIssueDetectionScheduleOptions, MlflowIssueDetectionSchedule, UpdateMlflowIssueDetectionScheduleOptions } from "../types.js";
import type { CreateMlflowPromptOptimizationJobOptions, MlflowPromptOptimizationConfig, MlflowPromptOptimizationJob, MlflowPromptOptimizationProgress, MlflowPromptOptimizationScore, MlflowPromptOptimizationStatus, MlflowPromptOptimizationTag } from "../types.js";
import type { UpdateMlflowWorkspaceOptions } from "../types.js";
import type { MlflowOnlineScoringConfig } from "../types.js";
import { compileFilter, compileOrderBy } from "./filter.js";
import { otlpAttributeValue, parseOtlpJson, parseOtlpProtobuf, type ParsedOtlpSpan } from "./otlp.js";
import { invalidParameter, missingResource, MlflowServiceError } from "./service-error.js";
import { compileTraceFilter, compileTraceOrderBy } from "./trace-filter.js";
import { assessmentSearchValues, indexSpanAttributes, initializeTraceSearchIndex, spanAttributeKeyHash } from "./trace-search-index.js";
import { normalizeTraceMetricQuery, TraceMetricAggregator, type NormalizedTraceMetricQuery } from "./trace-metrics.js";
import { aggregateTraceCost, aggregateTraceUsage, extractSpanUsage, parseUsage, traceUsageAttributeKeys, type TraceUsageSpan } from "./trace-usage.js";
import { telemetrySpanType, telemetryString } from "./trace-telemetry.js";
import { ModelPriceCatalog } from "./model-pricing.js";
import { normalizeReviewItemIds, normalizeReviewItemType, normalizeReviewQueueName, normalizeReviewQueueOwner, normalizeReviewQueueStatus, normalizeReviewSchemaIds, normalizeReviewUser, normalizeReviewUsers, validateReviewQueue } from "./review-queues.js";
import { normalizeWebhookEvents, validateWebhookMetadata, WebhookSecretVault, webhookEventDescriptor, type MlflowWebhookDeliveryTarget } from "./webhooks.js";
import { createMlflowDatabase, sqlitePathFromUri, type MlflowDatabase } from "./database.js";
import { compileMcpFilter, compileMcpOrderBy, encodeMcpPrereleaseSortKey, mcpResolvedEndpointVersionExpression, parseMcpSemanticVersion, validateMcpEndpointUrl, validateMcpServerName, validateMcpStatus, validateMcpStatusTransition, validateMcpTransportType } from "./mcp-registry.js";
import { FileSystemMlflowArtifactStore, normalizeArtifactPath, type MlflowArtifactStore, type MlflowPresignedArtifactUrl } from "./artifact-store.js";
import type { S3MlflowArtifactStoreOptions } from "./s3-artifact-store.js";
import { createRemoteArtifactStore, isRemoteArtifactUri } from "./remote-artifact-store.js";
import {
  deleteTraceArtifactContents,
  MalformedTraceArtifactError,
  readTraceArtifactFile,
  readTraceArtifactSpans,
  TRACE_ARTIFACT_LOCATION_TAG,
} from "./trace-artifacts.js";
import {
  createTraceArchiveArtifactStore,
  MalformedTraceArchiveError,
  mergeTraceArchivalWorkspaceConfig,
  normalizeTraceArchiveLocation,
  readTraceArchivalWorkspaceConfig,
  resolveTraceArchiveUri,
  TRACE_ARCHIVE_LOCATION_TAG,
  TRACE_ARCHIVE_ROOT_KEY,
  TRACE_ARCHIVAL_FAILURE_TAG,
  TRACE_EXPERIMENT_ARCHIVE_NOW_TAG,
  TRACE_EXPERIMENT_RETENTION_TAG,
  TRACE_SPANS_LOCATION_TAG,
  traceArchiveArtifactPath,
  traceArchiveUri,
  validateTraceArchivalExperimentTag,
} from "./trace-archival.js";
import type { SkillContentFile } from "./skill-content.js";

const tracePriceCatalog = new ModelPriceCatalog();

export interface MlflowStoreOptions {
  backendStoreUri?: string;
  databaseSchema?: string;
  workspaceName?: string;
  databasePath?: string;
  artifactRoot?: string;
  artifactStore?: MlflowArtifactStore;
  artifactsDestination?: string;
  s3ArtifactStoreOptions?: S3MlflowArtifactStoreOptions;
  webhookSecretEncryptionKey?: string;
  webhookSecretKeyPath?: string;
}

export interface ProxiedTraceArtifact {
  traceId: string;
  experimentId: string;
  artifactUri: string;
  artifactPath: string;
}

export interface MlflowGarbageCollectionOptions {
  olderThan?: number;
  runIds?: string[];
  experimentIds?: string[];
  loggedModelIds?: string[];
  jobIds?: string[];
  jobs?: boolean;
}

export interface MlflowGarbageCollectionResult {
  runsDeleted: number;
  experimentsDeleted: number;
  loggedModelsDeleted: number;
  jobsDeleted: number;
}

interface ArtifactStoreLocation {
  store: MlflowArtifactStore;
  rootKey: string;
  closeAfterUse: boolean;
}

interface ResolvedModelVersionSource {
  source: string;
  runId?: string;
  modelId?: string;
}

export interface SearchOptions {
  filter?: string;
  maxResults?: number;
  orderBy?: string[];
  pageToken?: string;
  viewType?: "ACTIVE_ONLY" | "DELETED_ONLY" | "ALL";
}

export interface RunSearchOptions extends SearchOptions {
  experimentIds: string[];
}

export interface TraceExportOptions {
  experimentId: string;
  runId?: string;
  contentType: string;
  contentEncoding: string;
  payload: Uint8Array;
  spans: ParsedOtlpSpan[];
}

export interface TraceSearchOptions {
  experimentIds: string[];
  filter?: string;
  modelId?: string;
  maxResults?: number;
  orderBy?: string[];
  pageToken?: string;
}

export interface OnlineScoringTask {
  config: MlflowOnlineScoringConfig;
  traceId: string;
  leaseToken: string;
  attempts: number;
}

interface OnlineScoringConfigRow {
  config_id: string;
  scorer_id: string;
  experiment_id: number | string;
  sample_rate: number;
  filter_string: string | null;
  created_time: number;
}

export interface LoggedModelSearchOptions {
  experimentIds: string[];
  filter?: string;
  datasets?: LoggedModelDatasetFilter[];
  maxResults?: number;
  orderBy?: LoggedModelOrderBy[];
  pageToken?: string;
}

export interface EvaluationDatasetSearchOptions extends SearchOptions {
  experimentIds?: string[];
}

export interface CreateIssueDetectionRunOptions {
  experimentId: string;
  model: string;
  filterString?: string;
  traceIds?: string[];
  idempotencyToken?: string;
  uiCategories?: string[];
  exclusive?: boolean;
  ownerId: string;
  leaseUntil: number;
}

export interface CreateIssueDetectionRunResult {
  issueDetectionRun: MlflowIssueDetectionRun;
  created: boolean;
}

export interface ClaimedIssueDetectionSchedule {
  schedule: MlflowIssueDetectionSchedule;
  scheduledTime: number;
}

interface ExperimentRow {
  experiment_id: number;
  name: string;
  artifact_location: string;
  lifecycle_stage: "active" | "deleted";
  creation_time: number;
  last_update_time: number;
}

interface WorkspaceRow {
  name: string;
  description: string;
  default_artifact_root: string | null;
  trace_archival_config_json: string | null;
  creation_timestamp: number;
  last_update_timestamp: number;
}

interface SkillRow {
  workspace: string;
  organization: string;
  name: string;
  description: string | null;
  icons_json: string | null;
  status: MlflowSkillStatus | null;
  latest_version: number | null;
  source_type: MlflowSkillSourceType | null;
  created_by: string | null;
  last_updated_by: string | null;
  created_at: number;
  last_updated_at: number;
}

interface SkillVersionRow {
  workspace: string;
  organization: string;
  name: string;
  version: number;
  source_type: MlflowSkillSourceType | null;
  source: string | null;
  ref: string | null;
  subpath: string | null;
  digest: string | null;
  status: MlflowSkillStatus;
  created_by: string | null;
  last_updated_by: string | null;
  created_at: number;
  last_updated_at: number;
}

const MLFLOW_RUN_NAME_TAG = "mlflow.runName";
const MAX_RUN_NAME_LENGTH = 250;
const MAX_SKILL_VERSION = 2_147_483_647;

interface LabelSchemaRow {
  schema_id: string;
  experiment_id: number;
  name: string;
  type: string;
  instruction: string | null;
  enable_comment: number;
  input_json: string;
  created_by: string | null;
  created_time: number;
  last_update_time: number;
  is_default: number;
}

interface ReviewQueueRow {
  queue_id: string;
  experiment_id: number;
  name: string;
  name_key: string;
  queue_type: MlflowReviewQueue["queue_type"];
  created_by: string | null;
  creation_time_ms: number;
  last_update_time_ms: number;
}

interface ReviewQueueItemRow {
  queue_id: string;
  item_type: "TRACE";
  item_id: string;
  status: MlflowReviewQueueStatus;
  completed_by: string | null;
  completed_time_ms: number | null;
  creation_time_ms: number;
  last_update_time_ms: number;
}

interface IssueRow {
  issue_id: string;
  experiment_id: number;
  name: string;
  description: string;
  status: MlflowIssueStatus;
  severity: MlflowIssueSeverity | null;
  root_causes_json: string | null;
  source_run_id: string | null;
  categories_json: string | null;
  created_timestamp: number;
  last_updated_timestamp: number;
  created_by: string | null;
  last_seen_timestamp: number | null;
  last_updated_by: string | null;
  metadata_json: string | null;
  trace_count?: number;
}

interface IssueDetectionRunRow {
  run_id: string;
  experiment_id: number;
  model: string;
  filter_string: string | null;
  trace_ids_json: string | null;
  idempotency_key: string | null;
  status: MlflowIssueDetectionStatus;
  start_time: number;
  end_time: number | null;
  error_message: string | null;
}

interface IssueDetectionScheduleRow {
  schedule_id: string;
  experiment_id: number | string;
  model: string;
  filter_string: string | null;
  interval_seconds: number | string;
  enabled: number | string | boolean;
  next_run_time_ms: number | string;
  last_run_time_ms: number | string | null;
  last_error_message: string | null;
  creation_timestamp_ms: number | string;
  last_update_timestamp_ms: number | string;
}

interface RunRow {
  run_id: string;
  experiment_id: number;
  run_name: string | null;
  source_type: string;
  source_name: string;
  entry_point_name: string;
  user_id: string;
  status: RunInfo["status"];
  start_time: number;
  end_time: number | null;
  deleted_time: number | null;
  source_version: string;
  artifact_uri: string;
  lifecycle_stage: "active" | "deleted";
}

interface MetricRow {
  metric_id: number;
  run_id: string;
  key: string;
  value: number;
  is_nan: number | boolean;
  timestamp: number;
  step: number;
  model_id: string | null;
  dataset_name: string | null;
  dataset_digest: string | null;
}

type StoredMetric = Pick<MetricRow, "key" | "value" | "is_nan" | "timestamp" | "step" | "model_id" | "dataset_name" | "dataset_digest">;

interface ModelRow {
  name: string;
  description: string;
  deployment_job_id: string | null;
  creation_timestamp: number;
  last_updated_timestamp: number;
}

interface VersionRow {
  version_id: number;
  name: string;
  version: number;
  creation_timestamp: number;
  last_updated_timestamp: number;
  last_stage_transition_timestamp: number;
  description: string;
  source: string;
  storage_location: string | null;
  run_id: string | null;
  status: string;
  status_message: string;
  current_stage: string;
  run_link: string;
  model_id: string | null;
}

interface LoggedModelRow {
  model_id: string;
  experiment_id: number;
  name: string;
  artifact_uri: string;
  creation_timestamp_ms: number;
  last_updated_timestamp_ms: number;
  model_type: string | null;
  source_run_id: string | null;
  status: LoggedModelStatus;
  status_message: string | null;
  lifecycle_stage: "active" | "deleted";
}

interface TraceRow {
  trace_id: string;
  experiment_id: number;
  run_id: string | null;
  client_request_id: string | null;
  name: string;
  timestamp_ms: number;
  execution_time_ms: number;
  status: TraceState;
  request_preview: string | null;
  response_preview: string | null;
}

interface TraceSpanRow {
  span_id: string;
  span_json: string;
}

type TraceMetricRow = Pick<TraceRow, "trace_id" | "name" | "status" | "timestamp_ms" | "execution_time_ms">;

interface TraceMetricSpanRow {
  span_json?: string;
  trace_id: string;
  name: string;
  span_type: string | null;
  start_time_unix_nano: string;
  end_time_unix_nano: string;
  status_code: number | null;
}

interface ScorerVersionRow {
  experiment_id: number;
  scorer_name: string;
  scorer_version: number;
  serialized_scorer: string;
  creation_time: number;
  scorer_id: string;
}

interface PromptRow {
  name: string;
  description: string;
  tags_json: string;
  creation_time: number;
  last_update_time: number;
  latest_version: number;
}

interface PromptVersionRow {
  name: string;
  version: number;
  template_json: string;
  description: string;
  commit_message: string;
  tags_json: string;
  creation_time: number;
  model_config_json: string | null;
  response_format_json: string | null;
}

interface PromptOptimizationJobRow {
  job_id: string;
  run_id: string | null;
  experiment_id: number;
  source_prompt_uri: string;
  optimized_prompt_uri: string | null;
  config_json: string;
  tags_json: string;
  status: MlflowPromptOptimizationStatus;
  error_message: string | null;
  status_message: string | null;
  progress_json: string | null;
  progress_updated_at: number | null;
  initial_eval_scores_json: string | null;
  final_eval_scores_json: string | null;
  creation_timestamp_ms: number;
  completion_timestamp_ms: number | null;
}

interface EvaluationDatasetRow {
  dataset_id: string;
  name: string;
  digest: string;
  schema_json: string | null;
  profile_json: string | null;
  source_type: string | null;
  source: string | null;
  created_time: number;
  last_update_time: number;
  created_by: string;
  last_updated_by: string;
}

interface EvaluationDatasetRecordRow {
  dataset_record_id: string;
  dataset_id: string;
  input_digest: string;
  inputs_json: string;
  expectations_json: string | null;
  tags_json: string;
  source_json: string | null;
  source_id: string | null;
  source_type: string | null;
  outputs_json: string | null;
  created_time: number;
  last_update_time: number;
  created_by: string;
  last_updated_by: string;
}

interface NormalizedEvaluationDatasetRecord {
  input_digest: string;
  inputs_json: string;
  expectations?: Record<string, unknown>;
  tags: Record<string, unknown>;
  source?: unknown;
  source_json: string | null;
  source_id?: string;
  source_type?: string;
  outputs?: unknown;
  outputs_json: string | null;
}

interface WebhookRow {
  webhook_id: string;
  name: string;
  description: string;
  url: string;
  events_json: string;
  secret_encrypted: string | null;
  status: MlflowWebhookStatus;
  creation_timestamp: number;
  last_updated_timestamp: number;
}

interface McpServerRow {
  workspace: string;
  name: string;
  display_name: string | null;
  description: string | null;
  icons_json: string | null;
  created_by: string | null;
  last_updated_by: string | null;
  created_at: number;
  last_updated_at: number;
}

interface McpServerVersionRow {
  workspace: string;
  name: string;
  version: string;
  version_major: number;
  version_minor: number;
  version_patch: number;
  version_prerelease_sort_key: string;
  server_json: string;
  status: MlflowMcpStatus;
  tools_json: string | null;
  source: string | null;
  connect_options_json: string | null;
  created_by: string | null;
  last_updated_by: string | null;
  created_at: number;
  last_updated_at: number;
}

interface McpAccessEndpointRow {
  id: string;
  workspace: string;
  server_name: string;
  server_version: string | null;
  server_alias: string | null;
  url: string;
  transport_type: MlflowMcpTransportType;
  created_by: string | null;
  last_updated_by: string | null;
  created_at: number;
  last_updated_at: number;
}

export class MlflowStore {
  readonly db: MlflowDatabase;
  readonly ready: Promise<void>;
  readonly backendStoreUri: string;
  readonly databaseSchema: string | undefined;
  readonly workspaceName: string;
  readonly artifactRoot: string;
  private readonly artifacts: MlflowArtifactStore;
  private readonly webhookSecretVault: WebhookSecretVault;
  private readonly s3ArtifactStoreOptions: S3MlflowArtifactStoreOptions | undefined;
  private readonly traceArchiveStores = new Map<string, MlflowArtifactStore>();

  get supportsPresignedArtifactUploads(): boolean {
    return this.artifacts.presignUpload !== undefined && this.artifacts.supportsPresignedUploads !== false;
  }

  get supportsPresignedArtifactDownloads(): boolean {
    return this.artifacts.presignDownload !== undefined && this.artifacts.supportsPresignedDownloads !== false;
  }

  get secretVault(): WebhookSecretVault {
    return this.webhookSecretVault;
  }

  constructor(options: MlflowStoreOptions) {
    const backendStoreUri = options.backendStoreUri ?? options.databasePath ?? "./mlflow.db";
    this.backendStoreUri = backendStoreUri;
    this.databaseSchema = options.databaseSchema;
    this.workspaceName = normalizeWorkspaceName(options.workspaceName ?? "default", true);
    this.artifactRoot = resolve(options.artifactRoot ?? "./mlflow-artifacts");
    this.s3ArtifactStoreOptions = options.s3ArtifactStoreOptions;
    this.artifacts = options.artifactStore ?? (options.artifactsDestination === undefined
      ? new FileSystemMlflowArtifactStore(this.artifactRoot)
      : createRemoteArtifactStore(options.artifactsDestination, options.s3ArtifactStoreOptions));
    const webhookKeyDatabasePath = backendStoreUri.startsWith("postgres://")
      || backendStoreUri.startsWith("postgresql://")
      || backendStoreUri.startsWith("mysql://")
      || backendStoreUri.startsWith("mssql://")
      || backendStoreUri.startsWith("mssql+tedious://")
      ? backendStoreUri
      : sqlitePathFromUri(backendStoreUri);
    this.webhookSecretVault = new WebhookSecretVault(
      webhookKeyDatabasePath,
      options.webhookSecretEncryptionKey,
      options.webhookSecretKeyPath,
    );
    const database = createMlflowDatabase(backendStoreUri, undefined, options.databaseSchema);
    this.db = workspaceScopedDatabase(database, this.workspaceName);
    this.ready = this.initialize();
  }

  async close(): Promise<void> {
    await this.ready.catch(() => undefined);
    await (this.db.close());
    await this.artifacts.close?.();
    await Promise.all([...this.traceArchiveStores.values()].map(async (store) => await store.close?.()));
    this.traceArchiveStores.clear();
  }

  async destroy(): Promise<void> {
    await this.ready;
    let failure: unknown;
    let failed = false;
    try {
      await this.artifacts.deleteAll?.();
      await this.db.dropSchema?.();
    } catch (error) {
      failure = error;
      failed = true;
    }
    const closeResults = await Promise.allSettled([
      this.db.close(),
      this.artifacts.close?.() ?? Promise.resolve(),
    ]);
    if (failed) throw failure;
    const closeFailure = closeResults.find((result) => result.status === "rejected");
    if (closeFailure?.status === "rejected") throw closeFailure.reason;
  }

  async getWorkspace(name: string): Promise<MlflowWorkspace> {
    const normalizedName = normalizeWorkspaceName(name, true);
    const row = await (this.db.prepare("SELECT * FROM workspaces WHERE name = ?").get(normalizedName)) as WorkspaceRow | undefined;
    if (row === undefined) throw missingResource("Workspace", normalizedName);
    return toWorkspace(row);
  }

  async listWorkspaces(): Promise<MlflowWorkspace[]> {
    const rows = await (this.db.prepare("SELECT * FROM workspaces ORDER BY name").all()) as WorkspaceRow[];
    return rows.map(toWorkspace);
  }

  async listTraceArchivalExperiments(): Promise<Array<{
    experiment_id: string;
    retention_tag?: string;
    archive_now_tag?: string;
  }>> {
    const rows = await (this.db.prepare(`
      SELECT e.experiment_id, t.key, t.value
      FROM experiments e
      LEFT JOIN experiment_tags t ON t.experiment_id = e.experiment_id
        AND t.key IN (?, ?)
      WHERE e.lifecycle_stage = 'active'
      ORDER BY e.experiment_id
    `).all(TRACE_EXPERIMENT_RETENTION_TAG, TRACE_EXPERIMENT_ARCHIVE_NOW_TAG)) as Array<{
      experiment_id: number;
      key: string | null;
      value: string | null;
    }>;
    const experiments = new Map<string, { experiment_id: string; retention_tag?: string; archive_now_tag?: string }>();
    for (const row of rows) {
      const experimentId = String(row.experiment_id);
      const experiment = experiments.get(experimentId) ?? { experiment_id: experimentId };
      if (row.key === TRACE_EXPERIMENT_RETENTION_TAG && row.value !== null) experiment.retention_tag = row.value;
      if (row.key === TRACE_EXPERIMENT_ARCHIVE_NOW_TAG && row.value !== null) experiment.archive_now_tag = row.value;
      experiments.set(experimentId, experiment);
    }
    return [...experiments.values()];
  }

  async createWorkspace(options: CreateMlflowWorkspaceOptions): Promise<MlflowWorkspace> {
    const name = normalizeWorkspaceName(options.name, false);
    const description = options.description ?? "";
    assertBatchStringLength(description, 10_000, "Workspace description");
    const artifactRoot = normalizeWorkspaceArtifactRoot(options.defaultArtifactRoot);
    const traceArchivalConfig = mergeTraceArchivalWorkspaceConfig(null, options.traceArchivalConfig);
    const now = Date.now();
    try {
      await (this.db.prepare(`
        INSERT INTO workspaces (
          name, description, default_artifact_root, trace_archival_config_json, creation_timestamp, last_update_timestamp
        ) VALUES (?, ?, ?, ?, ?, ?)
      `).run(name, description, artifactRoot, traceArchivalConfig, now, now));
    } catch (error) {
      if (isUniqueConstraint(error)) throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, `Workspace '${name}' already exists.`);
      throw error;
    }
    return await this.getWorkspace(name);
  }

  async updateWorkspace(
    name: string,
    options: UpdateMlflowWorkspaceOptions,
  ): Promise<MlflowWorkspace> {
    const normalizedName = normalizeWorkspaceName(name, true);
    const existing = await this.getWorkspace(normalizedName);
    const description = options.description ?? existing.description;
    if (options.description !== undefined) assertBatchStringLength(description, 10_000, "Workspace description");
    const artifactRoot = options.defaultArtifactRoot === undefined
      ? existing.default_artifact_root
      : normalizeWorkspaceArtifactRoot(options.defaultArtifactRoot ?? undefined);
    const traceArchivalConfig = mergeTraceArchivalWorkspaceConfig(
      existing.trace_archival_config === undefined ? null : JSON.stringify(existing.trace_archival_config),
      options.traceArchivalConfig,
    );
    await (this.db.prepare(`
      UPDATE workspaces SET description = ?, default_artifact_root = ?, trace_archival_config_json = ?, last_update_timestamp = ? WHERE name = ?
    `).run(description, artifactRoot, traceArchivalConfig, Date.now(), normalizedName));
    return await this.getWorkspace(normalizedName);
  }

  async deleteWorkspace(name: string): Promise<void> {
    const normalizedName = normalizeWorkspaceName(name, true);
    if (normalizedName === "default") throw invalidParameter("The default workspace cannot be deleted.");
    const result = await (this.db.prepare("DELETE FROM workspaces WHERE name = ?").run(normalizedName));
    if (result.changes === 0) throw missingResource("Workspace", normalizedName);
  }

  async createWorkspaceAccessToken(
    workspaceName: string,
    name: string,
    role: MlflowWorkspaceAccessRole,
    createdBy?: string,
  ): Promise<MlflowWorkspaceAccessTokenWithSecret> {
    const normalizedWorkspace = normalizeWorkspaceName(workspaceName, true);
    await this.getWorkspace(normalizedWorkspace);
    if (name.trim().length === 0 || name !== name.trim()) {
      throw invalidParameter("Workspace access token names must be non-empty and contain no surrounding whitespace.");
    }
    assertBatchStringLength(name, 256, "Workspace access token name");
    if (role !== "viewer" && role !== "editor" && role !== "admin") {
      throw invalidParameter("Workspace access token role must be viewer, editor, or admin.");
    }
    if (createdBy !== undefined) assertBatchStringLength(createdBy, 256, "Workspace access token creator");
    const token = `mlflow-ws-${randomBytes(32).toString("base64url")}`;
    const tokenId = randomUUID();
    const now = Date.now();
    try {
      await this.db.prepare(`
        INSERT INTO workspace_access_tokens (
          token_id, workspace_name, name, token_hash, role, created_by, creation_timestamp
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        tokenId,
        normalizedWorkspace,
        name,
        createHash("sha256").update(token, "utf8").digest("hex"),
        role,
        createdBy ?? null,
        now,
      );
    } catch (error) {
      if (isUniqueConstraint(error)) {
        throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, `Workspace access token '${name}' already exists.`);
      }
      throw error;
    }
    const accessToken = {
      token_id: tokenId,
      workspace_name: normalizedWorkspace,
      name,
      role,
      created_by: createdBy ?? null,
      creation_timestamp: now,
      token,
    } satisfies MlflowWorkspaceAccessTokenWithSecret;
    return accessToken;
  }

  async listWorkspaceAccessTokens(workspaceName: string): Promise<MlflowWorkspaceAccessToken[]> {
    const normalizedWorkspace = normalizeWorkspaceName(workspaceName, true);
    await this.getWorkspace(normalizedWorkspace);
    const rows = await this.db.prepare(`
      SELECT token_id, workspace_name, name, role, created_by, creation_timestamp
      FROM workspace_access_tokens WHERE workspace_name = ? ORDER BY creation_timestamp, token_id
    `).all(normalizedWorkspace) as MlflowWorkspaceAccessToken[];
    return rows;
  }

  async authenticateWorkspaceAccessToken(workspaceName: string, token: string): Promise<MlflowWorkspaceAccessToken | undefined> {
    if (token.length < 32 || token.length > 256) return undefined;
    const normalizedWorkspace = normalizeWorkspaceName(workspaceName, true);
    const tokenHash = createHash("sha256").update(token, "utf8").digest("hex");
    const row = await this.db.prepare(`
      SELECT token_id, workspace_name, name, role, created_by, creation_timestamp
      FROM workspace_access_tokens WHERE workspace_name = ? AND token_hash = ?
    `).get(normalizedWorkspace, tokenHash) as MlflowWorkspaceAccessToken | undefined;
    return row;
  }

  async deleteWorkspaceAccessToken(workspaceName: string, tokenId: string): Promise<void> {
    const normalizedWorkspace = normalizeWorkspaceName(workspaceName, true);
    const result = await this.db.prepare(
      "DELETE FROM workspace_access_tokens WHERE workspace_name = ? AND token_id = ?",
    ).run(normalizedWorkspace, tokenId);
    if (result.changes === 0) throw missingResource("Workspace access token", tokenId);
  }

  async workspaceHasResources(): Promise<boolean> {
    const resourceQueries = [
      "SELECT 1 FROM experiments WHERE experiment_id <> 0 LIMIT 1",
      ...[
        "runs", "traces", "trace_exports", "registered_models", "logged_models", "scorers", "prompts",
        "prompt_optimization_jobs", "scorer_invocation_jobs", "evaluation_datasets", "skills", "mcp_servers", "webhooks", "issues",
        "review_queues", "issue_detection_schedules", "gateway_secrets", "gateway_model_definitions", "gateway_endpoints", "gateway_guardrails",
        "gateway_budget_policies",
      ].map((table) => `SELECT 1 FROM ${table} LIMIT 1`),
    ];
    for (const sql of resourceQueries) {
      if (await this.db.prepare(sql).get() !== undefined) return true;
    }
    return false;
  }

  private async initialize(): Promise<void> {
    await this.db.registerRegexp();
    await (this.db.exec(`
      CREATE TABLE IF NOT EXISTS workspaces (
        name TEXT PRIMARY KEY,
        description TEXT NOT NULL DEFAULT '',
        default_artifact_root TEXT,
        trace_archival_config_json TEXT,
        creation_timestamp BIGINT NOT NULL,
        last_update_timestamp BIGINT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS workspace_access_tokens (
        token_id TEXT PRIMARY KEY,
        workspace_name TEXT NOT NULL REFERENCES workspaces(name) ON DELETE CASCADE,
        name TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        role TEXT NOT NULL CHECK (role IN ('viewer', 'editor', 'admin')),
        created_by TEXT,
        creation_timestamp BIGINT NOT NULL,
        UNIQUE(workspace_name, name)
      );
      CREATE INDEX IF NOT EXISTS workspace_access_tokens_workspace_idx
        ON workspace_access_tokens(workspace_name, creation_timestamp, token_id);
      CREATE TABLE IF NOT EXISTS experiments (
        experiment_id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        artifact_location TEXT NOT NULL,
        lifecycle_stage TEXT NOT NULL DEFAULT 'active',
        creation_time INTEGER NOT NULL,
        last_update_time INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS experiments_active_name_uq
        ON experiments(name) WHERE lifecycle_stage = 'active';
      CREATE TABLE IF NOT EXISTS experiment_tags (
        experiment_id INTEGER NOT NULL REFERENCES experiments(experiment_id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY (experiment_id, key)
      );
      CREATE TABLE IF NOT EXISTS label_schemas (
        schema_id TEXT PRIMARY KEY,
        experiment_id INTEGER NOT NULL REFERENCES experiments(experiment_id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        instruction TEXT,
        enable_comment INTEGER NOT NULL DEFAULT 0,
        input_json TEXT NOT NULL,
        created_by TEXT,
        created_time INTEGER NOT NULL,
        last_update_time INTEGER NOT NULL,
        is_default INTEGER NOT NULL DEFAULT 0,
        UNIQUE(experiment_id, name)
      );
      CREATE INDEX IF NOT EXISTS label_schemas_experiment_created_idx
        ON label_schemas(experiment_id, created_time DESC, schema_id);
      CREATE TABLE IF NOT EXISTS runs (
        run_id TEXT PRIMARY KEY,
        experiment_id INTEGER NOT NULL REFERENCES experiments(experiment_id),
        run_name TEXT,
        source_type VARCHAR(500) NOT NULL DEFAULT 'LOCAL',
        source_name VARCHAR(500) NOT NULL DEFAULT '',
        entry_point_name VARCHAR(500) NOT NULL DEFAULT '',
        user_id TEXT NOT NULL,
        status TEXT NOT NULL,
        start_time INTEGER NOT NULL,
        end_time INTEGER,
        deleted_time INTEGER,
        source_version VARCHAR(500) NOT NULL DEFAULT '',
        artifact_uri TEXT NOT NULL,
        lifecycle_stage TEXT NOT NULL DEFAULT 'active'
      );
      CREATE INDEX IF NOT EXISTS runs_experiment_time_idx ON runs(experiment_id, start_time DESC, run_id);
      CREATE TABLE IF NOT EXISTS run_io (
        run_id TEXT PRIMARY KEY REFERENCES runs(run_id) ON DELETE CASCADE,
        inputs_json TEXT NOT NULL,
        outputs_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS run_tags (
        run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY (run_id, key)
      );
      CREATE TABLE IF NOT EXISTS params (
        run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY (run_id, key)
      );
      CREATE TABLE IF NOT EXISTS metrics (
        metric_id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        value DOUBLE PRECISION NOT NULL,
        is_nan INTEGER NOT NULL DEFAULT 0,
        timestamp INTEGER NOT NULL,
        step INTEGER NOT NULL DEFAULT 0,
        model_id TEXT,
        dataset_name TEXT,
        dataset_digest TEXT
      );
      CREATE INDEX IF NOT EXISTS metrics_run_key_time_idx ON metrics(run_id, key, timestamp DESC, value DESC);
      CREATE INDEX IF NOT EXISTS metrics_run_key_step_time_idx ON metrics(run_id, key, step, timestamp, metric_id);
      CREATE INDEX IF NOT EXISTS metrics_run_key_latest_idx ON metrics(run_id, key, step DESC, timestamp DESC, value DESC, metric_id DESC);
      CREATE INDEX IF NOT EXISTS metrics_model_time_idx ON metrics(model_id, timestamp DESC, metric_id);
      CREATE INDEX IF NOT EXISTS metrics_model_key_dataset_latest_idx
        ON metrics(model_id, key, dataset_name, dataset_digest, step DESC, timestamp DESC, value DESC, metric_id);
      CREATE TABLE IF NOT EXISTS trace_exports (
        export_id TEXT PRIMARY KEY,
        experiment_id INTEGER NOT NULL REFERENCES experiments(experiment_id),
        run_id TEXT REFERENCES runs(run_id),
        content_type TEXT NOT NULL,
        source_content_encoding TEXT NOT NULL,
        payload BLOB NOT NULL,
        creation_time INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS trace_exports_experiment_time_idx ON trace_exports(experiment_id, creation_time DESC);
      CREATE INDEX IF NOT EXISTS trace_exports_run_time_idx ON trace_exports(run_id, creation_time DESC);
      CREATE TABLE IF NOT EXISTS traces (
        trace_id TEXT PRIMARY KEY,
        experiment_id INTEGER NOT NULL REFERENCES experiments(experiment_id),
        run_id TEXT REFERENCES runs(run_id),
        client_request_id TEXT,
        name TEXT NOT NULL,
        timestamp_ms INTEGER NOT NULL,
        execution_time_ms INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'OK',
        request_preview TEXT,
        response_preview TEXT,
        creation_time INTEGER NOT NULL,
        last_update_time INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS traces_experiment_time_idx ON traces(experiment_id, timestamp_ms DESC, trace_id);
      CREATE INDEX IF NOT EXISTS traces_status_time_idx ON traces(status, timestamp_ms DESC);
      CREATE INDEX IF NOT EXISTS traces_archival_candidate_idx ON traces(status, timestamp_ms, trace_id);
      CREATE TABLE IF NOT EXISTS review_queues (
        queue_id TEXT PRIMARY KEY,
        experiment_id INTEGER NOT NULL REFERENCES experiments(experiment_id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        name_key TEXT NOT NULL,
        queue_type TEXT NOT NULL CHECK (queue_type IN ('USER', 'CUSTOM')),
        created_by TEXT,
        creation_time_ms INTEGER NOT NULL,
        last_update_time_ms INTEGER NOT NULL,
        UNIQUE(experiment_id, name_key)
      );
      CREATE INDEX IF NOT EXISTS review_queues_experiment_time_idx
        ON review_queues(experiment_id, creation_time_ms DESC, queue_id);
      CREATE TABLE IF NOT EXISTS review_queue_users (
        queue_id TEXT NOT NULL REFERENCES review_queues(queue_id) ON DELETE CASCADE,
        user_id TEXT NOT NULL,
        PRIMARY KEY(queue_id, user_id)
      );
      CREATE INDEX IF NOT EXISTS review_queue_users_user_idx ON review_queue_users(user_id, queue_id);
      CREATE TABLE IF NOT EXISTS review_queue_label_schemas (
        queue_id TEXT NOT NULL REFERENCES review_queues(queue_id) ON DELETE CASCADE,
        schema_id TEXT NOT NULL,
        PRIMARY KEY(queue_id, schema_id)
      );
      CREATE INDEX IF NOT EXISTS review_queue_schemas_schema_idx
        ON review_queue_label_schemas(schema_id, queue_id);
      CREATE TABLE IF NOT EXISTS review_queue_items (
        queue_id TEXT NOT NULL REFERENCES review_queues(queue_id) ON DELETE CASCADE,
        item_type TEXT NOT NULL CHECK (item_type = 'TRACE'),
        item_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('PENDING', 'COMPLETE', 'DECLINED')),
        completed_by TEXT,
        completed_time_ms INTEGER,
        creation_time_ms INTEGER NOT NULL,
        last_update_time_ms INTEGER NOT NULL,
        PRIMARY KEY(queue_id, item_id)
      );
      CREATE INDEX IF NOT EXISTS review_queue_items_status_idx
        ON review_queue_items(queue_id, status, creation_time_ms DESC, item_id);
      CREATE INDEX IF NOT EXISTS review_queue_items_item_idx ON review_queue_items(item_id, queue_id);
      CREATE TABLE IF NOT EXISTS trace_spans (
        trace_id TEXT NOT NULL REFERENCES traces(trace_id) ON DELETE CASCADE,
        span_id TEXT NOT NULL,
        parent_span_id TEXT,
        name TEXT NOT NULL,
        span_type TEXT,
        start_time_unix_nano TEXT NOT NULL,
        end_time_unix_nano TEXT NOT NULL,
        status_code INTEGER,
        search_index_version INTEGER NOT NULL DEFAULT 0,
        resource_attributes_json TEXT NOT NULL DEFAULT '[]',
        scope_json TEXT NOT NULL DEFAULT '{}',
        span_json TEXT NOT NULL,
        PRIMARY KEY (trace_id, span_id)
      );
      CREATE INDEX IF NOT EXISTS trace_spans_name_idx ON trace_spans(name, trace_id);
      CREATE INDEX IF NOT EXISTS trace_spans_type_idx ON trace_spans(span_type, trace_id);
      CREATE TABLE IF NOT EXISTS trace_span_search_attributes (
        trace_id TEXT NOT NULL,
        span_id TEXT NOT NULL,
        key_hash TEXT NOT NULL,
        attribute_key TEXT NOT NULL,
        attribute_value TEXT NOT NULL,
        PRIMARY KEY (trace_id, span_id, key_hash),
        FOREIGN KEY (trace_id, span_id) REFERENCES trace_spans(trace_id, span_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS trace_tags (
        trace_id TEXT NOT NULL REFERENCES traces(trace_id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY (trace_id, key)
      );
      CREATE TABLE IF NOT EXISTS trace_metadata (
        trace_id TEXT NOT NULL REFERENCES traces(trace_id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY (trace_id, key)
      );
      CREATE TABLE IF NOT EXISTS trace_export_members (
        export_id TEXT NOT NULL REFERENCES trace_exports(export_id) ON DELETE CASCADE,
        trace_id TEXT NOT NULL REFERENCES traces(trace_id) ON DELETE CASCADE,
        PRIMARY KEY (export_id, trace_id)
      );
      CREATE INDEX IF NOT EXISTS trace_export_members_trace_idx ON trace_export_members(trace_id);
      CREATE TABLE IF NOT EXISTS trace_assessments (
        assessment_id TEXT PRIMARY KEY,
        trace_id TEXT NOT NULL REFERENCES traces(trace_id) ON DELETE CASCADE,
        assessment_name TEXT NOT NULL,
        create_time TEXT NOT NULL,
        last_update_time TEXT NOT NULL,
        valid INTEGER NOT NULL DEFAULT 1,
        search_type TEXT,
        search_value_json TEXT,
        search_numeric_value REAL,
        overrides TEXT,
        assessment_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS trace_assessments_trace_time_idx
        ON trace_assessments(trace_id, create_time, assessment_id);
      CREATE INDEX IF NOT EXISTS trace_assessments_override_idx
        ON trace_assessments(trace_id, overrides);
      CREATE INDEX IF NOT EXISTS trace_assessments_name_valid_trace_idx
        ON trace_assessments(assessment_name, valid, trace_id);
      CREATE TABLE IF NOT EXISTS issues (
        issue_id TEXT PRIMARY KEY,
        experiment_id INTEGER NOT NULL REFERENCES experiments(experiment_id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        status TEXT NOT NULL,
        severity TEXT,
        root_causes_json TEXT,
        source_run_id TEXT REFERENCES runs(run_id) ON DELETE SET NULL,
        categories_json TEXT,
        created_timestamp INTEGER NOT NULL,
        last_updated_timestamp INTEGER NOT NULL,
        created_by TEXT,
        last_seen_timestamp INTEGER,
        last_updated_by TEXT,
        metadata_json TEXT
      );
      CREATE INDEX IF NOT EXISTS issues_experiment_last_seen_idx ON issues(experiment_id, last_seen_timestamp DESC, issue_id DESC);
      CREATE INDEX IF NOT EXISTS issues_experiment_updated_idx ON issues(experiment_id, last_updated_timestamp DESC, issue_id DESC);
      CREATE INDEX IF NOT EXISTS issues_source_run_idx ON issues(source_run_id);
      CREATE INDEX IF NOT EXISTS issues_status_idx ON issues(status);
      CREATE INDEX IF NOT EXISTS issues_created_by_idx ON issues(created_by);
      CREATE TABLE IF NOT EXISTS issue_categories (
        issue_id TEXT NOT NULL REFERENCES issues(issue_id) ON DELETE CASCADE,
        category_hash TEXT NOT NULL,
        category TEXT NOT NULL,
        PRIMARY KEY (issue_id, category_hash)
      );
      CREATE INDEX IF NOT EXISTS issue_categories_hash_idx ON issue_categories(category_hash);
      CREATE TABLE IF NOT EXISTS issue_detection_runs (
        run_id TEXT PRIMARY KEY REFERENCES runs(run_id) ON DELETE CASCADE,
        experiment_id INTEGER NOT NULL REFERENCES experiments(experiment_id) ON DELETE CASCADE,
        model TEXT NOT NULL,
        filter_string TEXT,
        trace_ids_json TEXT,
        idempotency_key TEXT,
        status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'canceled')),
        start_time INTEGER NOT NULL,
        end_time INTEGER,
        error_message TEXT,
        owner_id VARCHAR(64),
        lease_until BIGINT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS issue_detection_runs_idempotency_idx
        ON issue_detection_runs(experiment_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
      CREATE INDEX IF NOT EXISTS issue_detection_runs_status_idx ON issue_detection_runs(status, start_time);
      CREATE TABLE IF NOT EXISTS issue_detection_schedules (
        schedule_id TEXT PRIMARY KEY,
        experiment_id INTEGER NOT NULL REFERENCES experiments(experiment_id) ON DELETE CASCADE,
        model TEXT NOT NULL,
        filter_string TEXT,
        interval_seconds INTEGER NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        next_run_time_ms INTEGER NOT NULL,
        last_run_time_ms INTEGER,
        last_error_message TEXT,
        creation_timestamp_ms INTEGER NOT NULL,
        last_update_timestamp_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS issue_detection_schedules_due_idx
        ON issue_detection_schedules(enabled, next_run_time_ms);
      CREATE TABLE IF NOT EXISTS issue_schedule_authorizations (
        experiment_id INTEGER PRIMARY KEY REFERENCES experiments(experiment_id) ON DELETE CASCADE,
        schedule_hash VARCHAR(64) NOT NULL,
        principal_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS trace_tags_key_value_idx ON trace_tags(key, value, trace_id);
      CREATE INDEX IF NOT EXISTS trace_metadata_key_value_idx ON trace_metadata(key, value, trace_id);
      CREATE TABLE IF NOT EXISTS registered_models (
        name TEXT PRIMARY KEY,
        description TEXT NOT NULL DEFAULT '',
        deployment_job_id TEXT,
        creation_timestamp INTEGER NOT NULL,
        last_updated_timestamp INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS registered_model_tags (
        model_name TEXT NOT NULL REFERENCES registered_models(name) ON DELETE CASCADE ON UPDATE CASCADE,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY (model_name, key)
      );
      CREATE TABLE IF NOT EXISTS model_versions (
        version_id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL REFERENCES registered_models(name) ON DELETE CASCADE ON UPDATE CASCADE,
        version INTEGER NOT NULL,
        creation_timestamp INTEGER NOT NULL,
        last_updated_timestamp INTEGER NOT NULL,
        last_stage_transition_timestamp INTEGER NOT NULL DEFAULT 0,
        description TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL,
        storage_location TEXT,
        run_id TEXT,
        status TEXT NOT NULL DEFAULT 'READY',
        status_message TEXT NOT NULL DEFAULT '',
        current_stage TEXT NOT NULL DEFAULT 'None',
        run_link TEXT NOT NULL DEFAULT '',
        model_id TEXT,
        UNIQUE(name, version)
      );
      CREATE INDEX IF NOT EXISTS model_versions_name_version_idx ON model_versions(name, version DESC);
      CREATE TABLE IF NOT EXISTS model_version_tags (
        version_id INTEGER NOT NULL REFERENCES model_versions(version_id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY (version_id, key)
      );
      CREATE TABLE IF NOT EXISTS model_aliases (
        model_name TEXT NOT NULL REFERENCES registered_models(name) ON DELETE CASCADE ON UPDATE CASCADE,
        alias TEXT NOT NULL,
        version INTEGER NOT NULL,
        PRIMARY KEY(model_name, alias),
        FOREIGN KEY(model_name, version) REFERENCES model_versions(name, version) ON DELETE CASCADE ON UPDATE CASCADE
      );
      CREATE TABLE IF NOT EXISTS webhooks (
        webhook_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL,
        events_json TEXT NOT NULL,
        secret_encrypted TEXT,
        status TEXT NOT NULL DEFAULT 'ACTIVE',
        creation_timestamp INTEGER NOT NULL,
        last_updated_timestamp INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS webhooks_status_created_idx
        ON webhooks(status, creation_timestamp, webhook_id);
      CREATE TABLE IF NOT EXISTS logged_models (
        model_id TEXT PRIMARY KEY,
        experiment_id INTEGER NOT NULL REFERENCES experiments(experiment_id),
        name TEXT NOT NULL,
        artifact_uri TEXT NOT NULL UNIQUE,
        creation_timestamp_ms INTEGER NOT NULL,
        last_updated_timestamp_ms INTEGER NOT NULL,
        model_type TEXT,
        source_run_id TEXT REFERENCES runs(run_id),
        status TEXT NOT NULL,
        status_message TEXT,
        lifecycle_stage TEXT NOT NULL DEFAULT 'active'
      );
      CREATE INDEX IF NOT EXISTS logged_models_experiment_time_idx
        ON logged_models(experiment_id, lifecycle_stage, creation_timestamp_ms DESC, model_id);
      CREATE TABLE IF NOT EXISTS logged_model_params (
        model_id TEXT NOT NULL REFERENCES logged_models(model_id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY(model_id, key)
      );
      CREATE TABLE IF NOT EXISTS logged_model_tags (
        model_id TEXT NOT NULL REFERENCES logged_models(model_id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY(model_id, key)
      );
      CREATE INDEX IF NOT EXISTS logged_model_tags_key_value_idx
        ON logged_model_tags(key, value, model_id);
      CREATE TABLE IF NOT EXISTS scorers (
        scorer_id TEXT PRIMARY KEY,
        experiment_id INTEGER NOT NULL REFERENCES experiments(experiment_id) ON DELETE CASCADE,
        scorer_name TEXT NOT NULL,
        UNIQUE(experiment_id, scorer_name)
      );
      CREATE TABLE IF NOT EXISTS scorer_versions (
        scorer_id TEXT NOT NULL REFERENCES scorers(scorer_id) ON DELETE CASCADE,
        scorer_version INTEGER NOT NULL,
        serialized_scorer TEXT NOT NULL,
        creation_time INTEGER NOT NULL,
        PRIMARY KEY(scorer_id, scorer_version)
      );
      CREATE INDEX IF NOT EXISTS scorer_versions_latest_idx
        ON scorer_versions(scorer_id, scorer_version DESC);
      CREATE TABLE IF NOT EXISTS online_scoring_configs (
        config_id TEXT PRIMARY KEY,
        scorer_id TEXT NOT NULL UNIQUE REFERENCES scorers(scorer_id) ON DELETE CASCADE,
        experiment_id INTEGER NOT NULL,
        sample_rate DOUBLE PRECISION NOT NULL,
        filter_string TEXT,
        created_time INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS online_scoring_tasks (
        config_id TEXT NOT NULL REFERENCES online_scoring_configs(config_id) ON DELETE CASCADE,
        trace_id TEXT NOT NULL,
        state TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        available_at INTEGER NOT NULL,
        lease_token TEXT,
        lease_until INTEGER,
        error_message TEXT,
        PRIMARY KEY(config_id, trace_id)
      );
      CREATE INDEX IF NOT EXISTS online_scoring_tasks_ready_idx
        ON online_scoring_tasks(state, available_at, lease_until);
      CREATE TABLE IF NOT EXISTS prompts (
        name TEXT PRIMARY KEY,
        description TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '{}',
        creation_time INTEGER NOT NULL,
        last_update_time INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS prompt_versions (
        name TEXT NOT NULL REFERENCES prompts(name) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        template_json TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        commit_message TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '{}',
        creation_time INTEGER NOT NULL,
        model_config_json TEXT,
        response_format_json TEXT,
        PRIMARY KEY(name, version)
      );
      CREATE INDEX IF NOT EXISTS prompt_versions_latest_idx ON prompt_versions(name, version DESC);
      CREATE TABLE IF NOT EXISTS prompt_aliases (
        name TEXT NOT NULL,
        alias TEXT NOT NULL,
        version INTEGER NOT NULL,
        creation_time INTEGER NOT NULL,
        PRIMARY KEY(name, alias),
        FOREIGN KEY(name, version) REFERENCES prompt_versions(name, version) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS prompt_optimization_jobs (
        job_id TEXT PRIMARY KEY,
        run_id TEXT UNIQUE REFERENCES runs(run_id) ON DELETE SET NULL,
        experiment_id INTEGER NOT NULL REFERENCES experiments(experiment_id) ON DELETE CASCADE,
        source_prompt_uri TEXT NOT NULL,
        optimized_prompt_uri TEXT,
        config_json TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL CHECK (status IN (
          'JOB_STATUS_PENDING', 'JOB_STATUS_IN_PROGRESS', 'JOB_STATUS_COMPLETED',
          'JOB_STATUS_FAILED', 'JOB_STATUS_CANCELED', 'JOB_STATUS_NEEDS_RECOVERY'
        )),
        error_message TEXT,
        status_message TEXT,
        progress_json TEXT,
        progress_updated_at INTEGER,
        initial_eval_scores_json TEXT,
        final_eval_scores_json TEXT,
        creation_timestamp_ms INTEGER NOT NULL,
        completion_timestamp_ms INTEGER
      );
      CREATE INDEX IF NOT EXISTS prompt_optimization_jobs_experiment_created_idx
        ON prompt_optimization_jobs(experiment_id, creation_timestamp_ms DESC, job_id DESC);
      CREATE INDEX IF NOT EXISTS prompt_optimization_jobs_status_idx
        ON prompt_optimization_jobs(status, creation_timestamp_ms);
      CREATE TABLE IF NOT EXISTS scorer_invocation_jobs (
        job_id TEXT PRIMARY KEY,
        experiment_id INTEGER NOT NULL REFERENCES experiments(experiment_id) ON DELETE CASCADE,
        run_id VARCHAR(64),
        status TEXT NOT NULL,
        result_json TEXT,
        error_message TEXT,
        progress INTEGER NOT NULL,
        total INTEGER NOT NULL,
        progress_updated_at BIGINT NOT NULL,
        owner_id TEXT NOT NULL,
        lease_until BIGINT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS scorer_invocation_owner_idx ON scorer_invocation_jobs(owner_id, status);
      CREATE TABLE IF NOT EXISTS skills (
        workspace TEXT NOT NULL DEFAULT 'default',
        organization TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL,
        description TEXT,
        icons_json TEXT,
        status TEXT,
        latest_version INTEGER,
        source_type TEXT,
        created_by TEXT,
        last_updated_by TEXT,
        created_at INTEGER NOT NULL,
        last_updated_at INTEGER NOT NULL,
        PRIMARY KEY(workspace, organization, name)
      );
      CREATE INDEX IF NOT EXISTS skills_search_idx
        ON skills(workspace, status, source_type, organization, name);
      CREATE TABLE IF NOT EXISTS skill_versions (
        workspace TEXT NOT NULL DEFAULT 'default',
        organization TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL,
        version INTEGER NOT NULL,
        source_type TEXT,
        source TEXT,
        ref TEXT,
        subpath TEXT,
        digest TEXT,
        status TEXT NOT NULL CHECK (status IN ('draft', 'active', 'deprecated', 'deleted')),
        created_by TEXT,
        last_updated_by TEXT,
        created_at INTEGER NOT NULL,
        last_updated_at INTEGER NOT NULL,
        PRIMARY KEY(workspace, organization, name, version),
        FOREIGN KEY(workspace, organization, name) REFERENCES skills(workspace, organization, name) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS skill_versions_search_idx
        ON skill_versions(workspace, organization, name, status, source_type, version DESC);
      CREATE TABLE IF NOT EXISTS skill_tags (
        workspace TEXT NOT NULL DEFAULT 'default',
        organization TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY(workspace, organization, name, key),
        FOREIGN KEY(workspace, organization, name) REFERENCES skills(workspace, organization, name) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS skill_version_tags (
        workspace TEXT NOT NULL DEFAULT 'default',
        organization TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL,
        version INTEGER NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY(workspace, organization, name, version, key),
        FOREIGN KEY(workspace, organization, name, version) REFERENCES skill_versions(workspace, organization, name, version) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS skill_aliases (
        workspace TEXT NOT NULL DEFAULT 'default',
        organization TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL,
        alias TEXT NOT NULL,
        version INTEGER NOT NULL,
        PRIMARY KEY(workspace, organization, name, alias),
        FOREIGN KEY(workspace, organization, name, version) REFERENCES skill_versions(workspace, organization, name, version) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS mcp_servers (
        workspace TEXT NOT NULL DEFAULT 'default',
        name TEXT NOT NULL,
        display_name TEXT,
        description TEXT,
        icons_json TEXT,
        created_by TEXT,
        last_updated_by TEXT,
        created_at INTEGER NOT NULL,
        last_updated_at INTEGER NOT NULL,
        PRIMARY KEY(workspace, name)
      );
      CREATE INDEX IF NOT EXISTS mcp_servers_name_idx ON mcp_servers(name);
      CREATE TABLE IF NOT EXISTS mcp_server_versions (
        workspace TEXT NOT NULL DEFAULT 'default',
        name TEXT NOT NULL,
        version TEXT NOT NULL,
        version_major INTEGER NOT NULL,
        version_minor INTEGER NOT NULL,
        version_patch INTEGER NOT NULL,
        version_prerelease_sort_key TEXT NOT NULL,
        server_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft',
        tools_json TEXT,
        source TEXT,
        connect_options_json TEXT,
        created_by TEXT,
        last_updated_by TEXT,
        created_at INTEGER NOT NULL,
        last_updated_at INTEGER NOT NULL,
        PRIMARY KEY(workspace, name, version),
        FOREIGN KEY(workspace, name) REFERENCES mcp_servers(workspace, name) ON DELETE CASCADE ON UPDATE CASCADE
      );
      CREATE INDEX IF NOT EXISTS mcp_server_versions_order_idx
        ON mcp_server_versions(workspace, name, version_major DESC, version_minor DESC, version_patch DESC, version_prerelease_sort_key DESC);
      CREATE TABLE IF NOT EXISTS mcp_server_aliases (
        workspace TEXT NOT NULL DEFAULT 'default',
        name TEXT NOT NULL,
        alias TEXT NOT NULL,
        version TEXT NOT NULL,
        PRIMARY KEY(workspace, name, alias),
        FOREIGN KEY(workspace, name) REFERENCES mcp_servers(workspace, name) ON DELETE CASCADE ON UPDATE CASCADE
      );
      CREATE INDEX IF NOT EXISTS mcp_server_aliases_version_idx ON mcp_server_aliases(workspace, name, version);
      CREATE TABLE IF NOT EXISTS mcp_server_tags (
        workspace TEXT NOT NULL DEFAULT 'default',
        name TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY(workspace, name, key),
        FOREIGN KEY(workspace, name) REFERENCES mcp_servers(workspace, name) ON DELETE CASCADE ON UPDATE CASCADE
      );
      CREATE TABLE IF NOT EXISTS mcp_server_version_tags (
        workspace TEXT NOT NULL DEFAULT 'default',
        name TEXT NOT NULL,
        version TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY(workspace, name, version, key),
        FOREIGN KEY(workspace, name, version) REFERENCES mcp_server_versions(workspace, name, version) ON DELETE CASCADE ON UPDATE CASCADE
      );
      CREATE TABLE IF NOT EXISTS mcp_access_endpoints (
        id TEXT PRIMARY KEY,
        workspace TEXT NOT NULL DEFAULT 'default',
        server_name TEXT NOT NULL,
        server_version TEXT,
        server_alias TEXT,
        url TEXT NOT NULL,
        transport_type TEXT NOT NULL DEFAULT 'streamable-http',
        created_by TEXT,
        last_updated_by TEXT,
        created_at INTEGER NOT NULL,
        last_updated_at INTEGER NOT NULL,
        FOREIGN KEY(workspace, server_name) REFERENCES mcp_servers(workspace, name) ON DELETE CASCADE ON UPDATE CASCADE
      );
      CREATE INDEX IF NOT EXISTS mcp_access_endpoints_server_created_idx
        ON mcp_access_endpoints(workspace, server_name, created_at, id);
      CREATE TABLE IF NOT EXISTS entity_associations (
        association_id TEXT NOT NULL,
        source_type TEXT NOT NULL,
        source_id TEXT NOT NULL,
        destination_type TEXT NOT NULL,
        destination_id TEXT NOT NULL,
        created_time INTEGER NOT NULL,
        PRIMARY KEY(source_type, source_id, destination_type, destination_id)
      );
      CREATE INDEX IF NOT EXISTS entity_associations_id_idx ON entity_associations(association_id);
      CREATE INDEX IF NOT EXISTS entity_associations_destination_idx
        ON entity_associations(destination_type, destination_id, source_type, source_id);
      CREATE TABLE IF NOT EXISTS evaluation_datasets (
        dataset_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        digest TEXT NOT NULL,
        schema_json TEXT,
        profile_json TEXT,
        source_type TEXT,
        source TEXT,
        created_time INTEGER NOT NULL,
        last_update_time INTEGER NOT NULL,
        created_by TEXT NOT NULL,
        last_updated_by TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS evaluation_datasets_name_time_idx
        ON evaluation_datasets(name COLLATE NOCASE, created_time DESC, dataset_id DESC);
      CREATE TABLE IF NOT EXISTS evaluation_dataset_tags (
        dataset_id TEXT NOT NULL REFERENCES evaluation_datasets(dataset_id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY(dataset_id, key)
      );
      CREATE INDEX IF NOT EXISTS evaluation_dataset_tags_key_value_idx
        ON evaluation_dataset_tags(key, value, dataset_id);
      CREATE TABLE IF NOT EXISTS evaluation_dataset_experiments (
        dataset_id TEXT NOT NULL REFERENCES evaluation_datasets(dataset_id) ON DELETE CASCADE,
        experiment_id INTEGER NOT NULL REFERENCES experiments(experiment_id) ON DELETE CASCADE,
        PRIMARY KEY(dataset_id, experiment_id)
      );
      CREATE INDEX IF NOT EXISTS evaluation_dataset_experiments_experiment_idx
        ON evaluation_dataset_experiments(experiment_id, dataset_id);
      CREATE TABLE IF NOT EXISTS evaluation_dataset_records (
        dataset_record_id TEXT PRIMARY KEY,
        dataset_id TEXT NOT NULL REFERENCES evaluation_datasets(dataset_id) ON DELETE CASCADE,
        input_digest TEXT NOT NULL,
        inputs_json TEXT NOT NULL,
        expectations_json TEXT,
        tags_json TEXT NOT NULL DEFAULT '{}',
        source_json TEXT,
        source_id TEXT,
        source_type TEXT,
        outputs_json TEXT,
        created_time INTEGER NOT NULL,
        last_update_time INTEGER NOT NULL,
        created_by TEXT NOT NULL,
        last_updated_by TEXT NOT NULL,
        UNIQUE(dataset_id, input_digest)
      );
      CREATE INDEX IF NOT EXISTS evaluation_dataset_records_order_idx
        ON evaluation_dataset_records(dataset_id, created_time, dataset_record_id);
    `));

    await initializeTraceSearchIndex(this.db);
    await ensureMetricNaNColumn(this.db);
    await ensureRunMetadataColumns(this.db);
    await ensureScorerInvocationRunColumn(this.db);
    await ensureIssueDetectionLeaseColumns(this.db);
    await ensureWorkspaceTraceArchivalConfigColumn(this.db);
    await ensureModelVersionStageTransitionColumn(this.db);
    await ensureModelVersionStorageLocationColumn(this.db);
    await ensureRegisteredModelDeploymentJobIdColumn(this.db);
    await (this.db.exec(`
      CREATE INDEX IF NOT EXISTS model_versions_updated_idx
      ON model_versions(last_updated_timestamp DESC, name ASC, version DESC)
    `));

    await (this.backfillTraceExportMembers());

    const now = Date.now();
    await (this.db.prepare(`
      INSERT OR IGNORE INTO workspaces (name, description, default_artifact_root, creation_timestamp, last_update_timestamp)
      VALUES ('default', '', NULL, ?, ?)
    `).run(now, now));
    const insertDefaultExperiment = async (): Promise<void> => {
      await this.db.prepare(`
        INSERT OR IGNORE INTO experiments (experiment_id, name, artifact_location, lifecycle_stage, creation_time, last_update_time)
        VALUES (0, 'Default', 'mlflow-artifacts:/0', 'active', ?, ?)
      `).run(now, now);
    };
    if (this.db.dialect === "mysql") {
      await this.db.transaction(async () => {
        const row = await this.db.prepare("SELECT @@SESSION.sql_mode AS sql_mode").get<{ sql_mode: string }>();
        const mode = row?.sql_mode ?? "";
        const modes = mode.split(",").filter(Boolean);
        if (!modes.includes("NO_AUTO_VALUE_ON_ZERO")) modes.push("NO_AUTO_VALUE_ON_ZERO");
        await this.db.prepare("SET SESSION sql_mode = ?").run(modes.join(","));
        try {
          await insertDefaultExperiment();
        } finally {
          await this.db.prepare("SET SESSION sql_mode = ?").run(mode);
        }
      })();
    } else {
      await insertDefaultExperiment();
    }
  }

  private async backfillTraceExportMembers(): Promise<void> {
    const rows = await (this.db.prepare(`
      SELECT e.export_id, e.experiment_id, e.content_type, e.source_content_encoding, e.payload
      FROM trace_exports e
      WHERE NOT EXISTS (SELECT 1 FROM trace_export_members m WHERE m.export_id = e.export_id)
    `).all()) as Array<{
      export_id: string;
      experiment_id: number;
      content_type: string;
      source_content_encoding: string;
      payload: Buffer;
    }>;
    const insert = this.db.prepare("INSERT OR IGNORE INTO trace_export_members (export_id, trace_id) VALUES (?, ?)");
    for (const row of rows) {
      try {
        const source = Buffer.from(row.payload);
        const payload = row.source_content_encoding === "gzip"
          ? gunzipSync(source, { maxOutputLength: 256 * 1024 * 1024 })
          : row.source_content_encoding === "deflate"
            ? inflateSync(source, { maxOutputLength: 256 * 1024 * 1024 })
            : source;
        const spans = row.content_type === "application/json"
          ? parseOtlpJson(parseJsonWithInt64(payload.toString("utf8")))
          : parseOtlpProtobuf(payload);
        const traceIds = new Set(spans.map((entry) => `tr-${entry.span.traceId.toLowerCase()}`));
        for (const traceId of traceIds) {
          const exists = await (this.db.prepare("SELECT 1 FROM traces WHERE trace_id = ? AND experiment_id = ?").get(traceId, row.experiment_id));
          if (exists !== undefined) await (insert.run(row.export_id, traceId));
        }
      } catch {
        // Keep unreadable legacy exports available in their original rows.
      }
    }
  }

  async createExperiment(name: string, artifactLocation?: string, tags: ExperimentTag[] = []): Promise<string> {
    if (name.trim().length === 0) throw invalidParameter("Experiment name must not be empty.");
    assertBatchStringLength(name, 500, "Experiment name");
    if (artifactLocation !== undefined && artifactLocation.trim().length === 0) throw invalidParameter("Artifact location must not be empty.");
    if (artifactLocation?.startsWith("mlflow-artifacts:") && !/^mlflow-artifacts:\/(?!\/)/.test(artifactLocation)) {
      throw invalidParameter("MLflow artifact locations must use the mlflow-artifacts:/ URI form.");
    }
    const now = Date.now();
    try {
      const transaction = this.db.transaction(async () => {
        const inserted = await (this.db.prepare(`
          INSERT INTO experiments (name, artifact_location, lifecycle_stage, creation_time, last_update_time)
          VALUES (?, '', 'active', ?, ?)
        `).run(name, now, now));
        const experimentId = String(inserted.lastInsertRowid);
        const location = artifactLocation ?? `mlflow-artifacts:/${experimentId}`;
        await (this.db.prepare("UPDATE experiments SET artifact_location = ? WHERE experiment_id = ?").run(location, experimentId));
        await (this.setExperimentTags(experimentId, tags));
        return experimentId;
      });
      return await (transaction());
    } catch (error) {
      if (isUniqueConstraint(error)) throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, `Experiment '${name}' already exists.`);
      throw error;
    }
  }

  async getExperiment(experimentId: string): Promise<Experiment> {
    const row = await (this.db.prepare("SELECT * FROM experiments WHERE experiment_id = ?").get(experimentId)) as ExperimentRow | undefined;
    if (row === undefined) throw missingResource("Experiment", experimentId);
    return await (this.toExperiment(row));
  }

  async getExperimentByName(name: string): Promise<Experiment> {
    const row = await (this.db.prepare(`
      SELECT * FROM experiments WHERE name = ? ORDER BY lifecycle_stage = 'active' DESC, last_update_time DESC LIMIT 1
    `).get(name)) as ExperimentRow | undefined;
    if (row === undefined) throw missingResource("Experiment", name);
    return await (this.toExperiment(row));
  }

  async createLabelSchema(options: CreateLabelSchemaOptions): Promise<MlflowLabelSchema> {
    const type = validateLabelSchemaType(options.type);
    const name = validateLabelSchemaName(options.name, true);
    const input = validateLabelSchemaInput(options.input);
    const instruction = validateLabelSchemaInstruction(options.instruction);
    const enableComment = options.enableComment ?? false;
    if (typeof enableComment !== "boolean") throw invalidParameter("Label schema 'enable_comment' must be a boolean.");
    const experimentId = await (this.getActiveExperimentId(options.experimentId));
    const schemaId = `ls-${randomUUID().replaceAll("-", "")}`;
    const now = Date.now();
    try {
      await (this.db.prepare(`
        INSERT INTO label_schemas (
          schema_id, experiment_id, name, type, instruction, enable_comment,
          input_json, created_by, created_time, last_update_time, is_default
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 0)
      `).run(schemaId, experimentId, name, type.toLowerCase(), instruction ?? null, enableComment ? 1 : 0, JSON.stringify(input), now, now));
    } catch (error) {
      if (isUniqueConstraint(error)) throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, `Label schema with name '${name}' already exists for experiment '${options.experimentId}'.`);
      throw error;
    }
    return this.toLabelSchema(await (this.getLabelSchemaRow(schemaId)));
  }

  async getLabelSchema(schemaId: string): Promise<MlflowLabelSchema> {
    return this.toLabelSchema(await (this.getLabelSchemaRow(schemaId)));
  }

  async getLabelSchemaByName(experimentId: string, name: string): Promise<MlflowLabelSchema> {
    const numericExperimentId = await (this.getActiveExperimentId(experimentId));
    const row = await (this.db.prepare("SELECT * FROM label_schemas WHERE experiment_id = ? AND name = ?")
      .get(numericExperimentId, name)) as LabelSchemaRow | undefined;
    if (row === undefined) throw missingResource("Label schema", `${experimentId}/${name}`);
    return this.toLabelSchema(row);
  }

  async listLabelSchemas(experimentId: string, options: ListLabelSchemasOptions = {}): Promise<{ label_schemas: MlflowLabelSchema[]; next_page_token?: string }> {
    const numericExperimentId = await (this.getActiveExperimentId(experimentId));
    await (this.ensureDefaultLabelSchema(numericExperimentId));
    const scope = scopeHash({ domain: "labelSchemas", experimentId: numericExperimentId });
    const offset = readOffset(options.pageToken, scope);
    const limit = pageLimit(options.maxResults, 100, 50_000);
    const rows = await (this.db.prepare(`
      SELECT * FROM label_schemas WHERE experiment_id = ?
      ORDER BY created_time DESC, schema_id ASC
      LIMIT ? OFFSET ?
    `).all(numericExperimentId, limit + 1, offset)) as LabelSchemaRow[];
    const hasMore = rows.length > limit;
    return {
      label_schemas: rows.slice(0, limit).map((row) => this.toLabelSchema(row)),
      ...(hasMore ? { next_page_token: writeOffset(offset + limit, scope) } : {}),
    };
  }

  async updateLabelSchema(schemaId: string, options: UpdateLabelSchemaOptions): Promise<MlflowLabelSchema> {
    const row = await (this.getLabelSchemaRow(schemaId));
    if (row.is_default) throw invalidParameter("The experiment's default question cannot be edited.");
    const updates: { name?: string; instruction?: string; enableComment?: boolean; input?: MlflowLabelSchemaInput } = {};
    if (options.name !== undefined) updates.name = validateLabelSchemaName(options.name, true);
    if (options.instruction !== undefined) updates.instruction = validateLabelSchemaInstruction(options.instruction) ?? "";
    if (options.enableComment !== undefined) {
      if (typeof options.enableComment !== "boolean") throw invalidParameter("Label schema 'enable_comment' must be a boolean.");
      updates.enableComment = options.enableComment;
    }
    if (options.input !== undefined) {
      updates.input = validateLabelSchemaInput(options.input);
      const existingInput = parseLabelSchemaInputJson(row.input_json);
      const existingVariant = Object.keys(existingInput)[0];
      const nextVariant = Object.keys(updates.input)[0];
      if (existingVariant !== nextVariant) throw invalidParameter("A label schema's input type cannot be changed after creation.");
      if (existingVariant === "categorical" && "categorical" in existingInput && "categorical" in updates.input) {
        const oldConfig = existingInput.categorical;
        const newConfig = updates.input.categorical;
        if ((oldConfig.multi_select ?? false) !== (newConfig.multi_select ?? false)) {
          throw invalidParameter("'InputCategorical.multi_select' cannot be changed after creation.");
        }
      }
    }

    const currentInput = parseLabelSchemaInputJson(row.input_json);
    const name = updates.name ?? row.name;
    const instruction = updates.instruction ?? row.instruction;
    const enableComment = updates.enableComment ?? (row.enable_comment !== 0);
    const input = updates.input ?? currentInput;
    try {
      await (this.db.prepare(`
        UPDATE label_schemas SET name = ?, instruction = ?, enable_comment = ?, input_json = ?, last_update_time = ?
        WHERE schema_id = ?
      `).run(name, instruction, enableComment ? 1 : 0, JSON.stringify(input), Date.now(), schemaId));
    } catch (error) {
      if (isUniqueConstraint(error)) throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, `Label schema with name '${name}' already exists for experiment '${row.experiment_id}'.`);
      throw error;
    }
    return this.toLabelSchema(await (this.getLabelSchemaRow(schemaId)));
  }

  async deleteLabelSchema(schemaId: string): Promise<void> {
    const row = await (this.db.prepare("SELECT * FROM label_schemas WHERE schema_id = ?").get(schemaId)) as LabelSchemaRow | undefined;
    if (row === undefined) return;
    if (row.is_default) throw invalidParameter("The experiment's default question cannot be deleted.");
    await (this.db.prepare("DELETE FROM label_schemas WHERE schema_id = ?").run(schemaId));
  }

  async createReviewQueue(options: CreateMlflowReviewQueueOptions, createdBy?: string): Promise<MlflowReviewQueue> {
    const normalized = validateReviewQueue(options.name, options.queueType, options.users ?? [], options.schemaIds ?? []);
    const queueId = `rq-${randomUUID().replaceAll("-", "")}`;
    const now = Date.now();
    try {
      const transaction = this.db.transaction(async () => {
        const experimentId = await (this.getActiveExperimentId(options.experimentId));
        await (this.validateReviewQueueSchemas(experimentId, normalized.schemaIds));
        await (this.db.prepare(`
          INSERT INTO review_queues (
            queue_id, experiment_id, name, name_key, queue_type, created_by,
            creation_time_ms, last_update_time_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          queueId,
          experimentId,
          normalized.name,
          normalized.name.toLowerCase(),
          normalized.queueType,
          createdBy ?? null,
          now,
          now,
        ));
        const insertUser = this.db.prepare("INSERT INTO review_queue_users (queue_id, user_id) VALUES (?, ?)");
        for (const user of normalized.users) await (insertUser.run(queueId, user));
        const insertSchema = this.db.prepare("INSERT INTO review_queue_label_schemas (queue_id, schema_id) VALUES (?, ?)");
        for (const schemaId of normalized.schemaIds) await (insertSchema.run(queueId, schemaId));
        return await (this.toReviewQueue(await (this.getReviewQueueRow(queueId))));
      });
      return await (transaction.immediate());
    } catch (error) {
      if (isUniqueConstraint(error)) {
        throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, `Review queue with name '${normalized.name}' already exists for experiment '${options.experimentId}'.`);
      }
      throw error;
    }
  }

  async getOrCreateUserReviewQueue(experimentId: string, user: string): Promise<MlflowReviewQueue> {
    const normalizedUser = normalizeReviewUser(user);
    try {
      return await (this.createReviewQueue({
        experimentId,
        name: normalizedUser,
        queueType: "USER",
        users: [normalizedUser],
      }, normalizedUser));
    } catch (error) {
      if (!(error instanceof MlflowServiceError) || error.errorCode !== "RESOURCE_ALREADY_EXISTS") throw error;
      const existing = await (this.getReviewQueueByName(experimentId, normalizedUser));
      if (existing.queue_type !== "USER") {
        throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, `A non-user review queue named '${normalizedUser}' already exists.`);
      }
      return existing;
    }
  }

  async getReviewQueue(queueId: string): Promise<MlflowReviewQueue> {
    return await (this.toReviewQueue(await (this.getReviewQueueRow(queueId))));
  }

  async getReviewQueueByName(experimentId: string, name: string): Promise<MlflowReviewQueue> {
    const numericExperimentId = await (this.getActiveExperimentId(experimentId));
    if (typeof name !== "string" || [...name.trim()].length === 0 || [...name.trim()].length > 250) {
      throw invalidParameter("name must contain 1 to 250 characters.");
    }
    const normalizedName = name.trim();
    const row = await (this.db.prepare(`
      SELECT * FROM review_queues WHERE experiment_id = ? AND name_key = ?
    `).get(numericExperimentId, normalizedName.toLowerCase())) as ReviewQueueRow | undefined;
    if (row === undefined) throw missingResource("Review queue", `${experimentId}/${normalizedName}`);
    return await (this.toReviewQueue(row));
  }

  async listReviewQueues(options: ListMlflowReviewQueuesOptions): Promise<{ review_queues: MlflowReviewQueue[]; next_page_token?: string }> {
    const experimentId = await (this.getActiveExperimentId(options.experimentId));
    const user = options.user === undefined ? undefined : normalizeReviewUser(options.user);
    const itemId = options.itemId === undefined ? undefined : normalizeReviewItemIds([options.itemId])[0]!;
    const scope = scopeHash({ domain: "reviewQueues", experimentId, user, itemId });
    const offset = readOffset(options.pageToken, scope);
    const limit = pageLimit(options.maxResults, 1000, 50_000);
    const filters = ["q.experiment_id = ?"];
    const parameters: Array<string | number> = [experimentId];
    if (user !== undefined) {
      filters.push("EXISTS (SELECT 1 FROM review_queue_users u WHERE u.queue_id = q.queue_id AND u.user_id = ?)");
      parameters.push(user);
    }
    if (itemId !== undefined) {
      filters.push("EXISTS (SELECT 1 FROM review_queue_items i WHERE i.queue_id = q.queue_id AND i.item_id = ?)");
      parameters.push(itemId);
    }
    const rows = await (this.db.prepare(`
      SELECT q.* FROM review_queues q WHERE ${filters.join(" AND ")}
      ORDER BY q.creation_time_ms DESC, q.queue_id ASC LIMIT ? OFFSET ?
    `).all(...parameters, limit + 1, offset)) as ReviewQueueRow[];
    const hasMore = rows.length > limit;
    return {
      review_queues: await Promise.all(rows.slice(0, limit).map(async (row) => await (this.toReviewQueue(row)))),
      ...(hasMore ? { next_page_token: writeOffset(offset + limit, scope) } : {}),
    };
  }

  async updateReviewQueue(queueId: string, options: UpdateMlflowReviewQueueOptions): Promise<MlflowReviewQueue> {
    const users = options.users === undefined ? undefined : normalizeReviewUsers(options.users);
    const schemaIds = options.schemaIds === undefined ? undefined : normalizeReviewSchemaIds(options.schemaIds);
    const requestedName = options.name === undefined ? undefined : normalizeReviewQueueName(options.name);
    const requestedOwner = options.newOwner === undefined ? undefined : normalizeReviewQueueOwner(options.newOwner);
    const now = Date.now();
    try {
      const transaction = this.db.transaction(async () => {
        const row = await (this.getReviewQueueRow(queueId));
        if (row.queue_type === "USER") throw invalidParameter("A user queue's name, users, schemas, and owner cannot be updated.");
        if (schemaIds !== undefined) {
          const itemCount = (await (this.db.prepare("SELECT COUNT(*) AS count FROM review_queue_items WHERE queue_id = ?")
            .get(queueId)) as { count: number }).count;
          if (itemCount > 0) throw invalidParameter("A review queue's questions are locked after items are assigned. Remove the items before changing its questions.");
          await (this.validateReviewQueueSchemas(row.experiment_id, schemaIds));
        }
        if (requestedName === undefined && requestedOwner === undefined && users === undefined && schemaIds === undefined) {
          return await (this.toReviewQueue(row));
        }
        const nextName = requestedName ?? row.name;
        const nextOwner = requestedOwner ?? row.created_by;
        await (this.db.prepare(`
          UPDATE review_queues SET name = ?, name_key = ?, created_by = ?, last_update_time_ms = ?
          WHERE queue_id = ?
        `).run(nextName, nextName.toLowerCase(), nextOwner, now, queueId));
        if (users !== undefined) {
          await (this.db.prepare("DELETE FROM review_queue_users WHERE queue_id = ?").run(queueId));
          const insert = this.db.prepare("INSERT INTO review_queue_users (queue_id, user_id) VALUES (?, ?)");
          for (const user of users) await (insert.run(queueId, user));
        }
        if (schemaIds !== undefined) {
          await (this.db.prepare("DELETE FROM review_queue_label_schemas WHERE queue_id = ?").run(queueId));
          const insert = this.db.prepare("INSERT INTO review_queue_label_schemas (queue_id, schema_id) VALUES (?, ?)");
          for (const schemaId of schemaIds) await (insert.run(queueId, schemaId));
        }
        return await (this.toReviewQueue(await (this.getReviewQueueRow(queueId))));
      });
      return await (transaction.immediate());
    } catch (error) {
      if (isUniqueConstraint(error) && requestedName !== undefined) {
        throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, `Review queue with name '${requestedName}' already exists.`);
      }
      throw error;
    }
  }

  async deleteReviewQueue(queueId: string): Promise<void> {
    await (this.db.prepare("DELETE FROM review_queues WHERE queue_id = ?").run(queueId));
  }

  async addItemsToReviewQueue(queueId: string, options: AddMlflowReviewQueueItemsOptions): Promise<MlflowReviewQueueItem[]> {
    const itemType = normalizeReviewItemType(options.itemType ?? "TRACE");
    const itemIds = normalizeReviewItemIds(options.itemIds);
    const transaction = this.db.transaction(async () => {
      const queue = await (this.getReviewQueueRow(queueId));
      const foundIds = new Set<string>();
      for (let offset = 0; offset < itemIds.length; offset += 500) {
        const batch = itemIds.slice(offset, offset + 500);
        const rows = await (this.db.prepare(`
          SELECT trace_id FROM traces WHERE experiment_id = ? AND trace_id IN (${batch.map(() => "?").join(", ")})
        `).all(queue.experiment_id, ...batch)) as Array<{ trace_id: string }>;
        for (const row of rows) foundIds.add(row.trace_id);
      }
      const missingIds = itemIds.filter((itemId) => !foundIds.has(itemId));
      if (missingIds.length > 0) {
        throw new MlflowServiceError("RESOURCE_DOES_NOT_EXIST", 404, `Trace(s) ${missingIds.join(", ")} do not exist in experiment '${queue.experiment_id}'.`);
      }
      const now = Date.now();
      const insert = this.db.prepare(`
        INSERT OR IGNORE INTO review_queue_items (
          queue_id, item_type, item_id, status, completed_by, completed_time_ms,
          creation_time_ms, last_update_time_ms
        ) VALUES (?, ?, ?, 'PENDING', NULL, NULL, ?, ?)
      `);
      for (const itemId of itemIds) await (insert.run(queueId, itemType, itemId, now, now));
      const items = await Promise.all(itemIds.map(async (itemId) => {
        const row = await (this.db.prepare("SELECT * FROM review_queue_items WHERE queue_id = ? AND item_id = ?")
          .get(queueId, itemId)) as ReviewQueueItemRow | undefined;
        return row === undefined ? [] : [this.toReviewQueueItem(row)];
      }));
      return items.flat();
    });
    return await (transaction.immediate());
  }

  async removeItemsFromReviewQueue(queueId: string, itemIdsValue: unknown): Promise<void> {
    const itemIds = normalizeReviewItemIds(itemIdsValue);
    await (this.getReviewQueueRow(queueId));
    const transaction = this.db.transaction(async () => {
      for (let offset = 0; offset < itemIds.length; offset += 500) {
        const batch = itemIds.slice(offset, offset + 500);
        await (this.db.prepare(`
          DELETE FROM review_queue_items WHERE queue_id = ? AND item_id IN (${batch.map(() => "?").join(", ")})
        `).run(queueId, ...batch));
      }
    });
    await (transaction.immediate());
  }

  async listReviewQueueItems(queueId: string, options: ListMlflowReviewQueueItemsOptions = {}): Promise<{
    items: MlflowReviewQueueItem[];
    next_page_token?: string;
  }> {
    await (this.getReviewQueueRow(queueId));
    const status = options.status === undefined ? undefined : normalizeReviewQueueStatus(options.status);
    const scope = scopeHash({ domain: "reviewQueueItems", queueId, status });
    const offset = readOffset(options.pageToken, scope);
    const limit = pageLimit(options.maxResults, 1000, 50_000);
    const rows = await (this.db.prepare(`
      SELECT * FROM review_queue_items WHERE queue_id = ?${status === undefined ? "" : " AND status = ?"}
      ORDER BY creation_time_ms DESC, item_id ASC LIMIT ? OFFSET ?
    `).all(...(status === undefined ? [queueId, limit + 1, offset] : [queueId, status, limit + 1, offset]))) as ReviewQueueItemRow[];
    const hasMore = rows.length > limit;
    return {
      items: rows.slice(0, limit).map((row) => this.toReviewQueueItem(row)),
      ...(hasMore ? { next_page_token: writeOffset(offset + limit, scope) } : {}),
    };
  }

  async setReviewQueueItemStatus(
    queueId: string,
    itemIdValue: string,
    statusValue: unknown,
    completedBy?: string,
  ): Promise<MlflowReviewQueueItem> {
    const status = normalizeReviewQueueStatus(statusValue);
    const itemId = normalizeReviewItemIds([itemIdValue])[0]!;
    const actor = completedBy === undefined ? undefined : normalizeReviewUser(completedBy, "completed_by");
    if (status === "PENDING" && actor !== undefined) throw invalidParameter("completed_by must be omitted when reopening an item to PENDING.");
    if (status !== "PENDING" && actor === undefined) throw invalidParameter("completed_by is required when setting a terminal status.");
    const transaction = this.db.transaction(async () => {
      await (this.getReviewQueueRow(queueId));
      const row = await (this.db.prepare("SELECT * FROM review_queue_items WHERE queue_id = ? AND item_id = ?")
        .get(queueId, itemId)) as ReviewQueueItemRow | undefined;
      if (row === undefined) throw missingResource("Review queue item", `${queueId}/${itemId}`);
      if (row.status === status) return this.toReviewQueueItem(row);
      const now = Date.now();
      await (this.db.prepare(`
        UPDATE review_queue_items
        SET status = ?, completed_by = ?, completed_time_ms = ?, last_update_time_ms = ?
        WHERE queue_id = ? AND item_id = ?
      `).run(status, status === "PENDING" ? null : actor, status === "PENDING" ? null : now, now, queueId, itemId));
      const updated = await (this.db.prepare("SELECT * FROM review_queue_items WHERE queue_id = ? AND item_id = ?")
        .get(queueId, itemId)) as ReviewQueueItemRow;
      return this.toReviewQueueItem(updated);
    });
    return await (transaction.immediate());
  }

  async createIssue(options: CreateMlflowIssueOptions): Promise<MlflowIssue> {
    const experimentId = await (this.getActiveExperimentId(options.experimentId));
    const name = validateIssueName(options.name);
    if (typeof options.description !== "string") throw invalidParameter("Issue description must be a string.");
    const status = validateIssueStatus(options.status ?? "pending");
    const severity = options.severity === undefined ? undefined : validateIssueSeverity(options.severity);
    const issueId = options.issueId === undefined ? `iss-${randomUUID().replaceAll("-", "")}` : validateIssueId(options.issueId);
    const categories = validateIssueCategories(options.categories);
    const rootCauses = validateIssueRootCauses(options.rootCauses);
    const metadata = validateIssueMetadata(options.metadata);
    const lastSeen = validateIssueTimestamp(options.lastSeenTimestamp);
    const createdBy = validateIssueActor(options.createdBy, "created_by");
    const sourceRunId = options.sourceRunId;
    if (sourceRunId !== undefined) {
      const run = await (this.getRunRow(sourceRunId));
      if (run.experiment_id !== experimentId) throw invalidParameter("An issue's source_run_id must belong to the same experiment.");
    }
    const now = Date.now();
    const transaction = this.db.transaction(async () => {
      await (this.db.prepare(`
        INSERT INTO issues (
          issue_id, experiment_id, name, description, status, severity, root_causes_json,
          source_run_id, categories_json, created_timestamp, last_updated_timestamp,
          created_by, last_seen_timestamp, last_updated_by, metadata_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        issueId,
        experimentId,
        name,
        options.description,
        status,
        severity ?? null,
        rootCauses.length === 0 ? null : JSON.stringify(rootCauses),
        sourceRunId ?? null,
        categories.length === 0 ? null : JSON.stringify(categories),
        now,
        now,
        createdBy ?? null,
        lastSeen ?? now,
        createdBy ?? null,
        metadata === undefined || Object.keys(metadata).length === 0 ? null : JSON.stringify(metadata),
      ));
      await (this.replaceIssueCategories(issueId, categories));
      return this.toMlflowIssue(await (this.getIssueRow(issueId)));
    });
    try {
      return await (transaction.immediate());
    } catch (error) {
      if (isUniqueConstraint(error) || isPrimaryKeyConstraint(error)) {
        throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, `Issue ID '${issueId}' already exists.`);
      }
      throw error;
    }
  }

  async getIssue(issueId: string): Promise<MlflowIssue> {
    return this.toMlflowIssue(await (this.getIssueRow(issueId)));
  }

  async updateIssue(issueId: string, options: UpdateMlflowIssueOptions): Promise<MlflowIssue> {
    const name = options.name === undefined ? undefined : validateIssueName(options.name);
    if (options.description !== undefined && typeof options.description !== "string") {
      throw invalidParameter("Issue description must be a string.");
    }
    const status = options.status === undefined ? undefined : validateIssueStatus(options.status);
    const severity = options.severity === undefined ? undefined : validateIssueSeverity(options.severity);
    const categories = options.categories === undefined ? undefined : validateIssueCategories(options.categories);
    const lastSeen = validateIssueTimestamp(options.lastSeenTimestamp);
    const actor = validateIssueActor(options.lastUpdatedBy, "last_updated_by");
    const metadata = validateIssueMetadata(options.metadata);
    const deleteMetadataKeys = validateIssueMetadataKeys(options.deleteMetadataKeys);
    if (metadata !== undefined && deleteMetadataKeys.some((key) => Object.hasOwn(metadata, key))) {
      throw invalidParameter("Cannot update and delete the same issue metadata key.");
    }
    const transaction = this.db.transaction(async () => {
      const row = await (this.getIssueRow(issueId));
      let nextMetadata: Record<string, string> | undefined;
      if (metadata !== undefined || deleteMetadataKeys.length > 0) {
        nextMetadata = row.metadata_json === null ? {} : parseIssueMetadata(row.metadata_json);
        nextMetadata = { ...nextMetadata, ...(metadata ?? {}) };
        for (const key of deleteMetadataKeys) delete nextMetadata[key];
        nextMetadata = validateIssueMetadata(nextMetadata) ?? {};
      }
      const nextLastSeen = lastSeen === undefined
        ? row.last_seen_timestamp
        : Math.max(row.last_seen_timestamp ?? row.created_timestamp, lastSeen);
      await (this.db.prepare(`
        UPDATE issues SET name = ?, description = ?, status = ?, severity = ?, categories_json = ?,
          last_seen_timestamp = ?, last_updated_by = ?, metadata_json = ?, last_updated_timestamp = ?
        WHERE issue_id = ?
      `).run(
        name ?? row.name,
        options.description ?? row.description,
        status ?? row.status,
        severity ?? row.severity,
        categories === undefined ? row.categories_json : categories.length === 0 ? null : JSON.stringify([...new Set(categories)]),
        nextLastSeen,
        actor ?? row.last_updated_by,
        nextMetadata === undefined ? row.metadata_json : JSON.stringify(nextMetadata),
        Date.now(),
        issueId,
      ));
      if (categories !== undefined) await (this.replaceIssueCategories(issueId, categories));
      return this.toMlflowIssue(await (this.getIssueRow(issueId)));
    });
    return await (transaction.immediate());
  }

  async searchIssues(options: SearchMlflowIssuesOptions = {}): Promise<{
    issues: MlflowIssue[];
    next_page_token?: string;
    total_count?: number;
  }> {
    const limit = pageLimit(options.maxResults, 100, 50_000);
    if (options.view !== undefined && options.view !== "basic" && options.view !== "full") {
      throw invalidParameter("Issue search view must be 'basic' or 'full'.");
    }
    const statuses = [...new Set(options.statuses ?? [])].map(validateIssueStatus);
    const severities = [...new Set(options.severities ?? [])].map(validateIssueSeverity);
    const categories = validateIssueCategories(options.categories);
    const orderBy = compileIssueOrderBy(options.orderBy);
    const where: string[] = [];
    const parameters: unknown[] = [];
    if (options.experimentId !== undefined) {
      const experimentId = parseNumericExperimentId(options.experimentId);
      where.push("i.experiment_id = ?");
      parameters.push(experimentId);
    }
    if (options.filterString !== undefined && options.filterString.length > 0) {
      const filter = compileIssueFilter(options.filterString);
      where.push(filter.sql);
      parameters.push(...filter.parameters);
    }
    if (options.name !== undefined) {
      if ([...options.name].length > 250) throw invalidParameter("Issue search name must be at most 250 characters.");
      where.push("LOWER(i.name) LIKE LOWER(?) ESCAPE '\\'");
      parameters.push(`%${escapeLike(options.name)}%`);
    }
    if (statuses.length > 0) {
      where.push(`i.status IN (${statuses.map(() => "?").join(", ")})`);
      parameters.push(...statuses);
    }
    if (severities.length > 0) {
      where.push(`i.severity IN (${severities.map(() => "?").join(", ")})`);
      parameters.push(...severities);
    }
    if (categories.length > 0) {
      const hashes = [...new Set(categories.map(issueCategoryHash))];
      where.push(`EXISTS (
        SELECT 1 FROM issue_categories ic
        WHERE ic.issue_id = i.issue_id AND ic.category_hash IN (${hashes.map(() => "?").join(", ")})
      )`);
      parameters.push(...hashes);
    }
    const whereSql = where.length === 0 ? "1 = 1" : where.join(" AND ");
    const traceCount = "(SELECT COUNT(DISTINCT ta.trace_id) FROM trace_assessments ta WHERE ta.assessment_name = i.issue_id AND ta.valid = 1 AND json_type(ta.assessment_json, '$.issue') = 'object')";
    const scope = scopeHash({ domain: "mlflowIssues", ...options, pageToken: undefined });
    const offset = readOffset(options.pageToken, scope);
    const totalCount = options.includeTotalCount
      ? (await (this.db.prepare(`SELECT COUNT(*) AS count FROM issues i WHERE ${whereSql}`).get(...parameters)) as { count: number }).count
      : undefined;
    const rows = await (this.db.prepare(`
      SELECT i.*${options.includeTraceCount ? `, ${traceCount} AS trace_count` : ""}
      FROM issues i WHERE ${whereSql}
      ORDER BY ${orderBy.length > 0
        ? `${orderBy.join(", ")}, i.issue_id DESC`
        : `CASE i.severity WHEN 'not_an_issue' THEN 0 WHEN 'low' THEN 1 WHEN 'medium' THEN 2 WHEN 'high' THEN 3 ELSE -1 END DESC${options.includeTraceCount ? `, ${traceCount} DESC` : ""}, i.created_timestamp DESC, i.issue_id DESC`}
      LIMIT ? OFFSET ?
    `).all(...parameters, limit + 1, offset)) as IssueRow[];
    const hasMore = rows.length > limit;
    return {
      issues: rows.slice(0, limit).map((row) => this.toMlflowIssue(row, options.view === "basic")),
      ...(hasMore ? { next_page_token: writeOffset(offset + limit, scope) } : {}),
      ...(totalCount === undefined ? {} : { total_count: totalCount }),
    };
  }

  async createIssueDetectionSchedule(options: CreateMlflowIssueDetectionScheduleOptions): Promise<MlflowIssueDetectionSchedule> {
    const experiment = await (this.getExperimentRow(options.experimentId));
    if (experiment.lifecycle_stage !== "active") {
      throw new MlflowServiceError("INVALID_STATE", 400, "Issue detection schedules require an active experiment.");
    }
    const model = validateIssueDetectionModel(options.model);
    const filterString = validateIssueDetectionFilter(options.filterString);
    const intervalSeconds = validateIssueDetectionScheduleInterval(options.intervalSeconds);
    const now = Date.now();
    const scheduleId = randomUUID();
    await (this.db.prepare(`
      INSERT INTO issue_detection_schedules (
        schedule_id, experiment_id, model, filter_string, interval_seconds, enabled,
        next_run_time_ms, last_run_time_ms, last_error_message, creation_timestamp_ms, last_update_timestamp_ms
      ) VALUES (?, ?, ?, ?, ?, 1, ?, NULL, NULL, ?, ?)
    `).run(scheduleId, experiment.experiment_id, model, filterString ?? null, intervalSeconds,
      now + intervalSeconds * 1000, now, now));
    return await this.getIssueDetectionSchedule(scheduleId);
  }

  async getIssueDetectionSchedule(scheduleId: string): Promise<MlflowIssueDetectionSchedule> {
    return toIssueDetectionSchedule(await this.getIssueDetectionScheduleRow(scheduleId));
  }

  async listIssueDetectionSchedules(experimentId: string): Promise<MlflowIssueDetectionSchedule[]> {
    const experiment = await (this.getExperimentRow(experimentId));
    const rows = await (this.db.prepare(`
      SELECT * FROM issue_detection_schedules WHERE experiment_id = ?
      ORDER BY creation_timestamp_ms DESC, schedule_id DESC
    `).all(experiment.experiment_id)) as IssueDetectionScheduleRow[];
    return rows.map(toIssueDetectionSchedule);
  }

  async updateIssueDetectionSchedule(
    scheduleId: string,
    options: UpdateMlflowIssueDetectionScheduleOptions,
  ): Promise<MlflowIssueDetectionSchedule> {
    const row = await this.getIssueDetectionScheduleRow(scheduleId);
    const current = toIssueDetectionSchedule(row);
    const assignments: string[] = [];
    const values: Array<string | number | null> = [];
    const now = Date.now();
    const intervalSeconds = options.intervalSeconds === undefined
      ? current.interval_seconds
      : validateIssueDetectionScheduleInterval(options.intervalSeconds);
    const enabled = options.enabled ?? current.enabled;

    if (options.enabled !== undefined && typeof options.enabled !== "boolean") {
      throw invalidParameter("enabled must be a boolean.");
    }
    if (intervalSeconds !== current.interval_seconds) {
      assignments.push("interval_seconds = ?");
      values.push(intervalSeconds);
    }
    if (options.model !== undefined) {
      const model = validateIssueDetectionModel(options.model);
      if (model !== current.model) {
        assignments.push("model = ?");
        values.push(model);
      }
    }
    if (options.filterString !== undefined) {
      const filterString = options.filterString === null ? undefined : validateIssueDetectionFilter(options.filterString);
      const normalizedFilter = filterString ?? null;
      if (normalizedFilter !== row.filter_string) {
        assignments.push("filter_string = ?");
        values.push(normalizedFilter);
      }
    }
    if (enabled !== current.enabled) {
      assignments.push("enabled = ?");
      values.push(enabled ? 1 : 0);
    }
    if (assignments.length === 0) return current;

    const resetNextRun = enabled && (intervalSeconds !== current.interval_seconds || (options.enabled === true && !current.enabled));
    if (resetNextRun) {
      assignments.push("next_run_time_ms = ?");
      values.push(now + intervalSeconds * 1000);
    }
    assignments.push("last_update_timestamp_ms = ?");
    values.push(now);
    values.push(scheduleId);
    await (this.db.prepare(`UPDATE issue_detection_schedules SET ${assignments.join(", ")} WHERE schedule_id = ?`).run(...values));
    return await this.getIssueDetectionSchedule(scheduleId);
  }

  async deleteIssueDetectionSchedule(scheduleId: string): Promise<void> {
    await this.getIssueDetectionScheduleRow(scheduleId);
    await (this.db.prepare("DELETE FROM issue_detection_schedules WHERE schedule_id = ?").run(scheduleId));
  }

  async recordIssueDetectionScheduleError(
    scheduleId: string,
    error: unknown,
    expectedLastRunTimeMs?: number,
  ): Promise<void> {
    const message = validateIssueDetectionError(error instanceof Error ? error.message : error);
    if (expectedLastRunTimeMs === undefined) await this.getIssueDetectionScheduleRow(scheduleId);
    await (this.db.prepare(`
      UPDATE issue_detection_schedules SET last_error_message = ?, last_update_timestamp_ms = ?
      WHERE schedule_id = ?${expectedLastRunTimeMs === undefined ? "" : " AND last_run_time_ms = ?"}
    `).run(message, Date.now(), scheduleId, ...(expectedLastRunTimeMs === undefined ? [] : [expectedLastRunTimeMs])));
  }

  async claimDueIssueDetectionSchedules(now = Date.now()): Promise<ClaimedIssueDetectionSchedule[]> {
    const transaction = this.db.transaction(async () => {
      const rows = await (this.db.prepare(`
        SELECT * FROM issue_detection_schedules
        WHERE enabled = 1 AND next_run_time_ms <= ?
        ORDER BY next_run_time_ms, schedule_id LIMIT 100
      `).all(now)) as IssueDetectionScheduleRow[];
      const claimed: ClaimedIssueDetectionSchedule[] = [];
      for (const row of rows) {
        const scheduledTime = Number(row.next_run_time_ms);
        const intervalMs = Number(row.interval_seconds) * 1000;
        const elapsedIntervals = Math.floor(Math.max(0, now - scheduledTime) / intervalMs) + 1;
        const nextRunTime = scheduledTime + elapsedIntervals * intervalMs;
        const result = await (this.db.prepare(`
          UPDATE issue_detection_schedules
          SET next_run_time_ms = ?, last_run_time_ms = ?, last_error_message = NULL, last_update_timestamp_ms = ?
          WHERE schedule_id = ? AND enabled = 1 AND next_run_time_ms = ?
        `).run(nextRunTime, now, now, row.schedule_id, scheduledTime));
        if (result.changes !== 1) continue;
        claimed.push({
          schedule: toIssueDetectionSchedule({ ...row, next_run_time_ms: nextRunTime, last_run_time_ms: now, last_update_timestamp_ms: now }),
          scheduledTime,
        });
      }
      return claimed;
    });
    return await transaction.immediate();
  }

  async createIssueDetectionRun(options: CreateIssueDetectionRunOptions): Promise<CreateIssueDetectionRunResult> {
    const experiment = await (this.getExperimentRow(options.experimentId));
    if (experiment.lifecycle_stage !== "active") {
      throw new MlflowServiceError("INVALID_STATE", 400, "Issue detection runs can be created only in active experiments.");
    }
    const model = validateIssueDetectionModel(options.model);
    const filterString = validateIssueDetectionFilter(options.filterString);
    const traceIds = validateIssueDetectionTraceIds(options.traceIds);
    if (filterString !== undefined && traceIds.length > 0) {
      throw invalidParameter("Set at most one of 'filter_string' and 'trace_ids'.");
    }
    const token = validateIssueDetectionIdempotencyToken(options.idempotencyToken);
    const idempotencyKey = token === undefined
      ? undefined
      : createHash("sha256").update(token).digest("hex");
    const startTime = Date.now();
    const transaction = this.db.transaction(async () => {
      if (options.uiCategories !== undefined || options.exclusive === true) {
        if (this.db.dialect !== "sqlite") {
          await this.db.prepare("SELECT experiment_id FROM experiments WHERE experiment_id = ? FOR UPDATE").get(experiment.experiment_id);
        }
        const running = await this.db.prepare(
          "SELECT run_id FROM issue_detection_runs WHERE experiment_id = ? AND status = 'running' LIMIT 1",
        ).get(experiment.experiment_id) as { run_id: string } | undefined;
        if (running !== undefined) {
          throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, "Issue detection is already running for this experiment.");
        }
      }
      if (idempotencyKey !== undefined) {
        const previous = await (this.db.prepare(`
          SELECT run_id FROM issue_detection_runs WHERE experiment_id = ? AND idempotency_key = ?
        `).get(experiment.experiment_id, idempotencyKey)) as { run_id: string } | undefined;
        if (previous !== undefined) {
          return { issueDetectionRun: await (this.getIssueDetectionRun(previous.run_id)), created: false };
        }
      }

      const runId = randomUUID().replaceAll("-", "");
      const artifactUri = appendArtifactUri(experiment.artifact_location, `${runId}/artifacts`);
      await (this.db.prepare(`
        INSERT INTO runs (run_id, experiment_id, run_name, user_id, status, start_time, artifact_uri, lifecycle_stage)
        VALUES (?, ?, ?, ?, 'RUNNING', ?, ?, 'active')
      `).run(runId, experiment.experiment_id, "Issue detection", "", startTime, artifactUri));
      await (this.setRunTags(runId, [
        { key: "mlflow.runType", value: "issue_detection" },
        { key: "model", value: model },
        ...(traceIds.length === 0 ? [] : [{ key: "total_traces", value: String(traceIds.length) }]),
        ...(idempotencyKey === undefined ? [] : [{ key: "mlflow.issueDetection.idempotencyKey", value: idempotencyKey }]),
        ...(options.uiCategories === undefined ? [] : [
          { key: "categories", value: options.uiCategories.join(",") },
          { key: "mlflow.issueDetection.jobId", value: "issue_" + runId },
        ]),
      ]));
      await (this.db.prepare(`
        INSERT INTO issue_detection_runs (
          run_id, experiment_id, model, filter_string, trace_ids_json, idempotency_key,
          status, start_time, end_time, error_message, owner_id, lease_until
        ) VALUES (?, ?, ?, ?, ?, ?, 'running', ?, NULL, NULL, ?, ?)
      `).run(
        runId,
        experiment.experiment_id,
        model,
        filterString ?? null,
        traceIds.length === 0 ? null : JSON.stringify(traceIds),
        idempotencyKey ?? null,
        startTime,
        options.ownerId,
        options.leaseUntil,
      ));
      return { issueDetectionRun: await (this.getIssueDetectionRun(runId)), created: true };
    });
    try {
      return await (transaction.immediate());
    } catch (error) {
      if (idempotencyKey !== undefined && isUniqueConstraint(error)) {
        const previous = await (this.db.prepare(`
          SELECT run_id FROM issue_detection_runs WHERE experiment_id = ? AND idempotency_key = ?
        `).get(experiment.experiment_id, idempotencyKey)) as { run_id: string } | undefined;
        if (previous !== undefined) return { issueDetectionRun: await (this.getIssueDetectionRun(previous.run_id)), created: false };
      }
      throw error;
    }
  }

  async getIssueDetectionRun(runId: string): Promise<MlflowIssueDetectionRun> {
    return toIssueDetectionRun(await (this.getIssueDetectionRunRow(runId)));
  }

  async cancelIssueDetectionRun(runId: string): Promise<MlflowIssueDetectionRun> {
    return await (this.finishIssueDetectionRun(runId, "canceled"));
  }

  async finishIssueDetectionRun(
    runId: string,
    status: Exclude<MlflowIssueDetectionStatus, "running">,
    errorMessage?: string,
  ): Promise<MlflowIssueDetectionRun> {
    const message = status === "failed" ? validateIssueDetectionError(errorMessage) : undefined;
    const transaction = this.db.transaction(async () => {
      const current = await (this.getIssueDetectionRunRow(runId));
      if (current.status !== "running") return toIssueDetectionRun(current);
      const endTime = Date.now();
      await (this.db.prepare(`
        UPDATE issue_detection_runs SET status = ?, end_time = ?, error_message = ? WHERE run_id = ?
      `).run(status, endTime, message ?? null, runId));
      const runStatus = status === "succeeded" ? "FINISHED" : status === "failed" ? "FAILED" : "KILLED";
      await (this.db.prepare("UPDATE runs SET status = ?, end_time = ? WHERE run_id = ?").run(runStatus, endTime, runId));
      if (message !== undefined) {
        await (this.setRunTags(runId, [{ key: "mlflow.issueDetection.error", value: message }]));
      }
      return await (this.getIssueDetectionRun(runId));
    });
    return await (transaction.immediate());
  }

  async renewIssueDetectionLeases(ownerId: string, leaseMs: number): Promise<Set<string>> {
    const now = Date.now();
    await this.db.prepare(
      "UPDATE issue_detection_runs SET lease_until = ? WHERE owner_id = ? AND status = 'running' AND lease_until >= ?",
    ).run(now + leaseMs, ownerId, now);
    const rows = await this.db.prepare(
      "SELECT run_id FROM issue_detection_runs WHERE owner_id = ? AND status = 'running' AND lease_until >= ?",
    ).all(ownerId, now) as Array<{ run_id: string }>;
    return new Set(rows.map((row) => row.run_id));
  }

  async ownsIssueDetectionRun(runId: string, ownerId: string): Promise<boolean> {
    const row = await this.db.prepare(
      "SELECT run_id FROM issue_detection_runs WHERE run_id = ? AND owner_id = ? AND status = 'running' AND lease_until >= ?",
    ).get(runId, ownerId, Date.now());
    return row !== undefined;
  }

  async failInterruptedIssueDetectionRuns(runId?: string): Promise<void> {
    const message = "The server restarted before issue detection completed.";
    const endTime = Date.now();
    const rows = await this.db.prepare(`
      SELECT run_id FROM issue_detection_runs WHERE status = 'running'
        AND (lease_until IS NULL OR lease_until < ?)${runId === undefined ? "" : " AND run_id = ?"}
    `).all(...(runId === undefined ? [endTime] : [endTime, runId])) as Array<{ run_id: string }>;
    if (rows.length === 0) return;
    const transaction = this.db.transaction(async () => {
      for (const row of rows) {
        const changed = await this.db.prepare(`
          UPDATE issue_detection_runs SET status = 'failed', end_time = ?, error_message = ?
          WHERE run_id = ? AND status = 'running' AND (lease_until IS NULL OR lease_until < ?)
        `).run(endTime, message, row.run_id, endTime);
        if (changed.changes !== 1) continue;
        await (this.db.prepare("UPDATE runs SET status = 'FAILED', end_time = ? WHERE run_id = ?").run(endTime, row.run_id));
        await (this.setRunTags(row.run_id, [{ key: "mlflow.issueDetection.error", value: message }]));
      }
    });
    await (transaction.immediate());
  }

  async searchExperiments(options: SearchOptions = {}): Promise<{ experiments: Experiment[]; next_page_token?: string }> {
    const filter = compileFilter("experiment", options.filter);
    const order = compileOrderBy("experiment", options.orderBy, "e.creation_time DESC, e.experiment_id ASC");
    const includesExperimentId = options.orderBy?.some((entry) =>
      /^(?:attributes\s*\.\s*)?(?:"experiment_id"|`experiment_id`|experiment_id)(?:\s+(?:ASC|DESC))?$/i.test(entry.trim())
    ) ?? false;
    const tieBreakers = options.orderBy === undefined || options.orderBy.length === 0 || includesExperimentId
      ? ""
      : ", e.experiment_id DESC";
    const view = viewPredicate("e.lifecycle_stage", options.viewType);
    const whereSql = `${filter.sql} AND ${view.sql}`;
    const params = [...filter.parameters, ...view.parameters];
    const scope = scopeHash({ domain: "experiment", filter: options.filter, order: options.orderBy, view: options.viewType });
    const offset = readOffset(options.pageToken, scope);
    const limit = pageLimit(options.maxResults, 1000, 50_000);
    const rows = await (this.db.prepare(`
      SELECT e.* FROM experiments e WHERE ${whereSql}
      ORDER BY ${order.sql}${tieBreakers} LIMIT ? OFFSET ?
    `).all(...params, ...order.parameters, limit + 1, offset)) as ExperimentRow[];
    const hasMore = rows.length > limit;
    const items = await Promise.all(rows.slice(0, limit).map(async (row) => await (this.toExperiment(row))));
    const result: { experiments: Experiment[]; next_page_token?: string } = { experiments: items };
    if (hasMore) result.next_page_token = writeOffset(offset + limit, scope);
    return result;
  }

  async updateExperiment(experimentId: string, newName?: string): Promise<void> {
    const row = await (this.getExperimentRow(experimentId));
    if (newName === undefined) return;
    if (newName.trim().length === 0) throw invalidParameter("Experiment name must not be empty.");
    assertBatchStringLength(newName, 500, "Experiment name");
    try {
      const result = await (this.db.prepare("UPDATE experiments SET name = ?, last_update_time = ? WHERE experiment_id = ?")
        .run(newName, Date.now(), row.experiment_id));
      if (result.changes === 0) throw missingResource("Experiment", experimentId);
    } catch (error) {
      if (isUniqueConstraint(error)) throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, `Experiment '${newName}' already exists.`);
      throw error;
    }
  }

  async deleteExperiment(experimentId: string): Promise<void> {
    const row = await (this.getExperimentRow(experimentId));
    const now = Date.now();
    const transaction = this.db.transaction(async () => {
      await (this.db.prepare(`
        UPDATE experiments SET lifecycle_stage = 'deleted',
          last_update_time = CASE WHEN lifecycle_stage = 'active' THEN ? ELSE last_update_time END
        WHERE experiment_id = ?
      `)
        .run(now, row.experiment_id));
      await (this.db.prepare(`
        UPDATE runs SET lifecycle_stage = 'deleted',
          deleted_time = CASE WHEN lifecycle_stage = 'active' THEN ? ELSE deleted_time END
        WHERE experiment_id = ?
      `).run(now, row.experiment_id));
    });
    await (transaction());
  }

  async restoreExperiment(experimentId: string): Promise<void> {
    const row = await (this.getExperimentRow(experimentId));
    const now = Date.now();
    const transaction = this.db.transaction(async () => {
      await (this.db.prepare("UPDATE experiments SET lifecycle_stage = 'active', last_update_time = ? WHERE experiment_id = ?")
        .run(now, row.experiment_id));
      await (this.db.prepare("UPDATE runs SET lifecycle_stage = 'active', deleted_time = NULL WHERE experiment_id = ?").run(row.experiment_id));
    });
    await (transaction());
  }

  async garbageCollect(options: MlflowGarbageCollectionOptions = {}): Promise<MlflowGarbageCollectionResult> {
    await this.ready;
    const olderThan = options.olderThan;
    if (olderThan !== undefined && (!Number.isSafeInteger(olderThan) || olderThan < 0)) {
      throw invalidParameter("Garbage collection cutoff must be a non-negative timestamp in milliseconds.");
    }
    const runIds = normalizeGarbageCollectionIds(options.runIds, "run_ids");
    const experimentIds = normalizeGarbageCollectionIds(options.experimentIds, "experiment_ids");
    const loggedModelIds = normalizeGarbageCollectionIds(options.loggedModelIds, "logged_model_ids");
    const jobIds = normalizeGarbageCollectionIds(options.jobIds, "job_ids");
    const result: MlflowGarbageCollectionResult = {
      runsDeleted: 0,
      experimentsDeleted: 0,
      loggedModelsDeleted: 0,
      jobsDeleted: 0,
    };

    const experiments = await this.findGarbageCollectionIds(
      "experiments", "experiment_id", experimentIds, "last_update_time", olderThan,
    );
    for (const experimentId of experiments) {
      const deleted = await this.garbageCollectExperiment(experimentId, olderThan);
      if (deleted !== undefined) {
        result.runsDeleted += deleted.runsDeleted;
        result.loggedModelsDeleted += deleted.loggedModelsDeleted;
        result.experimentsDeleted += 1;
      }
    }

    const runs = await this.findGarbageCollectionIds("runs", "run_id", runIds, "deleted_time", olderThan);
    for (const runId of runs) {
      if (await this.garbageCollectRun(runId, olderThan)) result.runsDeleted += 1;
    }

    const loggedModels = await this.findGarbageCollectionIds(
      "logged_models", "model_id", loggedModelIds, "last_updated_timestamp_ms", olderThan,
    );
    for (const modelId of loggedModels) {
      if (await this.garbageCollectLoggedModel(modelId, olderThan)) result.loggedModelsDeleted += 1;
    }

    if (options.jobs === true || jobIds !== undefined) {
      result.jobsDeleted = await this.garbageCollectPromptOptimizationJobs(jobIds, olderThan);
    }

    return result;
  }

  async setExperimentTag(experimentId: string, key: string, value: string): Promise<void> {
    await (this.getExperimentRow(experimentId));
    assertMlflowName(key, "Experiment tag key");
    assertBatchStringLength(key, 250, "Experiment tag key");
    assertBatchStringLength(value, 20_000, "Experiment tag value");
    validateTraceArchivalExperimentTag(key, value);
    const customViewPrefix = "mlflow.customView.view.";
    if (key.startsWith(customViewPrefix)) {
      const existing = await (this.db.prepare("SELECT 1 FROM experiment_tags WHERE experiment_id = ? AND key = ?")
        .get(experimentId, key));
      if (!existing) {
        const tags = await (this.db.prepare("SELECT key FROM experiment_tags WHERE experiment_id = ?")
          .all(experimentId)) as Array<{ key: string }>;
        const count = tags.filter((tag) => tag.key.startsWith(customViewPrefix)).length;
        if (count >= 50) throw invalidParameter("An experiment can have at most 50 custom trace views.");
      }
    }
    await (this.db.prepare(`
      INSERT INTO experiment_tags (experiment_id, key, value) VALUES (?, ?, ?)
      ON CONFLICT(experiment_id, key) DO UPDATE SET value = excluded.value
    `).run(experimentId, key, value));
  }

  async deleteExperimentTag(experimentId: string, key: string): Promise<void> {
    await (this.getExperimentRow(experimentId));
    assertMlflowName(key, "Experiment tag key");
    assertBatchStringLength(key, 250, "Experiment tag key");
    const result = await (this.db.prepare("DELETE FROM experiment_tags WHERE experiment_id = ? AND key = ?").run(experimentId, key));
    if (result.changes === 0) throw missingResource("Experiment tag", key);
  }

  async listTaggedIssueScheduleExperiments(): Promise<Experiment[]> {
    const rows = await this.db.prepare(
      "SELECT e.experiment_id FROM experiments e JOIN experiment_tags t ON t.experiment_id = e.experiment_id WHERE e.lifecycle_stage = 'active' AND t.key = ?",
    ).all(issueScheduleTag) as Array<{ experiment_id: number | string }>;
    const experiments: Experiment[] = [];
    for (let offset = 0; offset < rows.length; offset += 25) {
      experiments.push(...await Promise.all(rows.slice(offset, offset + 25).map((row) => this.getExperiment(String(row.experiment_id)))));
    }
    return experiments;
  }

  async setIssueScheduleAuthorization(experimentId: string, schedule: string, principal: string): Promise<void> {
    const hash = createHash("sha256").update(schedule).digest("hex");
    await this.db.prepare(`
      INSERT INTO issue_schedule_authorizations (experiment_id, schedule_hash, principal_json) VALUES (?, ?, ?)
      ON CONFLICT(experiment_id) DO UPDATE SET schedule_hash = excluded.schedule_hash, principal_json = excluded.principal_json
    `).run(experimentId, hash, principal);
  }

  async getIssueScheduleAuthorization(experimentId: string, schedule: string): Promise<string | undefined> {
    const hash = createHash("sha256").update(schedule).digest("hex");
    const row = await this.db.prepare(
      "SELECT principal_json FROM issue_schedule_authorizations WHERE experiment_id = ? AND schedule_hash = ?",
    ).get(experimentId, hash) as { principal_json: string } | undefined;
    return row?.principal_json;
  }

  async compareIssueScheduleState(experimentId: string, schedule: string, expected: string | undefined, next: string): Promise<boolean> {
    const transaction = this.db.transaction(async () => {
      const lock = this.db.dialect === "sqlite" ? "" : " FOR UPDATE";
      const rows = await this.db.prepare(
        "SELECT key, value FROM experiment_tags WHERE experiment_id = ? AND key IN (?, ?)" + lock,
      ).all(experimentId, issueScheduleTag, issueScheduleStateTag) as Array<{ key: string; value: string }>;
      const tags = new Map(rows.map((row) => [row.key, row.value]));
      if (tags.get(issueScheduleTag) !== schedule || tags.get(issueScheduleStateTag) !== expected) return false;
      await this.setExperimentTag(experimentId, issueScheduleStateTag, next);
      return true;
    });
    return transaction.immediate();
  }

  async advanceIssueScheduleCheckpoint(experimentId: string, time: number, traceId: string, runId: string): Promise<void> {
    const transaction = this.db.transaction(async () => {
      const lock = this.db.dialect === "sqlite" ? "" : " FOR UPDATE";
      await this.db.prepare("SELECT experiment_id FROM experiments WHERE experiment_id = ?" + lock).get(experimentId);
      const experiment = await this.getExperiment(experimentId);
      const raw = experiment.tags?.find((tag) => tag.key === issueCheckpointTag)?.value;
      let previous = 0;
      try {
        const parsed = JSON.parse(raw ?? "null") as { version?: unknown; lastScannedTraceTimeMs?: unknown } | null;
        if (parsed?.version === 1 && Number.isSafeInteger(parsed.lastScannedTraceTimeMs)) previous = Number(parsed.lastScannedTraceTimeMs);
      } catch { /* An unreadable checkpoint is replaced by the successful run. */ }
      if (time <= previous) return;
      await this.setExperimentTag(experimentId, issueCheckpointTag, JSON.stringify({
        version: 1, lastScannedTraceTimeMs: time, lastScannedTraceId: traceId, lastRunUuid: runId, updatedAtMs: Date.now(),
      }));
    });
    await transaction.immediate();
  }

  async createRun(experimentId: string, options: { runName?: string; userId?: string; startTime?: number; tags?: RunTag[] } = {}): Promise<Run> {
    const experiment = await (this.getExperimentRow(experimentId));
    if (experiment.lifecycle_stage !== "active") throw new MlflowServiceError("INVALID_STATE", 400, "Runs can be created only in active experiments.");
    const requestedTags = options.tags ?? [];
    const runNameTag = [...requestedTags].reverse().find((tag) => tag.key === MLFLOW_RUN_NAME_TAG)?.value;
    if (options.runName && runNameTag && options.runName !== runNameTag) {
      throw invalidParameter("Both 'run_name' and the 'mlflow.runName' tag are set to different values.");
    }
    const runName = options.runName || runNameTag || generateRunName();
    assertBatchStringLength(runName, MAX_RUN_NAME_LENGTH, "Run name");
    const tags = runNameTag
      ? requestedTags
      : [...requestedTags.filter((tag) => tag.key !== MLFLOW_RUN_NAME_TAG), { key: MLFLOW_RUN_NAME_TAG, value: runName }];
    const tagValue = (key: string): string | undefined => [...requestedTags].reverse().find((tag) => tag.key === key)?.value;
    const sourceType = tagValue("mlflow.source.type") ?? "LOCAL";
    const sourceName = tagValue("mlflow.source.name") ?? "";
    const entryPointName = tagValue("mlflow.project.entryPoint") ?? "";
    const sourceVersion = tagValue("mlflow.source.git.commit") ?? "";
    assertBatchStringLength(sourceType, 500, "Run source type");
    assertBatchStringLength(sourceName, 500, "Run source name");
    assertBatchStringLength(entryPointName, 500, "Run entry point");
    assertBatchStringLength(sourceVersion, 500, "Run source version");
    const runId = randomUUID().replaceAll("-", "");
    const startTime = options.startTime ?? Date.now();
    const artifactUri = appendArtifactUri(experiment.artifact_location, `${runId}/artifacts`);
    const transaction = this.db.transaction(async () => {
      await (this.db.prepare(`
        INSERT INTO runs (
          run_id, experiment_id, run_name, source_type, source_name, entry_point_name, user_id,
          status, start_time, source_version, artifact_uri, lifecycle_stage
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'RUNNING', ?, ?, ?, 'active')
      `).run(
        runId,
        experiment.experiment_id,
        runName,
        sourceType,
        sourceName,
        entryPointName,
        options.userId ?? "",
        startTime,
        sourceVersion,
        artifactUri,
      ));
      await (this.setRunTags(runId, tags));
    });
    await (transaction());
    return await (this.getRun(runId));
  }

  async getRun(runId: string): Promise<Run> {
    const row = await (this.getRunRow(runId));
    return await (this.toRun(row));
  }

  private async updateRunIO(
    runId: string,
    column: "inputs_json" | "outputs_json",
    merge: (previous: string | undefined) => string,
  ): Promise<void> {
    await this.db.transaction(async () => {
      // Lock the parent run even on the first write, when no run_io row exists yet.
      if (this.db.dialect !== "sqlite") {
        await this.db.prepare("SELECT run_id FROM runs WHERE run_id = ? FOR UPDATE").get(runId);
      }
      await this.ensureRunWritable(runId);
      const existing = await this.db.prepare(`SELECT ${column} AS payload FROM run_io WHERE run_id = ?`)
        .get<{ payload: string }>(runId);
      const updated = merge(existing?.payload);
      await this.db.prepare(`
        INSERT INTO run_io (run_id, inputs_json, outputs_json) VALUES (?, ?, ?)
        ON CONFLICT(run_id) DO UPDATE SET ${column} = excluded.${column}
      `).run(
        runId,
        column === "inputs_json" ? updated : JSON.stringify({ dataset_inputs: [], model_inputs: [] }),
        column === "outputs_json" ? updated : JSON.stringify({ model_outputs: [] }),
      );
    })();
  }

  async logInputs(runId: string, datasets: DatasetInput[], models: ModelInput[]): Promise<void> {
    await this.updateRunIO(runId, "inputs_json", (previous) => {
      const current: RunInputs = previous === undefined
        ? { dataset_inputs: [], model_inputs: [] }
        : JSON.parse(previous) as RunInputs;
      const datasetKeys = new Set(current.dataset_inputs.map((input) => `${input.dataset.name}\0${input.dataset.digest}`));
      for (const input of datasets) {
        if (input.dataset.name.length === 0 || input.dataset.digest.length === 0 || input.dataset.source_type.length === 0 || input.dataset.source.length === 0) {
          throw invalidParameter("Dataset inputs require name, digest, source_type, and source.");
        }
        const key = `${input.dataset.name}\0${input.dataset.digest}`;
        if (datasetKeys.has(key)) continue;
        datasetKeys.add(key);
        current.dataset_inputs.push(input);
      }
      const modelKeys = new Set(current.model_inputs.map((input) => input.model_id));
      for (const input of models) {
        if (input.model_id.length === 0) throw invalidParameter("Model inputs require a model_id.");
        if (modelKeys.has(input.model_id)) continue;
        modelKeys.add(input.model_id);
        current.model_inputs.push(input);
      }
      return JSON.stringify(current);
    });
  }

  async searchDatasets(experimentIds: string[]): Promise<DatasetSummary[]> {
    if (experimentIds.length === 0) throw invalidParameter("At least one experiment_id must be provided.");
    if (experimentIds.length > 20) throw invalidParameter("At most 20 experiment_ids may be provided.");
    const uniqueExperimentIds = [...new Set(experimentIds)];
    const rows = await (this.db.prepare(`
      SELECT r.experiment_id, rio.inputs_json
      FROM run_io rio JOIN runs r ON r.run_id = rio.run_id
      WHERE r.experiment_id IN (${uniqueExperimentIds.map(() => "?").join(", ")})
      ORDER BY r.experiment_id, r.start_time DESC, r.run_id
    `).all(...uniqueExperimentIds)) as Array<{ experiment_id: number; inputs_json: string }>;
    const summaries = new Map<string, DatasetSummary>();
    for (const row of rows) {
      const inputs = JSON.parse(row.inputs_json) as unknown;
      if (!isPlainRecord(inputs) || !Array.isArray(inputs.dataset_inputs)) continue;
      for (const entry of inputs.dataset_inputs) {
        if (!isPlainRecord(entry) || !isPlainRecord(entry.dataset)) continue;
        const name = entry.dataset.name;
        const digest = entry.dataset.digest;
        if (typeof name !== "string" || typeof digest !== "string") continue;
        const tags = Array.isArray(entry.tags) ? entry.tags : [];
        const contextTag = tags.find((tag) => isPlainRecord(tag) && tag.key === "mlflow.data.context");
        const context = isPlainRecord(contextTag) && typeof contextTag.value === "string" ? contextTag.value : undefined;
        const key = JSON.stringify([row.experiment_id, name, digest, context ?? null]);
        if (summaries.has(key)) continue;
        summaries.set(key, {
          experiment_id: String(row.experiment_id),
          name,
          digest,
          ...(context === undefined ? {} : { context }),
        });
        if (summaries.size === 1000) return [...summaries.values()];
      }
    }
    return [...summaries.values()];
  }

  async logOutputs(runId: string, models: ModelOutput[]): Promise<void> {
    await this.updateRunIO(runId, "outputs_json", (previous) => {
      const outputs: RunOutputs = previous === undefined
        ? { model_outputs: [] }
        : JSON.parse(previous) as RunOutputs;
      const outputByModelAndStep = new Map(outputs.model_outputs.map((output) => [`${output.model_id}\0${output.step}`, output]));
      for (const model of models) {
        if (model.model_id.length === 0 || !Number.isSafeInteger(model.step)) throw invalidParameter("Model outputs require a model_id and integer step.");
        outputByModelAndStep.set(`${model.model_id}\0${model.step}`, model);
      }
      outputs.model_outputs = [...outputByModelAndStep.values()];
      return JSON.stringify(outputs);
    });
  }

  async findRunIdByArtifactUri(artifactUri: string): Promise<string | undefined> {
    const row = await (this.db.prepare("SELECT run_id FROM runs WHERE artifact_uri = ?").get(artifactUri)) as { run_id: string } | undefined;
    return row?.run_id;
  }

  async findProxiedTraceArtifact(path: string, allowRoot = false): Promise<ProxiedTraceArtifact | undefined> {
    const segments = normalizeArtifactPath(path, true).split("/").filter(Boolean);
    for (let index = segments.length - 3; index >= 0; index -= 1) {
      if (segments[index] !== "traces" || segments[index + 2] !== "artifacts") continue;
      const traceId = segments[index + 1]!;
      if (!/^tr-[a-f0-9]{32}$/.test(traceId)) continue;
      const artifactPath = normalizeArtifactPath(segments.slice(index + 3).join("/"), true);
      if (!allowRoot && artifactPath.length === 0) continue;
      const artifactUri = `mlflow-artifacts:/${segments.slice(0, index + 3).join("/")}`;
      const row = await this.db.prepare(`
        SELECT t.experiment_id, e.artifact_location FROM traces t
        JOIN trace_tags tag ON tag.trace_id = t.trace_id
        JOIN experiments e ON e.experiment_id = t.experiment_id
        WHERE t.trace_id = ? AND tag.key = ? AND tag.value = ?
      `).get(traceId, TRACE_ARTIFACT_LOCATION_TAG, artifactUri) as { experiment_id: string | number; artifact_location: string } | undefined;
      if (row !== undefined && appendArtifactUri(row.artifact_location, `traces/${traceId}/artifacts`) === artifactUri) {
        return { traceId, experimentId: String(row.experiment_id), artifactUri, artifactPath };
      }
    }
    return undefined;
  }

  async listProxiedTraceArtifacts(artifact: ProxiedTraceArtifact): Promise<FileInfo[]> {
    return await this.withArtifactStoreLocation(artifact.artifactUri, async ({ store, rootKey }) =>
      (await store.list(rootKey, artifact.artifactPath)).files);
  }

  async openProxiedTraceArtifact(artifact: ProxiedTraceArtifact): Promise<Readable> {
    return await this.openArtifactStreamAtLocation(artifact.artifactUri, artifact.artifactPath);
  }

  async writeProxiedTraceArtifact(artifact: ProxiedTraceArtifact, bytes: Uint8Array): Promise<void> {
    await this.withArtifactStoreLocation(artifact.artifactUri, async ({ store, rootKey }) =>
      await store.write(rootKey, normalizeArtifactPath(artifact.artifactPath), bytes));
  }

  async writeProxiedTraceArtifactStream(artifact: ProxiedTraceArtifact, source: Readable): Promise<void> {
    await this.withArtifactStoreLocation(artifact.artifactUri, async ({ store, rootKey }) =>
      await writeArtifactStream(store, rootKey, normalizeArtifactPath(artifact.artifactPath), source));
  }

  async writeProxiedTraceArtifactMultipart(artifact: ProxiedTraceArtifact, partPaths: string[]): Promise<void> {
    await this.withArtifactStoreLocation(artifact.artifactUri, async ({ store, rootKey }) =>
      await store.writeMultipart(rootKey, normalizeArtifactPath(artifact.artifactPath), partPaths));
  }

  async deleteProxiedTraceArtifact(artifact: ProxiedTraceArtifact): Promise<void> {
    await this.withArtifactStoreLocation(artifact.artifactUri, async ({ store, rootKey }) =>
      await store.delete(rootKey, normalizeArtifactPath(artifact.artifactPath)));
  }

  async updateRun(runId: string, options: { status?: string; endTime?: number; runName?: string }): Promise<RunInfo> {
    const row = await (this.ensureRunWritable(runId));
    const status = options.status ?? row.status;
    const endTime = status === "RUNNING" ? null : options.endTime ?? row.end_time;
    const runName = options.runName || row.run_name;
    if (options.runName) assertBatchStringLength(options.runName, MAX_RUN_NAME_LENGTH, "Run name");
    const transaction = this.db.transaction(async () => {
      await (this.db.prepare("UPDATE runs SET status = ?, end_time = ?, run_name = ? WHERE run_id = ?")
        .run(status, endTime, runName, runId));
      if (options.runName) {
        await (this.db.prepare(`
          INSERT INTO run_tags (run_id, key, value) VALUES (?, ?, ?)
          ON CONFLICT(run_id, key) DO UPDATE SET value = excluded.value
        `).run(runId, MLFLOW_RUN_NAME_TAG, options.runName));
      }
    });
    await (transaction());
    return (await this.getRun(runId)).info;
  }

  async searchRuns(options: RunSearchOptions): Promise<{ runs: Run[]; next_page_token?: string }> {
    if (options.experimentIds.length === 0) throw invalidParameter("At least one experiment_id is required.");
    for (const id of options.experimentIds) await (this.getExperimentRow(id));
    const filter = compileFilter("run", options.filter);
    const order = compileOrderBy("run", options.orderBy, "r.start_time DESC, r.run_id ASC");
    const tieBreakers = options.orderBy === undefined || options.orderBy.length === 0 ? "" : ", r.start_time DESC, r.run_id ASC";
    const view = viewPredicate("r.lifecycle_stage", options.viewType);
    const experimentsClause = `r.experiment_id IN (${options.experimentIds.map(() => "?").join(",")})`;
    const whereSql = `${experimentsClause} AND ${filter.sql} AND ${view.sql}`;
    const params = [...options.experimentIds, ...filter.parameters, ...view.parameters];
    const scope = scopeHash({ domain: "run", experiments: options.experimentIds, filter: options.filter, order: options.orderBy, view: options.viewType });
    const offset = readOffset(options.pageToken, scope);
    const limit = pageLimit(options.maxResults, 1000, 50_000);
    const rows = await (this.db.prepare(`
      SELECT r.* FROM runs r WHERE ${whereSql}
      ORDER BY ${order.sql}${tieBreakers} LIMIT ? OFFSET ?
    `).all(...params, ...order.parameters, limit + 1, offset)) as RunRow[];
    const hasMore = rows.length > limit;
    const runs = await Promise.all(rows.slice(0, limit).map(async (row) => await (this.toRun(row))));
    const result: { runs: Run[]; next_page_token?: string } = { runs };
    if (hasMore) result.next_page_token = writeOffset(offset + limit, scope);
    return result;
  }

  async deleteRun(runId: string): Promise<void> {
    await (this.getRunRow(runId));
    await (this.db.prepare(`
      UPDATE runs SET lifecycle_stage = 'deleted',
        deleted_time = CASE WHEN lifecycle_stage = 'active' THEN ? ELSE deleted_time END
      WHERE run_id = ?
    `).run(Date.now(), runId));
  }

  async restoreRun(runId: string): Promise<void> {
    const run = await (this.getRunRow(runId));
    const experiment = await (this.getExperimentRow(String(run.experiment_id)));
    if (experiment.lifecycle_stage !== "active") {
      throw new MlflowServiceError("INVALID_STATE", 400, "Runs can be restored only in active experiments.");
    }
    await (this.db.prepare("UPDATE runs SET lifecycle_stage = 'active', deleted_time = NULL WHERE run_id = ?").run(runId));
  }

  async logMetric(runId: string, metric: Metric): Promise<void> {
    assertMlflowName(metric.key, "Metric key");
    assertBatchStringLength(metric.key, 250, "Metric key");
    const storedValue = sanitizeTrackingMetricValue(metric.value);
    const transaction = this.db.transaction(async () => {
      if (this.db.dialect !== "sqlite") {
        await this.db.prepare("SELECT run_id FROM runs WHERE run_id = ? FOR UPDATE").get(runId);
      }
      await this.ensureRunWritable(runId);
      const identity = [
        runId, metric.key, storedValue.value, storedValue.isNaN ? 1 : 0, metric.timestamp, metric.step ?? 0,
        metric.model_id ?? "", metric.dataset_name ?? "", metric.dataset_digest ?? "",
      ];
      const existing = await this.db.prepare(`
        SELECT metric_id FROM metrics
        WHERE run_id = ? AND key = ? AND value = ? AND is_nan = ? AND timestamp = ? AND step = ?
          AND COALESCE(model_id, '') = ? AND COALESCE(dataset_name, '') = ? AND COALESCE(dataset_digest, '') = ?
      `).get(...identity);
      if (existing !== undefined) return;
      await this.db.prepare(`
        INSERT INTO metrics (run_id, key, value, is_nan, timestamp, step, model_id, dataset_name, dataset_digest)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(runId, metric.key, storedValue.value, storedValue.isNaN ? 1 : 0, metric.timestamp, metric.step ?? 0,
        metric.model_id ?? null, metric.dataset_name ?? null, metric.dataset_digest ?? null);
    });
    await transaction();
  }

  async logParam(runId: string, key: string, value: string): Promise<void> {
    await (this.ensureRunWritable(runId));
    assertMlflowName(key, "Parameter key");
    assertBatchStringLength(key, 250, "Parameter key");
    assertBatchStringLength(value, 6000, "Parameter value");
    await this.db.prepare("INSERT OR IGNORE INTO params (run_id, key, value) VALUES (?, ?, ?)").run(runId, key, value);
    const lock = this.db.dialect === "sqlite" ? "" : " FOR UPDATE";
    const current = await this.db.prepare(`SELECT value FROM params WHERE run_id = ? AND key = ?${lock}`)
      .get(runId, key) as { value: string } | undefined;
    if (current !== undefined && current.value !== value) {
      throw new MlflowServiceError("INVALID_PARAMETER_VALUE", 400, `Parameter '${key}' was already logged with a different value.`);
    }
  }

  async logBatch(runId: string, metrics: Metric[], params: { key: string; value: string }[], tags: RunTag[]): Promise<void> {
    await (this.ensureRunWritable(runId));
    const total = metrics.length + params.length + tags.length;
    if (metrics.length > 1000 || params.length > 100 || tags.length > 100 || total > 1000) {
      throw invalidParameter("Log batch exceeds MLflow's per-request entry limits.");
    }
    if (new Set(params.map((param) => param.key)).size !== params.length) {
      throw invalidParameter("Log batch parameter keys must be unique.");
    }
    for (const metric of metrics) {
      assertMlflowName(metric.key, "Metric key");
      assertBatchStringLength(metric.key, 250, "metric key");
      if (typeof metric.value !== "number" || !Number.isSafeInteger(metric.timestamp) || (metric.step !== undefined && !Number.isSafeInteger(metric.step))) {
        throw invalidParameter("Metrics require numeric values and safe integer timestamps and steps.");
      }
    }
    for (const param of params) {
      assertMlflowName(param.key, "Parameter key");
      assertBatchStringLength(param.key, 250, "param key");
      assertBatchStringLength(param.value, 6000, "param value");
    }
    for (const tag of tags) {
      assertMlflowName(tag.key, "Run tag key");
      assertBatchStringLength(tag.key, 250, "tag key");
      assertBatchStringLength(tag.value, 8000, "tag value");
    }
    const transaction = this.db.transaction(async () => {
      if (metrics.length > 0) await this.logBatchMetrics(runId, metrics);
      for (const param of params) await (this.logParam(runId, param.key, param.value));
      await (this.setRunTags(runId, tags));
    });
    await (transaction());
  }

  private async logBatchMetrics(runId: string, metrics: Metric[]): Promise<void> {
    if (this.db.dialect !== "sqlite") {
      await this.db.prepare("SELECT run_id FROM runs WHERE run_id = ? FOR UPDATE").get(runId);
    }
    await this.ensureRunWritable(runId);
    const unique = new Map<string, StoredMetric>();
    for (const metric of metrics) {
      const value = sanitizeTrackingMetricValue(metric.value);
      const stored: StoredMetric = {
        key: metric.key, value: value.value, is_nan: value.isNaN,
        timestamp: metric.timestamp, step: metric.step ?? 0,
        model_id: metric.model_id ?? null, dataset_name: metric.dataset_name ?? null,
        dataset_digest: metric.dataset_digest ?? null,
      };
      if (!unique.has(metricStorageIdentity(stored))) unique.set(metricStorageIdentity(stored), stored);
    }

    // Bound both SQL expression depth and parameter counts on every supported backend.
    const candidates = [...unique.values()];
    const chunkSize = 80;
    for (let index = 0; index < candidates.length; index += chunkSize) {
      const chunk = candidates.slice(index, index + chunkSize);
      const condition = `(key = ? AND value = ? AND is_nan = ? AND timestamp = ? AND step = ?
        AND COALESCE(model_id, '') = COALESCE(?, '') AND COALESCE(dataset_name, '') = COALESCE(?, '')
        AND COALESCE(dataset_digest, '') = COALESCE(?, ''))`;
      const existing = await this.db.prepare(`
        SELECT key, value, is_nan, timestamp, step, model_id, dataset_name, dataset_digest
        FROM metrics WHERE run_id = ? AND (${chunk.map(() => condition).join(" OR ")})
      `).all<StoredMetric>(runId, ...chunk.flatMap(metricStorageValues));
      const existingIds = new Set(existing.map(metricStorageIdentity));
      const pending = chunk.filter((metric) => !existingIds.has(metricStorageIdentity(metric)));
      if (pending.length === 0) continue;
      await this.db.prepare(`
        INSERT INTO metrics (run_id, key, value, is_nan, timestamp, step, model_id, dataset_name, dataset_digest)
        VALUES ${pending.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ")}
      `).run(...pending.flatMap((metric) => [runId, ...metricStorageValues(metric)]));
    }
  }

  async recordLoggedModel(runId: string, model: Record<string, unknown>): Promise<void> {
    const historyTag = "mlflow.log-model.history";
    const transaction = this.db.transaction(async () => {
      await (this.ensureRunWritable(runId));
      const row = await (this.db.prepare("SELECT value FROM run_tags WHERE run_id = ? AND key = ?")
        .get(runId, historyTag)) as { value: string } | undefined;
      let history: Record<string, unknown>[] = [];
      if (row !== undefined) {
        try {
          const parsed: unknown = JSON.parse(row.value);
          if (!Array.isArray(parsed) || parsed.some((entry) => !isPlainRecord(entry))) {
            throw new Error("Expected an array of model metadata objects.");
          }
          history = parsed;
        } catch {
          throw invalidParameter(`Run tag '${historyTag}' must contain a JSON array of model metadata.`);
        }
      }
      const value = JSON.stringify([...history, model]);
      assertMlflowName(historyTag, "Run tag key");
      assertBatchStringLength(value, 8000, "Run tag value");
      await (this.db.prepare(`
        INSERT INTO run_tags (run_id, key, value) VALUES (?, ?, ?)
        ON CONFLICT(run_id, key) DO UPDATE SET value = excluded.value
      `).run(runId, historyTag, value));
    });
    await (transaction.immediate());
  }

  async setRunTag(runId: string, key: string, value: string): Promise<void> {
    await (this.ensureRunWritable(runId));
    assertMlflowName(key, "Run tag key");
    assertBatchStringLength(key, 250, "Run tag key");
    assertBatchStringLength(value, 8000, "Run tag value");
    if (key === MLFLOW_RUN_NAME_TAG) {
      assertBatchStringLength(value, MAX_RUN_NAME_LENGTH, "Run name");
      if (value.length === 0) return;
    }
    const transaction = this.db.transaction(async () => {
      await (this.db.prepare(`
        INSERT INTO run_tags (run_id, key, value) VALUES (?, ?, ?)
        ON CONFLICT(run_id, key) DO UPDATE SET value = excluded.value
      `).run(runId, key, value));
      if (key === MLFLOW_RUN_NAME_TAG) {
        await (this.db.prepare("UPDATE runs SET run_name = ? WHERE run_id = ?").run(value, runId));
      }
    });
    await (transaction());
  }

  async deleteRunTag(runId: string, key: string): Promise<void> {
    await (this.getRunRow(runId));
    assertMlflowName(key, "Run tag key");
    assertBatchStringLength(key, 250, "Run tag key");
    const result = await (this.db.prepare("DELETE FROM run_tags WHERE run_id = ? AND key = ?").run(runId, key));
    if (result.changes === 0) throw missingResource("Run tag", key);
  }

  async getMetricHistory(runId: string, metricKey: string, options: { maxResults?: number; pageToken?: string } = {}): Promise<{ metrics: Metric[]; next_page_token?: string }> {
    await (this.getRunRow(runId));
    if (options.maxResults === undefined && options.pageToken === undefined) {
      const rows = await (this.db.prepare(`
        SELECT * FROM metrics WHERE run_id = ? AND key = ? ORDER BY timestamp, step, value, metric_id
      `).all(runId, metricKey)) as MetricRow[];
      return { metrics: rows.map(toMetric) };
    }
    const scope = scopeHash({ domain: "metric-history", runId, metricKey });
    const offset = readOffset(options.pageToken, scope);
    const limit = pageLimit(options.maxResults, 50_000, 100_000);
    const rows = await (this.db.prepare(`
      SELECT * FROM metrics WHERE run_id = ? AND key = ? ORDER BY timestamp, step, value, metric_id LIMIT ? OFFSET ?
    `).all(runId, metricKey, limit + 1, offset)) as MetricRow[];
    const metrics = rows.slice(0, limit).map(toMetric);
    const result: { metrics: Metric[]; next_page_token?: string } = { metrics };
    if (rows.length > limit) result.next_page_token = writeOffset(offset + limit, scope);
    return result;
  }

  async getMetricHistoryBulk(runIds: string[], metricKey: string, maxResults = 25_000): Promise<MetricWithRunId[]> {
    if (runIds.length === 0) throw invalidParameter("At least one run_id is required.");
    if (runIds.length > 100) throw invalidParameter("At most 100 run_ids may be provided.");
    if (metricKey.length === 0) throw invalidParameter("'metric_key' must not be empty.");
    if (!Number.isSafeInteger(maxResults) || maxResults < 1) {
      throw invalidParameter("'max_results' must be a positive safe integer.");
    }

    const limit = Math.min(maxResults, 25_000);
    const metrics: MetricWithRunId[] = [];
    for (const runId of [...runIds].sort()) {
      await (this.getRunRow(runId));
      const remaining = limit - metrics.length;
      const rows = await (this.db.prepare(`
        SELECT * FROM metrics WHERE run_id = ? AND key = ?
        ORDER BY timestamp, step, value, metric_id LIMIT ?
      `).all(runId, metricKey, remaining)) as MetricRow[];
      metrics.push(...rows.map((row) => ({ ...toMetric(row), run_id: runId })));
      if (metrics.length >= limit) break;
    }
    return metrics;
  }

  async getMetricHistoryBulkInterval(
    runIds: string[],
    metricKey: string,
    options: { maxResults: number; startStep?: number; endStep?: number },
  ): Promise<MetricWithRunId[]> {
    if (runIds.length === 0) throw invalidParameter("At least one run_id is required.");
    if (runIds.length > 100) throw invalidParameter("At most 100 run_ids may be provided.");
    if (metricKey.length === 0) throw invalidParameter("'metric_key' must not be empty.");
    if (!Number.isSafeInteger(options.maxResults) || options.maxResults < 1 || options.maxResults > 2500) {
      throw invalidParameter("'max_results' must be between 1 and 2500.");
    }
    if ((options.startStep === undefined) !== (options.endStep === undefined)) {
      throw invalidParameter("'start_step' and 'end_step' must be provided together.");
    }
    if (options.startStep !== undefined && options.endStep !== undefined && options.endStep < options.startStep) {
      throw invalidParameter("'end_step' must be greater than or equal to 'start_step'.");
    }

    const limit = options.maxResults;
    const rows: MetricWithRunId[] = [];
    for (const runId of runIds) {
      await (this.getRunRow(runId));
    }
    for (const runId of runIds) {
      // Match the SQL tracking store: keep the first point in each NTILE bucket
      // and the final point of the full history.
      const hasRange = options.startStep !== undefined && options.endStep !== undefined;
      const sql = `
        WITH bucketed AS (
          SELECT value, is_nan, timestamp, step, metric_id,
            NTILE(${limit}) OVER (ORDER BY step, timestamp, value, is_nan, metric_id) AS bucket,
            ROW_NUMBER() OVER (ORDER BY step DESC, timestamp DESC, value DESC, is_nan DESC, metric_id DESC) AS reverse_index
          FROM metrics
          WHERE run_id = ? AND key = ?${hasRange ? " AND step >= ? AND step <= ?" : ""}
        ), ranked AS (
          SELECT metric_id, reverse_index,
            ROW_NUMBER() OVER (PARTITION BY bucket ORDER BY step, timestamp, value, is_nan, metric_id) AS bucket_index
          FROM bucketed
        )
        SELECT m.* FROM ranked r JOIN metrics m ON m.metric_id = r.metric_id
        WHERE r.bucket_index = 1 OR r.reverse_index = 1
        ORDER BY m.step, m.timestamp, m.value, m.is_nan, m.metric_id
      `;
      const values: unknown[] = [runId, metricKey];
      if (hasRange) values.push(options.startStep, options.endStep);
      const result = await this.db.prepare(sql).all<MetricRow>(...values);
      if (result.length > limit) result.splice(result.length - 2, 1);
      rows.push(...result.map((row) => ({ ...toMetric(row), run_id: row.run_id })));
    }
    return rows;
  }

  async logTraceExport(options: TraceExportOptions): Promise<string> {
    const experiment = await (this.getExperimentRow(options.experimentId));
    if (experiment.lifecycle_stage !== "active") {
      throw new MlflowServiceError("INVALID_STATE", 400, "Traces cannot be added to a deleted experiment.");
    }
    if (options.runId !== undefined) {
      const run = await (this.ensureRunWritable(options.runId));
      if (String(run.experiment_id) !== options.experimentId) {
        throw invalidParameter("The trace run does not belong to the requested experiment.");
      }
    }

    const exportId = randomUUID();
    const experimentId = Number(options.experimentId);
    const groupedSpans = new Map<string, Map<string, ParsedOtlpSpan>>();
    for (const parsed of options.spans) {
      const traceId = "tr-" + parsed.span.traceId.toLowerCase();
      const entries = groupedSpans.get(traceId) ?? new Map<string, ParsedOtlpSpan>();
      // A repeated ID is an update. Index only its final value in this export.
      entries.set(parsed.span.spanId, parsed);
      groupedSpans.set(traceId, entries);
    }

    // Resolve catalog prices before opening the database transaction.
    for (const batch of chunks([...groupedSpans.values()].flatMap((entries) => [...entries.values()]), 32)) {
      await Promise.all(batch.map(async ({ span }) => {
        const attributes = getSpanAttributeMap(span);
        if (attributes.has("mlflow.llm.cost") || telemetrySpanType(attributes) === "AGENT") return;
        const cost = await tracePriceCatalog.calculate(traceModelName(attributes), extractSpanUsage(attributes), traceModelProvider(attributes));
        if (cost !== undefined) span.attributes.push({ key: "mlflow.llm.cost", value: { stringValue: JSON.stringify(cost) } });
      }));
    }

    const transaction = this.db.transaction(async () => {
      const now = Date.now();
      await (this.db.prepare(`
        INSERT INTO trace_exports (export_id, experiment_id, run_id, content_type, source_content_encoding, payload, creation_time)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        exportId,
        experimentId,
        options.runId ?? null,
        options.contentType,
        options.contentEncoding,
        Buffer.from(options.payload),
        now,
      ));

      for (const [traceId, entries] of groupedSpans) {
        const spans = [...entries.values()];
        const lock = this.db.dialect === "sqlite" ? "" : " FOR UPDATE";
        const existing = await (this.db.prepare(`SELECT * FROM traces WHERE trace_id = ?${lock}`).get(traceId)) as TraceRow | undefined;
        if (existing !== undefined && existing.experiment_id !== experimentId) {
          throw invalidParameter("An OTLP trace ID cannot be stored in more than one experiment.");
        }
        if (existing !== undefined) {
          const spansLocation = await (this.db.prepare("SELECT value FROM trace_tags WHERE trace_id = ? AND key = ?")
            .get(traceId, TRACE_SPANS_LOCATION_TAG)) as { value: string } | undefined;
          if (spansLocation?.value === "ARCHIVE_REPO") {
            throw new MlflowServiceError("RESOURCE_CONFLICT", 409, `Archived trace '${traceId}' cannot accept additional spans.`);
          }
        }
        if (existing?.run_id !== null && existing?.run_id !== undefined && options.runId !== undefined && existing.run_id !== options.runId) {
          throw invalidParameter("An OTLP trace cannot be associated with more than one run.");
        }

        // The foreign key needs a row before the first span. Derive the summary
        // once, from the complete persisted trace inside this transaction.
        if (existing === undefined) {
          await this.db.prepare(`
            INSERT OR IGNORE INTO traces (
              trace_id, experiment_id, run_id, name, timestamp_ms, execution_time_ms, status, creation_time, last_update_time
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(traceId, experimentId, options.runId ?? null, spans[0]!.span.name, now, 0, "IN_PROGRESS", now, now);
        }

        // An updated span can remove a message. Keep independently supplied
        // trace previews and rebuild values sourced from the old span index.
        const preserved = await this.independentTracePreviews(existing);
        const insertSpan = this.db.prepare(`
          INSERT INTO trace_spans (
            trace_id, span_id, parent_span_id, name, span_type,
            start_time_unix_nano, end_time_unix_nano, status_code,
            resource_attributes_json, scope_json, span_json, search_index_version
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(trace_id, span_id) DO UPDATE SET
            parent_span_id = excluded.parent_span_id,
            name = excluded.name,
            span_type = excluded.span_type,
            start_time_unix_nano = excluded.start_time_unix_nano,
            end_time_unix_nano = excluded.end_time_unix_nano,
            status_code = excluded.status_code,
            resource_attributes_json = excluded.resource_attributes_json,
            scope_json = excluded.scope_json,
            span_json = excluded.span_json,
            search_index_version = excluded.search_index_version
        `);
        let sessionId: string | undefined;
        let hasInput = false;
        let hasOutput = false;
        for (const parsed of spans) {
          const span = parsed.span;
          const attributes = getSpanAttributeMap(span);
          hasInput ||= attributes.has("gen_ai.input.messages");
          hasOutput ||= attributes.has("gen_ai.output.messages");
          if (sessionId === undefined) {
            sessionId = telemetryString(attributes.get("session.id") ?? attributes.get("gen_ai.conversation.id")) || undefined;
          }
          const spanType = telemetryString(attributes.get("mlflow.spanType")) ?? null;
          const translatedType = telemetrySpanType(attributes);
          if (translatedType !== null && translatedType !== spanType) {
            span.attributes = span.attributes.filter((entry) => entry.key !== "mlflow.spanType");
            span.attributes.push({ key: "mlflow.spanType", value: { stringValue: translatedType } });
          }
          const usage = extractSpanUsage(attributes);
          if (!attributes.has("mlflow.chat.tokenUsage") && usage !== undefined) {
            span.attributes.push({ key: "mlflow.chat.tokenUsage", value: { stringValue: JSON.stringify(usage) } });
          }
          for (const [key, aliases] of [
            ["mlflow.llm.model", ["llm.response.model_name", "llm.model_name", "llm.request.model_name", "gen_ai.response.model", "gen_ai.request.model"]],
            ["mlflow.llm.provider", ["llm.provider", "gen_ai.provider.name", "gen_ai.system"]],
          ] as const) {
            const value = firstAttribute(attributes, aliases);
            if (!attributes.has(key) && value !== undefined) span.attributes.push({ key, value: { stringValue: value } });
          }
          const statusCode = span.status?.code === 2 || attributes.has("error.type") ? 2 : span.status?.code ?? null;
          await (insertSpan.run(
            traceId,
            span.spanId,
            span.parentSpanId ?? null,
            span.name,
            translatedType,
            span.startTimeUnixNano.padStart(20, "0"),
            span.endTimeUnixNano.padStart(20, "0"),
            statusCode,
            JSON.stringify(parsed.resourceAttributes),
            JSON.stringify(parsed.scope),
            JSON.stringify(span),
            1,
          ));
        }
        await indexSpanAttributes(this.db, traceId, spans.map(({ span }) => span));

        const aggregate = await (this.db.prepare(`
          SELECT MIN(start_time_unix_nano) AS start_ns,
                 MAX(end_time_unix_nano) AS end_ns,
                 MAX(CASE WHEN status_code = 2 THEN 1 ELSE 0 END) AS has_error
          FROM trace_spans WHERE trace_id = ?
        `).get(traceId)) as { start_ns: string | null; end_ns: string | null; has_error: number | null };
        const rootRow = await (this.db.prepare(`
          SELECT span_json, resource_attributes_json, scope_json
          FROM trace_spans WHERE trace_id = ? AND parent_span_id IS NULL
          ORDER BY start_time_unix_nano ASC, span_id ASC LIMIT 1
        `).get(traceId)) as { span_json: string; resource_attributes_json: string; scope_json: string } | undefined;
        const fallbackRow = rootRow ?? await (this.db.prepare(`
          SELECT span_json, resource_attributes_json, scope_json
          FROM trace_spans WHERE trace_id = ?
          ORDER BY start_time_unix_nano ASC, span_id ASC LIMIT 1
        `).get(traceId)) as { span_json: string; resource_attributes_json: string; scope_json: string } | undefined;
        if (aggregate.start_ns === null || aggregate.end_ns === null || fallbackRow === undefined) {
          throw new MlflowServiceError("INTERNAL_ERROR", 500, "The stored trace has no span data.");
        }
        const root: ParsedOtlpSpan = {
          span: JSON.parse(fallbackRow.span_json) as OtlpSpan,
          resourceAttributes: JSON.parse(fallbackRow.resource_attributes_json) as OtlpKeyValue[],
          scope: JSON.parse(fallbackRow.scope_json) as ParsedOtlpSpan["scope"],
        };
        const summary = summarizePersistedTrace(root, aggregate.start_ns, aggregate.end_ns, aggregate.has_error === 1, options.runId ?? existing?.run_id ?? undefined);
        // Messages can arrive out of order. Use the same timestamp and ID
        // order as getTrace, with explicit root inputs and outputs taking priority.
        if (summary.requestPreview === undefined && (hasInput || existing?.request_preview != null)) {
          const first = await this.traceMessagePreview(traceId, "input");
          if (first !== undefined) summary.requestPreview = first;
        }
        if (summary.responsePreview === undefined && (hasOutput || existing?.response_preview != null)) {
          const last = await this.traceMessagePreview(traceId, "output");
          if (last !== undefined) summary.responsePreview = last;
        }
        if (sessionId !== undefined) {
          if (sessionId.length > 250) throw invalidParameter("Session ID must be at most 250 characters.");
          const storedSession = await this.db.prepare(
            "SELECT value FROM trace_metadata WHERE trace_id = ? AND key = 'mlflow.trace.session'",
          ).get(traceId);
          if (storedSession === undefined) summary.metadata["mlflow.trace.session"] = sessionId;
        }
        await (this.db.prepare(`
          UPDATE traces SET
            run_id = COALESCE(run_id, ?),
            client_request_id = COALESCE(?, client_request_id),
            name = ?,
            timestamp_ms = ?,
            execution_time_ms = ?,
            status = ?,
            request_preview = ?,
            response_preview = ?,
            last_update_time = ?
          WHERE trace_id = ?
        `).run(
          options.runId ?? null,
          summary.clientRequestId ?? null,
          summary.name,
          summary.timestampMs,
          summary.executionTimeMs,
          summary.status,
          summary.requestPreview ?? preserved.request,
          summary.responsePreview ?? preserved.response,
          now,
          traceId,
        ));
        if (summary.runId !== undefined) {
          summary.metadata.run_id = summary.runId;
          summary.metadata["mlflow.sourceRun"] = summary.runId;
        }
        delete summary.tags[TRACE_ARTIFACT_LOCATION_TAG];
        summary.tags[TRACE_SPANS_LOCATION_TAG] = "TRACKING_STORE";
        await (this.upsertTraceKeyValues("trace_metadata", traceId, summary.metadata));
        await (this.upsertTraceKeyValues("trace_tags", traceId, summary.tags));
        await (this.db.prepare("INSERT OR IGNORE INTO trace_export_members (export_id, trace_id) VALUES (?, ?)").run(exportId, traceId));
      }
    });
    await (transaction());
    return exportId;
  }

  async startTraceV2(experimentId: string, timestampMs: number, metadata: Record<string, string>, tags: Record<string, string>): Promise<TraceInfoV2> {
    const experiment = await (this.getExperimentRow(experimentId));
    if (experiment.lifecycle_stage !== "active") throw new MlflowServiceError("INVALID_STATE", 400, "Trace experiment is deleted.");
    const traceId = `tr-${randomUUID().replaceAll("-", "")}`;
    const metadataValues = { ...metadata };
    const tagValues = { ...tags };
    delete tagValues[TRACE_SPANS_LOCATION_TAG];
    tagValues[TRACE_ARTIFACT_LOCATION_TAG] = appendArtifactUri(experiment.artifact_location, `traces/${traceId}/artifacts`);
    const tagName = tagValues["mlflow.traceName"];
    const name = metadataValues["mlflow.traceName"] ?? tagName ?? "trace";
    metadataValues["mlflow.traceName"] = name;
    delete tagValues["mlflow.traceName"];
    const now = Date.now();
    const transaction = this.db.transaction(async () => {
      await (this.db.prepare(`
        INSERT INTO traces (
          trace_id, experiment_id, run_id, client_request_id, name, timestamp_ms,
          execution_time_ms, status, request_preview, response_preview, creation_time, last_update_time
        ) VALUES (?, ?, NULL, NULL, ?, ?, 0, 'IN_PROGRESS', NULL, NULL, ?, ?)
      `).run(traceId, experiment.experiment_id, name, timestampMs, now, now));
      await (this.upsertTraceKeyValues("trace_metadata", traceId, metadataValues));
      await (this.upsertTraceKeyValues("trace_tags", traceId, tagValues));
      return await (this.getTraceInfoV2(traceId));
    });
    return await (transaction.immediate());
  }

  async endTraceV2(
    requestId: string,
    timestampMs: number,
    status: TraceStatus,
    metadata: Record<string, string>,
    tags: Record<string, string>,
  ): Promise<TraceInfoV2> {
    const row = await (this.getTraceRow(requestId));
    const metadataValues = { ...metadata };
    const tagValues = { ...tags };
    delete tagValues[TRACE_ARTIFACT_LOCATION_TAG];
    delete tagValues[TRACE_SPANS_LOCATION_TAG];
    const tagName = tagValues["mlflow.traceName"];
    if (tagName !== undefined) metadataValues["mlflow.traceName"] = tagName;
    delete tagValues["mlflow.traceName"];
    const state: TraceState = status === "TRACE_STATUS_UNSPECIFIED" ? "IN_PROGRESS" : status;
    const now = Date.now();
    const transaction = this.db.transaction(async () => {
      await (this.db.prepare(`
        UPDATE traces SET execution_time_ms = ?, status = ?,
          name = COALESCE(?, name), last_update_time = ? WHERE trace_id = ?
      `).run(Math.max(0, timestampMs - row.timestamp_ms), state, metadataValues["mlflow.traceName"] ?? null, now, row.trace_id));
      await (this.upsertTraceKeyValues("trace_metadata", row.trace_id, metadataValues));
      await (this.upsertTraceKeyValues("trace_tags", row.trace_id, tagValues));
      return await (this.getTraceInfoV2(row.trace_id));
    });
    return await (transaction.immediate());
  }

  async searchTraces(options: TraceSearchOptions): Promise<{ traces: TraceInfoV3[]; next_page_token?: string }> {
    if (options.experimentIds.length === 0) return { traces: [] };
    if (options.modelId !== undefined && options.modelId.trim().length === 0) throw invalidParameter("model_id must not be empty.");
    const filter = compileTraceFilter(options.filter, options.experimentIds);
    const order = compileTraceOrderBy(options.orderBy);
    const scope = scopeHash({
      domain: "trace-search",
      experimentIds: options.experimentIds,
      filter: options.filter ?? "",
      modelId: options.modelId ?? "",
      orderBy: options.orderBy ?? [],
    });
    const offset = readOffset(options.pageToken, scope);
    const limit = pageLimit(options.maxResults, 100, 500);
    const placeholders = options.experimentIds.map(() => "?").join(", ");
    const modelClause = options.modelId === undefined ? "" : `AND EXISTS (
      SELECT 1 FROM trace_metadata model_metadata
      WHERE model_metadata.trace_id = t.trace_id
        AND model_metadata.key = 'mlflow.modelId' AND model_metadata.value = ?
    )`;
    const parameters = [
      ...options.experimentIds,
      ...filter.parameters,
      ...(options.modelId === undefined ? [] : [options.modelId.trim()]),
      ...order.parameters,
      limit + 1,
      offset,
    ];
    const rows = await (this.db.prepare(`
      SELECT t.* FROM traces t
      WHERE t.experiment_id IN (${placeholders}) AND (${filter.sql}) ${modelClause}
      ORDER BY ${order.sql}
      LIMIT ? OFFSET ?
    `).all(...parameters)) as TraceRow[];
    const traces = await Promise.all(rows.slice(0, limit).map(async (row) => await (this.toTraceInfoV3(row))));
    const result: { traces: TraceInfoV3[]; next_page_token?: string } = { traces };
    if (rows.length > limit) result.next_page_token = writeOffset(offset + limit, scope);
    return result;
  }

  async calculateTraceFilterCorrelation(
    experimentIds: string[],
    filterString1: string,
    filterString2: string,
    baseFilter?: string,
  ): Promise<TraceFilterCorrelationResult> {
    if (filterString1.trim().length === 0 || filterString2.trim().length === 0) {
      throw invalidParameter("Both trace filters are required.");
    }
    const base = compileTraceFilter(baseFilter, experimentIds);
    const filter1 = compileTraceFilter(filterString1, experimentIds);
    const filter2 = compileTraceFilter(filterString2, experimentIds);
    const experimentClause = experimentIds.length === 0
      ? "0 = 1"
      : `t.experiment_id IN (${experimentIds.map(() => "?").join(", ")})`;
    const counts = await (this.db.prepare(`
      SELECT COUNT(*) AS total_count,
        COALESCE(SUM(CASE WHEN (${filter1.sql}) THEN 1 ELSE 0 END), 0) AS filter1_count,
        COALESCE(SUM(CASE WHEN (${filter2.sql}) THEN 1 ELSE 0 END), 0) AS filter2_count,
        COALESCE(SUM(CASE WHEN (${filter1.sql}) AND (${filter2.sql}) THEN 1 ELSE 0 END), 0) AS joint_count
      FROM traces t
      WHERE ${experimentClause} AND (${base.sql})
    `).get(
      ...filter1.parameters,
      ...filter2.parameters,
      ...filter1.parameters,
      ...filter2.parameters,
      ...experimentIds,
      ...base.parameters,
    )) as { total_count: number; filter1_count: number; filter2_count: number; joint_count: number };
    const { npmi, npmiSmoothed } = calculateNpmi(
      counts.joint_count,
      counts.filter1_count,
      counts.filter2_count,
      counts.total_count,
    );
    return {
      npmi: serializeCorrelationNumber(npmi),
      npmi_smoothed: serializeCorrelationNumber(npmiSmoothed),
      filter1_count: counts.filter1_count,
      filter2_count: counts.filter2_count,
      joint_count: counts.joint_count,
      total_count: counts.total_count,
    };
  }

  async queryTraceMetrics(options: QueryTraceMetricsOptions): Promise<{ data_points: TraceMetricDataPoint[] }> {
    const query = normalizeTraceMetricQuery(options);
    const { entityFilters, traceFilters } = partitionTraceMetricFilters(query.filters, query.viewType);
    const traceFilter = compileTraceFilter(
      traceFilters.map(normalizeTraceMetricTraceFilter).join(" AND "), query.experimentIds,
    );
    const experimentClause = `t.experiment_id IN (${query.experimentIds.map(() => "?").join(", ")})`;
    const timePredicates: string[] = [];
    const timeParameters: number[] = [];
    const spanCostMetric = query.viewType === "SPANS" && ["input_cost", "output_cost", "total_cost"].includes(query.metricName);
    if (!spanCostMetric && query.startTimeMs !== undefined) {
      timePredicates.push("t.timestamp_ms >= ?");
      timeParameters.push(query.startTimeMs);
    }
    if (!spanCostMetric && query.endTimeMs !== undefined) {
      timePredicates.push("t.timestamp_ms <= ?");
      timeParameters.push(query.endTimeMs);
    }
    const timeWhere = timePredicates.length === 0 ? "" : ` AND ${timePredicates.join(" AND ")}`;
    const traceRows = await this.db.prepare(`
      SELECT t.trace_id, t.name, t.status, t.timestamp_ms, t.execution_time_ms FROM traces t
      WHERE ${experimentClause} AND (${traceFilter.sql})${timeWhere}
      ORDER BY t.timestamp_ms, t.trace_id
    `).all<TraceMetricRow>(...query.experimentIds, ...traceFilter.parameters, ...timeParameters);

    const aggregator = new TraceMetricAggregator(query);
    // Keep only one batch of related rows live. Preserve the original order of floating-point sums.
    for (const rows of chunks(traceRows, 500)) {
      const ids = rows.map((row) => row.trace_id);
      const metadata = await loadTraceMetricMetadata(this.db, ids, query);
      if (query.viewType === "TRACES") {
        await addTraceMetrics(this.db, rows, metadata, query, aggregator);
      } else if (query.viewType === "SPANS") {
        await addSpanMetrics(this.db, ids, metadata, query, aggregator, entityFilters, spanCostMetric);
      } else {
        await addAssessmentMetrics(this.db, rows, query, aggregator, entityFilters);
      }
    }
    return { data_points: aggregator.results() };
  }

  async getTraceInfoV2(requestId: string): Promise<TraceInfoV2> {
    const row = await (this.getTraceRow(requestId));
    const requestMetadata = await (this.db.prepare("SELECT key, value FROM trace_metadata WHERE trace_id = ? ORDER BY key")
      .all(row.trace_id)) as TraceInfoV2["request_metadata"];
    const tags = await (this.db.prepare("SELECT key, value FROM trace_tags WHERE trace_id = ? ORDER BY key")
      .all(row.trace_id)) as TraceInfoV2["tags"];
    return {
      request_id: row.trace_id,
      experiment_id: String(row.experiment_id),
      timestamp_ms: row.timestamp_ms,
      execution_time_ms: row.execution_time_ms,
      status: row.status === "STATE_UNSPECIFIED" ? "TRACE_STATUS_UNSPECIFIED" : row.status,
      request_metadata: requestMetadata,
      tags,
    };
  }

  async getTraceInfoV3(traceId: string): Promise<TraceInfoV3> {
    return await (this.toTraceInfoV3(await (this.getTraceRow(traceId))));
  }

  async startTraceV3(input: {
    traceId: string;
    experimentId: string;
    clientRequestId?: string;
    timestampMs: number;
    executionTimeMs: number;
    state: TraceState;
    requestPreview?: string;
    responsePreview?: string;
    metadata: Record<string, string>;
    tags: Record<string, string>;
    assessments?: Record<string, unknown>[];
  }): Promise<TraceInfoV3> {
    const experiment = await (this.getExperimentRow(input.experimentId));
    if (experiment.lifecycle_stage !== "active") throw new MlflowServiceError("INVALID_STATE", 400, "Trace experiment is deleted.");
    const candidate = input.traceId.trim().toLowerCase();
    const traceId = candidate.startsWith("tr-") ? candidate : `tr-${candidate}`;
    if (!/^tr-[a-f0-9]{32}$/.test(traceId)) throw invalidParameter("trace_id must contain 32 hexadecimal characters.");
    const metadata = { ...input.metadata };
    const tags = { ...input.tags };
    delete tags[TRACE_SPANS_LOCATION_TAG];
    tags[TRACE_ARTIFACT_LOCATION_TAG] = appendArtifactUri(experiment.artifact_location, `traces/${traceId}/artifacts`);
    const tagName = tags["mlflow.traceName"];
    const name = metadata["mlflow.traceName"] ?? tagName ?? "trace";
    metadata["mlflow.traceName"] = name;
    delete tags["mlflow.traceName"];
    const now = Date.now();
    const assessmentTime = new Date(now).toISOString();
    const assessments = (input.assessments ?? []).map((assessmentInput) => {
      const assessmentId = assessmentInput.assessment_id === undefined
        ? `a-${randomUUID()}`
        : assessmentString(assessmentInput.assessment_id, "assessment_id");
      return normalizeAssessment(assessmentInput, {
        traceId,
        assessmentId,
        createTime: assessmentTime,
        lastUpdateTime: assessmentTime,
      });
    });
    const transaction = this.db.transaction(async () => {
      const lock = this.db.dialect === "sqlite" ? "" : " FOR UPDATE";
      const existing = await this.db.prepare(`SELECT * FROM traces WHERE trace_id = ?${lock}`).get(traceId) as TraceRow | undefined;
      if (existing === undefined) {
        await this.db.prepare(`
          INSERT INTO traces (
            trace_id, experiment_id, run_id, client_request_id, name, timestamp_ms,
            execution_time_ms, status, request_preview, response_preview, creation_time, last_update_time
          ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(traceId, experiment.experiment_id, input.clientRequestId ?? null, name, input.timestampMs,
          input.executionTimeMs, input.state, input.requestPreview ?? null, input.responsePreview ?? null, now, now);
      } else {
        if (String(existing.experiment_id) !== String(experiment.experiment_id)) {
          throw invalidParameter(`Trace '${traceId}' already belongs to another experiment.`);
        }
        const location = await this.db.prepare("SELECT value FROM trace_tags WHERE trace_id = ? AND key = ?")
          .get(traceId, TRACE_SPANS_LOCATION_TAG) as { value: string } | undefined;
        if (location?.value === "ARCHIVE_REPO") throw new MlflowServiceError("INVALID_STATE", 400, "Archived traces cannot be updated.");
        const hasName = input.metadata["mlflow.traceName"] !== undefined || tagName !== undefined;
        await this.db.prepare(`
          UPDATE traces SET client_request_id = ?, name = COALESCE(?, name), timestamp_ms = ?,
            execution_time_ms = ?, status = ?, request_preview = COALESCE(?, request_preview),
            response_preview = COALESCE(?, response_preview), last_update_time = ? WHERE trace_id = ?
        `).run(input.clientRequestId ?? null, hasName ? name : null, input.timestampMs, input.executionTimeMs,
          input.state, input.requestPreview ?? null, input.responsePreview ?? null, now, traceId);
        if (!hasName) delete metadata["mlflow.traceName"];
      }
      await (this.upsertTraceKeyValues("trace_metadata", traceId, metadata));
      await (this.upsertTraceKeyValues("trace_tags", traceId, tags));
      for (const assessment of assessments) {
        const previous = await this.db.prepare("SELECT trace_id, assessment_json FROM trace_assessments WHERE assessment_id = ?")
          .get(assessment.assessment_id) as { trace_id: string; assessment_json: string } | undefined;
        if (previous !== undefined) {
          if (previous.trace_id !== traceId) throw invalidParameter(`Assessment '${assessment.assessment_id}' belongs to another trace.`);
          const previousAssessment = JSON.parse(previous.assessment_json) as TraceAssessment;
          await this.updateAssessmentRow({ ...assessment, create_time: previousAssessment.create_time });
          continue;
        }
        if (assessment.overrides !== undefined) {
          const overridden = await (this.getAssessment(traceId, assessment.overrides));
          await (this.updateAssessmentRow({ ...overridden, valid: false }));
        }
        await (this.insertAssessmentRow(assessment));
      }
      return await (this.getTraceInfoV3(traceId));
    });
    try {
      return await transaction.immediate();
    } catch (error) {
      if (!isUniqueConstraint(error)) throw error;
      const existing = await this.db.prepare("SELECT trace_id FROM traces WHERE trace_id = ?").get(traceId);
      if (existing === undefined) throw error;
      return await transaction.immediate();
    }
  }

  async linkTracesToRun(traceIds: string[], runId: string): Promise<void> {
    if (traceIds.length === 0) return;
    if (traceIds.length > 100) throw invalidParameter("At most 100 trace_ids may be linked in one request.");
    await (this.getRunRow(runId));
    const uniqueTraceIds = [...new Set(await Promise.all(traceIds.map(async (traceId) => (await this.getTraceRow(traceId)).trace_id)))];
    const insert = this.db.prepare(`
      INSERT OR IGNORE INTO entity_associations (
        association_id, source_type, source_id, destination_type, destination_id, created_time
      ) VALUES (?, 'trace', ?, 'run', ?, ?)
    `);
    const transaction = this.db.transaction(async () => {
      const now = Date.now();
      for (const traceId of uniqueTraceIds) await (insert.run(randomUUID().replaceAll("-", ""), traceId, runId, now));
    });
    await (transaction.immediate());
  }

  async linkPromptsToTrace(traceId: string, promptVersions: Array<{ name: string; version: number }>): Promise<void> {
    if (promptVersions.length === 0) return;
    const normalizedTraceId = (await this.getTraceRow(traceId)).trace_id;
    const promptIds = [...new Set(promptVersions.map(({ name, version }) => {
      const promptName = validatePromptName(name);
      if (!Number.isSafeInteger(version) || version < 1) throw invalidParameter("Prompt versions must be positive safe integers.");
      return `${promptName}/${version}`;
    }))];
    const insert = this.db.prepare(`
      INSERT OR IGNORE INTO entity_associations (
        association_id, source_type, source_id, destination_type, destination_id, created_time
      ) VALUES (?, 'trace', ?, 'prompt_version', ?, ?)
    `);
    const transaction = this.db.transaction(async () => {
      const now = Date.now();
      for (const promptId of promptIds) await (insert.run(randomUUID().replaceAll("-", ""), normalizedTraceId, promptId, now));
    });
    await (transaction.immediate());
  }

  async batchGetTraceInfos(traceIds: string[], experimentIds: string[] = []): Promise<TraceInfoV3[]> {
    const uniqueTraceIds = [...new Set(traceIds)];
    if (uniqueTraceIds.length === 0) return [];
    const traceInfos = new Map<string, TraceInfoV3>();
    const experimentFilter = experimentIds.length === 0
      ? ""
      : ` AND experiment_id IN (${experimentIds.map(() => "?").join(", ")})`;
    for (let offset = 0; offset < uniqueTraceIds.length; offset += 500) {
      const batch = uniqueTraceIds.slice(offset, offset + 500);
      const rows = await (this.db.prepare(`
        SELECT * FROM traces
        WHERE trace_id IN (${batch.map(() => "?").join(", ")})${experimentFilter}
      `).all(...batch, ...experimentIds)) as TraceRow[];
      for (const row of rows) traceInfos.set(row.trace_id, await (this.toTraceInfoV3(row)));
    }
    return uniqueTraceIds.flatMap((traceId) => {
      const traceInfo = traceInfos.get(traceId);
      return traceInfo === undefined ? [] : [traceInfo];
    });
  }

  async batchGetTraces(traceIds: string[], experimentIds: string[] = []): Promise<MlflowTrace[]> {
    const traceInfos = await (this.batchGetTraceInfos(traceIds, experimentIds));
    if (traceInfos.length === 0) return [];
    const spansByTrace = new Map<string, OtlpSpan[]>();
    const traceIdsToFetch = traceInfos.map((traceInfo) => traceInfo.trace_id);
    for (let offset = 0; offset < traceIdsToFetch.length; offset += 500) {
      const batch = traceIdsToFetch.slice(offset, offset + 500);
      const rows = await (this.db.prepare(`
        SELECT trace_id, span_id, span_json FROM trace_spans
        WHERE trace_id IN (${batch.map(() => "?").join(", ")})
        ORDER BY trace_id, start_time_unix_nano ASC, span_id ASC
      `).all(...batch)) as Array<TraceSpanRow & { trace_id: string }>;
      for (const row of rows) {
        const spans = spansByTrace.get(row.trace_id) ?? [];
        spans.push(JSON.parse(row.span_json) as OtlpSpan);
        spansByTrace.set(row.trace_id, spans);
      }
    }
    const traces = traceInfos.flatMap((traceInfo) => {
      const spans = spansByTrace.get(traceInfo.trace_id);
      return spans === undefined || spans.length === 0 ? [] : [{ trace_info: traceInfo, spans }];
    });
    const returned = new Set(traces.map((trace) => trace.trace_info.trace_id));
    for (const traceInfo of traceInfos) {
      if (returned.has(traceInfo.trace_id)
        || (traceInfo.tags[TRACE_ARCHIVE_LOCATION_TAG] === undefined && traceInfo.tags[TRACE_ARTIFACT_LOCATION_TAG] === undefined)) continue;
      traces.push(await this.getTrace(traceInfo.trace_id));
    }
    return traces;
  }

  async getTrace(traceId: string, options: { allowPartial?: boolean } = {}): Promise<MlflowTrace> {
    const row = await (this.getTraceRow(traceId));
    const tagRows = await (this.db.prepare("SELECT key, value FROM trace_tags WHERE trace_id = ? AND key IN (?, ?, ?)")
      .all(row.trace_id, TRACE_SPANS_LOCATION_TAG, TRACE_ARCHIVE_LOCATION_TAG, TRACE_ARTIFACT_LOCATION_TAG)) as Array<{ key: string; value: string }>;
    const traceTags = new Map(tagRows.map((tag) => [tag.key, tag.value]));
    const archiveUri = traceTags.get(TRACE_ARCHIVE_LOCATION_TAG);
    if (traceTags.get(TRACE_SPANS_LOCATION_TAG) === "ARCHIVE_REPO" && archiveUri !== undefined) {
      return {
        trace_info: await (this.toTraceInfoV3(row)),
        spans: await this.readArchivedTraceSpans(archiveUri, row),
      };
    }
    const spans = await (this.db.prepare(`
      SELECT span_json FROM trace_spans WHERE trace_id = ?
      ORDER BY start_time_unix_nano ASC, span_id ASC
    `).all(row.trace_id)) as TraceSpanRow[];
    let normalizedSpans = spans.map((span) => JSON.parse(span.span_json) as OtlpSpan);
    if (normalizedSpans.length === 0) {
      const artifactLocation = traceTags.get(TRACE_ARTIFACT_LOCATION_TAG);
      if (artifactLocation !== undefined) {
        try {
          normalizedSpans = await readTraceArtifactSpans(
            artifactLocation,
            row.trace_id,
            this.s3ArtifactStoreOptions,
            this.artifacts,
          );
        } catch (error) {
          if (!(error instanceof MalformedTraceArtifactError)) throw error;
          throw new MlflowServiceError("INTERNAL_ERROR", 500, error.message);
        }
      }
    }
    if (normalizedSpans.length === 0 && options.allowPartial !== true) {
      throw new MlflowServiceError("RESOURCE_DOES_NOT_EXIST", 404, `Trace with ID '${traceId}' is not fully exported yet.`);
    }
    return {
      trace_info: await (this.toTraceInfoV3(row)),
      spans: normalizedSpans,
    };
  }

  async archiveTraceSpans(traceId: string, location: string): Promise<boolean> {
    const normalizedLocation = normalizeTraceArchiveLocation(location);
    const transaction = this.db.transaction(async () => {
      const lock = this.db.dialect === "sqlite" ? "" : " FOR UPDATE";
      const row = await (this.db.prepare(`SELECT * FROM traces WHERE trace_id = ?${lock}`).get(traceId)) as TraceRow | undefined;
      if (row === undefined || row.status === "IN_PROGRESS") return false;
      const marker = await (this.db.prepare("SELECT value FROM trace_tags WHERE trace_id = ? AND key = ?")
        .get(row.trace_id, TRACE_SPANS_LOCATION_TAG)) as { value: string } | undefined;
      if (marker?.value === "ARCHIVE_REPO") return false;
      const rows = await (this.db.prepare(`
        SELECT span_json FROM trace_spans WHERE trace_id = ?
        ORDER BY start_time_unix_nano ASC, span_id ASC
      `).all(row.trace_id)) as TraceSpanRow[];
      let spans: OtlpSpan[];
      if (rows.length > 0) {
        try {
          spans = rows.map(({ span_json }) => {
            const parsed: unknown = JSON.parse(span_json);
            if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("Expected an OTLP span object.");
            return parsed as OtlpSpan;
          });
        } catch {
          throw new MalformedTraceArchiveError(`Trace '${traceId}' contains malformed span data.`);
        }
      } else {
        const artifactLocation = await (this.db.prepare("SELECT value FROM trace_tags WHERE trace_id = ? AND key = ?")
          .get(row.trace_id, TRACE_ARTIFACT_LOCATION_TAG)) as { value: string } | undefined;
        if (artifactLocation === undefined) throw new MalformedTraceArchiveError(`Trace '${traceId}' has no span payload to archive.`);
        try {
          spans = await readTraceArtifactSpans(
            artifactLocation.value,
            row.trace_id,
            this.s3ArtifactStoreOptions,
            this.artifacts,
          );
        } catch (error) {
          if (error instanceof MalformedTraceArtifactError
            || (error instanceof MlflowServiceError && error.statusCode === 404)) {
            throw new MalformedTraceArchiveError(`Trace '${traceId}' artifact span data could not be read.`);
          }
          throw error;
        }
      }
      if (spans.length === 0) throw new MalformedTraceArchiveError(`Trace '${traceId}' has no span payload to archive.`);
      const archiveUri = traceArchiveUri(normalizedLocation, this.workspaceName, String(row.experiment_id), row.trace_id);
      const repository = this.getTraceArchiveStore(normalizedLocation);
      await repository.write(
        TRACE_ARCHIVE_ROOT_KEY,
        traceArchiveArtifactPath(this.workspaceName, String(row.experiment_id), row.trace_id),
        Buffer.from(JSON.stringify(spans), "utf8"),
      );
      await (this.db.prepare(`
        INSERT INTO trace_tags (trace_id, key, value) VALUES (?, ?, ?)
        ON CONFLICT(trace_id, key) DO UPDATE SET value = excluded.value
      `).run(row.trace_id, TRACE_ARCHIVE_LOCATION_TAG, archiveUri));
      await (this.db.prepare(`
        INSERT INTO trace_tags (trace_id, key, value) VALUES (?, ?, 'ARCHIVE_REPO')
        ON CONFLICT(trace_id, key) DO UPDATE SET value = excluded.value
      `).run(row.trace_id, TRACE_SPANS_LOCATION_TAG));
      await (this.db.prepare("DELETE FROM trace_spans WHERE trace_id = ?").run(row.trace_id));
      const traceExports = await (this.db.prepare(
        "SELECT export_id FROM trace_export_members WHERE trace_id = ?",
      ).all(row.trace_id)) as Array<{ export_id: string }>;
      for (const traceExport of traceExports) {
        const unarchivedMember = await (this.db.prepare(`
          SELECT 1 FROM trace_export_members member
          WHERE member.export_id = ?
            AND NOT EXISTS (
              SELECT 1 FROM trace_tags archived
              WHERE archived.trace_id = member.trace_id
                AND archived.key = ? AND archived.value = 'ARCHIVE_REPO'
            )
          LIMIT 1
        `).get(traceExport.export_id, TRACE_SPANS_LOCATION_TAG));
        if (unarchivedMember === undefined) {
          await (this.db.prepare("DELETE FROM trace_exports WHERE export_id = ?").run(traceExport.export_id));
        }
      }
      return true;
    });
    return await transaction.immediate();
  }

  async markTraceArchivalFailure(traceId: string, reason: "MALFORMED_TRACE"): Promise<void> {
    const row = await (this.getTraceRow(traceId));
    await (this.db.prepare(`
      INSERT INTO trace_tags (trace_id, key, value) VALUES (?, ?, ?)
      ON CONFLICT(trace_id, key) DO UPDATE SET value = excluded.value
    `).run(row.trace_id, TRACE_ARCHIVAL_FAILURE_TAG, reason));
  }

  async clearTraceArchiveNow(experimentId: string): Promise<void> {
    const row = await (this.getExperimentRow(experimentId));
    await (this.db.prepare("DELETE FROM experiment_tags WHERE experiment_id = ? AND key = ?")
      .run(row.experiment_id, TRACE_EXPERIMENT_ARCHIVE_NOW_TAG));
  }

  async searchTraceArchivalCandidates(
    cutoffTimeMs: number,
    cursor: { timestampMs: number; traceId: string } | undefined,
    maxResults: number,
    experimentId?: string,
  ): Promise<Array<{ trace_id: string; experiment_id: string; timestamp_ms: number }>> {
    if (!Number.isSafeInteger(cutoffTimeMs) || !Number.isSafeInteger(maxResults) || maxResults < 1) {
      throw invalidParameter("Trace archival candidate limits must be positive safe integers.");
    }
    const cursorPredicate = cursor === undefined ? "" : " AND (t.timestamp_ms > ? OR (t.timestamp_ms = ? AND t.trace_id > ?))";
    const experimentPredicate = experimentId === undefined ? "" : " AND t.experiment_id = ?";
    const parameters: unknown[] = [
      cutoffTimeMs,
      TRACE_SPANS_LOCATION_TAG,
      "ARCHIVE_REPO",
      TRACE_ARCHIVAL_FAILURE_TAG,
      TRACE_ARTIFACT_LOCATION_TAG,
    ];
    if (experimentId !== undefined) parameters.push(experimentId);
    if (cursor !== undefined) parameters.push(cursor.timestampMs, cursor.timestampMs, cursor.traceId);
    parameters.push(maxResults);
    const rows = await (this.db.prepare(`
      SELECT t.trace_id, t.experiment_id, t.timestamp_ms
      FROM traces t
      WHERE t.status <> 'IN_PROGRESS'
        AND t.timestamp_ms <= ?
        AND (
          EXISTS (SELECT 1 FROM trace_spans s WHERE s.trace_id = t.trace_id)
          OR EXISTS (
            SELECT 1 FROM trace_tags artifact
            WHERE artifact.trace_id = t.trace_id AND artifact.key = ?
          )
        )
        AND NOT EXISTS (
          SELECT 1 FROM trace_tags archived
          WHERE archived.trace_id = t.trace_id AND archived.key = ? AND archived.value = ?
        )
        AND NOT EXISTS (
          SELECT 1 FROM trace_tags failed
          WHERE failed.trace_id = t.trace_id AND failed.key = ?
        )${experimentPredicate}${cursorPredicate}
      ORDER BY t.timestamp_ms ASC, t.trace_id ASC
      LIMIT ?
    `).all(...parameters)) as Array<{ trace_id: string; experiment_id: number; timestamp_ms: number }>;
    return rows.map((row) => ({ ...row, experiment_id: String(row.experiment_id) }));
  }

  private getTraceArchiveStore(location: string): MlflowArtifactStore {
    const normalized = normalizeTraceArchiveLocation(location);
    const existing = this.traceArchiveStores.get(normalized);
    if (existing !== undefined) return existing;
    const repository = createTraceArchiveArtifactStore(normalized, this.s3ArtifactStoreOptions);
    this.traceArchiveStores.set(normalized, repository);
    return repository;
  }

  private async readArchivedTraceSpans(archiveUri: string, row: TraceRow): Promise<OtlpSpan[]> {
    const resolved = resolveTraceArchiveUri(archiveUri, this.workspaceName, String(row.experiment_id), row.trace_id);
    const repository = this.getTraceArchiveStore(resolved.location);
    const contents = await repository.read(TRACE_ARCHIVE_ROOT_KEY, resolved.artifactPath);
    try {
      const parsed: unknown = JSON.parse(Buffer.from(contents).toString("utf8"));
      if (!Array.isArray(parsed) || parsed.some((span) => typeof span !== "object" || span === null || Array.isArray(span))) {
        throw new Error("Expected an array of OTLP span objects.");
      }
      return parsed as OtlpSpan[];
    } catch {
      throw new MlflowServiceError("INTERNAL_ERROR", 500, `Archived trace '${row.trace_id}' contains malformed span data.`);
    }
  }

  async setTraceTag(traceId: string, key: string, value: string): Promise<void> {
    if (key === TRACE_ARTIFACT_LOCATION_TAG || key === TRACE_SPANS_LOCATION_TAG) throw invalidParameter("Trace storage locations are managed by the server.");
    const row = await (this.getTraceRow(traceId));
    assertMlflowName(key, "Trace tag key");
    assertBatchStringLength(key, 250, "Trace tag key");
    assertBatchStringLength(value, 8000, "Trace tag value");
    await (this.db.prepare(`
      INSERT INTO trace_tags (trace_id, key, value) VALUES (?, ?, ?)
      ON CONFLICT(trace_id, key) DO UPDATE SET value = excluded.value
    `).run(row.trace_id, key, value));
  }

  async deleteTraceTag(traceId: string, key: string): Promise<void> {
    if (key === TRACE_ARTIFACT_LOCATION_TAG || key === TRACE_SPANS_LOCATION_TAG) throw invalidParameter("Trace storage locations are managed by the server.");
    const row = await (this.getTraceRow(traceId));
    assertMlflowName(key, "Trace tag key");
    assertBatchStringLength(key, 250, "Trace tag key");
    const result = await (this.db.prepare("DELETE FROM trace_tags WHERE trace_id = ? AND key = ?").run(row.trace_id, key));
    if (result.changes === 0) throw missingResource("Trace tag", key);
  }

  async deleteTraces(
    experimentId: string,
    options: {
      requestIds?: string[];
      maxTimestampMillis?: number;
      maxTraces?: number;
      onArchiveCleanupFailure?: (traceId: string, error: unknown) => void;
    },
  ): Promise<number> {
    const experiment = await (this.getExperimentRow(experimentId));
    const requestIds = [...new Set(options.requestIds ?? [])];
    const hasTimestamp = options.maxTimestampMillis !== undefined;
    const hasLimit = options.maxTraces !== undefined;
    if (requestIds.length > 0 && (hasTimestamp || hasLimit)) {
      throw invalidParameter("Specify trace IDs or a time-based deletion limit, not both.");
    }

    let ids: string[];
    if (requestIds.length > 0) {
      ids = requestIds.map((requestId) => normalizeTraceId(requestId));
      const matching = new Set<string>();
      for (let index = 0; index < ids.length; index += 500) {
        const batch = ids.slice(index, index + 500);
        const placeholders = batch.map(() => "?").join(", ");
        const rows = await (this.db.prepare(`
          SELECT trace_id FROM traces WHERE experiment_id = ? AND trace_id IN (${placeholders})
        `).all(experiment.experiment_id, ...batch)) as Array<{ trace_id: string }>;
        for (const row of rows) matching.add(row.trace_id);
      }
      ids = [...matching];
    } else {
      if (!hasTimestamp || !hasLimit) {
        throw invalidParameter("Provide request_ids or both max_timestamp_millis and max_traces.");
      }
      const maxTimestamp = options.maxTimestampMillis!;
      const maxTraces = options.maxTraces!;
      if (!Number.isSafeInteger(maxTimestamp)) {
        throw invalidParameter("'max_timestamp_millis' must be a safe integer.");
      }
      if (!Number.isSafeInteger(maxTraces) || maxTraces <= 0 || maxTraces > 2_147_483_647) {
        throw invalidParameter("'max_traces' must be a positive 32-bit integer.");
      }
      ids = (await (this.db.prepare(`
        SELECT trace_id FROM traces
        WHERE experiment_id = ? AND timestamp_ms <= ?
        ORDER BY timestamp_ms ASC, trace_id ASC LIMIT ?
      `).all(experiment.experiment_id, maxTimestamp, maxTraces)) as Array<{ trace_id: string }>).map((row) => row.trace_id);
    }

    if (ids.length === 0) return 0;
    const deleteTraceRows = async (traceIds: string[]): Promise<number> => {
      if (traceIds.length === 0) return 0;
      let deleted = 0;
      for (let index = 0; index < traceIds.length; index += 500) {
        const batch = traceIds.slice(index, index + 500);
        const placeholders = batch.map(() => "?").join(", ");
        const exports = await (this.db.prepare(`
          SELECT DISTINCT export_id FROM trace_export_members WHERE trace_id IN (${placeholders})
        `).all(...batch)) as Array<{ export_id: string }>;
        for (const exportRow of exports) {
          await (this.db.prepare("DELETE FROM trace_exports WHERE export_id = ?").run(exportRow.export_id));
        }
        await (this.db.prepare(`
          DELETE FROM review_queue_items WHERE item_id IN (${placeholders})
        `).run(...batch));
        deleted += (await this.db.prepare(`
          DELETE FROM traces WHERE experiment_id = ? AND trace_id IN (${placeholders})
        `).run(experiment.experiment_id, ...batch)).changes;
      }
      return deleted;
    };
    const lockClause = this.db.dialect === "postgresql"
      ? " FOR UPDATE OF trace"
      : this.db.dialect === "mysql" ? " FOR UPDATE"
      : "";
    const traceTableHint = this.db.dialect === "mssql" ? " WITH (UPDLOCK, ROWLOCK)" : "";
    const selectionTransaction = this.db.transaction(async () => {
      let deletedDatabaseTraces = 0;
      const archivedTraces: Array<{ trace_id: string; archive_uri?: string }> = [];
      for (let index = 0; index < ids.length; index += 500) {
        const batch = ids.slice(index, index + 500);
        const placeholders = batch.map(() => "?").join(", ");
        const rows = await (this.db.prepare(`
          SELECT trace.trace_id, spans_location.value AS spans_location, archive_location.value AS archive_uri
          FROM traces trace${traceTableHint}
          LEFT JOIN trace_tags spans_location
            ON spans_location.trace_id = trace.trace_id AND spans_location.key = ?
          LEFT JOIN trace_tags archive_location
            ON archive_location.trace_id = trace.trace_id AND archive_location.key = ?
          WHERE trace.experiment_id = ? AND trace.trace_id IN (${placeholders})
          ORDER BY trace.timestamp_ms ASC, trace.trace_id ASC${lockClause}
        `).all(TRACE_SPANS_LOCATION_TAG, TRACE_ARCHIVE_LOCATION_TAG, experiment.experiment_id, ...batch)) as Array<{
          trace_id: string;
          spans_location: string | null;
          archive_uri: string | null;
        }>;
        const databaseTraceIds: string[] = [];
        for (const row of rows) {
          if (row.spans_location === "ARCHIVE_REPO") {
            archivedTraces.push({
              trace_id: row.trace_id,
              ...(row.archive_uri === null ? {} : { archive_uri: row.archive_uri }),
            });
          } else {
            databaseTraceIds.push(row.trace_id);
          }
        }
        deletedDatabaseTraces += await deleteTraceRows(databaseTraceIds);
      }
      return { deletedDatabaseTraces, archivedTraces };
    });
    const selected = await selectionTransaction.immediate();
    if (selected.archivedTraces.length === 0) return selected.deletedDatabaseTraces;

    const archivedTraceIds: string[] = [];
    const archiveUris = new Map(selected.archivedTraces.map((trace) => [trace.trace_id, trace.archive_uri]));
    for (const trace of selected.archivedTraces) {
      if (trace.archive_uri !== undefined) {
        try {
          const resolved = resolveTraceArchiveUri(
            trace.archive_uri,
            this.workspaceName,
            String(experiment.experiment_id),
            trace.trace_id,
          );
          await (this.getTraceArchiveStore(resolved.location).delete(TRACE_ARCHIVE_ROOT_KEY, resolved.artifactPath));
        } catch (error) {
          if (!isMissingTraceArchiveArtifact(error)) {
            options.onArchiveCleanupFailure?.(trace.trace_id, error);
            continue;
          }
        }
      }
      archivedTraceIds.push(trace.trace_id);
    }
    if (archivedTraceIds.length === 0) return selected.deletedDatabaseTraces;

    const archivedDeleteTransaction = this.db.transaction(async () => {
      let deletedArchivedTraces = 0;
      for (let index = 0; index < archivedTraceIds.length; index += 500) {
        const batch = archivedTraceIds.slice(index, index + 500);
        const placeholders = batch.map(() => "?").join(", ");
        const rows = await (this.db.prepare(`
          SELECT trace.trace_id, spans_location.value AS spans_location, archive_location.value AS archive_uri
          FROM traces trace${traceTableHint}
          LEFT JOIN trace_tags spans_location
            ON spans_location.trace_id = trace.trace_id AND spans_location.key = ?
          LEFT JOIN trace_tags archive_location
            ON archive_location.trace_id = trace.trace_id AND archive_location.key = ?
          WHERE trace.experiment_id = ? AND trace.trace_id IN (${placeholders})
          ORDER BY trace.timestamp_ms ASC, trace.trace_id ASC${lockClause}
        `).all(TRACE_SPANS_LOCATION_TAG, TRACE_ARCHIVE_LOCATION_TAG, experiment.experiment_id, ...batch)) as Array<{
          trace_id: string;
          spans_location: string | null;
          archive_uri: string | null;
        }>;
        const stillArchivedTraceIds = rows
          .filter((row) =>
            row.spans_location === "ARCHIVE_REPO"
            && (row.archive_uri ?? undefined) === archiveUris.get(row.trace_id)
          )
          .map((row) => row.trace_id);
        deletedArchivedTraces += await deleteTraceRows(stillArchivedTraceIds);
      }
      return deletedArchivedTraces;
    });
    return selected.deletedDatabaseTraces + await archivedDeleteTransaction.immediate();
  }

  async createAssessment(input: Record<string, unknown>): Promise<TraceAssessment> {
    const traceId = assessmentString(input.trace_id, "trace_id");
    const trace = await (this.getTraceRow(traceId));
    const assessmentId = input.assessment_id === undefined
      ? `a-${randomUUID()}`
      : assessmentString(input.assessment_id, "assessment_id");
    const now = new Date().toISOString();
    const assessment = normalizeAssessment(input, {
      traceId: trace.trace_id,
      assessmentId,
      createTime: now,
      lastUpdateTime: now,
    });
    await (this.validateAssessmentSpan(trace.trace_id, assessment.span_id));
    if (await (this.db.prepare("SELECT 1 FROM trace_assessments WHERE assessment_id = ?").get(assessmentId)) !== undefined) {
      throw new MlflowServiceError("ALREADY_EXISTS", 409, `Assessment '${assessmentId}' already exists.`);
    }

    const transaction = this.db.transaction(async () => {
      if (assessment.overrides !== undefined) {
        const overridden = await (this.getAssessment(trace.trace_id, assessment.overrides));
        const invalidated = { ...overridden, valid: false };
        await (this.updateAssessmentRow(invalidated));
      }
      await (this.insertAssessmentRow(assessment));
    });
    await (transaction());
    return assessment;
  }

  async getAssessment(traceId: string, assessmentId: string): Promise<TraceAssessment> {
    const trace = await (this.getTraceRow(traceId));
    const row = await (this.db.prepare(`
      SELECT assessment_json FROM trace_assessments WHERE trace_id = ? AND assessment_id = ?
    `).get(trace.trace_id, assessmentId)) as { assessment_json: string } | undefined;
    if (row === undefined) throw missingResource("Assessment", assessmentId);
    return JSON.parse(row.assessment_json) as TraceAssessment;
  }

  async updateAssessment(
    traceId: string,
    assessmentId: string,
    input: Record<string, unknown>,
    updateMask: string[],
  ): Promise<TraceAssessment> {
    const existing = await (this.getAssessment(traceId, assessmentId));
    const next: TraceAssessment = { ...existing };
    if (input.trace_id !== undefined && input.trace_id !== existing.trace_id) {
      throw invalidParameter("The assessment trace_id cannot be changed.");
    }
    if (input.assessment_id !== undefined && input.assessment_id !== existing.assessment_id) {
      throw invalidParameter("The assessment_id cannot be changed.");
    }
    for (const path of updateMask) {
      switch (path) {
        case "assessment_name":
          next.assessment_name = assessmentString(input.assessment_name, "assessment_name");
          validateAssessmentName(next.assessment_name);
          break;
        case "feedback":
          if (existing.feedback === undefined) throw invalidParameter("Feedback can be updated only on a feedback assessment.");
          next.feedback = parseAssessmentFeedback(input.feedback);
          break;
        case "expectation":
          if (existing.expectation === undefined) throw invalidParameter("Expectation can be updated only on an expectation assessment.");
          next.expectation = parseAssessmentExpectation(input.expectation);
          break;
        case "rationale":
          if (existing.expectation !== undefined) throw invalidParameter("Rationale can be updated only on a feedback assessment.");
          if (input.rationale === undefined || input.rationale === null) delete next.rationale;
          else next.rationale = assessmentString(input.rationale, "rationale", true);
          break;
        case "metadata":
          if (input.metadata === undefined || input.metadata === null) delete next.metadata;
          else next.metadata = { ...(existing.metadata ?? {}), ...parseAssessmentMetadata(input.metadata) };
          break;
        default:
          throw invalidParameter(`Assessment field '${path}' cannot be updated.`);
      }
    }
    if (updateMask.length === 0) throw invalidParameter("'update_mask' must include at least one field.");
    next.last_update_time = new Date().toISOString();
    const updated = normalizeAssessment(next as unknown as Record<string, unknown>, {
      traceId: existing.trace_id,
      assessmentId: existing.assessment_id,
      createTime: existing.create_time,
      lastUpdateTime: next.last_update_time,
    });
    await (this.updateAssessmentRow(updated));
    return updated;
  }

  async deleteAssessment(traceId: string, assessmentId: string): Promise<void> {
    const existing = await (this.getAssessment(traceId, assessmentId));
    const transaction = this.db.transaction(async () => {
      await (this.db.prepare("DELETE FROM trace_assessments WHERE trace_id = ? AND assessment_id = ?")
        .run(existing.trace_id, existing.assessment_id));
      if (existing.overrides !== undefined) {
        const remaining = await (this.db.prepare(`
          SELECT 1 FROM trace_assessments WHERE trace_id = ? AND overrides = ? LIMIT 1
        `).get(existing.trace_id, existing.overrides));
        if (remaining === undefined) {
          const overridden = await (this.db.prepare(`
            SELECT assessment_json FROM trace_assessments WHERE trace_id = ? AND assessment_id = ?
          `).get(existing.trace_id, existing.overrides)) as { assessment_json: string } | undefined;
          if (overridden !== undefined) {
            await (this.updateAssessmentRow({ ...JSON.parse(overridden.assessment_json) as TraceAssessment, valid: true }));
          }
        }
      }
    });
    await (transaction());
  }

  async listArtifacts(runId: string, artifactPath = "", pageToken?: string): Promise<{ root_uri: string; files: FileInfo[]; next_page_token?: string }> {
    const run = await this.getRunRow(runId);
    const normalizedPath = normalizeArtifactPath(artifactPath, true);
    const scope = scopeHash({ domain: "artifact-list", runId, artifactPath });
    const limit = 1000;
    const storePageToken = readArtifactPageToken(pageToken, scope);
    return await this.withArtifactStoreLocation(run.artifact_uri, async ({ store, rootKey }) => {
      const page = await store.list(rootKey, normalizedPath, {
        maxResults: limit,
        ...(storePageToken === undefined ? {} : { pageToken: storePageToken }),
      });
      const result: { root_uri: string; files: FileInfo[]; next_page_token?: string } = {
        root_uri: run.artifact_uri,
        files: page.files,
      };
      if (page.nextPageToken !== undefined) result.next_page_token = writeArtifactPageToken(page.nextPageToken, scope);
      return result;
    });
  }

  async readArtifact(runId: string, artifactPath: string): Promise<Uint8Array> {
    const run = await this.getRunRow(runId);
    return await this.withArtifactStoreLocation(run.artifact_uri, async ({ store, rootKey }) =>
      await store.read(rootKey, normalizeArtifactPath(artifactPath)));
  }

  async openArtifactStream(runId: string, artifactPath: string): Promise<Readable> {
    const run = await this.getRunRow(runId);
    return await this.openArtifactStreamAtLocation(run.artifact_uri, artifactPath);
  }

  async writeArtifact(runId: string, artifactPath: string, bytes: Uint8Array): Promise<void> {
    const run = await this.getRunRow(runId);
    await this.withArtifactStoreLocation(run.artifact_uri, async ({ store, rootKey }) =>
      await store.write(rootKey, normalizeArtifactPath(artifactPath), bytes));
  }

  async writeArtifactStream(runId: string, artifactPath: string, source: Readable): Promise<void> {
    const run = await this.getRunRow(runId);
    await this.withArtifactStoreLocation(run.artifact_uri, async ({ store, rootKey }) =>
      await writeArtifactStream(store, rootKey, normalizeArtifactPath(artifactPath), source));
  }

  async writeArtifactMultipart(runId: string, artifactPath: string, partPaths: string[]): Promise<void> {
    const run = await this.getRunRow(runId);
    await this.withArtifactStoreLocation(run.artifact_uri, async ({ store, rootKey }) =>
      await store.writeMultipart(rootKey, normalizeArtifactPath(artifactPath), partPaths));
  }

  async deleteArtifact(runId: string, artifactPath: string): Promise<void> {
    const run = await this.getRunRow(runId);
    await this.withArtifactStoreLocation(run.artifact_uri, async ({ store, rootKey }) =>
      await store.delete(rootKey, normalizeArtifactPath(artifactPath)));
  }

  async createPresignedArtifactUploadUrl(
    runId: string,
    artifactPath: string,
    expiresInSeconds = 900,
    contentType?: string,
  ): Promise<MlflowPresignedArtifactUrl> {
    const run = await this.getRunRow(runId);
    return await this.withArtifactStoreLocation(run.artifact_uri, async ({ store, rootKey }) =>
      await this.presignUpload(store, rootKey, artifactPath, expiresInSeconds, contentType));
  }

  async createPresignedLoggedModelArtifactUploadUrl(
    modelId: string,
    artifactPath: string,
    expiresInSeconds = 900,
    contentType?: string,
  ): Promise<MlflowPresignedArtifactUrl> {
    const row = await this.getLoggedModelRow(modelId);
    return await this.withArtifactStoreLocation(row.artifact_uri, async ({ store, rootKey }) =>
      await this.presignUpload(store, rootKey, artifactPath, expiresInSeconds, contentType));
  }

  async createPresignedArtifactDownloadUrl(
    runId: string,
    artifactPath: string,
    expiresInSeconds = 300,
  ): Promise<MlflowPresignedArtifactUrl> {
    const run = await this.getRunRow(runId);
    return await this.presignArtifactAtLocation(run.artifact_uri, artifactPath, expiresInSeconds);
  }

  async createPresignedLoggedModelArtifactDownloadUrl(
    modelId: string,
    artifactPath: string,
    expiresInSeconds = 300,
  ): Promise<MlflowPresignedArtifactUrl> {
    const row = await this.getLoggedModelRow(modelId);
    return await this.presignArtifactAtLocation(row.artifact_uri, artifactPath, expiresInSeconds);
  }

  async createPresignedModelVersionArtifactDownloadUrl(
    name: string,
    version: string,
    artifactPath: string,
    expiresInSeconds = 300,
  ): Promise<MlflowPresignedArtifactUrl> {
    const path = normalizeArtifactPath(artifactPath);
    const row = await this.getVersionRow(name, version);
    const modelVersion = await this.toModelVersion(row);
    const source = /^models:\/m-[a-f\d]{32}$/i.test(row.source) ? row.source : row.storage_location || row.source;
    const runSource = /^runs:\/([^/]+)(?:\/(.*))?$/.exec(source);
    if (runSource !== null) {
      const runId = decodeArtifactUriSegment(runSource[1]!);
      const sourcePath = runSource[2] === undefined ? "" : decodeArtifactUriPath(runSource[2]);
      return await this.createPresignedArtifactDownloadUrl(
        runId,
        normalizeArtifactPath([sourcePath, path].filter(Boolean).join("/")),
        expiresInSeconds,
      );
    }

    if (source.startsWith("models:/")) {
      const sourceSegments = source.slice("models:/".length).split("/").filter(Boolean).map(decodeArtifactUriSegment);
      if (sourceSegments.length === 1 && sourceSegments[0]!.startsWith("m-")) {
        return await this.createPresignedLoggedModelArtifactDownloadUrl(sourceSegments[0]!, path, expiresInSeconds);
      }
      if (sourceSegments.length === 2) {
        return await this.createPresignedModelVersionArtifactDownloadUrl(sourceSegments[0]!, sourceSegments[1]!, path, expiresInSeconds);
      }
      throw invalidParameter("Model version models:/ source must identify a logged model or model version.");
    }

    if (source.startsWith("mlflow-artifacts:/") && !source.startsWith("mlflow-artifacts://")) {
      const segments = source.slice("mlflow-artifacts:/".length).split("/").filter(Boolean);
      for (let index = 0; index < segments.length; index += 1) {
        if (segments[index] !== "artifacts") continue;
        const artifactUri = `mlflow-artifacts:/${segments.slice(0, index + 1).join("/")}`;
        const sourcePath = decodeArtifactUriPath(segments.slice(index + 1).join("/"));
        const runId = await this.findRunIdByArtifactUri(artifactUri);
        if (runId !== undefined) {
          return await this.createPresignedArtifactDownloadUrl(
            runId,
            normalizeArtifactPath([sourcePath, path].filter(Boolean).join("/")),
            expiresInSeconds,
          );
        }
        const modelId = await this.findLoggedModelIdByArtifactUri(artifactUri);
        if (modelId !== undefined) {
          return await this.createPresignedLoggedModelArtifactDownloadUrl(
            modelId,
            normalizeArtifactPath([sourcePath, path].filter(Boolean).join("/")),
            expiresInSeconds,
          );
        }
      }
      throw missingResource("Model version artifact", source);
    }

    if (source.startsWith("file:") || isAbsolute(source)) {
      if (modelVersion.model_id !== undefined) {
        const model = await this.getLoggedModelRow(modelVersion.model_id);
        const sourcePath = localArtifactPathWithinRoot(source, model.artifact_uri);
        if (sourcePath === undefined) throw invalidParameter("Model version source is outside its logged model artifact directory.");
        return await this.createPresignedLoggedModelArtifactDownloadUrl(
          modelVersion.model_id,
          normalizeArtifactPath([sourcePath, path].filter(Boolean).join("/")),
          expiresInSeconds,
        );
      }
      const loggedModelId = await this.findLoggedModelIdByArtifactUri(source);
      if (loggedModelId !== undefined) return await this.createPresignedLoggedModelArtifactDownloadUrl(loggedModelId, path, expiresInSeconds);
      if (modelVersion.run_id !== undefined) {
        const run = await this.getRunRow(modelVersion.run_id);
        const sourcePath = localArtifactPathWithinRoot(source, run.artifact_uri);
        if (sourcePath === undefined) throw invalidParameter("Model version source is outside its run artifact directory.");
        return await this.createPresignedArtifactDownloadUrl(
          modelVersion.run_id,
          normalizeArtifactPath([sourcePath, path].filter(Boolean).join("/")),
          expiresInSeconds,
        );
      }
      throw invalidParameter("A local model version source must identify its run or logged model.");
    }

    if (isRemoteArtifactUri(source)) {
      return await this.presignArtifactAtLocation(source, path, expiresInSeconds);
    }

    throw invalidParameter(`Model version artifact source '${source}' uses an unsupported URI scheme.`);
  }

  private async presignUpload(
    store: MlflowArtifactStore,
    rootKey: string,
    artifactPath: string,
    expiresInSeconds: number,
    contentType?: string,
  ): Promise<MlflowPresignedArtifactUrl> {
    if (store.presignUpload === undefined || store.supportsPresignedUploads === false) throw presignedUrlsUnavailable();
    return await store.presignUpload(
      rootKey,
      normalizeArtifactPath(artifactPath),
      expiresInSeconds,
      contentType,
    );
  }

  private async presignArtifactAtLocation(
    artifactUri: string,
    artifactPath: string,
    expiresInSeconds: number,
  ): Promise<MlflowPresignedArtifactUrl> {
    return await this.withArtifactStoreLocation(artifactUri, async ({ store, rootKey }) => {
      if (store.presignDownload === undefined || store.supportsPresignedDownloads === false) throw presignedUrlsUnavailable();
      return await store.presignDownload(rootKey, normalizeArtifactPath(artifactPath), expiresInSeconds);
    });
  }

  async createLoggedModel(experimentId: string, options: CreateLoggedModelOptions = {}): Promise<LoggedModel> {
    const experiment = await (this.getExperimentRow(experimentId));
    if (experiment.lifecycle_stage !== "active") throw new MlflowServiceError("INVALID_STATE", 400, "Logged models can be created only in active experiments.");
    if (options.sourceRunId !== undefined) {
      const run = await (this.getRunRow(options.sourceRunId));
      if (String(run.experiment_id) !== experimentId) throw invalidParameter("The source run must belong to the model experiment.");
    }
    const modelId = `m-${randomUUID().replaceAll("-", "")}`;
    const name = options.name === undefined ? `model-${modelId.slice(-8)}` : options.name;
    if (name.trim().length === 0) throw invalidParameter("Logged model name must not be empty.");
    assertBatchStringLength(name, 500, "Logged model name");
    if (options.modelType !== undefined) assertBatchStringLength(options.modelType, 500, "Logged model type");
    if ((options.params?.length ?? 0) > 100) throw invalidParameter("A logged model create request may contain at most 100 parameters.");
    const params = deduplicateModelParameters(options.params ?? []);
    const tags = deduplicateModelTags(options.tags ?? []);
    for (const param of params) {
      assertMlflowName(param.key, "Logged model parameter key");
      assertBatchStringLength(param.key, 250, "Logged model parameter key");
      assertBatchStringLength(param.value, 6000, "Logged model parameter value");
    }
    for (const tag of tags) validateTrackingTag(tag.key, tag.value, "Logged model tag", 8000);
    const now = Date.now();
    const artifactUri = appendArtifactUri(experiment.artifact_location, `models/${modelId}/artifacts`);
    const transaction = this.db.transaction(async () => {
      await (this.db.prepare(`
        INSERT INTO logged_models (
          model_id, experiment_id, name, artifact_uri, creation_timestamp_ms,
          last_updated_timestamp_ms, model_type, source_run_id, status, lifecycle_stage
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'LOGGED_MODEL_PENDING', 'active')
      `).run(modelId, experiment.experiment_id, name, artifactUri, now, now, options.modelType ?? null, options.sourceRunId ?? null));
      const insertParam = this.db.prepare("INSERT INTO logged_model_params (model_id, key, value) VALUES (?, ?, ?)");
      for (const param of params) {
        await (insertParam.run(modelId, param.key, param.value));
      }
      const insertTag = this.db.prepare("INSERT INTO logged_model_tags (model_id, key, value) VALUES (?, ?, ?)");
      for (const tag of tags) {
        await (insertTag.run(modelId, tag.key, tag.value));
      }
    });
    await (transaction());
    return await (this.getLoggedModel(modelId));
  }

  async getLoggedModel(modelId: string, allowDeleted = false): Promise<LoggedModel> {
    const row = await (this.getLoggedModelRow(modelId, allowDeleted));
    return await (this.toLoggedModel(row));
  }

  async getModelReferenceScopes(modelIds: string[]): Promise<Map<string, { experimentId?: string; registeredModelNames: Set<string> }>> {
    const uniqueModelIds = [...new Set(modelIds)];
    const scopes = new Map<string, { experimentId?: string; registeredModelNames: Set<string> }>();
    for (let offset = 0; offset < uniqueModelIds.length; offset += 500) {
      const batch = uniqueModelIds.slice(offset, offset + 500);
      const placeholders = batch.map(() => "?").join(", ");
      const [loggedModels, registeredVersions] = await Promise.all([
        this.db.prepare(
        "SELECT model_id, experiment_id FROM logged_models WHERE lifecycle_stage = 'active' AND model_id IN (" + placeholders + ")",
        ).all(...batch) as Promise<Array<{ model_id: string; experiment_id: number }>>,
        this.db.prepare(
          "SELECT model_id, name FROM model_versions WHERE model_id IN (" + placeholders + ")",
        ).all(...batch) as Promise<Array<{ model_id: string; name: string }>>,
      ]);
      for (const row of loggedModels) {
        const scope = scopes.get(row.model_id) ?? { registeredModelNames: new Set<string>() };
        scope.experimentId = String(row.experiment_id);
        scopes.set(row.model_id, scope);
      }
      for (const row of registeredVersions) {
        const scope = scopes.get(row.model_id) ?? { registeredModelNames: new Set<string>() };
        scope.registeredModelNames.add(row.name);
        scopes.set(row.model_id, scope);
      }
    }
    return scopes;
  }

  async searchLoggedModels(options: LoggedModelSearchOptions): Promise<{ models: LoggedModel[]; next_page_token?: string }> {
    if (options.experimentIds.length === 0) return { models: [] };
    for (const experimentId of options.experimentIds) await (this.getExperimentRow(experimentId));
    const datasets = options.datasets ?? [];
    for (const dataset of datasets) {
      if (dataset.datasetName.trim().length === 0) throw invalidParameter("Logged model metric dataset filters require a dataset name.");
      if (dataset.datasetDigest !== undefined && dataset.datasetDigest.length === 0) throw invalidParameter("Dataset digest must not be empty when provided.");
    }
    const filter = compileFilter("loggedModel", options.filter, datasets);
    const order = compileLoggedModelOrderBy(options.orderBy, datasets);
    const scope = scopeHash({
      domain: "logged-model",
      experimentIds: options.experimentIds,
      filter: options.filter ?? "",
      datasets,
      orderBy: options.orderBy ?? [],
    });
    const offset = readOffset(options.pageToken, scope);
    const limit = pageLimit(options.maxResults, 50, 50);
    const placeholders = options.experimentIds.map(() => "?").join(", ");
    const rows = await (this.db.prepare(`
      SELECT m.* FROM logged_models m
      WHERE m.experiment_id IN (${placeholders}) AND m.lifecycle_stage = 'active' AND (${filter.sql})
      ORDER BY ${order.sql} LIMIT ? OFFSET ?
    `).all(...options.experimentIds, ...filter.parameters, ...order.parameters, limit + 1, offset)) as LoggedModelRow[];
    const models = await Promise.all(rows.slice(0, limit).map(async (row) => await (this.toLoggedModel(row))));
    const result: { models: LoggedModel[]; next_page_token?: string } = { models };
    if (rows.length > limit) result.next_page_token = writeOffset(offset + limit, scope);
    return result;
  }

  async finalizeLoggedModel(modelId: string, status: LoggedModelStatus, statusMessage?: string): Promise<LoggedModel> {
    if (status !== "LOGGED_MODEL_READY" && status !== "LOGGED_MODEL_UPLOAD_FAILED") {
      throw invalidParameter("Logged model status must be LOGGED_MODEL_READY or LOGGED_MODEL_UPLOAD_FAILED.");
    }
    await (this.getLoggedModelRow(modelId));
    await (this.db.prepare(`
      UPDATE logged_models SET status = ?, status_message = ?, last_updated_timestamp_ms = ? WHERE model_id = ?
    `).run(status, statusMessage ?? null, Date.now(), modelId));
    return await (this.getLoggedModel(modelId));
  }

  async deleteLoggedModel(modelId: string): Promise<void> {
    await (this.getLoggedModelRow(modelId));
    await (this.db.prepare("UPDATE logged_models SET lifecycle_stage = 'deleted', last_updated_timestamp_ms = ? WHERE model_id = ?")
      .run(Date.now(), modelId));
  }

  async setLoggedModelTags(modelId: string, tags: LoggedModelTag[]): Promise<void> {
    await (this.getLoggedModelRow(modelId));
    const deduplicated = deduplicateModelTags(tags);
    const transaction = this.db.transaction(async () => {
      const statement = this.db.prepare(`
        INSERT INTO logged_model_tags (model_id, key, value) VALUES (?, ?, ?)
        ON CONFLICT(model_id, key) DO UPDATE SET value = excluded.value
      `);
      for (const tag of deduplicated) {
        validateTrackingTag(tag.key, tag.value, "Logged model tag", 8000);
        await (statement.run(modelId, tag.key, tag.value));
      }
    });
    await (transaction());
  }

  async deleteLoggedModelTag(modelId: string, key: string): Promise<void> {
    await (this.getLoggedModelRow(modelId));
    assertMlflowName(key, "Logged model tag key");
    assertBatchStringLength(key, 250, "Logged model tag key");
    const result = await (this.db.prepare("DELETE FROM logged_model_tags WHERE model_id = ? AND key = ?").run(modelId, key));
    if (result.changes === 0) throw missingResource("Logged model tag", key);
  }

  async logLoggedModelParams(modelId: string, params: LoggedModelParameter[]): Promise<void> {
    await (this.getLoggedModelRow(modelId));
    if (params.length > 100) throw invalidParameter("A logged model parameter request may contain at most 100 parameters.");
    const deduplicated = deduplicateModelParameters(params);
    const transaction = this.db.transaction(async () => {
      const insert = this.db.prepare("INSERT OR IGNORE INTO logged_model_params (model_id, key, value) VALUES (?, ?, ?)");
      for (const param of deduplicated) {
        assertMlflowName(param.key, "Logged model parameter key");
        assertBatchStringLength(param.key, 250, "Logged model parameter key");
        assertBatchStringLength(param.value, 6000, "Logged model parameter value");
        const existing = await (this.db.prepare("SELECT value FROM logged_model_params WHERE model_id = ? AND key = ?")
          .get(modelId, param.key)) as { value: string } | undefined;
        if (existing !== undefined && existing.value !== param.value) {
          throw invalidParameter(`Logged model parameter '${param.key}' is immutable and already has a different value.`);
        }
        await (insert.run(modelId, param.key, param.value));
      }
    });
    await (transaction());
  }

  async findLoggedModelIdByArtifactUri(artifactUri: string): Promise<string | undefined> {
    const row = await (this.db.prepare(`
      SELECT model_id FROM logged_models WHERE artifact_uri = ? AND lifecycle_stage = 'active'
    `).get(artifactUri)) as { model_id: string } | undefined;
    return row?.model_id;
  }

  async listLoggedModelArtifacts(
    modelId: string,
    artifactPath = "",
    pageToken?: string,
  ): Promise<{ root_uri: string; files: FileInfo[]; next_page_token?: string }> {
    const row = await (this.getLoggedModelRow(modelId));
    const normalizedPath = normalizeArtifactPath(artifactPath, true);
    const scope = scopeHash({ domain: "logged-model-artifact-list", modelId, artifactPath });
    const limit = 1000;
    const storePageToken = readArtifactPageToken(pageToken, scope);
    return await this.withArtifactStoreLocation(row.artifact_uri, async ({ store, rootKey }) => {
      const page = await store.list(rootKey, normalizedPath, {
        maxResults: limit,
        ...(storePageToken === undefined ? {} : { pageToken: storePageToken }),
      });
      const result: { root_uri: string; files: FileInfo[]; next_page_token?: string } = {
        root_uri: row.artifact_uri,
        files: page.files,
      };
      if (page.nextPageToken !== undefined) result.next_page_token = writeArtifactPageToken(page.nextPageToken, scope);
      return result;
    });
  }

  async readLoggedModelArtifact(modelId: string, artifactPath: string): Promise<Uint8Array> {
    const row = await this.getLoggedModelRow(modelId);
    return await this.withArtifactStoreLocation(row.artifact_uri, async ({ store, rootKey }) =>
      await store.read(rootKey, normalizeArtifactPath(artifactPath)));
  }

  async openLoggedModelArtifactStream(modelId: string, artifactPath: string): Promise<Readable> {
    const row = await this.getLoggedModelRow(modelId);
    return await this.openArtifactStreamAtLocation(row.artifact_uri, artifactPath);
  }

  async writeLoggedModelArtifact(modelId: string, artifactPath: string, bytes: Uint8Array): Promise<void> {
    const row = await this.getLoggedModelRow(modelId);
    await this.withArtifactStoreLocation(row.artifact_uri, async ({ store, rootKey }) =>
      await store.write(rootKey, normalizeArtifactPath(artifactPath), bytes));
  }

  async writeLoggedModelArtifactStream(modelId: string, artifactPath: string, source: Readable): Promise<void> {
    const row = await this.getLoggedModelRow(modelId);
    await this.withArtifactStoreLocation(row.artifact_uri, async ({ store, rootKey }) =>
      await writeArtifactStream(store, rootKey, normalizeArtifactPath(artifactPath), source));
  }

  async writeLoggedModelArtifactMultipart(modelId: string, artifactPath: string, partPaths: string[]): Promise<void> {
    const row = await this.getLoggedModelRow(modelId);
    await this.withArtifactStoreLocation(row.artifact_uri, async ({ store, rootKey }) =>
      await store.writeMultipart(rootKey, normalizeArtifactPath(artifactPath), partPaths));
  }

  async deleteLoggedModelArtifact(modelId: string, artifactPath: string): Promise<void> {
    const row = await this.getLoggedModelRow(modelId);
    await this.withArtifactStoreLocation(row.artifact_uri, async ({ store, rootKey }) =>
      await store.delete(rootKey, normalizeArtifactPath(artifactPath)));
  }

  async registerScorer(experimentId: string, name: string, serializedScorer: string): Promise<MlflowScorerVersion> {
    await (this.getExperimentRow(experimentId));
    if (name.trim().length === 0) throw invalidParameter("Scorer name must not be empty.");
    assertUtf8ByteLength(name, 256, "Scorer name");
    try {
      const parsed: unknown = JSON.parse(serializedScorer);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw invalidParameter("'serialized_scorer' must contain a JSON object.");
      }
    } catch (error) {
      if (error instanceof MlflowServiceError) throw error;
      throw invalidParameter("'serialized_scorer' must contain valid JSON.");
    }

    const transaction = this.db.transaction(async () => {
      let scorer = await (this.db.prepare(`
        SELECT scorer_id FROM scorers WHERE experiment_id = ? AND scorer_name = ?
      `).get(experimentId, name)) as { scorer_id: string } | undefined;
      if (scorer === undefined) {
        scorer = { scorer_id: randomUUID() };
        await (this.db.prepare("INSERT INTO scorers (scorer_id, experiment_id, scorer_name) VALUES (?, ?, ?)")
          .run(scorer.scorer_id, experimentId, name));
      }
      const latest = await (this.db.prepare(`
        SELECT MAX(scorer_version) AS scorer_version FROM scorer_versions WHERE scorer_id = ?
      `).get(scorer.scorer_id)) as { scorer_version: number | null };
      const scorerVersion = (latest.scorer_version ?? 0) + 1;
      const creationTime = Date.now();
      await (this.db.prepare(`
        INSERT INTO scorer_versions (scorer_id, scorer_version, serialized_scorer, creation_time)
        VALUES (?, ?, ?, ?)
      `).run(scorer.scorer_id, scorerVersion, serializedScorer, creationTime));
      return await (this.getScorerVersionRow(scorer.scorer_id, scorerVersion));
    });
    return await (transaction.immediate());
  }

  private async getScorerVersionRow(scorerId: string, scorerVersion: number): Promise<MlflowScorerVersion> {
    const row = await (this.db.prepare(`
      SELECT s.experiment_id, s.scorer_name, v.scorer_version, v.serialized_scorer,
        v.creation_time, s.scorer_id
      FROM scorers s
      JOIN scorer_versions v ON v.scorer_id = s.scorer_id
      WHERE s.scorer_id = ? AND v.scorer_version = ?
    `).get(scorerId, scorerVersion)) as ScorerVersionRow | undefined;
    if (row === undefined) throw missingResource("Scorer version", `${scorerId}:${scorerVersion}`);
    return scorerVersionFromRow(row);
  }

  async listScorers(experimentIds?: string[]): Promise<MlflowScorerVersion[]> {
    if (experimentIds !== undefined && experimentIds.length === 0) return [];
    const rows = experimentIds === undefined
      ? await (this.db.prepare(`
          SELECT s.experiment_id, s.scorer_name, v.scorer_version, v.serialized_scorer,
            v.creation_time, s.scorer_id
          FROM scorers s
          JOIN experiments e ON e.experiment_id = s.experiment_id AND e.lifecycle_stage = 'active'
          JOIN scorer_versions v ON v.scorer_id = s.scorer_id
          WHERE v.scorer_version = (
            SELECT MAX(latest.scorer_version) FROM scorer_versions latest WHERE latest.scorer_id = s.scorer_id
          )
          ORDER BY s.experiment_id, s.scorer_name
        `).all()) as ScorerVersionRow[]
      : await (this.db.prepare(`
          SELECT s.experiment_id, s.scorer_name, v.scorer_version, v.serialized_scorer,
            v.creation_time, s.scorer_id
          FROM scorers s
          JOIN scorer_versions v ON v.scorer_id = s.scorer_id
          WHERE s.experiment_id IN (${experimentIds.map(() => "?").join(", ")})
            AND v.scorer_version = (
              SELECT MAX(latest.scorer_version) FROM scorer_versions latest WHERE latest.scorer_id = s.scorer_id
            )
          ORDER BY s.experiment_id, s.scorer_name
        `).all(...experimentIds)) as ScorerVersionRow[];
    return rows.map(scorerVersionFromRow);
  }

  async listScorerVersions(experimentId: string, name: string): Promise<MlflowScorerVersion[]> {
    await (this.getExperimentRow(experimentId));
    const rows = await (this.db.prepare(`
      SELECT s.experiment_id, s.scorer_name, v.scorer_version, v.serialized_scorer,
        v.creation_time, s.scorer_id
      FROM scorers s
      JOIN scorer_versions v ON v.scorer_id = s.scorer_id
      WHERE s.experiment_id = ? AND s.scorer_name = ?
      ORDER BY v.scorer_version DESC
    `).all(experimentId, name)) as ScorerVersionRow[];
    return rows.map(scorerVersionFromRow);
  }

  async getScorer(experimentId: string, name: string, version?: number): Promise<MlflowScorerVersion> {
    await (this.getExperimentRow(experimentId));
    const row = version === undefined
      ? await (this.db.prepare(`
          SELECT s.experiment_id, s.scorer_name, v.scorer_version, v.serialized_scorer,
            v.creation_time, s.scorer_id
          FROM scorers s
          JOIN scorer_versions v ON v.scorer_id = s.scorer_id
          WHERE s.experiment_id = ? AND s.scorer_name = ?
          ORDER BY v.scorer_version DESC LIMIT 1
        `).get(experimentId, name)) as ScorerVersionRow | undefined
      : await (this.db.prepare(`
          SELECT s.experiment_id, s.scorer_name, v.scorer_version, v.serialized_scorer,
            v.creation_time, s.scorer_id
          FROM scorers s
          JOIN scorer_versions v ON v.scorer_id = s.scorer_id
          WHERE s.experiment_id = ? AND s.scorer_name = ? AND v.scorer_version = ?
        `).get(experimentId, name, version)) as ScorerVersionRow | undefined;
    if (row === undefined) throw missingResource("Scorer", `${name}${version === undefined ? "" : ` version ${version}`}`);
    return scorerVersionFromRow(row);
  }

  async upsertOnlineScoringConfig(
    experimentId: string,
    name: string,
    sampleRate: number,
    filterString?: string,
    allowCustomScorer = false,
  ): Promise<MlflowOnlineScoringConfig> {
    if (!Number.isFinite(sampleRate) || sampleRate < 0 || sampleRate > 1) {
      throw invalidParameter("sample_rate must be a number between 0 and 1.");
    }
    if (filterString !== undefined && typeof filterString !== "string") throw invalidParameter("filter_string must be a string.");
    compileTraceFilter(filterString);
    return await this.db.transaction(async () => {
      const experiment = await this.getExperimentRow(experimentId);
      if (experiment.lifecycle_stage !== "active") throw new MlflowServiceError("INVALID_STATE", 400, "The experiment is deleted.");
      const lock = this.db.dialect === "sqlite" ? "" : " FOR UPDATE";
      await this.db.prepare(`SELECT scorer_id FROM scorers WHERE experiment_id = ? AND scorer_name = ?${lock}`).get(experimentId, name);
      const scorer = await this.getScorer(experimentId, name);
      if (sampleRate > 0 && !allowCustomScorer && !hasGatewayScorerModel(scorer.serialized_scorer)) {
        throw invalidParameter("Online scoring requires a gateway model or a configured TypeScript scorer.");
      }
      await this.db.prepare("DELETE FROM online_scoring_configs WHERE scorer_id = ?").run(scorer.scorer_id);
      const config: MlflowOnlineScoringConfig = {
        online_scoring_config_id: randomUUID().replaceAll("-", ""),
        scorer_id: scorer.scorer_id,
        experiment_id: String(experiment.experiment_id),
        sample_rate: sampleRate,
        ...(filterString === undefined ? {} : { filter_string: filterString }),
      };
      await this.db.prepare(`
        INSERT INTO online_scoring_configs (config_id, scorer_id, experiment_id, sample_rate, filter_string, created_time)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(config.online_scoring_config_id, config.scorer_id, config.experiment_id, sampleRate, filterString ?? null, Date.now());
      return config;
    })();
  }

  async getOnlineScoringConfigs(scorerIds: string[]): Promise<MlflowOnlineScoringConfig[]> {
    const ids = [...new Set(scorerIds)];
    if (ids.length === 0) return [];
    if (ids.length > 1000) throw invalidParameter("At most 1000 scorer IDs may be requested.");
    const rows = await this.db.prepare(`
      SELECT * FROM online_scoring_configs WHERE scorer_id IN (${ids.map(() => "?").join(", ")})
      ORDER BY scorer_id
    `).all<OnlineScoringConfigRow>(...ids);
    return rows.map(onlineScoringConfigFromRow);
  }

  async enqueueOnlineScoring(configId: string, completionBufferMs: number): Promise<number> {
    return await this.db.transaction(async () => {
      const lock = this.db.dialect === "sqlite" ? "" : " FOR UPDATE";
      const config = await this.db.prepare(`SELECT * FROM online_scoring_configs WHERE config_id = ?${lock}`)
        .get<OnlineScoringConfigRow>(configId);
      if (config === undefined || config.sample_rate <= 0) return 0;
      const filter = compileTraceFilter(config.filter_string ?? undefined);
      const traces = await this.db.prepare(`
        SELECT t.trace_id FROM traces t
        JOIN experiments e ON e.experiment_id = t.experiment_id
        WHERE t.experiment_id = ? AND e.lifecycle_stage = 'active'
          AND t.creation_time >= ? AND t.timestamp_ms <= ? AND t.status IN ('OK', 'ERROR') AND (${filter.sql})
          AND NOT EXISTS (SELECT 1 FROM trace_metadata m WHERE m.trace_id = t.trace_id AND m.key = 'mlflow.sourceRun')
          AND NOT EXISTS (SELECT 1 FROM online_scoring_tasks task WHERE task.config_id = ? AND task.trace_id = t.trace_id)
        ORDER BY t.creation_time, t.trace_id LIMIT 100
      `).all<{ trace_id: string }>(config.experiment_id, config.created_time, Date.now() - completionBufferMs, ...filter.parameters, configId);
      const insert = this.db.prepare(`
        INSERT INTO online_scoring_tasks (config_id, trace_id, state, attempts, available_at)
        VALUES (?, ?, ?, 0, ?)
      `);
      for (const trace of traces) {
        const fraction = createHash("sha256").update(`${trace.trace_id}:${config.scorer_id}`).digest().readUInt32BE(0) / 2 ** 32;
        await insert.run(configId, trace.trace_id, fraction < config.sample_rate ? "pending" : "skipped", Date.now());
      }
      return traces.length;
    })();
  }

  async claimOnlineScoringTask(config: MlflowOnlineScoringConfig): Promise<OnlineScoringTask | undefined> {
    return await this.db.transaction(async () => {
      const now = Date.now();
      await this.db.prepare(`
        UPDATE online_scoring_tasks SET state = 'failed', lease_token = NULL, lease_until = NULL,
          error_message = 'Scoring lease expired.'
        WHERE config_id = ? AND state = 'running' AND lease_until <= ? AND attempts >= 3
      `).run(config.online_scoring_config_id, now);
      const lock = this.db.dialect === "sqlite" ? "" : " FOR UPDATE";
      const row = await this.db.prepare(`
        SELECT trace_id, attempts FROM online_scoring_tasks
        WHERE config_id = ? AND attempts < 3 AND
          ((state = 'pending' AND available_at <= ?) OR (state = 'running' AND lease_until <= ?))
        ORDER BY available_at, trace_id LIMIT 1${lock}
      `).get<{ trace_id: string; attempts: number }>(config.online_scoring_config_id, now, now);
      if (row === undefined) return undefined;
      const leaseToken = randomUUID();
      await this.db.prepare(`
        UPDATE online_scoring_tasks SET state = 'running', attempts = attempts + 1, lease_token = ?, lease_until = ?
        WHERE config_id = ? AND trace_id = ?
      `).run(leaseToken, now + 60_000, config.online_scoring_config_id, row.trace_id);
      return { config, traceId: row.trace_id, leaseToken, attempts: row.attempts + 1 };
    })();
  }

  async finishOnlineScoringTask(task: OnlineScoringTask, assessment: Record<string, unknown>): Promise<void> {
    await this.db.transaction(async () => {
      const lock = this.db.dialect === "sqlite" ? "" : " FOR UPDATE";
      const row = await this.db.prepare(`
        SELECT lease_token FROM online_scoring_tasks WHERE config_id = ? AND trace_id = ?${lock}
      `).get<{ lease_token: string | null }>(task.config.online_scoring_config_id, task.traceId);
      if (row?.lease_token !== task.leaseToken) return;
      const id = createHash("sha256").update(`${task.config.online_scoring_config_id}:${task.traceId}`).digest("hex");
      await this.createAssessment({ ...assessment, trace_id: task.traceId, assessment_id: `a-${id}` });
      await this.db.prepare(`
        UPDATE online_scoring_tasks SET state = 'complete', lease_token = NULL, lease_until = NULL, error_message = NULL
        WHERE config_id = ? AND trace_id = ? AND lease_token = ?
      `).run(task.config.online_scoring_config_id, task.traceId, task.leaseToken);
    })();
  }

  async releaseOnlineScoringTask(task: OnlineScoringTask, message: string, interrupted = false): Promise<void> {
    await this.db.prepare(`
      UPDATE online_scoring_tasks SET state = ?, attempts = ?, available_at = ?, lease_token = NULL,
        lease_until = NULL, error_message = ?
      WHERE config_id = ? AND trace_id = ? AND lease_token = ?
    `).run(task.attempts >= 3 && !interrupted ? "failed" : "pending",
      interrupted ? task.attempts - 1 : task.attempts, Date.now() + (interrupted ? 0 : 1000 * 2 ** task.attempts),
      message.slice(0, 1000), task.config.online_scoring_config_id, task.traceId, task.leaseToken);
  }

  async deleteScorer(experimentId: string, name: string, version?: number): Promise<void> {
    await (this.getExperimentRow(experimentId));
    const scorer = await (this.db.prepare(`
      SELECT scorer_id FROM scorers WHERE experiment_id = ? AND scorer_name = ?
    `).get(experimentId, name)) as { scorer_id: string } | undefined;
    if (scorer === undefined) throw missingResource("Scorer", name);

    const linkedGuardrail = version === undefined
      ? await (this.db.prepare("SELECT guardrail_id FROM gateway_guardrails WHERE scorer_id = ? LIMIT 1")
        .get(scorer.scorer_id)) as { guardrail_id: string } | undefined
      : await (this.db.prepare(`
          SELECT guardrail_id FROM gateway_guardrails
          WHERE scorer_id = ? AND scorer_version = ? LIMIT 1
        `).get(scorer.scorer_id, version)) as { guardrail_id: string } | undefined;
    if (linkedGuardrail !== undefined) {
      throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, "Scorer versions referenced by Gateway guardrails cannot be deleted.");
    }

    const transaction = this.db.transaction(async () => {
      if (version === undefined) {
        await (this.db.prepare("DELETE FROM scorers WHERE scorer_id = ?").run(scorer.scorer_id));
        return;
      }
      const result = await (this.db.prepare("DELETE FROM scorer_versions WHERE scorer_id = ? AND scorer_version = ?")
        .run(scorer.scorer_id, version));
      if (result.changes === 0) throw missingResource("Scorer", `${name} version ${version}`);
      const remaining = await (this.db.prepare("SELECT 1 FROM scorer_versions WHERE scorer_id = ? LIMIT 1")
        .get(scorer.scorer_id));
      if (remaining === undefined) await (this.db.prepare("DELETE FROM scorers WHERE scorer_id = ?").run(scorer.scorer_id));
    });
    await (transaction.immediate());
  }

  async createEvaluationDataset(options: CreateEvaluationDatasetOptions): Promise<MlflowEvaluationDataset> {
    const name = validateEvaluationDatasetName(options.name);
    const experimentIds = [...new Set(options.experimentIds ?? ["0"])];
    const experiments = await Promise.all(experimentIds.map(async (experimentId) => await (this.getExperimentRow(experimentId))));
    const tags = normalizeEvaluationDatasetTags(options.tags);
    const createdBy = normalizeDatasetActor(options.createdBy);
    const now = Date.now();
    const datasetId = `d-${randomUUID().replaceAll("-", "")}`;
    const initialDigest = evaluationDatasetDigest(name, now);
    const schemaJson = options.schema === undefined ? null : validateDatasetJsonText(options.schema, "schema");
    const profileJson = options.profile === undefined ? null : validateDatasetJsonText(options.profile, "profile");
    const sourceType = options.sourceType === undefined ? null : validateDatasetText(options.sourceType, "source_type");
    const source = options.source === undefined ? null : validateDatasetText(options.source, "source", true);
    const transaction = this.db.transaction(async () => {
      await (this.db.prepare(`
        INSERT INTO evaluation_datasets (
          dataset_id, name, digest, schema_json, profile_json, source_type, source,
          created_time, last_update_time, created_by, last_updated_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(datasetId, name, initialDigest, schemaJson, profileJson, sourceType, source, now, now, createdBy, createdBy));
      await (this.setEvaluationDatasetTags(datasetId, tags));
      const association = this.db.prepare(`
        INSERT INTO evaluation_dataset_experiments (dataset_id, experiment_id) VALUES (?, ?)
      `);
      for (const experiment of experiments) await (association.run(datasetId, experiment.experiment_id));
      return await (this.toEvaluationDataset(await (this.getEvaluationDatasetRow(datasetId))));
    });
    return await (transaction.immediate());
  }

  async getEvaluationDataset(datasetId: string): Promise<MlflowEvaluationDataset> {
    return await (this.toEvaluationDataset(await (this.getEvaluationDatasetRow(datasetId))));
  }

  async searchEvaluationDatasets(options: SearchEvaluationDatasetsOptions = {}): Promise<{ datasets: MlflowEvaluationDataset[]; next_page_token?: string }> {
    const filter = compileFilter("evaluationDataset", options.filter);
    const order = compileOrderBy("evaluationDataset", options.orderBy, "d.created_time DESC, d.dataset_id DESC");
    const experimentIds = [...new Set(options.experimentIds ?? [])];
    const experimentRows = await Promise.all(experimentIds.map(async (experimentId) => await (this.getExperimentRow(experimentId))));
    const parameters: unknown[] = [...filter.parameters];
    let experimentSql = "";
    if (experimentRows.length > 0) {
      experimentSql = ` AND EXISTS (
        SELECT 1 FROM evaluation_dataset_experiments de
        WHERE de.dataset_id = d.dataset_id AND de.experiment_id IN (${experimentRows.map(() => "?").join(", ")})
      )`;
      parameters.push(...experimentRows.map((row) => row.experiment_id));
    }
    const scope = scopeHash({ domain: "evaluationDatasets", filter: options.filter, order: options.orderBy, experimentIds });
    const offset = readOffset(options.pageToken, scope);
    const limit = pageLimit(options.maxResults, 50, 1000);
    const rows = await (this.db.prepare(`
      SELECT d.* FROM evaluation_datasets d
      WHERE ${filter.sql}${experimentSql}
      ORDER BY ${order.sql} LIMIT ? OFFSET ?
    `).all(...parameters, ...order.parameters, limit + 1, offset)) as EvaluationDatasetRow[];
    const hasMore = rows.length > limit;
    return {
      datasets: await Promise.all(rows.slice(0, limit).map(async (row) => await (this.toEvaluationDataset(row)))),
      ...(hasMore ? { next_page_token: writeOffset(offset + limit, scope) } : {}),
    };
  }

  async listEvaluationDatasetRecords(
    datasetId: string,
    options: { maxResults?: number; pageToken?: string } = {},
  ): Promise<{ records: MlflowEvaluationDatasetRecord[]; next_page_token?: string }> {
    await (this.getEvaluationDatasetRow(datasetId));
    const scope = scopeHash({ domain: "evaluationDatasetRecords", datasetId });
    const offset = readOffset(options.pageToken, scope);
    const limit = pageLimit(options.maxResults, 1000, 10_000);
    const rows = await (this.db.prepare(`
      SELECT * FROM evaluation_dataset_records
      WHERE dataset_id = ?
      ORDER BY created_time, dataset_record_id
      LIMIT ? OFFSET ?
    `).all(datasetId, limit + 1, offset)) as EvaluationDatasetRecordRow[];
    const hasMore = rows.length > limit;
    return {
      records: rows.slice(0, limit).map(evaluationDatasetRecordFromRow),
      ...(hasMore ? { next_page_token: writeOffset(offset + limit, scope) } : {}),
    };
  }

  async upsertEvaluationDatasetRecords(
    datasetId: string,
    inputs: MlflowEvaluationDatasetRecordInput[],
    updatedBy?: string,
  ): Promise<{ inserted_count: number; updated_count: number }> {
    const actor = normalizeDatasetActor(updatedBy);
    const records = inputs.map(normalizeEvaluationDatasetRecordInput);
    const transaction = this.db.transaction(async () => {
      await (this.getEvaluationDatasetRow(datasetId));
      let insertedCount = 0;
      let updatedCount = 0;
      const now = Date.now();
      for (const record of records) {
        const existing = await (this.db.prepare(`
          SELECT * FROM evaluation_dataset_records WHERE dataset_id = ? AND input_digest = ?
        `).get(datasetId, record.input_digest)) as EvaluationDatasetRecordRow | undefined;
        const expectationsJson = record.expectations === undefined
          ? existing?.expectations_json ?? null
          : JSON.stringify({
              ...(existing?.expectations_json === null || existing?.expectations_json === undefined
                ? {}
                : parseEvaluationDatasetObject(existing.expectations_json, "stored expectations")),
              ...record.expectations,
            });
        const tagsJson = JSON.stringify({
          ...(existing === undefined ? {} : parseEvaluationDatasetObject(existing.tags_json, "stored record tags")),
          ...record.tags,
        });
        const sourceJson = record.source === undefined ? existing?.source_json ?? null : record.source_json;
        const sourceId = record.source_id ?? existing?.source_id ?? null;
        const sourceType = record.source_type ?? existing?.source_type ?? inferDatasetRecordSourceType(record);
        const outputsJson = record.outputs === undefined ? existing?.outputs_json ?? null : record.outputs_json;
        if (existing === undefined) {
          const recordId = `r-${randomUUID().replaceAll("-", "")}`;
          await (this.db.prepare(`
            INSERT INTO evaluation_dataset_records (
              dataset_record_id, dataset_id, input_digest, inputs_json, expectations_json, tags_json,
              source_json, source_id, source_type, outputs_json, created_time, last_update_time,
              created_by, last_updated_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            recordId, datasetId, record.input_digest, record.inputs_json, expectationsJson, tagsJson,
            sourceJson, sourceId, sourceType, outputsJson, now, now, actor, actor,
          ));
          insertedCount += 1;
        } else {
          await (this.db.prepare(`
            UPDATE evaluation_dataset_records
            SET input_digest = ?, inputs_json = ?, expectations_json = ?, tags_json = ?, source_json = ?,
                source_id = ?, source_type = ?, outputs_json = ?, last_update_time = ?, last_updated_by = ?
            WHERE dataset_record_id = ?
          `).run(
            record.input_digest, record.inputs_json, expectationsJson, tagsJson, sourceJson,
            sourceId, sourceType, outputsJson, now, actor, existing.dataset_record_id,
          ));
          updatedCount += 1;
        }
      }
      if (records.length > 0) await (this.refreshEvaluationDataset(datasetId, actor, now));
      return { inserted_count: insertedCount, updated_count: updatedCount };
    });
    try {
      return await (transaction.immediate());
    } catch (error) {
      if (isUniqueConstraint(error)) throw invalidParameter("A dataset record ID or inputs value is already used by another record.");
      throw error;
    }
  }

  async deleteEvaluationDatasetRecords(datasetId: string, recordIds: string[], updatedBy?: string): Promise<number> {
    await (this.getEvaluationDatasetRow(datasetId));
    if (recordIds.length === 0) return 0;
    const uniqueIds = [...new Set(recordIds)];
    for (const id of uniqueIds) validateEvaluationDatasetRecordId(id);
    const transaction = this.db.transaction(async () => {
      const result = await (this.db.prepare(`
        DELETE FROM evaluation_dataset_records
        WHERE dataset_id = ? AND dataset_record_id IN (${uniqueIds.map(() => "?").join(", ")})
      `).run(datasetId, ...uniqueIds));
      if (result.changes > 0) await (this.refreshEvaluationDataset(datasetId, normalizeDatasetActor(updatedBy), Date.now()));
      return result.changes;
    });
    return await (transaction.immediate());
  }

  async deleteEvaluationDataset(datasetId: string): Promise<void> {
    await (this.getEvaluationDatasetRow(datasetId));
    await (this.db.prepare("DELETE FROM evaluation_datasets WHERE dataset_id = ?").run(datasetId));
  }

  async setEvaluationDatasetTags(datasetId: string, tags: Record<string, string>): Promise<void> {
    await (this.getEvaluationDatasetRow(datasetId));
    const entries = Object.entries(tags);
    for (const [key, value] of entries) {
      if (key.trim().length === 0 || typeof value !== "string") {
        throw invalidParameter("Dataset tags require non-empty keys and string values.");
      }
    }
    const transaction = this.db.transaction(async () => {
      const insert = this.db.prepare(`
        INSERT INTO evaluation_dataset_tags (dataset_id, key, value) VALUES (?, ?, ?)
        ON CONFLICT(dataset_id, key) DO UPDATE SET value = excluded.value
      `);
      for (const [key, value] of entries) {
        await (insert.run(datasetId, key, value));
      }
    });
    await (transaction.immediate());
  }

  async deleteEvaluationDatasetTag(datasetId: string, key: string): Promise<void> {
    const dataset = await (this.db.prepare("SELECT 1 FROM evaluation_datasets WHERE dataset_id = ?").get(datasetId));
    if (dataset === undefined) return;
    if (key.trim().length === 0) throw invalidParameter("Dataset tag key must not be empty.");
    await (this.db.prepare("DELETE FROM evaluation_dataset_tags WHERE dataset_id = ? AND key = ?").run(datasetId, key));
  }

  async addEvaluationDatasetToExperiments(datasetId: string, experimentIds: string[]): Promise<MlflowEvaluationDataset> {
    await (this.getEvaluationDatasetRow(datasetId));
    const experiments = await Promise.all([...new Set(experimentIds)].map(async (id) => await (this.getExperimentRow(id))));
    const now = Date.now();
    const transaction = this.db.transaction(async () => {
      const insert = this.db.prepare(`
        INSERT OR IGNORE INTO evaluation_dataset_experiments (dataset_id, experiment_id) VALUES (?, ?)
      `);
      for (const experiment of experiments) await (insert.run(datasetId, experiment.experiment_id));
      await (this.db.prepare("UPDATE evaluation_datasets SET last_update_time = ? WHERE dataset_id = ?").run(now, datasetId));
      return await (this.toEvaluationDataset(await (this.getEvaluationDatasetRow(datasetId))));
    });
    return await (transaction.immediate());
  }

  async removeEvaluationDatasetFromExperiments(datasetId: string, experimentIds: string[]): Promise<MlflowEvaluationDataset> {
    await (this.getEvaluationDatasetRow(datasetId));
    const experiments = await Promise.all([...new Set(experimentIds)].map(async (id) => await (this.getExperimentRow(id))));
    const now = Date.now();
    const transaction = this.db.transaction(async () => {
      const remove = this.db.prepare("DELETE FROM evaluation_dataset_experiments WHERE dataset_id = ? AND experiment_id = ?");
      let changed = 0;
      for (const experiment of experiments) changed += (await remove.run(datasetId, experiment.experiment_id)).changes;
      if (changed > 0) {
        await (this.db.prepare("UPDATE evaluation_datasets SET last_update_time = ? WHERE dataset_id = ?").run(now, datasetId));
      }
      return await (this.toEvaluationDataset(await (this.getEvaluationDatasetRow(datasetId))));
    });
    return await (transaction.immediate());
  }

  async getEvaluationDatasetExperimentIds(datasetId: string): Promise<string[]> {
    await (this.getEvaluationDatasetRow(datasetId));
    return (await (this.db.prepare(`
      SELECT experiment_id FROM evaluation_dataset_experiments WHERE dataset_id = ? ORDER BY experiment_id
    `).all(datasetId)) as Array<{ experiment_id: number }>).map((row) => String(row.experiment_id));
  }

  private async getEvaluationDatasetRow(datasetId: string): Promise<EvaluationDatasetRow> {
    if (typeof datasetId !== "string" || datasetId.trim().length === 0) throw invalidParameter("dataset_id must not be empty.");
    const row = await (this.db.prepare("SELECT * FROM evaluation_datasets WHERE dataset_id = ?").get(datasetId)) as EvaluationDatasetRow | undefined;
    if (row === undefined) throw missingResource("Evaluation dataset", datasetId);
    return row;
  }

  private async toEvaluationDataset(row: EvaluationDatasetRow): Promise<MlflowEvaluationDataset> {
    const tags = await (this.db.prepare("SELECT key, value FROM evaluation_dataset_tags WHERE dataset_id = ? ORDER BY key")
      .all(row.dataset_id)) as Array<{ key: string; value: string }>;
    const experiments = await (this.db.prepare("SELECT experiment_id FROM evaluation_dataset_experiments WHERE dataset_id = ? ORDER BY experiment_id")
      .all(row.dataset_id)) as Array<{ experiment_id: number }>;
    return {
      dataset_id: row.dataset_id,
      name: row.name,
      tags: Object.fromEntries(tags.map((tag) => [tag.key, tag.value])),
      digest: row.digest,
      created_time: row.created_time,
      last_update_time: row.last_update_time,
      created_by: row.created_by,
      last_updated_by: row.last_updated_by,
      experiment_ids: experiments.map((experiment) => String(experiment.experiment_id)),
      ...(row.schema_json === null ? {} : { schema: row.schema_json }),
      ...(row.profile_json === null ? {} : { profile: row.profile_json }),
      ...(row.source_type === null ? {} : { source_type: row.source_type }),
      ...(row.source === null ? {} : { source: row.source }),
    };
  }

  private async refreshEvaluationDataset(datasetId: string, actor: string, now: number): Promise<void> {
    const records = await (this.db.prepare(`
      SELECT *
      FROM evaluation_dataset_records WHERE dataset_id = ? ORDER BY input_digest
    `).all(datasetId)) as EvaluationDatasetRecordRow[];
    const current = await (this.getEvaluationDatasetRow(datasetId));
    const schemaJson = records.length === 0
      ? current.schema_json
      : updateEvaluationDatasetSchema(current.schema_json, records.map(evaluationDatasetRecordFromRow));
    const profileJson = records.length === 0 ? null : JSON.stringify({ num_records: records.length });
    await (this.db.prepare(`
      UPDATE evaluation_datasets SET digest = ?, schema_json = ?, profile_json = ?,
        last_update_time = ?, last_updated_by = ? WHERE dataset_id = ?
    `).run(evaluationDatasetDigest(current.name, now), schemaJson, profileJson, now, actor || current.last_updated_by, datasetId));
  }

  async createWebhook(options: CreateMlflowWebhookOptions): Promise<MlflowWebhook> {
    validateWebhookMetadata(options);
    const events = normalizeWebhookEvents(options.events);
    if (events.length === 0) throw invalidParameter("A webhook must subscribe to at least one event.");
    const webhookId = randomUUID();
    const now = Date.now();
    await (this.db.prepare(`
      INSERT INTO webhooks (
        webhook_id, name, description, url, events_json, secret_encrypted, status,
        creation_timestamp, last_updated_timestamp
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      webhookId,
      options.name,
      options.description ?? "",
      options.url,
      JSON.stringify(events),
      options.secret === undefined ? null : this.webhookSecretVault.encrypt(options.secret),
      options.status ?? "ACTIVE",
      now,
      now,
    ));
    return await (this.getWebhook(webhookId));
  }

  async getWebhook(webhookId: string): Promise<MlflowWebhook> {
    return this.toWebhook(await (this.getWebhookRow(webhookId)));
  }

  async listWebhooks(options: ListMlflowWebhooksOptions = {}): Promise<{ webhooks: MlflowWebhook[]; next_page_token?: string }> {
    const scope = scopeHash({ domain: "webhooks" });
    const offset = readOffset(options.pageToken, scope);
    const limit = pageLimit(options.maxResults, 100, 1000);
    const rows = await (this.db.prepare(`
      SELECT * FROM webhooks ORDER BY creation_timestamp ASC, webhook_id ASC LIMIT ? OFFSET ?
    `).all(limit + 1, offset)) as WebhookRow[];
    const webhooks = rows.slice(0, limit).map((row) => this.toWebhook(row));
    return {
      webhooks,
      ...(rows.length > limit ? { next_page_token: writeOffset(offset + limit, scope) } : {}),
    };
  }

  async updateWebhook(webhookId: string, options: UpdateMlflowWebhookOptions): Promise<MlflowWebhook> {
    await (this.getWebhookRow(webhookId));
    validateWebhookMetadata(options);
    const assignments: string[] = [];
    const parameters: Array<string | null | number> = [];
    if (options.name !== undefined) {
      assignments.push("name = ?");
      parameters.push(options.name);
    }
    if (options.description !== undefined) {
      assignments.push("description = ?");
      parameters.push(options.description);
    }
    if (options.url !== undefined) {
      assignments.push("url = ?");
      parameters.push(options.url);
    }
    if (options.events !== undefined) {
      assignments.push("events_json = ?");
      parameters.push(JSON.stringify(normalizeWebhookEvents(options.events)));
    }
    if (options.secret !== undefined) {
      assignments.push("secret_encrypted = ?");
      parameters.push(this.webhookSecretVault.encrypt(options.secret));
    }
    if (options.status !== undefined) {
      assignments.push("status = ?");
      parameters.push(options.status);
    }
    assignments.push("last_updated_timestamp = ?");
    parameters.push(Date.now());
    parameters.push(webhookId);
    await (this.db.prepare(`UPDATE webhooks SET ${assignments.join(", ")} WHERE webhook_id = ?`).run(...parameters));
    return await (this.getWebhook(webhookId));
  }

  async deleteWebhook(webhookId: string): Promise<void> {
    await (this.getWebhookRow(webhookId));
    await (this.db.prepare("DELETE FROM webhooks WHERE webhook_id = ?").run(webhookId));
  }

  async getWebhookDeliveryTarget(webhookId: string): Promise<MlflowWebhookDeliveryTarget> {
    const row = await (this.getWebhookRow(webhookId));
    return {
      webhook_id: row.webhook_id,
      url: row.url,
      secret: this.webhookSecretVault.decrypt(row.secret_encrypted),
    };
  }

  async findWebhookDeliveryTargets(event: MlflowWebhookEventName): Promise<MlflowWebhookDeliveryTarget[]> {
    const rows = await (this.db.prepare("SELECT * FROM webhooks WHERE status = 'ACTIVE' ORDER BY creation_timestamp, webhook_id")
      .all()) as WebhookRow[];
    return rows
      .filter((row) => (JSON.parse(row.events_json) as string[]).includes(event))
      .map((row) => ({
        webhook_id: row.webhook_id,
        url: row.url,
        secret: this.webhookSecretVault.decrypt(row.secret_encrypted),
      }));
  }

  async createSkill(name: string, organization = "", options: { description?: string | null; icons?: MlflowSkillIcon[] | null } = {}): Promise<MlflowSkill> {
    const identity = validateSkillIdentity(name, organization);
    const icons = options.icons === undefined ? null : validateSkillIcons(options.icons);
    if (options.description != null) assertBatchStringLength(options.description, 100_000, "Skill description");
    const now = Date.now();
    try {
      await (this.db.prepare(`
        INSERT INTO skills (
          workspace, organization, name, description, icons_json, created_at, last_updated_at
        ) VALUES ('default', ?, ?, ?, ?, ?, ?)
      `).run(identity.organization, identity.name, options.description ?? null, icons === null ? null : JSON.stringify(icons), now, now));
    } catch (error) {
      if (isUniqueConstraint(error)) throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, `Skill '${name}' already exists.`);
      throw error;
    }
    return await (this.getSkill(identity.name, identity.organization));
  }

  async getSkill(name: string, organization = ""): Promise<MlflowSkill> {
    return await (this.toSkill(await (this.getSkillRow(name, organization))));
  }

  async searchSkills(options: SearchMlflowSkillsOptions = {}): Promise<{ skills: MlflowSkill[]; next_page_token?: string }> {
    const filter = compileFilter("skill", options.filterString);
    const order = compileOrderBy("skill", options.orderBy, "s.organization ASC, s.name ASC");
    const scope = scopeHash({ domain: "skills", filter: options.filterString, order: options.orderBy });
    const offset = readOffset(options.pageToken, scope);
    const limit = pageLimit(options.maxResults, 100, 1000);
    const tieBreakers = options.orderBy === undefined || options.orderBy.length === 0 ? "" : ", s.organization ASC, s.name ASC";
    const rows = await (this.db.prepare(`
      SELECT s.* FROM skills s WHERE ${filter.sql}
      ORDER BY ${order.sql}${tieBreakers} LIMIT ? OFFSET ?
    `).all(...filter.parameters, ...order.parameters, limit + 1, offset)) as SkillRow[];
    const hasMore = rows.length > limit;
    const skills = await Promise.all(rows.slice(0, limit).map(async (row) => await (this.toSkill(row))));
    return { skills, ...(hasMore ? { next_page_token: writeOffset(offset + limit, scope) } : {}) };
  }

  async updateSkill(name: string, organization = "", options: { description?: string | null; icons?: MlflowSkillIcon[] | null } = {}): Promise<MlflowSkill> {
    const identity = validateSkillIdentity(name, organization);
    const row = await (this.getSkillRow(identity.name, identity.organization));
    const description = options.description === undefined ? row.description : options.description;
    const icons = options.icons === undefined ? row.icons_json : (() => {
      const value = validateSkillIcons(options.icons);
      return value === null ? null : JSON.stringify(value);
    })();
    if (description !== null) assertBatchStringLength(description, 100_000, "Skill description");
    await (this.db.prepare(`
      UPDATE skills SET description = ?, icons_json = ?, last_updated_at = ?
      WHERE workspace = 'default' AND organization = ? AND name = ?
    `).run(description, icons, Date.now(), identity.organization, identity.name));
    return await (this.getSkill(identity.name, identity.organization));
  }

  async deleteSkill(name: string, organization = ""): Promise<void> {
    const identity = validateSkillIdentity(name, organization);
    const result = await (this.db.prepare("DELETE FROM skills WHERE workspace = 'default' AND organization = ? AND name = ?")
      .run(identity.organization, identity.name));
    if (result.changes === 0) throw missingResource("Skill", `${identity.organization ? `@${identity.organization}/` : ""}${identity.name}`);
  }

  async createSkillVersion(name: string, options: {
    organization?: string;
    sourceType?: MlflowSkillRemoteSourceType;
    source: string;
    ref?: string;
    subpath?: string;
    digest?: string;
    status?: MlflowSkillInitialStatus;
  }): Promise<MlflowSkillVersion> {
    const identity = validateSkillIdentity(name, options.organization ?? "");
    const source = validateSkillSource(options);
    const status = options.status ?? "active";
    if (status !== "active" && status !== "draft") throw invalidParameter("A new Skill version must have status 'active' or 'draft'.");
    const now = Date.now();
    const transaction = this.db.transaction(async () => {
      await (this.db.prepare(`
        INSERT INTO skills (workspace, organization, name, created_at, last_updated_at)
        VALUES ('default', ?, ?, ?, ?)
        ON CONFLICT(workspace, organization, name) DO NOTHING
      `).run(identity.organization, identity.name, now, now));
      await (this.db.prepare(`
        UPDATE skills SET last_updated_at = last_updated_at
        WHERE workspace = 'default' AND organization = ? AND name = ?
      `).run(identity.organization, identity.name));
      const latest = await (this.db.prepare(`
        SELECT MAX(version) AS version FROM skill_versions
        WHERE workspace = 'default' AND organization = ? AND name = ?
      `).get(identity.organization, identity.name)) as { version: number | null };
      const version = (latest.version ?? 0) + 1;
      if (version > MAX_SKILL_VERSION) throw invalidParameter(`Skill version must not exceed ${MAX_SKILL_VERSION}.`);
      await (this.db.prepare(`
        INSERT INTO skill_versions (
          workspace, organization, name, version, source_type, source, ref, subpath, digest,
          status, created_at, last_updated_at
        ) VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(identity.organization, identity.name, version, source.sourceType, source.source, source.ref, source.subpath, source.digest, status, now, now));
      await (this.refreshSkillSummary(identity.name, identity.organization));
      return await (this.toSkillVersion(await (this.getSkillVersionRow(identity.name, version, identity.organization, true))));
    });
    return await (transaction.immediate());
  }

  async createUploadedSkillVersion(name: string, options: {
    organization?: string;
    artifactRoot: string;
    digest: string;
    status?: MlflowSkillInitialStatus;
  }): Promise<MlflowSkillVersion> {
    const identity = validateSkillIdentity(name, options.organization ?? "");
    const artifactRoot = validateUploadedSkillArtifactRoot(identity.name, identity.organization, options.artifactRoot);
    if (!/^[0-9a-f]{64}$/.test(options.digest)) {
      throw invalidParameter("Skill version digest must be a 64-character lowercase hexadecimal string.");
    }
    const status = options.status ?? "active";
    if (status !== "active" && status !== "draft") throw invalidParameter("A new Skill version must have status 'active' or 'draft'.");
    const source = `mlflow-artifacts:/skills/${artifactRoot}`;
    const now = Date.now();
    const transaction = this.db.transaction(async () => {
      await (this.db.prepare(`
        INSERT INTO skills (workspace, organization, name, created_at, last_updated_at)
        VALUES ('default', ?, ?, ?, ?)
        ON CONFLICT(workspace, organization, name) DO NOTHING
      `).run(identity.organization, identity.name, now, now));
      const latest = await (this.db.prepare(`
        SELECT MAX(version) AS version FROM skill_versions
        WHERE workspace = 'default' AND organization = ? AND name = ?
      `).get(identity.organization, identity.name)) as { version: number | null };
      const version = (latest.version ?? 0) + 1;
      if (version > MAX_SKILL_VERSION) throw invalidParameter(`Skill version must not exceed ${MAX_SKILL_VERSION}.`);
      await (this.db.prepare(`
        INSERT INTO skill_versions (
          workspace, organization, name, version, source_type, source, ref, subpath, digest,
          status, created_at, last_updated_at
        ) VALUES ('default', ?, ?, ?, 'mlflow', ?, NULL, NULL, ?, ?, ?, ?)
      `).run(identity.organization, identity.name, version, source, options.digest, status, now, now));
      await (this.refreshSkillSummary(identity.name, identity.organization));
      return await (this.toSkillVersion(await (this.getSkillVersionRow(identity.name, version, identity.organization, true))));
    });
    return await (transaction.immediate());
  }

  async writeUploadedSkillContent(artifactRoot: string, files: SkillContentFile[]): Promise<void> {
    const normalizedRoot = validateUploadedSkillArtifactRootFromPath(artifactRoot);
    if (files.length === 0) throw invalidParameter("Uploaded Skill content must include at least one file.");
    for (const file of files) {
      const filePath = normalizeArtifactPath(file.path);
      if (filePath !== file.path) throw invalidParameter("Uploaded Skill file paths must already be normalized.");
      if (this.artifacts.writeStream !== undefined) {
        await this.artifacts.writeStream("skills", `${normalizedRoot}/${filePath}`, createReadStream(file.localPath));
      } else {
        await this.artifacts.write("skills", `${normalizedRoot}/${filePath}`, new Uint8Array(await readFile(file.localPath)));
      }
    }
  }

  async deleteUploadedSkillContent(artifactRoot: string): Promise<void> {
    const normalizedRoot = validateUploadedSkillArtifactRootFromPath(artifactRoot);
    await this.artifacts.delete("skills", normalizedRoot);
  }

  async resolveUploadedSkillArtifactPath(
    artifactPath: string,
    allowRoot = false,
  ): Promise<{ artifactRoot: string; artifactPath: string } | undefined> {
    if (artifactPath.includes("\\")) throw invalidParameter("Skill artifact paths must use forward slashes.");
    const normalizedPath = normalizeArtifactPath(artifactPath, allowRoot);
    const segments = normalizedPath.split("/");
    if (segments[0] !== "skills") return undefined;
    const rootSegmentCount = segments[1]?.startsWith("@") ? 3 : 2;
    const requiredSegmentCount = 1 + rootSegmentCount + (allowRoot ? 0 : 1);
    if (segments.length < requiredSegmentCount) return undefined;
    const artifactRoot = segments.slice(1, 1 + rootSegmentCount).join("/");
    try {
      validateUploadedSkillArtifactRootFromPath(artifactRoot);
    } catch {
      return undefined;
    }
    const row = await (this.db.prepare(`
      SELECT 1 AS found FROM skill_versions
      WHERE workspace = 'default' AND source_type = 'mlflow' AND source = ? AND status <> 'deleted'
      LIMIT 1
    `).get(`mlflow-artifacts:/skills/${artifactRoot}`)) as { found: number } | undefined;
    if (row === undefined) return undefined;
    return { artifactRoot, artifactPath: segments.slice(1).join("/") };
  }

  async listUploadedSkillArtifacts(path: string, pageToken?: string): Promise<{ files: FileInfo[]; next_page_token?: string }> {
    if (path.includes("\\")) throw invalidParameter("Skill artifact paths must use forward slashes.");
    const uriPrefix = "mlflow-artifacts:/";
    const artifactPath = path.startsWith(uriPrefix) ? path.slice(uriPrefix.length) : path;
    const normalizedPath = normalizeArtifactPath(artifactPath);
    const location = await this.resolveUploadedSkillArtifactPath(normalizedPath, true);
    if (location === undefined) throw missingResource("Artifact directory", path);
    const scope = scopeHash({ domain: "skill-artifact-list", path: normalizedPath });
    const storePageToken = readArtifactPageToken(pageToken, scope);
    const page = await this.artifacts.list("skills", location.artifactPath, {
      maxResults: 1000,
      ...(storePageToken === undefined ? {} : { pageToken: storePageToken }),
    });
    const rootPrefix = `${location.artifactRoot}/`;
    const files = page.files.map((file) => ({
      ...file,
      path: file.path.startsWith(rootPrefix) ? file.path.slice(rootPrefix.length) : file.path,
    }));
    return {
      files,
      ...(page.nextPageToken === undefined ? {} : { next_page_token: writeArtifactPageToken(page.nextPageToken, scope) }),
    };
  }

  async openUploadedSkillArtifactStream(artifactPath: string): Promise<Readable> {
    return await this.artifacts.open("skills", normalizeArtifactPath(artifactPath));
  }

  async createPresignedUploadedSkillArtifactDownloadUrl(
    artifactPath: string,
    expiresInSeconds = 300,
  ): Promise<MlflowPresignedArtifactUrl> {
    if (!this.supportsPresignedArtifactDownloads || this.artifacts.presignDownload === undefined) throw presignedUrlsUnavailable();
    return await this.artifacts.presignDownload("skills", normalizeArtifactPath(artifactPath), expiresInSeconds);
  }

  async bulkRegisterSkills(organization: string, registrations: CreateMlflowSkillBulkRegistration[]): Promise<MlflowSkillVersion[]> {
    if (!Array.isArray(registrations) || registrations.length === 0 || registrations.length > 500) {
      throw invalidParameter("Bulk Skill registration requires between 1 and 500 skills.");
    }
    const normalized = registrations.map((registration) => {
      const identity = validateSkillIdentity(registration.name, organization);
      const source = validateSkillSource(registration);
      if (source.sourceType !== "git") throw invalidParameter("Bulk Skill registration supports Git sources only.");
      if (registration.digest === undefined) throw invalidParameter(`Skill '${registration.name}' requires a content digest in bulk registration.`);
      const status = registration.status ?? "active";
      if (status !== "active" && status !== "draft") throw invalidParameter("A bulk Skill version must have status 'active' or 'draft'.");
      return {
        identity,
        source,
        digest: registration.digest,
        status,
      };
    });
    const names = new Set<string>();
    for (const entry of normalized) {
      if (names.has(entry.identity.name)) throw invalidParameter(`Bulk Skill registration contains duplicate name '${entry.identity.name}'.`);
      names.add(entry.identity.name);
    }
    const first = normalized[0]!;
    if (normalized.some((entry) => entry.status !== first.status)) {
      throw invalidParameter("Bulk Skill registration requires one status for every Skill.");
    }
    if (normalized.some((entry) => entry.source.source !== first.source.source || entry.source.ref !== first.source.ref)) {
      throw invalidParameter("Bulk Skill registration requires a shared Git source and ref; use subpath to select each Skill.");
    }

    const transaction = this.db.transaction(async () => {
      const versions: MlflowSkillVersion[] = [];
      for (const entry of normalized) {
        const { organization: skillOrganization, name } = entry.identity;
        const now = Date.now();
        await (this.db.prepare(`
          INSERT INTO skills (workspace, organization, name, created_at, last_updated_at)
          VALUES ('default', ?, ?, ?, ?)
          ON CONFLICT(workspace, organization, name) DO NOTHING
        `).run(skillOrganization, name, now, now));
        await (this.db.prepare(`
          UPDATE skills SET last_updated_at = last_updated_at
          WHERE workspace = 'default' AND organization = ? AND name = ?
        `).run(skillOrganization, name));
        const existing = await (this.db.prepare(`
          SELECT version FROM skill_versions
          WHERE workspace = 'default' AND organization = ? AND name = ?
            AND source_type = ? AND source = ?
            AND COALESCE(ref, '') = COALESCE(?, '')
            AND COALESCE(subpath, '') = COALESCE(?, '')
            AND digest = ? AND status <> 'deleted'
          ORDER BY version DESC LIMIT 1
        `).get(
          skillOrganization,
          name,
          entry.source.sourceType,
          entry.source.source,
          entry.source.ref,
          entry.source.subpath,
          entry.digest,
        )) as { version: number } | undefined;
        if (existing !== undefined) {
          versions.push(await (this.getSkillVersion(name, existing.version, skillOrganization)));
          continue;
        }
        const latest = await (this.db.prepare(`
          SELECT MAX(version) AS version FROM skill_versions
          WHERE workspace = 'default' AND organization = ? AND name = ?
        `).get(skillOrganization, name)) as { version: number | null };
        const version = (latest.version ?? 0) + 1;
        if (version > MAX_SKILL_VERSION) throw invalidParameter(`Skill version must not exceed ${MAX_SKILL_VERSION}.`);
        await (this.db.prepare(`
          INSERT INTO skill_versions (
            workspace, organization, name, version, source_type, source, ref, subpath, digest,
            status, created_at, last_updated_at
          ) VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          skillOrganization,
          name,
          version,
          entry.source.sourceType,
          entry.source.source,
          entry.source.ref,
          entry.source.subpath,
          entry.digest,
          entry.status,
          now,
          now,
        ));
        await (this.refreshSkillSummary(name, skillOrganization));
        versions.push(await (this.getSkillVersion(name, version, skillOrganization)));
      }
      return versions;
    });
    return await (transaction.immediate());
  }

  async searchSkillVersions(name: string, options: SearchMlflowSkillsOptions = {}, organization = ""): Promise<{ skill_versions: MlflowSkillVersion[]; next_page_token?: string }> {
    const identity = validateSkillIdentity(name, organization);
    await (this.getSkillRow(identity.name, identity.organization));
    const filter = compileFilter("skillVersion", options.filterString);
    const order = compileOrderBy("skillVersion", options.orderBy, "v.version DESC");
    const scope = scopeHash({ domain: "skillVersions", identity, filter: options.filterString, order: options.orderBy });
    const offset = readOffset(options.pageToken, scope);
    const limit = pageLimit(options.maxResults, 100, 1000);
    const tieBreakers = options.orderBy === undefined || options.orderBy.length === 0 ? "" : ", v.version DESC";
    const rows = await (this.db.prepare(`
      SELECT v.* FROM skill_versions v
      WHERE v.workspace = 'default' AND v.organization = ? AND v.name = ? AND v.status <> 'deleted' AND ${filter.sql}
      ORDER BY ${order.sql}${tieBreakers} LIMIT ? OFFSET ?
    `).all(identity.organization, identity.name, ...filter.parameters, ...order.parameters, limit + 1, offset)) as SkillVersionRow[];
    const hasMore = rows.length > limit;
    const skillVersions = await Promise.all(rows.slice(0, limit).map(async (row) => await (this.toSkillVersion(row))));
    return { skill_versions: skillVersions, ...(hasMore ? { next_page_token: writeOffset(offset + limit, scope) } : {}) };
  }

  async getSkillVersion(name: string, version: number, organization = ""): Promise<MlflowSkillVersion> {
    return await (this.toSkillVersion(await (this.getSkillVersionRow(name, version, organization))));
  }

  async getSkillVersionByAlias(name: string, alias: string, organization = ""): Promise<MlflowSkillVersion> {
    const identity = validateSkillIdentity(name, organization);
    if (typeof alias === "string" && alias.toLowerCase() === "latest") {
      const latest = await (this.db.prepare(`
        SELECT version FROM skill_versions
        WHERE workspace = 'default' AND organization = ? AND name = ? AND status <> 'deleted'
        ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END, version DESC LIMIT 1
      `).get(identity.organization, identity.name)) as { version: number } | undefined;
      if (latest === undefined) throw missingResource("Latest Skill version", identity.name);
      return await (this.getSkillVersion(identity.name, latest.version, identity.organization));
    }
    validateRegisteredModelAlias(alias);
    const row = await (this.db.prepare(`
      SELECT version FROM skill_aliases
      WHERE workspace = 'default' AND organization = ? AND name = ? AND alias = ?
    `).get(identity.organization, identity.name, alias)) as { version: number } | undefined;
    if (row === undefined) throw missingResource("Skill alias", alias);
    return await (this.getSkillVersion(identity.name, row.version, identity.organization));
  }

  async updateSkillVersion(name: string, version: number, status?: MlflowSkillStatus, organization = ""): Promise<MlflowSkillVersion> {
    const identity = validateSkillIdentity(name, organization);
    const transaction = this.db.transaction(async () => {
      const row = await (this.getSkillVersionRow(identity.name, version, identity.organization));
      if (status === undefined) return row;
      if (!isValidSkillStatusTransition(row.status, status)) {
        throw invalidParameter(`Cannot change Skill version status from '${row.status}' to '${status}'.`);
      }
      const now = Date.now();
      await (this.db.prepare(`
        UPDATE skill_versions SET status = ?, last_updated_at = ?
        WHERE workspace = 'default' AND organization = ? AND name = ? AND version = ? AND status = ?
      `).run(status, now, identity.organization, identity.name, version, row.status));
      const updated = await (this.getSkillVersionRow(identity.name, version, identity.organization, true));
      if (updated.status !== status) {
        throw new MlflowServiceError("RESOURCE_CONFLICT", 409, `Skill version '${identity.name}/${version}' changed while being updated.`);
      }
      if (status === "deleted") {
        await (this.db.prepare(`
          DELETE FROM skill_aliases WHERE workspace = 'default' AND organization = ? AND name = ? AND version = ?
        `).run(identity.organization, identity.name, version));
      }
      await (this.refreshSkillSummary(identity.name, identity.organization));
      return await (this.getSkillVersionRow(identity.name, version, identity.organization, true));
    });
    return await (this.toSkillVersion(await (transaction.immediate())));
  }

  async deleteSkillVersion(name: string, version: number, organization = ""): Promise<void> {
    const identity = validateSkillIdentity(name, organization);
    const transaction = this.db.transaction(async () => {
      const row = await (this.getSkillVersionRow(identity.name, version, identity.organization, true));
      if (row.status === "deleted") throw missingResource("Skill version", `${identity.name}/${version}`);
      if (!isValidSkillStatusTransition(row.status, "deleted")) {
        throw invalidParameter(`Cannot delete Skill version '${identity.name}/${version}' while it is '${row.status}'.`);
      }
      const now = Date.now();
      await (this.db.prepare(`
        UPDATE skill_versions SET status = 'deleted', last_updated_at = ?
        WHERE workspace = 'default' AND organization = ? AND name = ? AND version = ? AND status = ?
      `).run(now, identity.organization, identity.name, version, row.status));
      const updated = await (this.getSkillVersionRow(identity.name, version, identity.organization, true));
      if (updated.status !== "deleted") {
        throw new MlflowServiceError("RESOURCE_CONFLICT", 409, `Skill version '${identity.name}/${version}' changed while being deleted.`);
      }
      await (this.db.prepare(`
        DELETE FROM skill_aliases WHERE workspace = 'default' AND organization = ? AND name = ? AND version = ?
      `).run(identity.organization, identity.name, version));
      await (this.refreshSkillSummary(identity.name, identity.organization));
    });
    await (transaction.immediate());
  }

  async setSkillAlias(name: string, alias: string, version: number, organization = ""): Promise<void> {
    const identity = validateSkillIdentity(name, organization);
    validateRegisteredModelAlias(alias);
    if (!Number.isSafeInteger(version) || version < 1) throw invalidParameter("Skill version must be a positive integer.");
    const transaction = this.db.transaction(async () => {
      await (this.getSkillVersionRow(identity.name, version, identity.organization));
      await (this.db.prepare(`
        INSERT INTO skill_aliases (workspace, organization, name, alias, version)
        VALUES ('default', ?, ?, ?, ?)
        ON CONFLICT(workspace, organization, name, alias) DO UPDATE SET version = excluded.version
      `).run(identity.organization, identity.name, alias, version));
    });
    await (transaction.immediate());
  }

  async deleteSkillAlias(name: string, alias: string, organization = ""): Promise<void> {
    const identity = validateSkillIdentity(name, organization);
    validateRegisteredModelAlias(alias);
    const transaction = this.db.transaction(async () => {
      await (this.getSkillRow(identity.name, identity.organization));
      const result = await (this.db.prepare(`
        DELETE FROM skill_aliases WHERE workspace = 'default' AND organization = ? AND name = ? AND alias = ?
      `).run(identity.organization, identity.name, alias));
      if (result.changes === 0) throw missingResource("Skill alias", alias);
    });
    await (transaction.immediate());
  }

  async setSkillTag(name: string, key: string, value: string, organization = ""): Promise<void> {
    const identity = validateSkillIdentity(name, organization);
    validateSkillTag(key, value);
    const transaction = this.db.transaction(async () => {
      await (this.getSkillRow(identity.name, identity.organization));
      await (this.db.prepare(`
        INSERT INTO skill_tags (workspace, organization, name, key, value)
        VALUES ('default', ?, ?, ?, ?)
        ON CONFLICT(workspace, organization, name, key) DO UPDATE SET value = excluded.value
      `).run(identity.organization, identity.name, key, value));
    });
    await (transaction.immediate());
  }

  async deleteSkillTag(name: string, key: string, organization = ""): Promise<void> {
    const identity = validateSkillIdentity(name, organization);
    validateSkillTag(key, "");
    const transaction = this.db.transaction(async () => {
      await (this.getSkillRow(identity.name, identity.organization));
      const result = await (this.db.prepare(`
        DELETE FROM skill_tags WHERE workspace = 'default' AND organization = ? AND name = ? AND key = ?
      `).run(identity.organization, identity.name, key));
      if (result.changes === 0) throw missingResource("Skill tag", key);
    });
    await (transaction.immediate());
  }

  async setSkillVersionTag(name: string, version: number, key: string, value: string, organization = ""): Promise<void> {
    const identity = validateSkillIdentity(name, organization);
    validateSkillTag(key, value);
    const transaction = this.db.transaction(async () => {
      await (this.getSkillVersionRow(identity.name, version, identity.organization));
      await (this.db.prepare(`
        INSERT INTO skill_version_tags (workspace, organization, name, version, key, value)
        VALUES ('default', ?, ?, ?, ?, ?)
        ON CONFLICT(workspace, organization, name, version, key) DO UPDATE SET value = excluded.value
      `).run(identity.organization, identity.name, version, key, value));
    });
    await (transaction.immediate());
  }

  async deleteSkillVersionTag(name: string, version: number, key: string, organization = ""): Promise<void> {
    const identity = validateSkillIdentity(name, organization);
    validateSkillTag(key, "");
    const transaction = this.db.transaction(async () => {
      await (this.getSkillVersionRow(identity.name, version, identity.organization));
      const result = await (this.db.prepare(`
        DELETE FROM skill_version_tags WHERE workspace = 'default' AND organization = ? AND name = ? AND version = ? AND key = ?
      `).run(identity.organization, identity.name, version, key));
      if (result.changes === 0) throw missingResource("Skill version tag", key);
    });
    await (transaction.immediate());
  }

  async createMcpServer(name: string, options: CreateMlflowMcpServerOptions = {}): Promise<MlflowMcpServer> {
    const serverName = validateMcpServerName(name);
    const description = normalizeMcpNullableString(options.description, "description", 5000);
    const icons = options.icons === undefined ? null : normalizeMcpIcons(options.icons, "icons");
    const now = Date.now();
    await (this.db.transaction(async () => {
      if (await (this.db.prepare("SELECT 1 FROM mcp_servers WHERE workspace = 'default' AND name = ?").get(serverName)) !== undefined) {
        throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, `MCP server '${serverName}' already exists.`);
      }
      await (this.db.prepare(`
        INSERT INTO mcp_servers (workspace, name, description, icons_json, created_at, last_updated_at)
        VALUES ('default', ?, ?, ?, ?, ?)
      `).run(serverName, description, icons === null ? null : JSON.stringify(icons), now, now));
    }).immediate());
    return await this.getMcpServer(serverName);
  }

  async getMcpServer(name: string): Promise<MlflowMcpServer> {
    const serverName = validateMcpServerName(name);
    const row = await (this.getMcpServerRow(serverName));
    const latest = await (this.getLatestMcpServerVersionRow(serverName));
    const tags = await (this.getMcpServerTags(serverName));
    const aliases = await (this.db.prepare("SELECT alias, version FROM mcp_server_aliases WHERE workspace = 'default' AND name = ? ORDER BY alias")
      .all(serverName)) as Array<{ alias: string; version: string }>;
    const endpointRows = await (this.db.prepare("SELECT * FROM mcp_access_endpoints WHERE workspace = 'default' AND server_name = ? ORDER BY id")
      .all(serverName)) as McpAccessEndpointRow[];
    const endpoints = await Promise.all(endpointRows.map(async (endpoint) => await (this.mcpAccessEndpointFromRow(endpoint))));
    const serverJson = latest === undefined ? null : parseMcpJsonRecord(latest.server_json, "server_json");
    const description = row.description ?? (typeof serverJson?.description === "string" ? serverJson.description : null);
    const serverIcons = row.icons_json === null
      ? null
      : normalizeMcpIcons(parseMcpJsonValue(row.icons_json, "server icons"), "server icons");
    const versionIcons = normalizeMcpIcons(serverJson?.icons ?? null, "server_json.icons");
    const icons = resolveMcpServerIcons(serverIcons, versionIcons);
    return {
      name: row.name,
      display_name: row.display_name,
      description,
      icons,
      workspace: row.workspace,
      status: latest?.status ?? null,
      access_endpoints: endpoints
        .filter((endpoint) => endpoint.resolved_version !== null)
        .map(({ tools: _tools, ...endpoint }) => endpoint),
      latest_version: latest?.version ?? null,
      aliases,
      tags,
      created_by: row.created_by,
      last_updated_by: row.last_updated_by,
      creation_timestamp: row.created_at,
      last_updated_timestamp: row.last_updated_at,
    };
  }

  async searchMcpServers(options: SearchMlflowMcpRegistryOptions = {}): Promise<{ mcp_servers: MlflowMcpServer[]; next_page_token?: string }> {
    const filter = compileMcpFilter("server", options.filterString);
    const orderBy = compileMcpOrderBy("server", options.orderBy);
    const scope = scopeHash({ domain: "mcpServers", ...options, pageToken: undefined });
    const offset = readOffset(options.pageToken, scope);
    const limit = pageLimit(options.maxResults, 100, 1000);
    const rows = await (this.db.prepare(`
      SELECT s.* FROM mcp_servers s WHERE ${filter.sql}
      ORDER BY ${orderBy} LIMIT ? OFFSET ?
    `).all(...filter.parameters, limit + 1, offset)) as McpServerRow[];
    const hasMore = rows.length > limit;
    return {
      mcp_servers: await Promise.all(rows.slice(0, limit).map(async (row) => await (this.getMcpServer(row.name)))),
      ...(hasMore ? { next_page_token: writeOffset(offset + limit, scope) } : {}),
    };
  }

  async updateMcpServer(name: string, options: UpdateMlflowMcpServerOptions): Promise<MlflowMcpServer> {
    const server = await (this.getMcpServerRow(validateMcpServerName(name)));
    const displayName = options.displayName === undefined
      ? server.display_name
      : normalizeMcpNullableString(options.displayName, "display_name", 256);
    const description = options.description === undefined
      ? server.description
      : normalizeMcpNullableString(options.description, "description", 5000);
    const icons = options.icons === undefined
      ? server.icons_json
      : (() => {
        const value = normalizeMcpIcons(options.icons, "icons");
        return value === null ? null : JSON.stringify(value);
      })();
    await (this.db.prepare(`
      UPDATE mcp_servers SET display_name = ?, description = ?, icons_json = ?, last_updated_at = ?
      WHERE workspace = 'default' AND name = ?
    `).run(displayName, description, icons, Date.now(), server.name));
    return await this.getMcpServer(server.name);
  }

  async deleteMcpServer(name: string): Promise<void> {
    const serverName = validateMcpServerName(name);
    await (this.getMcpServerRow(serverName));
    const active = await (this.db.prepare("SELECT version FROM mcp_server_versions WHERE workspace = 'default' AND name = ? AND status = 'active' LIMIT 1")
      .get(serverName)) as { version: string } | undefined;
    if (active !== undefined) throw invalidParameter(`Cannot delete MCP server '${serverName}' while it still has an active version ('${active.version}'). Delete or deactivate the active version first.`);
    await (this.db.prepare("DELETE FROM mcp_servers WHERE workspace = 'default' AND name = ?").run(serverName));
  }

  async createMcpServerVersion(serverJsonValue: unknown, options: CreateMlflowMcpServerVersionOptions = {}): Promise<MlflowMcpServerVersion> {
    const serverJson = normalizeMcpServerJson(serverJsonValue);
    const name = validateMcpServerName(String(serverJson.name));
    const version = String(serverJson.version);
    const semver = parseMcpSemanticVersion(version);
    const status = options.status === undefined ? "draft" : validateMcpStatus(options.status);
    if (status === "deleted") throw invalidParameter("A new MCP server version cannot have status 'deleted'.");
    const source = normalizeMcpNullableString(options.source, "source", 512);
    const tools = options.tools === undefined || options.tools === null ? null : normalizeMcpTools(options.tools, "tools");
    const connectOptions = options.connectOptions === undefined || options.connectOptions === null
      ? null
      : normalizeMcpConnectOptions(options.connectOptions);
    const now = Date.now();
    await (this.db.transaction(async () => {
      const server = await (this.db.prepare("SELECT 1 FROM mcp_servers WHERE workspace = 'default' AND name = ?").get(name));
      if (server === undefined) {
        await (this.db.prepare(`
          INSERT INTO mcp_servers (workspace, name, created_at, last_updated_at)
          VALUES ('default', ?, ?, ?)
        `).run(name, now, now));
      }
      if (await (this.db.prepare("SELECT 1 FROM mcp_server_versions WHERE workspace = 'default' AND name = ? AND version = ?").get(name, version)) !== undefined) {
        throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, `MCP server version '${name}' version '${version}' already exists.`);
      }
      await (this.db.prepare(`
        INSERT INTO mcp_server_versions (
          workspace, name, version, version_major, version_minor, version_patch, version_prerelease_sort_key,
          server_json, status, tools_json, source, connect_options_json, created_at, last_updated_at
        ) VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        name, version, semver.major, semver.minor, semver.patch, encodeMcpPrereleaseSortKey(semver),
        JSON.stringify(serverJson), status, tools === null ? null : JSON.stringify(tools), source,
        connectOptions === null ? null : JSON.stringify(connectOptions), now, now,
      ));
    }).immediate());
    return await this.getMcpServerVersion(name, version);
  }

  async getMcpServerVersion(name: string, version: string, includeDeleted = false): Promise<MlflowMcpServerVersion> {
    const serverName = validateMcpServerName(name);
    parseMcpSemanticVersion(version);
    const row = await (this.getMcpServerVersionRow(serverName, version, includeDeleted));
    return await this.mcpServerVersionFromRow(row);
  }

  async getMcpServerVersionByAlias(name: string, alias: string): Promise<MlflowMcpServerVersion> {
    const serverName = validateMcpServerName(name);
    const normalizedAlias = normalizeMcpRegistryIdentifier(alias, "alias", 256);
    if (normalizedAlias === "latest") return await this.getLatestMcpServerVersion(serverName);
    const row = await (this.db.prepare("SELECT version FROM mcp_server_aliases WHERE workspace = 'default' AND name = ? AND alias = ?")
      .get(serverName, normalizedAlias)) as { version: string } | undefined;
    if (row === undefined) throw missingResource("MCP server alias", `${serverName}@${normalizedAlias}`);
    return await this.getMcpServerVersion(serverName, row.version);
  }

  async getLatestMcpServerVersion(name: string): Promise<MlflowMcpServerVersion> {
    const serverName = validateMcpServerName(name);
    const latest = await (this.getLatestMcpServerVersionRow(serverName));
    if (latest === undefined) throw missingResource("Latest MCP server version", serverName);
    return await this.mcpServerVersionFromRow(latest);
  }

  async searchMcpServerVersions(name: string, options: SearchMlflowMcpRegistryOptions = {}): Promise<{ mcp_server_versions: MlflowMcpServerVersion[]; next_page_token?: string }> {
    const serverName = validateMcpServerName(name);
    const filter = compileMcpFilter("version", options.filterString);
    const orderBy = compileMcpOrderBy("version", options.orderBy);
    const scope = scopeHash({ domain: "mcpServerVersions", name: serverName, ...options, pageToken: undefined });
    const offset = readOffset(options.pageToken, scope);
    const limit = pageLimit(options.maxResults, 100, 1000);
    const rows = await (this.db.prepare(`
      SELECT v.* FROM mcp_server_versions v
      WHERE v.workspace = 'default' AND v.name = ? AND v.status <> 'deleted' AND (${filter.sql})
      ORDER BY ${orderBy} LIMIT ? OFFSET ?
    `).all(serverName, ...filter.parameters, limit + 1, offset)) as McpServerVersionRow[];
    const hasMore = rows.length > limit;
    return {
      mcp_server_versions: await Promise.all(rows.slice(0, limit).map(async (row) => await (this.mcpServerVersionFromRow(row)))),
      ...(hasMore ? { next_page_token: writeOffset(offset + limit, scope) } : {}),
    };
  }

  async updateMcpServerVersion(name: string, version: string, options: UpdateMlflowMcpServerVersionOptions): Promise<MlflowMcpServerVersion> {
    const row = await (this.getMcpServerVersionRow(validateMcpServerName(name), version, false));
    const status = options.status === undefined ? row.status : validateMcpStatus(options.status);
    if (options.status !== undefined) validateMcpStatusTransition(row.status, status);
    const tools = options.tools === undefined
      ? row.tools_json
      : options.tools === null ? null : JSON.stringify(normalizeMcpTools(options.tools, "tools"));
    const connectOptions = options.connectOptions === undefined
      ? row.connect_options_json
      : options.connectOptions === null ? null : JSON.stringify(normalizeMcpConnectOptions(options.connectOptions));
    await (this.db.transaction(async () => {
      await (this.db.prepare(`
        UPDATE mcp_server_versions SET status = ?, tools_json = ?, connect_options_json = ?, last_updated_at = ?
        WHERE workspace = 'default' AND name = ? AND version = ?
      `).run(status, tools, connectOptions, Date.now(), row.name, row.version));
      if (status === "deleted" && await (this.getLatestMcpServerVersionRow(row.name)) === undefined) {
        await (this.db.prepare("DELETE FROM mcp_access_endpoints WHERE workspace = 'default' AND server_name = ? AND server_alias = 'latest'")
          .run(row.name));
      }
    }).immediate());
    return await this.getMcpServerVersion(row.name, row.version, status === "deleted");
  }

  async deleteMcpServerVersion(name: string, version: string): Promise<void> {
    const serverName = validateMcpServerName(name);
    const row = await (this.getMcpServerVersionRow(serverName, version, true));
    validateMcpStatusTransition(row.status, "deleted");
    await (this.db.transaction(async () => {
      const aliases = await (this.db.prepare("SELECT alias FROM mcp_server_aliases WHERE workspace = 'default' AND name = ? AND version = ?")
        .all(serverName, version)) as Array<{ alias: string }>;
      await (this.db.prepare("DELETE FROM mcp_access_endpoints WHERE workspace = 'default' AND server_name = ? AND server_version = ?")
        .run(serverName, version));
      for (const alias of aliases) {
        await (this.db.prepare("DELETE FROM mcp_access_endpoints WHERE workspace = 'default' AND server_name = ? AND server_alias = ?")
          .run(serverName, alias.alias));
      }
      await (this.db.prepare("DELETE FROM mcp_server_aliases WHERE workspace = 'default' AND name = ? AND version = ?")
        .run(serverName, version));
      await (this.db.prepare("UPDATE mcp_server_versions SET status = 'deleted', last_updated_at = ? WHERE workspace = 'default' AND name = ? AND version = ?")
        .run(Date.now(), serverName, version));
      const latest = await (this.getLatestMcpServerVersionRow(serverName));
      if (latest === undefined) {
        await (this.db.prepare("DELETE FROM mcp_access_endpoints WHERE workspace = 'default' AND server_name = ? AND server_alias = 'latest'")
          .run(serverName));
      }
    }).immediate());
  }

  async setMcpServerTag(name: string, key: string, value: string): Promise<void> {
    const serverName = validateMcpServerName(name);
    await (this.getMcpServerRow(serverName));
    const tagKey = normalizeMcpRegistryIdentifier(key, "key", 250);
    const tagValue = normalizeMcpRegistryIdentifier(value, "value", 5000, true);
    await (this.db.prepare(`
      INSERT INTO mcp_server_tags (workspace, name, key, value) VALUES ('default', ?, ?, ?)
      ON CONFLICT(workspace, name, key) DO UPDATE SET value = excluded.value
    `).run(serverName, tagKey, tagValue));
  }

  async deleteMcpServerTag(name: string, key: string): Promise<void> {
    const serverName = validateMcpServerName(name);
    const result = await (this.db.prepare("DELETE FROM mcp_server_tags WHERE workspace = 'default' AND name = ? AND key = ?")
      .run(serverName, normalizeMcpRegistryIdentifier(key, "key", 250)));
    if (result.changes === 0) throw missingResource("MCP server tag", `${serverName}:${key}`);
  }

  async setMcpServerVersionTag(name: string, version: string, key: string, value: string): Promise<void> {
    const serverName = validateMcpServerName(name);
    await (this.getMcpServerVersionRow(serverName, version, false));
    await (this.db.prepare(`
      INSERT INTO mcp_server_version_tags (workspace, name, version, key, value) VALUES ('default', ?, ?, ?, ?)
      ON CONFLICT(workspace, name, version, key) DO UPDATE SET value = excluded.value
    `).run(
      serverName,
      version,
      normalizeMcpRegistryIdentifier(key, "key", 250),
      normalizeMcpRegistryIdentifier(value, "value", 5000, true),
    ));
  }

  async deleteMcpServerVersionTag(name: string, version: string, key: string): Promise<void> {
    const serverName = validateMcpServerName(name);
    await (this.getMcpServerVersionRow(serverName, version, false));
    const result = await (this.db.prepare("DELETE FROM mcp_server_version_tags WHERE workspace = 'default' AND name = ? AND version = ? AND key = ?")
      .run(serverName, version, normalizeMcpRegistryIdentifier(key, "key", 250)));
    if (result.changes === 0) throw missingResource("MCP server version tag", `${serverName}:${version}:${key}`);
  }

  async setMcpServerAlias(name: string, alias: string, version: string): Promise<void> {
    const serverName = validateMcpServerName(name);
    const normalizedAlias = normalizeMcpRegistryIdentifier(alias, "alias", 256);
    if (normalizedAlias === "latest") throw invalidParameter("The alias name 'latest' is reserved for automatic resolution.");
    await (this.getMcpServerRow(serverName));
    const versionRow = await (this.getMcpServerVersionRow(serverName, version, true));
    if (versionRow.status === "deleted") throw invalidParameter(`Cannot set alias '${normalizedAlias}' to deleted MCP server version '${serverName}' version '${version}'.`);
    await (this.db.prepare(`
      INSERT INTO mcp_server_aliases (workspace, name, alias, version) VALUES ('default', ?, ?, ?)
      ON CONFLICT(workspace, name, alias) DO UPDATE SET version = excluded.version
    `).run(serverName, normalizedAlias, version));
  }

  async deleteMcpServerAlias(name: string, alias: string): Promise<void> {
    const serverName = validateMcpServerName(name);
    const normalizedAlias = normalizeMcpRegistryIdentifier(alias, "alias", 256);
    const result = await (this.db.transaction(async () => {
      await (this.db.prepare("DELETE FROM mcp_access_endpoints WHERE workspace = 'default' AND server_name = ? AND server_alias = ?")
        .run(serverName, normalizedAlias));
      return await (this.db.prepare("DELETE FROM mcp_server_aliases WHERE workspace = 'default' AND name = ? AND alias = ?")
        .run(serverName, normalizedAlias));
    }).immediate());
    if (result.changes === 0) throw missingResource("MCP server alias", `${serverName}@${normalizedAlias}`);
  }

  async createMcpAccessEndpoint(name: string, options: CreateMlflowMcpAccessEndpointOptions): Promise<MlflowMcpAccessEndpoint> {
    const serverName = validateMcpServerName(name);
    await (this.getMcpServerRow(serverName));
    const serverVersion = options.serverVersion;
    const serverAlias = options.serverAlias === undefined ? undefined : normalizeMcpRegistryIdentifier(options.serverAlias, "server_alias", 256);
    if ((serverVersion === undefined) === (serverAlias === undefined)) {
      throw invalidParameter("Exactly one of server_version or server_alias must be provided.");
    }
    if (serverVersion !== undefined) {
      const versionRow = await (this.getMcpServerVersionRow(serverName, serverVersion, true));
      if (versionRow.status === "deleted") throw invalidParameter(`Cannot create an MCP access endpoint to deleted MCP server version '${serverName}' version '${serverVersion}'.`);
    } else {
      await this.getMcpServerVersionByAlias(serverName, serverAlias!);
    }
    const url = validateMcpEndpointUrl(options.url);
    const transportType = validateMcpTransportType(options.transportType);
    const id = `ae-${randomUUID().replaceAll("-", "")}`;
    const now = Date.now();
    await (this.db.prepare(`
      INSERT INTO mcp_access_endpoints (
        id, workspace, server_name, server_version, server_alias, url, transport_type, created_at, last_updated_at
      ) VALUES (?, 'default', ?, ?, ?, ?, ?, ?, ?)
    `).run(id, serverName, serverVersion ?? null, serverAlias ?? null, url, transportType, now, now));
    return await this.getMcpAccessEndpoint(serverName, id);
  }

  async searchMcpAccessEndpoints(options: SearchMlflowMcpAccessEndpointsOptions = {}): Promise<{ mcp_access_endpoints: MlflowMcpAccessEndpoint[]; next_page_token?: string }> {
    const serverName = options.serverName === undefined ? undefined : validateMcpServerName(options.serverName);
    const filter = compileMcpFilter("endpoint", options.filterString);
    const orderBy = compileMcpOrderBy("endpoint", options.orderBy);
    const scope = scopeHash({ domain: "mcpAccessEndpoints", ...options, pageToken: undefined });
    const offset = readOffset(options.pageToken, scope);
    const limit = pageLimit(options.maxResults, 100, 1000);
    const predicates = ["e.workspace = 'default'", "e.server_name IS NOT NULL", `(${filter.sql})`];
    const parameters: unknown[] = [...filter.parameters];
    if (serverName !== undefined) {
      predicates.push("e.server_name = ?");
      parameters.push(serverName);
    }
    if (options.serverVersion !== undefined) {
      parseMcpSemanticVersion(options.serverVersion);
      predicates.push(`${mcpResolvedEndpointVersionExpression("e")} = ?`);
      parameters.push(options.serverVersion);
    }
    if (options.serverAlias !== undefined) {
      predicates.push("e.server_alias = ?");
      parameters.push(normalizeMcpRegistryIdentifier(options.serverAlias, "server_alias", 256));
    }
    const rows = await (this.db.prepare(`
      SELECT e.* FROM mcp_access_endpoints e
      JOIN mcp_server_versions ev
        ON ev.workspace = e.workspace AND ev.name = e.server_name
        AND ev.version = ${mcpResolvedEndpointVersionExpression("e")} AND ev.status <> 'deleted'
      WHERE ${predicates.join(" AND ")}
      ORDER BY ${orderBy} LIMIT ? OFFSET ?
    `).all(...parameters, limit + 1, offset)) as McpAccessEndpointRow[];
    const hasMore = rows.length > limit;
    return {
      mcp_access_endpoints: await Promise.all(rows.slice(0, limit).map(async (row) => await (this.mcpAccessEndpointFromRow(row)))),
      ...(hasMore ? { next_page_token: writeOffset(offset + limit, scope) } : {}),
    };
  }

  async getMcpAccessEndpoint(name: string, endpointId: string): Promise<MlflowMcpAccessEndpoint> {
    const serverName = validateMcpServerName(name);
    const row = await (this.db.prepare("SELECT * FROM mcp_access_endpoints WHERE workspace = 'default' AND id = ?")
      .get(endpointId)) as McpAccessEndpointRow | undefined;
    if (row === undefined || row.server_name !== serverName) throw missingResource("MCP access endpoint", endpointId);
    const endpoint = await (this.mcpAccessEndpointFromRow(row));
    if (endpoint.resolved_version === null) throw missingResource("MCP access endpoint", endpointId);
    return endpoint;
  }

  async updateMcpAccessEndpoint(name: string, endpointId: string, options: UpdateMlflowMcpAccessEndpointOptions): Promise<MlflowMcpAccessEndpoint> {
    const serverName = validateMcpServerName(name);
    const row = await (this.db.prepare("SELECT * FROM mcp_access_endpoints WHERE workspace = 'default' AND id = ?")
      .get(endpointId)) as McpAccessEndpointRow | undefined;
    if (row === undefined || row.server_name !== serverName) throw missingResource("MCP access endpoint", endpointId);
    if (options.serverVersion != null && options.serverAlias != null) {
      throw invalidParameter("Cannot set both server_version and server_alias in a single update.");
    }
    let serverVersion = row.server_version;
    let serverAlias = row.server_alias;
    if (options.serverVersion != null) {
      const versionRow = await (this.getMcpServerVersionRow(serverName, options.serverVersion, true));
      if (versionRow.status === "deleted") throw invalidParameter(`Cannot update an MCP access endpoint to deleted MCP server version '${serverName}' version '${options.serverVersion}'.`);
      serverVersion = options.serverVersion;
      serverAlias = null;
    } else if (options.serverAlias != null) {
      const alias = normalizeMcpRegistryIdentifier(options.serverAlias, "server_alias", 256);
      await this.getMcpServerVersionByAlias(serverName, alias);
      serverVersion = null;
      serverAlias = alias;
    }
    const url = options.url === undefined ? row.url : validateMcpEndpointUrl(options.url);
    const transportType = options.transportType === undefined ? row.transport_type : validateMcpTransportType(options.transportType);
    await (this.db.prepare(`
      UPDATE mcp_access_endpoints SET server_version = ?, server_alias = ?, url = ?, transport_type = ?, last_updated_at = ?
      WHERE workspace = 'default' AND id = ?
    `).run(serverVersion, serverAlias, url, transportType, Date.now(), endpointId));
    return await this.getMcpAccessEndpoint(serverName, endpointId);
  }

  async deleteMcpAccessEndpoint(name: string, endpointId: string): Promise<void> {
    const serverName = validateMcpServerName(name);
    const result = await (this.db.prepare("DELETE FROM mcp_access_endpoints WHERE workspace = 'default' AND server_name = ? AND id = ?")
      .run(serverName, endpointId));
    if (result.changes === 0) throw missingResource("MCP access endpoint", endpointId);
  }

  private async getSkillRow(name: string, organization = ""): Promise<SkillRow> {
    const identity = validateSkillIdentity(name, organization);
    const row = await (this.db.prepare(`
      SELECT * FROM skills WHERE workspace = 'default' AND organization = ? AND name = ?
    `).get(identity.organization, identity.name)) as SkillRow | undefined;
    if (row === undefined) throw missingResource("Skill", `${identity.organization ? `@${identity.organization}/` : ""}${identity.name}`);
    return row;
  }

  private async getSkillVersionRow(name: string, version: number, organization = "", includeDeleted = false): Promise<SkillVersionRow> {
    const identity = validateSkillIdentity(name, organization);
    if (!Number.isSafeInteger(version) || version < 1 || version > MAX_SKILL_VERSION) {
      throw invalidParameter(`Skill version must be a positive integer no greater than ${MAX_SKILL_VERSION}.`);
    }
    const row = await (this.db.prepare(`
      SELECT * FROM skill_versions
      WHERE workspace = 'default' AND organization = ? AND name = ? AND version = ?
      ${includeDeleted ? "" : "AND status <> 'deleted'"}
    `).get(identity.organization, identity.name, version)) as SkillVersionRow | undefined;
    if (row === undefined) throw missingResource("Skill version", `${identity.name}/${version}`);
    return row;
  }

  private async refreshSkillSummary(name: string, organization = ""): Promise<void> {
    const latest = await (this.db.prepare(`
      SELECT version, status, source_type FROM skill_versions
      WHERE workspace = 'default' AND organization = ? AND name = ? AND status <> 'deleted'
      ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END, version DESC LIMIT 1
    `).get(organization, name)) as { version: number; status: MlflowSkillStatus; source_type: MlflowSkillSourceType | null } | undefined;
    await (this.db.prepare(`
      UPDATE skills SET latest_version = ?, status = ?, source_type = ?, last_updated_at = ?
      WHERE workspace = 'default' AND organization = ? AND name = ?
    `).run(latest?.version ?? null, latest?.status ?? null, latest?.source_type ?? null, Date.now(), organization, name));
  }

  private async toSkill(row: SkillRow): Promise<MlflowSkill> {
    const [tags, aliases] = await Promise.all([
      this.db.prepare(`
        SELECT key, value FROM skill_tags
        WHERE workspace = 'default' AND organization = ? AND name = ? ORDER BY key
      `).all(row.organization, row.name) as Promise<Array<{ key: string; value: string }>>,
      this.db.prepare(`
        SELECT a.alias, a.version FROM skill_aliases a
        JOIN skill_versions v ON v.workspace = a.workspace AND v.organization = a.organization
          AND v.name = a.name AND v.version = a.version AND v.status <> 'deleted'
        WHERE a.workspace = 'default' AND a.organization = ? AND a.name = ? ORDER BY a.alias
      `).all(row.organization, row.name) as Promise<Array<{ alias: string; version: number }>>,
    ]);
    return {
      name: row.name,
      organization: row.organization,
      workspace: row.workspace,
      description: row.description,
      icons: row.icons_json === null ? null : JSON.parse(row.icons_json) as MlflowSkillIcon[],
      status: row.status,
      latest_version: row.latest_version,
      source_type: row.source_type,
      aliases,
      tags: Object.fromEntries(tags.map((tag) => [tag.key, tag.value])),
      created_by: row.created_by,
      last_updated_by: row.last_updated_by,
      creation_timestamp: row.created_at,
      last_updated_timestamp: row.last_updated_at,
    };
  }

  private async toSkillVersion(row: SkillVersionRow): Promise<MlflowSkillVersion> {
    const [tags, aliases] = await Promise.all([
      this.db.prepare(`
        SELECT key, value FROM skill_version_tags
        WHERE workspace = 'default' AND organization = ? AND name = ? AND version = ? ORDER BY key
      `).all(row.organization, row.name, row.version) as Promise<Array<{ key: string; value: string }>>,
      this.db.prepare(`
        SELECT alias FROM skill_aliases
        WHERE workspace = 'default' AND organization = ? AND name = ? AND version = ? ORDER BY alias
      `).all(row.organization, row.name, row.version) as Promise<Array<{ alias: string }>>,
    ]);
    return {
      name: row.name,
      version: row.version,
      organization: row.organization,
      workspace: row.workspace,
      source_type: row.source_type,
      source: row.source,
      ref: row.ref,
      subpath: row.subpath,
      digest: row.digest,
      status: row.status,
      aliases: aliases.map((entry) => entry.alias),
      tags: Object.fromEntries(tags.map((tag) => [tag.key, tag.value])),
      created_by: row.created_by,
      last_updated_by: row.last_updated_by,
      creation_timestamp: row.created_at,
      last_updated_timestamp: row.last_updated_at,
    };
  }

  private async getMcpServerRow(name: string): Promise<McpServerRow> {
    const row = await (this.db.prepare("SELECT * FROM mcp_servers WHERE workspace = 'default' AND name = ?")
      .get(name)) as McpServerRow | undefined;
    if (row === undefined) throw missingResource("MCP server", name);
    return row;
  }

  private async getMcpServerVersionRow(name: string, version: string, includeDeleted: boolean): Promise<McpServerVersionRow> {
    parseMcpSemanticVersion(version);
    const row = await (this.db.prepare(`
      SELECT * FROM mcp_server_versions WHERE workspace = 'default' AND name = ? AND version = ?
      ${includeDeleted ? "" : "AND status <> 'deleted'"}
    `).get(name, version)) as McpServerVersionRow | undefined;
    if (row === undefined) throw missingResource("MCP server version", `${name}:${version}`);
    return row;
  }

  private async getLatestMcpServerVersionRow(name: string): Promise<McpServerVersionRow | undefined> {
    return await (this.db.prepare(`
      SELECT * FROM mcp_server_versions
      WHERE workspace = 'default' AND name = ? AND status <> 'deleted'
      ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END,
        version_major DESC, version_minor DESC, version_patch DESC,
        version_prerelease_sort_key DESC, created_at DESC, version DESC
      LIMIT 1
    `).get(name)) as McpServerVersionRow | undefined;
  }

  private async getMcpServerTags(name: string): Promise<Record<string, string>> {
    const rows = await (this.db.prepare("SELECT key, value FROM mcp_server_tags WHERE workspace = 'default' AND name = ? ORDER BY key")
      .all(name)) as Array<{ key: string; value: string }>;
    return Object.fromEntries(rows.map(({ key, value }) => [key, value]));
  }

  private async mcpServerVersionFromRow(row: McpServerVersionRow): Promise<MlflowMcpServerVersion> {
    const tagRows = await (this.db.prepare("SELECT key, value FROM mcp_server_version_tags WHERE workspace = 'default' AND name = ? AND version = ? ORDER BY key")
      .all(row.name, row.version)) as Array<{ key: string; value: string }>;
    const aliasRows = await (this.db.prepare("SELECT alias FROM mcp_server_aliases WHERE workspace = 'default' AND name = ? AND version = ? ORDER BY alias")
      .all(row.name, row.version)) as Array<{ alias: string }>;
    const serverJson = parseMcpJsonRecord(row.server_json, "server_json");
    const tools = row.tools_json === null ? null : normalizeMcpTools(parseMcpJsonValue(row.tools_json, "tools"), "tools");
    const connectOptions = row.connect_options_json === null
      ? {}
      : normalizeMcpConnectOptions(parseMcpJsonValue(row.connect_options_json, "connect_options"));
    return {
      name: row.name,
      version: row.version,
      server_json: serverJson,
      workspace: row.workspace,
      status: row.status,
      tools,
      aliases: aliasRows.map((item) => item.alias),
      tags: Object.fromEntries(tagRows.map(({ key, value }) => [key, value])),
      connect_options: connectOptions,
      source: row.source,
      created_by: row.created_by,
      last_updated_by: row.last_updated_by,
      creation_timestamp: row.created_at,
      last_updated_timestamp: row.last_updated_at,
    };
  }

  private async mcpAccessEndpointFromRow(row: McpAccessEndpointRow): Promise<MlflowMcpAccessEndpoint> {
    let versionRow: McpServerVersionRow | undefined;
    if (row.server_version !== null) {
      versionRow = await (this.db.prepare("SELECT * FROM mcp_server_versions WHERE workspace = 'default' AND name = ? AND version = ? AND status <> 'deleted'")
        .get(row.server_name, row.server_version)) as McpServerVersionRow | undefined;
    } else if (row.server_alias === "latest") {
      versionRow = await (this.getLatestMcpServerVersionRow(row.server_name));
    } else if (row.server_alias !== null) {
      const alias = await (this.db.prepare("SELECT version FROM mcp_server_aliases WHERE workspace = 'default' AND name = ? AND alias = ?")
        .get(row.server_name, row.server_alias)) as { version: string } | undefined;
      if (alias !== undefined) {
        versionRow = await (this.db.prepare("SELECT * FROM mcp_server_versions WHERE workspace = 'default' AND name = ? AND version = ? AND status <> 'deleted'")
          .get(row.server_name, alias.version)) as McpServerVersionRow | undefined;
      }
    }
    const resolvedVersion = versionRow === undefined ? null : await (this.mcpServerVersionFromRow(versionRow));
    return {
      id: row.id,
      server_name: row.server_name,
      url: row.url,
      transport_type: row.transport_type,
      workspace: row.workspace,
      tools: resolvedVersion?.tools ?? null,
      server_version: row.server_version,
      server_alias: row.server_alias,
      resolved_version: resolvedVersion,
      created_by: row.created_by,
      last_updated_by: row.last_updated_by,
      creation_timestamp: row.created_at,
      last_updated_timestamp: row.last_updated_at,
    };
  }

  async promptExists(name: string): Promise<boolean> {
    const promptName = validatePromptName(name);
    return await (this.db.prepare("SELECT 1 FROM prompts WHERE name = ?").get(promptName)) !== undefined;
  }

  async createPromptOptimizationJob(options: CreateMlflowPromptOptimizationJobOptions): Promise<MlflowPromptOptimizationJob> {
    const experiment = await (this.getExperimentRow(options.experimentId));
    if (experiment.lifecycle_stage !== "active") {
      throw new MlflowServiceError("INVALID_STATE", 400, "Prompt optimization jobs can be created only in active experiments.");
    }
    const config = normalizePromptOptimizationConfig(options.config);
    const dataset = await (this.getEvaluationDataset(config.dataset_id));
    if (!dataset.experiment_ids.includes(options.experimentId)) {
      throw invalidParameter("The evaluation dataset must be associated with the prompt optimization experiment.");
    }
    const source = parsePromptOptimizationSourceUri(options.sourcePromptUri);
    await (this.getPromptVersion(source.name, source.selector));
    const tags = normalizePromptOptimizationTags(options.tags ?? []);
    const jobId = randomUUID().replaceAll("-", "");
    const createdAt = Date.now();
    await (this.db.prepare(`
      INSERT INTO prompt_optimization_jobs (
        job_id, run_id, experiment_id, source_prompt_uri, optimized_prompt_uri,
        config_json, tags_json, status, status_message, creation_timestamp_ms
      ) VALUES (?, NULL, ?, ?, NULL, ?, ?, 'JOB_STATUS_PENDING', 'Waiting to start', ?)
    `).run(
      jobId,
      experiment.experiment_id,
      options.sourcePromptUri,
      JSON.stringify(config),
      JSON.stringify(tags),
      createdAt,
    ));
    return await (this.getPromptOptimizationJob(jobId));
  }

  async getPromptOptimizationJob(jobId: string): Promise<MlflowPromptOptimizationJob> {
    return toPromptOptimizationJob(await (this.getPromptOptimizationJobRow(jobId)));
  }

  async searchPromptOptimizationJobs(experimentId?: string): Promise<MlflowPromptOptimizationJob[]> {
    let rows: PromptOptimizationJobRow[];
    if (experimentId === undefined) {
      rows = await (this.db.prepare(`
        SELECT * FROM prompt_optimization_jobs
        ORDER BY creation_timestamp_ms DESC, job_id DESC
      `).all()) as PromptOptimizationJobRow[];
    } else {
      const experiment = await (this.getExperimentRow(experimentId));
      rows = await (this.db.prepare(`
        SELECT * FROM prompt_optimization_jobs
        WHERE experiment_id = ?
        ORDER BY creation_timestamp_ms DESC, job_id DESC
      `).all(experiment.experiment_id)) as PromptOptimizationJobRow[];
    }
    return rows.map(toPromptOptimizationJob);
  }

  async listPendingPromptOptimizationJobs(): Promise<MlflowPromptOptimizationJob[]> {
    const rows = await (this.db.prepare(`
      SELECT * FROM prompt_optimization_jobs
      WHERE status = 'JOB_STATUS_PENDING'
      ORDER BY creation_timestamp_ms, job_id
    `).all()) as PromptOptimizationJobRow[];
    return rows.map(toPromptOptimizationJob);
  }

  async recoverInterruptedPromptOptimizationJobs(): Promise<void> {
    const rows = await (this.db.prepare(`
      SELECT job_id FROM prompt_optimization_jobs WHERE status = 'JOB_STATUS_IN_PROGRESS'
    `).all()) as Array<{ job_id: string }>;
    for (const row of rows) await (this.recoverPromptOptimizationJob(row.job_id));
  }

  async startPromptOptimizationJob(jobId: string): Promise<MlflowPromptOptimizationJob> {
    const transaction = this.db.transaction(async () => {
      const row = await (this.getPromptOptimizationJobRow(jobId));
      if (row.status !== "JOB_STATUS_PENDING") return toPromptOptimizationJob(row);
      const experiment = await (this.getExperimentRow(String(row.experiment_id)));
      if (experiment.lifecycle_stage !== "active") {
        throw new MlflowServiceError("INVALID_STATE", 400, "Prompt optimization jobs can run only in active experiments.");
      }
      const runId = jobId;
      const startedAt = Date.now();
      const artifactUri = appendArtifactUri(experiment.artifact_location, `${runId}/artifacts`);
      await (this.db.prepare(`
        INSERT INTO runs (run_id, experiment_id, run_name, user_id, status, start_time, artifact_uri, lifecycle_stage)
        VALUES (?, ?, ?, ?, 'RUNNING', ?, ?, 'active')
      `).run(runId, experiment.experiment_id, "Prompt optimization", "", startedAt, artifactUri));
      await (this.setRunTags(runId, [
        { key: "mlflow.runType", value: "prompt_optimization" },
        { key: "mlflow.promptOptimization.jobId", value: jobId },
        { key: "mlflow.promptOptimization.sourcePromptUri", value: row.source_prompt_uri },
      ]));
      const config = normalizePromptOptimizationConfig(JSON.parse(row.config_json) as unknown);
      await (this.logParam(runId, "mlflow.promptOptimization.optimizerType", config.optimizer_type));
      await (this.logParam(runId, "mlflow.promptOptimization.datasetId", config.dataset_id));
      const serializedScorers = JSON.stringify(config.scorers);
      if (Buffer.byteLength(serializedScorers, "utf8") <= 6000) {
        await (this.logParam(runId, "mlflow.promptOptimization.scorers", serializedScorers));
      }
      const serializedConfig = JSON.stringify(config);
      if (Buffer.byteLength(serializedConfig, "utf8") <= 6000) {
        await (this.logParam(runId, "mlflow.promptOptimization.config", serializedConfig));
      }
      const progress: MlflowPromptOptimizationProgress = { phase: "initializing" };
      await (this.db.prepare(`
        UPDATE prompt_optimization_jobs
        SET run_id = ?, status = 'JOB_STATUS_IN_PROGRESS', status_message = 'Optimizer started',
          progress_json = ?, progress_updated_at = ?
        WHERE job_id = ?
      `).run(runId, JSON.stringify(progress), startedAt, jobId));
      return await (this.getPromptOptimizationJob(jobId));
    });
    return await (transaction.immediate());
  }

  async updatePromptOptimizationProgress(
    jobId: string,
    progress: MlflowPromptOptimizationProgress,
    statusMessage?: string,
  ): Promise<MlflowPromptOptimizationJob> {
    const normalizedProgress = normalizePromptOptimizationProgress(progress);
    const normalizedMessage = statusMessage === undefined ? undefined : validatePromptOptimizationMessage(statusMessage);
    const row = await (this.getPromptOptimizationJobRow(jobId));
    if (row.status !== "JOB_STATUS_IN_PROGRESS") return toPromptOptimizationJob(row);
    const updatedAt = Date.now();
    await (this.db.prepare(`
      UPDATE prompt_optimization_jobs
      SET progress_json = ?, progress_updated_at = ?, status_message = ?
      WHERE job_id = ? AND status = 'JOB_STATUS_IN_PROGRESS'
    `).run(JSON.stringify(normalizedProgress), updatedAt, normalizedMessage ?? row.status_message, jobId));
    return await (this.getPromptOptimizationJob(jobId));
  }

  async completePromptOptimizationJob(
    jobId: string,
    optimizedPromptUri: string,
    initialScores?: Record<string, number>,
    finalScores?: Record<string, number>,
  ): Promise<MlflowPromptOptimizationJob> {
    const uri = validatePromptOptimizationUri(optimizedPromptUri, "optimized_prompt_uri");
    const initial = normalizePromptOptimizationScores(initialScores);
    const final = normalizePromptOptimizationScores(finalScores);
    const transaction = this.db.transaction(async () => {
      const row = await (this.getPromptOptimizationJobRow(jobId));
      if (row.status !== "JOB_STATUS_IN_PROGRESS") return toPromptOptimizationJob(row);
      const finishedAt = Date.now();
      if (row.run_id !== null) {
        const insertMetric = this.db.prepare(`
          INSERT INTO metrics (run_id, key, value, timestamp, step, model_id, dataset_name, dataset_digest)
          VALUES (?, ?, ?, ?, 0, NULL, NULL, NULL)
        `);
        for (const score of initial ?? []) {
          await (insertMetric.run(row.run_id, `optimizer.initial.${score.key}`, score.value, finishedAt));
        }
        for (const score of final ?? []) {
          await (insertMetric.run(row.run_id, `optimizer.final.${score.key}`, score.value, finishedAt));
        }
        await (this.db.prepare("UPDATE runs SET status = 'FINISHED', end_time = ? WHERE run_id = ?")
          .run(finishedAt, row.run_id));
      }
      await (this.db.prepare(`
        UPDATE prompt_optimization_jobs
        SET status = 'JOB_STATUS_COMPLETED', status_message = 'Optimization completed',
          progress_json = ?, progress_updated_at = ?, optimized_prompt_uri = ?,
          initial_eval_scores_json = ?, final_eval_scores_json = ?, completion_timestamp_ms = ?
        WHERE job_id = ?
      `).run(
        JSON.stringify({ phase: "completed", ...(final === undefined ? {} : { completed: final.length, total: final.length, unit: "scorer" }) }),
        finishedAt,
        uri,
        initial === undefined ? null : JSON.stringify(initial),
        final === undefined ? null : JSON.stringify(final),
        finishedAt,
        jobId,
      ));
      return await (this.getPromptOptimizationJob(jobId));
    });
    return await (transaction.immediate());
  }

  async failPromptOptimizationJob(jobId: string, errorMessage: string): Promise<MlflowPromptOptimizationJob> {
    const message = validatePromptOptimizationError(errorMessage);
    const transaction = this.db.transaction(async () => {
      const row = await (this.getPromptOptimizationJobRow(jobId));
      if (row.status !== "JOB_STATUS_PENDING" && row.status !== "JOB_STATUS_IN_PROGRESS") {
        return toPromptOptimizationJob(row);
      }
      const finishedAt = Date.now();
      await (this.db.prepare(`
        UPDATE prompt_optimization_jobs
        SET status = 'JOB_STATUS_FAILED', error_message = ?, status_message = 'Optimization failed',
          completion_timestamp_ms = ? WHERE job_id = ?
      `).run(message, finishedAt, jobId));
      if (row.run_id !== null) {
        await (this.setRunTags(row.run_id, [{ key: "mlflow.promptOptimization.error", value: message }]));
        await (this.db.prepare("UPDATE runs SET status = 'FAILED', end_time = ? WHERE run_id = ?")
          .run(finishedAt, row.run_id));
      }
      return await (this.getPromptOptimizationJob(jobId));
    });
    return await (transaction.immediate());
  }

  async cancelPromptOptimizationJob(jobId: string): Promise<MlflowPromptOptimizationJob> {
    const transaction = this.db.transaction(async () => {
      const row = await (this.getPromptOptimizationJobRow(jobId));
      if (row.status !== "JOB_STATUS_PENDING" && row.status !== "JOB_STATUS_IN_PROGRESS") {
        return toPromptOptimizationJob(row);
      }
      const canceledAt = Date.now();
      await (this.db.prepare(`
        UPDATE prompt_optimization_jobs
        SET status = 'JOB_STATUS_CANCELED', status_message = 'Canceled by user',
          completion_timestamp_ms = ? WHERE job_id = ?
      `).run(canceledAt, jobId));
      if (row.run_id !== null) {
        await (this.db.prepare("UPDATE runs SET status = 'KILLED', end_time = ? WHERE run_id = ?")
          .run(canceledAt, row.run_id));
      }
      return await (this.getPromptOptimizationJob(jobId));
    });
    return await (transaction.immediate());
  }

  async recoverPromptOptimizationJob(jobId: string): Promise<MlflowPromptOptimizationJob> {
    const transaction = this.db.transaction(async () => {
      const row = await (this.getPromptOptimizationJobRow(jobId));
      if (row.status !== "JOB_STATUS_PENDING" && row.status !== "JOB_STATUS_IN_PROGRESS") {
        return toPromptOptimizationJob(row);
      }
      const recoveredAt = Date.now();
      await (this.db.prepare(`
        UPDATE prompt_optimization_jobs
        SET status = 'JOB_STATUS_NEEDS_RECOVERY', status_message = 'Server restarted before the optimizer completed',
          completion_timestamp_ms = ? WHERE job_id = ?
      `).run(recoveredAt, jobId));
      if (row.run_id !== null) {
        await (this.db.prepare("UPDATE runs SET status = 'KILLED', end_time = ? WHERE run_id = ?")
          .run(recoveredAt, row.run_id));
      }
      return await (this.getPromptOptimizationJob(jobId));
    });
    return await (transaction.immediate());
  }

  async deletePromptOptimizationJob(jobId: string): Promise<void> {
    const transaction = this.db.transaction(async () => {
      const row = await (this.getPromptOptimizationJobRow(jobId));
      await (this.db.prepare("DELETE FROM prompt_optimization_jobs WHERE job_id = ?").run(jobId));
      if (row.run_id !== null) {
        const now = Date.now();
        await (this.db.prepare(`
          UPDATE runs
          SET lifecycle_stage = 'deleted',
            deleted_time = CASE WHEN lifecycle_stage = 'active' THEN ? ELSE deleted_time END,
            status = CASE WHEN status = 'RUNNING' THEN 'KILLED' ELSE status END,
            end_time = CASE WHEN status = 'RUNNING' THEN ? ELSE end_time END
          WHERE run_id = ?
        `).run(now, now, row.run_id));
      }
    });
    await (transaction.immediate());
  }

  private async getPromptOptimizationJobRow(jobId: string): Promise<PromptOptimizationJobRow> {
    if (typeof jobId !== "string" || jobId.trim().length === 0) throw invalidParameter("job_id must not be empty.");
    const row = await (this.db.prepare("SELECT * FROM prompt_optimization_jobs WHERE job_id = ?").get(jobId)) as PromptOptimizationJobRow | undefined;
    if (row === undefined) throw missingResource("Prompt optimization job", jobId);
    return row;
  }

  async registerPrompt(name: string, template: MlflowPromptTemplate, options: RegisterPromptOptions = {}): Promise<MlflowPromptVersionData> {
    const promptName = validatePromptName(name);
    const templateJson = serializePromptTemplate(template);
    const versionTags = normalizePromptTags(options.tags);
    const modelConfigJson = options.modelConfig === undefined ? null : serializePromptObject(options.modelConfig, "model_config");
    const responseFormatJson = options.responseFormat === undefined ? null : serializePromptObject(options.responseFormat, "response_format");
    const description = options.description ?? "";
    const commitMessage = options.commitMessage ?? "";
    const now = Date.now();

    const transaction = this.db.transaction(async () => {
      const existing = await (this.db.prepare("SELECT description, tags_json FROM prompts WHERE name = ?")
        .get(promptName)) as { description: string; tags_json: string } | undefined;
      const promptTags = existing === undefined
        ? versionTags
        : { ...parsePromptTags(existing.tags_json), ...versionTags };
      const promptDescription = options.description ?? existing?.description ?? "";
      await (this.db.prepare(`
        INSERT INTO prompts (name, description, tags_json, creation_time, last_update_time)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(name) DO UPDATE SET
          description = excluded.description,
          tags_json = excluded.tags_json,
          last_update_time = excluded.last_update_time
      `).run(promptName, promptDescription, JSON.stringify(promptTags), now, now));

      const latest = await (this.db.prepare("SELECT MAX(version) AS version FROM prompt_versions WHERE name = ?")
        .get(promptName)) as { version: number | null };
      const version = (latest.version ?? 0) + 1;
      await (this.db.prepare(`
        INSERT INTO prompt_versions (
          name, version, template_json, description, commit_message, tags_json,
          creation_time, model_config_json, response_format_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        promptName,
        version,
        templateJson,
        description,
        commitMessage,
        JSON.stringify(versionTags),
        now,
        modelConfigJson,
        responseFormatJson,
      ));
      return await (this.getPromptVersionRow(promptName, version));
    });
    return await (transaction.immediate());
  }

  async getPrompt(name: string): Promise<MlflowPrompt> {
    const promptName = validatePromptName(name);
    const row = await (this.db.prepare(`
      SELECT p.name, p.description, p.tags_json, p.creation_time, p.last_update_time,
        MAX(v.version) AS latest_version
      FROM prompts p
      JOIN prompt_versions v ON v.name = p.name
      WHERE p.name = ?
      GROUP BY p.name
    `).get(promptName)) as PromptRow | undefined;
    if (row === undefined) throw missingResource("Prompt", promptName);
    return promptFromRow(row);
  }

  async searchPrompts(options: SearchPromptsOptions = {}): Promise<{ prompts: MlflowPrompt[]; next_page_token?: string }> {
    const scope = scopeHash({ domain: "prompts" });
    const offset = readOffset(options.pageToken, scope);
    const limit = pageLimit(options.maxResults, 100, 1000);
    const rows = await (this.db.prepare(`
      SELECT p.name, p.description, p.tags_json, p.creation_time, p.last_update_time,
        MAX(v.version) AS latest_version
      FROM prompts p
      JOIN prompt_versions v ON v.name = p.name
      GROUP BY p.name
      ORDER BY p.name COLLATE NOCASE ASC, p.name ASC
      LIMIT ? OFFSET ?
    `).all(limit + 1, offset)) as PromptRow[];
    const hasMore = rows.length > limit;
    return {
      prompts: rows.slice(0, limit).map(promptFromRow),
      ...(hasMore ? { next_page_token: writeOffset(offset + limit, scope) } : {}),
    };
  }

  async getPromptVersion(name: string, selector?: string | number): Promise<MlflowPromptVersionData> {
    const prompt = await (this.getPrompt(name));
    let version: number;
    if (selector === undefined || selector === "latest") {
      if (prompt.latest_version === null) throw missingResource("Prompt version", `${prompt.name}@latest`);
      version = prompt.latest_version;
    } else if (typeof selector === "number" || /^\d+$/.test(selector)) {
      version = typeof selector === "number" ? selector : Number(selector);
      if (!Number.isSafeInteger(version) || version < 1) throw invalidParameter("Prompt version must be a positive integer.");
    } else {
      const aliasRow = await (this.db.prepare("SELECT version FROM prompt_aliases WHERE name = ? AND alias = ?")
        .get(prompt.name, selector)) as { version: number } | undefined;
      if (aliasRow === undefined) throw missingResource("Prompt alias", `${prompt.name}@${selector}`);
      version = aliasRow.version;
    }
    return await (this.getPromptVersionRow(prompt.name, version));
  }

  async searchPromptVersions(name: string, options: SearchPromptVersionsOptions = {}): Promise<{ prompt_versions: MlflowPromptVersionData[]; next_page_token?: string }> {
    const prompt = await (this.getPrompt(name));
    const scope = scopeHash({ domain: "promptVersions", name: prompt.name });
    const offset = readOffset(options.pageToken, scope);
    const limit = pageLimit(options.maxResults, 100, 1000);
    const rows = await (this.db.prepare(`
      SELECT * FROM prompt_versions WHERE name = ?
      ORDER BY version DESC LIMIT ? OFFSET ?
    `).all(prompt.name, limit + 1, offset)) as PromptVersionRow[];
    const hasMore = rows.length > limit;
    return {
      prompt_versions: await Promise.all(rows.slice(0, limit).map(async (row) => await (this.promptVersionFromRow(row)))),
      ...(hasMore ? { next_page_token: writeOffset(offset + limit, scope) } : {}),
    };
  }

  async deletePrompt(name: string): Promise<void> {
    const prompt = await (this.getPrompt(name));
    await (this.db.prepare("DELETE FROM prompts WHERE name = ?").run(prompt.name));
  }

  async deletePromptVersion(name: string, version: number): Promise<void> {
    const prompt = await (this.getPrompt(name));
    if (!Number.isSafeInteger(version) || version < 1) throw invalidParameter("Prompt version must be a positive integer.");
    const result = await (this.db.prepare("DELETE FROM prompt_versions WHERE name = ? AND version = ?").run(prompt.name, version));
    if (result.changes === 0) throw missingResource("Prompt version", `${prompt.name}:${version}`);
    const remaining = await (this.db.prepare("SELECT MAX(version) AS version FROM prompt_versions WHERE name = ?")
      .get(prompt.name)) as { version: number | null };
    if (remaining.version === null) await (this.db.prepare("DELETE FROM prompts WHERE name = ?").run(prompt.name));
    else await (this.db.prepare("UPDATE prompts SET last_update_time = ? WHERE name = ?").run(Date.now(), prompt.name));
  }

  async setPromptAlias(name: string, alias: string, version: number): Promise<void> {
    const prompt = await (this.getPrompt(name));
    const normalizedAlias = validatePromptAlias(alias);
    if (!Number.isSafeInteger(version) || version < 1) throw invalidParameter("Prompt version must be a positive integer.");
    await (this.getPromptVersionRow(prompt.name, version));
    await (this.db.prepare(`
      INSERT INTO prompt_aliases (name, alias, version, creation_time) VALUES (?, ?, ?, ?)
      ON CONFLICT(name, alias) DO UPDATE SET version = excluded.version, creation_time = excluded.creation_time
    `).run(prompt.name, normalizedAlias, version, Date.now()));
  }

  async deletePromptAlias(name: string, alias: string): Promise<void> {
    const prompt = await (this.getPrompt(name));
    const result = await (this.db.prepare("DELETE FROM prompt_aliases WHERE name = ? AND alias = ?")
      .run(prompt.name, validatePromptAlias(alias)));
    if (result.changes === 0) throw missingResource("Prompt alias", `${prompt.name}@${alias}`);
  }

  async setPromptTag(name: string, key: string, value: string): Promise<void> {
    const prompt = await (this.getPrompt(name));
    const tags = setPromptTagValue(prompt.tags, key, value);
    await (this.db.prepare("UPDATE prompts SET tags_json = ?, last_update_time = ? WHERE name = ?")
      .run(JSON.stringify(tags), Date.now(), prompt.name));
  }

  async deletePromptTag(name: string, key: string): Promise<void> {
    const prompt = await (this.getPrompt(name));
    await (this.db.prepare("UPDATE prompts SET tags_json = ?, last_update_time = ? WHERE name = ?")
      .run(JSON.stringify(deletePromptTagValue(prompt.tags, key, `${prompt.name}:${key}`)), Date.now(), prompt.name));
  }

  async setPromptVersionTag(name: string, version: number, key: string, value: string): Promise<void> {
    const promptVersion = await (this.getPromptVersionRow(name, version));
    const tags = setPromptTagValue(promptVersion.tags, key, value);
    await (this.db.prepare("UPDATE prompt_versions SET tags_json = ? WHERE name = ? AND version = ?")
      .run(JSON.stringify(tags), promptVersion.name, promptVersion.version));
  }

  async deletePromptVersionTag(name: string, version: number, key: string): Promise<void> {
    const promptVersion = await (this.getPromptVersionRow(name, version));
    const tags = deletePromptTagValue(promptVersion.tags, key, `${promptVersion.name}:${version}:${key}`);
    await (this.db.prepare("UPDATE prompt_versions SET tags_json = ? WHERE name = ? AND version = ?")
      .run(JSON.stringify(tags), promptVersion.name, promptVersion.version));
  }

  async setPromptModelConfig(name: string, version: number, modelConfig: Record<string, unknown>): Promise<MlflowPromptVersionData> {
    const promptVersion = await (this.getPromptVersionRow(name, version));
    await (this.db.prepare("UPDATE prompt_versions SET model_config_json = ? WHERE name = ? AND version = ?")
      .run(serializePromptObject(modelConfig, "model_config"), promptVersion.name, promptVersion.version));
    return await (this.getPromptVersionRow(promptVersion.name, promptVersion.version));
  }

  async deletePromptModelConfig(name: string, version: number): Promise<MlflowPromptVersionData> {
    const promptVersion = await (this.getPromptVersionRow(name, version));
    await (this.db.prepare("UPDATE prompt_versions SET model_config_json = NULL WHERE name = ? AND version = ?")
      .run(promptVersion.name, promptVersion.version));
    return await (this.getPromptVersionRow(promptVersion.name, promptVersion.version));
  }

  private async getPromptVersionRow(name: string, version: number): Promise<MlflowPromptVersionData> {
    const promptName = validatePromptName(name);
    const row = await (this.db.prepare("SELECT * FROM prompt_versions WHERE name = ? AND version = ?")
      .get(promptName, version)) as PromptVersionRow | undefined;
    if (row === undefined) throw missingResource("Prompt version", `${promptName}:${version}`);
    return await (this.promptVersionFromRow(row));
  }

  private async promptVersionFromRow(row: PromptVersionRow): Promise<MlflowPromptVersionData> {
    const aliases = await (this.db.prepare("SELECT alias FROM prompt_aliases WHERE name = ? AND version = ? ORDER BY alias")
      .all(row.name, row.version)) as Array<{ alias: string }>;
    const result: MlflowPromptVersionData = {
      name: row.name,
      version: row.version,
      template: JSON.parse(row.template_json) as MlflowPromptTemplate,
      description: row.description,
      commit_message: row.commit_message,
      tags: parsePromptTags(row.tags_json),
      creation_time: row.creation_time,
      aliases: aliases.map((item) => item.alias),
    };
    if (row.model_config_json !== null) result.model_config = JSON.parse(row.model_config_json) as Record<string, unknown>;
    if (row.response_format_json !== null) result.response_format = JSON.parse(row.response_format_json) as Record<string, unknown>;
    return result;
  }

  async createRegisteredModel(
    name: string,
    description = "",
    tags: ModelVersionTag[] = [],
    deploymentJobId?: string,
  ): Promise<RegisteredModel> {
    validateRegisteredModelName(name);
    for (const tag of tags) validateModelRegistryTag(tag.key, tag.value, "Registered model tag");
    const now = Date.now();
    try {
      await (this.db.prepare(`
        INSERT INTO registered_models (name, description, deployment_job_id, creation_timestamp, last_updated_timestamp)
        VALUES (?, ?, ?, ?, ?)
      `).run(name, description, deploymentJobId ?? null, now, now));
    } catch (error) {
      if (isUniqueConstraint(error)) throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, `Registered model '${name}' already exists.`);
      throw error;
    }
    for (const tag of tags) await (this.setRegisteredModelTag(name, tag.key, tag.value));
    return await (this.getRegisteredModel(name));
  }

  async getRegisteredModel(name: string): Promise<RegisteredModel> {
    const row = await (this.getModelRow(name));
    return await (this.toRegisteredModel(row));
  }

  async searchRegisteredModels(options: SearchOptions = {}): Promise<{ registered_models: RegisteredModel[]; next_page_token?: string }> {
    const filter = compileFilter("registeredModel", options.filter);
    const order = compileOrderBy("registeredModel", options.orderBy, "m.name ASC");
    const tieBreakers = options.orderBy === undefined || options.orderBy.length === 0 ? "" : ", m.name ASC";
    const scope = scopeHash({ domain: "registeredModel", filter: options.filter, order: options.orderBy });
    const offset = readOffset(options.pageToken, scope);
    const limit = pageLimit(options.maxResults, 100, 1000);
    const rows = await (this.db.prepare(`
      SELECT m.* FROM registered_models m WHERE ${filter.sql}
      ORDER BY ${order.sql}${tieBreakers} LIMIT ? OFFSET ?
    `).all(...filter.parameters, ...order.parameters, limit + 1, offset)) as ModelRow[];
    const registeredModels = await Promise.all(rows.slice(0, limit).map(async (row) => await (this.toRegisteredModel(row))));
    const result: { registered_models: RegisteredModel[]; next_page_token?: string } = { registered_models: registeredModels };
    if (rows.length > limit) result.next_page_token = writeOffset(offset + limit, scope);
    return result;
  }

  async updateRegisteredModel(name: string, description?: string, deploymentJobId?: string): Promise<RegisteredModel> {
    validateRegisteredModelName(name);
    if (description === undefined && deploymentJobId === undefined) return await (this.getRegisteredModel(name));
    const updates: string[] = [];
    const values: unknown[] = [];
    if (description !== undefined) {
      updates.push("description = ?");
      values.push(description);
    }
    if (deploymentJobId !== undefined) {
      updates.push("deployment_job_id = ?");
      values.push(deploymentJobId);
    }
    updates.push("last_updated_timestamp = ?");
    values.push(Date.now(), name);
    const result = await (this.db.prepare(`UPDATE registered_models SET ${updates.join(", ")} WHERE name = ?`)
      .run(...values));
    if (result.changes === 0) throw missingResource("Registered model", name);
    return await (this.getRegisteredModel(name));
  }

  async renameRegisteredModel(name: string, newName?: string): Promise<RegisteredModel> {
    validateRegisteredModelName(name);
    if (newName === undefined) return await (this.getRegisteredModel(name));
    validateRegisteredModelName(newName);
    try {
      const result = await (this.db.prepare("UPDATE registered_models SET name = ?, last_updated_timestamp = ? WHERE name = ?")
        .run(newName, Date.now(), name));
      if (result.changes === 0) throw missingResource("Registered model", name);
      return await (this.getRegisteredModel(newName));
    } catch (error) {
      if (isUniqueConstraint(error)) throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, `Registered model '${newName}' already exists.`);
      throw error;
    }
  }

  async deleteRegisteredModel(name: string): Promise<void> {
    validateRegisteredModelName(name);
    const result = await this.db.prepare("DELETE FROM registered_models WHERE name = ?").run(name);
    if (result.changes === 0) throw missingResource("Registered model", name);
  }

  async setRegisteredModelTag(name: string, key: string, value: string): Promise<void> {
    validateModelRegistryTag(key, value, "Registered model tag");
    await (this.getModelRow(name));
    await (this.db.prepare(`
      INSERT INTO registered_model_tags (model_name, key, value) VALUES (?, ?, ?)
      ON CONFLICT(model_name, key) DO UPDATE SET value = excluded.value
    `).run(name, key, value));
  }

  async deleteRegisteredModelTag(name: string, key: string): Promise<void> {
    assertMlflowName(key, "Registered model tag key");
    assertBatchStringLength(key, 250, "Registered model tag key");
    await (this.getModelRow(name));
    await this.db.prepare("DELETE FROM registered_model_tags WHERE model_name = ? AND key = ?").run(name, key);
  }

  async createModelVersion(
    name: string,
    source: string,
    options: { description?: string; runId?: string; runLink?: string; modelId?: string; tags?: ModelVersionTag[] } = {},
  ): Promise<ModelVersion> {
    for (const tag of options.tags ?? []) validateModelRegistryTag(tag.key, tag.value, "Model version tag");
    await (this.getModelRow(name));
    if (source.trim().length === 0) throw invalidParameter("Model version source must not be empty.");
    let resolvedSource: ResolvedModelVersionSource = {
      source,
      ...(options.runId === undefined ? {} : { runId: options.runId }),
      ...(options.modelId === undefined ? {} : { modelId: options.modelId }),
    };
    const promptTag = [...(options.tags ?? [])].reverse().find((tag) => tag.key === "mlflow.prompt.is_prompt");
    if (promptTag?.value.toLowerCase() === "true") {
      if (source !== "dummy-source" && source !== "prompt-template") {
        throw invalidParameter("Prompt model versions must use an MLflow prompt source placeholder.");
      }
    } else {
      resolvedSource = await this.resolveModelVersionSource(source, options.runId, options.modelId);
    }
    return await this.db.transaction(async () => {
      const lock = this.db.dialect === "sqlite" ? "" : " FOR UPDATE";
      const model = await this.db.prepare(`SELECT name FROM registered_models WHERE name = ?${lock}`).get(name);
      if (model === undefined) throw missingResource("Registered model", name);
      const next = await this.db.prepare("SELECT COALESCE(MAX(version), 0) + 1 AS version FROM model_versions WHERE name = ?")
        .get<{ version: number }>(name);
      if (next === undefined) throw new Error("Unable to determine the next model version.");
      const now = Date.now();
      const inserted = await this.db.prepare(`
        INSERT INTO model_versions (
          name, version, creation_timestamp, last_updated_timestamp, last_stage_transition_timestamp,
          description, source, storage_location, run_id, status, current_stage, run_link, model_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'READY', 'None', ?, ?)
      `).run(
        name, next.version, now, now, now, options.description ?? "", source, resolvedSource.source,
        resolvedSource.runId ?? null, options.runLink ?? "", resolvedSource.modelId ?? null,
      );
      for (const tag of options.tags ?? []) await this.setModelVersionTagById(Number(inserted.lastInsertRowid), tag.key, tag.value);
      await this.db.prepare("UPDATE registered_models SET last_updated_timestamp = ? WHERE name = ?").run(now, name);
      return await this.toModelVersion(await this.getVersionRow(name, String(next.version)));
    })();
  }

  private async resolveModelVersionSource(source: string, runId?: string, modelId?: string): Promise<ResolvedModelVersionSource> {
    const runSource = /^runs:\/([^/]+)(?:\/(.*))?$/.exec(source);
    if (runSource !== null) {
      const sourceRunId = decodeArtifactUriSegment(runSource[1]!);
      if (modelId !== undefined || (runId !== undefined && runId !== sourceRunId)) {
        throw invalidParameter("The model version run_id must identify the run in its runs:/ source.");
      }
      if (runSource[2] !== undefined) normalizeArtifactPath(decodeArtifactUriPath(runSource[2]), true);
      await this.getRunRow(sourceRunId);
      return { source, ...(runId === undefined ? {} : { runId }) };
    }

    if (source.startsWith("models:/")) {
      const rawSegments = source.slice("models:/".length).split("/");
      if (rawSegments.some((segment) => segment.length === 0)) {
        throw invalidParameter("Model version models:/ sources must identify a logged model or model version.");
      }
      const sourceSegments = rawSegments.map(decodeArtifactUriSegment);
      if (sourceSegments.some((segment) => segment === "." || segment === ".." || segment.includes("/") || segment.includes("\\") || segment.includes("\0"))) {
        throw invalidParameter("Model version source contains an invalid encoded model URI path.");
      }
      const aliasReference = sourceSegments.length === 1 ? /^([^@]+)@([^@]+)$/.exec(sourceSegments[0]!) : null;
      if (sourceSegments.length === 1 && /^m-[a-f\d]{32}$/i.test(sourceSegments[0]!)) {
        if (modelId !== undefined && modelId !== sourceSegments[0]) {
          throw invalidParameter("The model_id request parameter must identify the logged model in its models:/ source.");
        }
        const model = await this.getLoggedModelRow(sourceSegments[0]!);
        if (runId !== undefined && runId !== model.source_run_id) {
          throw invalidParameter("The run_id request parameter must match the source logged model.");
        }
        return {
          source: model.artifact_uri,
          ...(runId === undefined ? {} : { runId }),
          ...(modelId === undefined ? {} : { modelId }),
        };
      }
      const sourceName = aliasReference?.[1] ?? sourceSegments[0];
      const selector = aliasReference === null ? sourceSegments[1] : `@${aliasReference[2]}`;
      if (sourceSegments.length === 2 || aliasReference !== null) {
        const sourceVersion = await this.resolveRegisteredModelVersionSelector(sourceName!, selector!);
        if ((runId !== undefined && runId !== sourceVersion.run_id)
          || (modelId !== undefined && modelId !== sourceVersion.model_id)) {
          throw invalidParameter("The run_id and model_id request parameters must match the referenced model version.");
        }
        if (sourceVersion.tags?.some((tag) => tag.key === "mlflow.prompt.is_prompt" && tag.value.toLowerCase() === "true")) {
          throw invalidParameter("Prompt versions cannot be used as model version sources.");
        }
        return {
          source: await this.getModelVersionDownloadUri(sourceVersion.name, sourceVersion.version),
          ...(runId ?? sourceVersion.run_id) === undefined ? {} : { runId: runId ?? sourceVersion.run_id },
          ...(modelId ?? sourceVersion.model_id) === undefined ? {} : { modelId: modelId ?? sourceVersion.model_id },
        };
      }
      throw invalidParameter("Model version models:/ sources must identify a logged model or model version.");
    }

    if (source.startsWith("mlflow-artifacts:/") && !source.startsWith("mlflow-artifacts://")) {
      const artifactRoot = modelId !== undefined
        ? (await this.getLoggedModelRow(modelId)).artifact_uri
        : runId !== undefined
          ? (await this.getRunRow(runId)).artifact_uri
          : undefined;
      if (artifactRoot === undefined || !artifactUriIsWithinRoot(source, artifactRoot)) {
        throw invalidParameter("A local or proxied model version source must be inside the artifact directory of its run or logged model.");
      }
      return { source, ...(runId === undefined ? {} : { runId }), ...(modelId === undefined ? {} : { modelId }) };
    }

    if (source.startsWith("file:") || isAbsolute(source)) {
      const artifactRoot = modelId !== undefined
        ? (await this.getLoggedModelRow(modelId)).artifact_uri
        : runId !== undefined
          ? (await this.getRunRow(runId)).artifact_uri
          : undefined;
      if (artifactRoot === undefined || localArtifactPathWithinRoot(source, artifactRoot) === undefined) {
        throw invalidParameter("A local or proxied model version source must be inside the artifact directory of its run or logged model.");
      }
      return { source, ...(runId === undefined ? {} : { runId }), ...(modelId === undefined ? {} : { modelId }) };
    }

    if (isRemoteArtifactUri(source)) return { source, ...(runId === undefined ? {} : { runId }), ...(modelId === undefined ? {} : { modelId }) };
    throw invalidParameter(`Model version source '${source}' uses an unsupported URI scheme.`);
  }

  private async resolveRegisteredModelVersionSelector(name: string, selector: string): Promise<ModelVersion> {
    if (selector.startsWith("@")) return await this.getModelVersionByAlias(name, selector.slice(1));
    if (/^\d+$/.test(selector)) return await this.getModelVersion(name, selector);
    if (selector.toLowerCase() === "latest") {
      await this.getModelRow(name);
      const row = await (this.db.prepare(`
        SELECT * FROM model_versions WHERE name = ? AND current_stage != 'Deleted_Internal' ORDER BY version DESC LIMIT 1
      `).get(name)) as VersionRow | undefined;
      if (row === undefined) throw missingResource("Model version", `${name}/latest`);
      return await this.toModelVersion(row);
    }
    const stage = canonicalModelVersionStage(selector);
    const versions = await this.getLatestModelVersions(name, [stage]);
    if (versions.length === 0) throw missingResource("Model version", `${name}/${selector}`);
    return versions.reduce((latest, candidate) => BigInt(candidate.version) > BigInt(latest.version) ? candidate : latest);
  }

  async getModelVersion(name: string, version: string): Promise<ModelVersion> {
    return await (this.toModelVersion(await (this.getVersionRow(name, version))));
  }

  async searchModelVersions(options: SearchOptions = {}): Promise<{ model_versions: ModelVersion[]; next_page_token?: string }> {
    const filter = compileFilter("modelVersion", options.filter);
    const defaultOrder = "v.last_updated_timestamp DESC, v.name ASC, v.version DESC";
    const order = compileOrderBy("modelVersion", options.orderBy, defaultOrder);
    const tieBreakers = options.orderBy === undefined || options.orderBy.length === 0 ? "" : `, ${defaultOrder}`;
    const scope = scopeHash({ domain: "modelVersion", filter: options.filter, order: options.orderBy });
    const offset = readOffset(options.pageToken, scope);
    const limit = pageLimit(options.maxResults, 1000, 200_000);
    const rows = await (this.db.prepare(`
      SELECT v.* FROM model_versions v WHERE v.current_stage != 'Deleted_Internal' AND (${filter.sql})
      ORDER BY ${order.sql}${tieBreakers} LIMIT ? OFFSET ?
    `).all(...filter.parameters, ...order.parameters, limit + 1, offset)) as VersionRow[];
    const modelVersions = await Promise.all(rows.slice(0, limit).map(async (row) => await (this.toModelVersion(row))));
    const result: { model_versions: ModelVersion[]; next_page_token?: string } = { model_versions: modelVersions };
    if (rows.length > limit) result.next_page_token = writeOffset(offset + limit, scope);
    return result;
  }

  async getLatestModelVersions(name: string, stages?: string[]): Promise<ModelVersion[]> {
    await (this.getModelRow(name));
    let rows: VersionRow[];
    if (stages !== undefined && stages.length > 0) {
      const canonicalStages = stages.map(canonicalModelVersionStage);
      const placeholders = canonicalStages.map(() => "?").join(",");
      rows = await (this.db.prepare(`
        SELECT v.* FROM model_versions v
        JOIN (SELECT current_stage, MAX(version) AS version FROM model_versions WHERE name = ? AND current_stage IN (${placeholders}) GROUP BY current_stage) latest
          ON v.name = ? AND v.current_stage = latest.current_stage AND v.version = latest.version
        ORDER BY v.current_stage
      `).all(name, ...canonicalStages, name)) as VersionRow[];
    } else {
      rows = await (this.db.prepare(`
        SELECT v.* FROM model_versions v
        JOIN (SELECT current_stage, MAX(version) AS version FROM model_versions WHERE name = ? AND current_stage != 'Deleted_Internal' GROUP BY current_stage) latest
          ON v.name = ? AND v.current_stage = latest.current_stage AND v.version = latest.version
        ORDER BY v.current_stage
      `).all(name, name)) as VersionRow[];
    }
    return await Promise.all(rows.map(async (row) => await (this.toModelVersion(row))));
  }

  async updateModelVersion(name: string, version: string, description?: string): Promise<ModelVersion> {
    const row = await (this.getVersionRow(name, version));
    if (description !== undefined) {
      await (this.db.prepare("UPDATE model_versions SET description = ?, last_updated_timestamp = ? WHERE version_id = ?")
        .run(description, Date.now(), row.version_id));
    }
    return await (this.getModelVersion(name, version));
  }

  async transitionModelVersionStage(name: string, version: string, stage: string, archiveExistingVersions: boolean): Promise<ModelVersion> {
    const canonicalStage = canonicalModelVersionStage(stage);
    if (archiveExistingVersions && canonicalStage !== "Staging" && canonicalStage !== "Production") {
      throw invalidParameter("Existing versions can only be archived when transitioning to Staging or Production.");
    }
    return await this.db.transaction(async () => {
      const lock = this.db.dialect === "sqlite" ? "" : " FOR UPDATE";
      await this.db.prepare(`SELECT name FROM registered_models WHERE name = ?${lock}`).get(name);
      const row = await this.getVersionRow(name, version);
      const now = Date.now();
      if (archiveExistingVersions) {
        await (this.db.prepare("UPDATE model_versions SET current_stage = 'Archived', last_updated_timestamp = ?, last_stage_transition_timestamp = ? WHERE name = ? AND current_stage = ? AND version != ?")
          .run(now, now, name, canonicalStage, version));
      }
      await (this.db.prepare("UPDATE model_versions SET current_stage = ?, last_updated_timestamp = ?, last_stage_transition_timestamp = ? WHERE version_id = ?")
        .run(canonicalStage, now, now, row.version_id));
      await this.db.prepare("UPDATE registered_models SET last_updated_timestamp = ? WHERE name = ?").run(now, name);
      return await this.getModelVersion(name, version);
    })();
  }

  async deleteModelVersion(name: string, version: string): Promise<void> {
    await this.db.transaction(async () => {
      const lock = this.db.dialect === "sqlite" ? "" : " FOR UPDATE";
      await this.db.prepare(`SELECT name FROM registered_models WHERE name = ?${lock}`).get(name);
      const row = await this.getVersionRow(name, version);
      const now = Date.now();
      await this.db.prepare("DELETE FROM model_aliases WHERE model_name = ? AND version = ?").run(name, version);
      await this.db.prepare(`
        UPDATE model_versions SET current_stage = 'Deleted_Internal', last_updated_timestamp = ?,
          description = '', source = 'REDACTED-SOURCE-PATH', storage_location = NULL, run_id = 'REDACTED-RUN-ID',
          run_link = 'REDACTED-RUN-LINK', status_message = '', model_id = NULL
        WHERE version_id = ?
      `).run(now, row.version_id);
      await this.db.prepare("UPDATE registered_models SET last_updated_timestamp = ? WHERE name = ?").run(now, name);
    })();
  }

  async setModelVersionTag(name: string, version: string, key: string, value: string): Promise<void> {
    const row = await (this.getVersionRow(name, version));
    await (this.setModelVersionTagById(row.version_id, key, value));
  }

  async deleteModelVersionTag(name: string, version: string, key: string): Promise<void> {
    assertMlflowName(key, "Model version tag key");
    assertBatchStringLength(key, 250, "Model version tag key");
    const row = await (this.getVersionRow(name, version));
    await this.db.prepare("DELETE FROM model_version_tags WHERE version_id = ? AND key = ?").run(row.version_id, key);
  }

  async setRegisteredModelAlias(name: string, alias: string, version: string): Promise<void> {
    validateRegisteredModelAlias(alias);
    await this.db.transaction(async () => {
      const lock = this.db.dialect === "sqlite" ? "" : " FOR UPDATE";
      await this.db.prepare(`SELECT name FROM registered_models WHERE name = ?${lock}`).get(name);
      const modelVersion = await this.getVersionRow(name, version);
      await this.db.prepare(`
        INSERT INTO model_aliases (model_name, alias, version) VALUES (?, ?, ?)
        ON CONFLICT(model_name, alias) DO UPDATE SET version = excluded.version
      `).run(name, alias, modelVersion.version);
    })();
  }

  async getModelVersionByAlias(name: string, alias: string): Promise<ModelVersion> {
    validateRegisteredModelName(name);
    validateRegisteredModelAlias(alias, true);
    if (alias.toLowerCase() === "latest") {
      const versions = await this.getLatestModelVersions(name);
      if (versions.length === 0) throw missingResource("Model version", `${name}/latest`);
      return versions.reduce((latest, candidate) => BigInt(candidate.version) > BigInt(latest.version) ? candidate : latest);
    }
    const row = await (this.db.prepare(`
      SELECT v.* FROM model_aliases a JOIN model_versions v ON v.name = a.model_name AND v.version = a.version
      WHERE a.model_name = ? AND a.alias = ? AND v.current_stage != 'Deleted_Internal'
    `).get(name, alias)) as VersionRow | undefined;
    if (row === undefined) throw missingResource("Model alias", `${name}/${alias}`);
    return await (this.toModelVersion(row));
  }

  async deleteRegisteredModelAlias(name: string, alias: string): Promise<void> {
    validateRegisteredModelAlias(alias, true);
    await (this.getModelRow(name));
    await this.db.prepare("DELETE FROM model_aliases WHERE model_name = ? AND alias = ?").run(name, alias);
  }

  async getModelVersionDownloadUri(name: string, version: string): Promise<string> {
    const row = await this.getVersionRow(name, version);
    return row.storage_location || row.source;
  }

  async openModelVersionArtifactStream(name: string, version: string, artifactPath: string): Promise<Readable> {
    const path = normalizeArtifactPath(artifactPath);
    const row = await this.getVersionRow(name, version);
    const modelVersion = await this.toModelVersion(row);
    const source = /^models:\/m-[a-f\d]{32}$/i.test(row.source) ? row.source : row.storage_location || row.source;
    const runSource = /^runs:\/([^/]+)(?:\/(.*))?$/.exec(source);
    if (runSource !== null) {
      const runId = decodeArtifactUriSegment(runSource[1]!);
      const sourcePath = runSource[2] === undefined ? "" : decodeArtifactUriPath(runSource[2]);
      return await this.openArtifactStream(runId, normalizeArtifactPath([sourcePath, path].filter(Boolean).join("/")));
    }

    if (source.startsWith("models:/")) {
      const sourceSegments = source.slice("models:/".length).split("/").filter(Boolean).map(decodeArtifactUriSegment);
      if (sourceSegments.length === 1 && sourceSegments[0]!.startsWith("m-")) {
        return await this.openLoggedModelArtifactStream(sourceSegments[0]!, path);
      }
      if (sourceSegments.length === 2) {
        return await this.openModelVersionArtifactStream(sourceSegments[0]!, sourceSegments[1]!, path);
      }
      throw invalidParameter("Model version models:/ source must identify a logged model or model version.");
    }

    if (source.startsWith("mlflow-artifacts:/") && !source.startsWith("mlflow-artifacts://")) {
      const segments = source.slice("mlflow-artifacts:/".length).split("/").filter(Boolean);
      for (let index = 0; index < segments.length; index += 1) {
        if (segments[index] !== "artifacts") continue;
        const artifactUri = `mlflow-artifacts:/${segments.slice(0, index + 1).join("/")}`;
        const sourcePath = decodeArtifactUriPath(segments.slice(index + 1).join("/"));
        const runId = await this.findRunIdByArtifactUri(artifactUri);
        if (runId !== undefined) {
          return await this.openArtifactStream(runId, normalizeArtifactPath([sourcePath, path].filter(Boolean).join("/")));
        }
        const modelId = await this.findLoggedModelIdByArtifactUri(artifactUri);
        if (modelId !== undefined) {
          return await this.openLoggedModelArtifactStream(modelId, normalizeArtifactPath([sourcePath, path].filter(Boolean).join("/")));
        }
      }
      throw missingResource("Model version artifact", source);
    }

    if (source.startsWith("file:") || isAbsolute(source)) {
      if (modelVersion.model_id !== undefined) {
        const model = await this.getLoggedModelRow(modelVersion.model_id);
        const sourcePath = localArtifactPathWithinRoot(source, model.artifact_uri);
        if (sourcePath === undefined) throw invalidParameter("Model version source is outside its logged model artifact directory.");
        return await this.openLoggedModelArtifactStream(
          modelVersion.model_id,
          normalizeArtifactPath([sourcePath, path].filter(Boolean).join("/")),
        );
      }
      const loggedModelId = await this.findLoggedModelIdByArtifactUri(source);
      if (loggedModelId !== undefined) return await this.openLoggedModelArtifactStream(loggedModelId, path);
      if (modelVersion.run_id !== undefined) {
        const run = await this.getRunRow(modelVersion.run_id);
        const sourcePath = localArtifactPathWithinRoot(source, run.artifact_uri);
        if (sourcePath === undefined) throw invalidParameter("Model version source is outside its run artifact directory.");
        return await this.openArtifactStream(
          modelVersion.run_id,
          normalizeArtifactPath([sourcePath, path].filter(Boolean).join("/")),
        );
      }
      throw invalidParameter("A local model version source must identify its run or logged model.");
    }

    if (isRemoteArtifactUri(source)) {
      const repository = createRemoteArtifactStore(source, this.s3ArtifactStoreOptions);
      try {
        const stream = await repository.open("", path);
        closeArtifactRepositoryAfterStream(repository, stream);
        return stream;
      } catch (error) {
        await repository.close?.();
        throw error;
      }
    }

    throw invalidParameter(`Model version artifact source '${source}' uses an unsupported URI scheme.`);
  }

  async readTraceAttachment(traceId: string, attachmentPath: string): Promise<Uint8Array> {
    const row = await this.getTraceRow(traceId);
    const tag = await (this.db.prepare("SELECT value FROM trace_tags WHERE trace_id = ? AND key = ?")
      .get(row.trace_id, TRACE_ARTIFACT_LOCATION_TAG)) as { value: string } | undefined;
    if (tag === undefined) throw missingResource("Trace attachment", attachmentPath);
    const path = normalizeArtifactPath(attachmentPath);
    try {
      return await readTraceArtifactFile(
        tag.value,
        row.trace_id,
        `attachments/${path}`,
        this.s3ArtifactStoreOptions,
        this.artifacts,
      );
    } catch (error) {
      if (!(error instanceof MalformedTraceArtifactError)) throw error;
      throw new MlflowServiceError("INTERNAL_ERROR", 500, error.message);
    }
  }

  private async getWebhookRow(webhookId: string): Promise<WebhookRow> {
    const row = await (this.db.prepare("SELECT * FROM webhooks WHERE webhook_id = ?").get(webhookId)) as WebhookRow | undefined;
    if (row === undefined) throw missingResource("Webhook", webhookId);
    return row;
  }

  private toWebhook(row: WebhookRow): MlflowWebhook {
    const events = normalizeWebhookEvents(JSON.parse(row.events_json) as MlflowWebhookEventInput[]);
    return {
      webhook_id: row.webhook_id,
      name: row.name,
      ...(row.description.length === 0 ? {} : { description: row.description }),
      url: row.url,
      events: events.map(webhookEventDescriptor),
      status: row.status,
      creation_timestamp: row.creation_timestamp,
      last_updated_timestamp: row.last_updated_timestamp,
    };
  }

  private async toExperiment(row: ExperimentRow): Promise<Experiment> {
    const tags = await (this.db.prepare("SELECT key, value FROM experiment_tags WHERE experiment_id = ? ORDER BY key")
      .all(row.experiment_id)) as ExperimentTag[];
    return {
      experiment_id: String(row.experiment_id),
      name: row.name,
      artifact_location: row.artifact_location,
      lifecycle_stage: row.lifecycle_stage,
      creation_time: row.creation_time,
      last_update_time: row.last_update_time,
      tags,
    };
  }

  private toLabelSchema(row: LabelSchemaRow): MlflowLabelSchema {
    return {
      schema_id: row.schema_id,
      experiment_id: String(row.experiment_id),
      name: row.name,
      type: row.type.toUpperCase() as MlflowLabelSchemaType,
      ...(row.instruction === null ? {} : { instruction: row.instruction }),
      enable_comment: row.enable_comment !== 0,
      input: parseLabelSchemaInputJson(row.input_json),
      ...(row.created_by === null ? {} : { created_by: row.created_by }),
      created_at: row.created_time,
      last_updated_at: row.last_update_time,
      is_default: row.is_default !== 0,
    };
  }

  private toMlflowIssue(row: IssueRow, basic = false): MlflowIssue {
    return {
      issue_id: row.issue_id,
      experiment_id: String(row.experiment_id),
      name: row.name,
      description: basic ? "" : row.description,
      status: row.status,
      ...(row.severity === null ? {} : { severity: row.severity }),
      ...(!basic && row.root_causes_json !== null ? { root_causes: parseIssueStringArray(row.root_causes_json, "root_causes") } : {}),
      ...(row.source_run_id === null ? {} : { source_run_id: row.source_run_id }),
      created_timestamp: row.created_timestamp,
      last_updated_timestamp: row.last_updated_timestamp,
      ...(row.created_by === null ? {} : { created_by: row.created_by }),
      ...(row.categories_json === null ? {} : { categories: parseIssueStringArray(row.categories_json, "categories") }),
      ...(row.trace_count === undefined ? {} : { trace_count: row.trace_count }),
      ...(row.last_seen_timestamp === null ? {} : { last_seen_timestamp: row.last_seen_timestamp }),
      ...(row.last_updated_by === null ? {} : { last_updated_by: row.last_updated_by }),
      ...(!basic && row.metadata_json !== null ? { metadata: parseIssueMetadata(row.metadata_json) } : {}),
    };
  }

  private async replaceIssueCategories(issueId: string, categories: string[]): Promise<void> {
    await (this.db.prepare("DELETE FROM issue_categories WHERE issue_id = ?").run(issueId));
    const unique = new Map<string, string>();
    for (const category of categories) unique.set(issueCategoryHash(category), category);
    const insert = this.db.prepare("INSERT INTO issue_categories (issue_id, category_hash, category) VALUES (?, ?, ?)");
    for (const [hash, category] of unique) await (insert.run(issueId, hash, category));
  }

  private async toRegisteredModel(row: ModelRow): Promise<RegisteredModel> {
    const [tags, aliases, latest] = await Promise.all([
      this.db.prepare("SELECT key, value FROM registered_model_tags WHERE model_name = ? ORDER BY key")
        .all<ModelVersionTag>(row.name),
      this.db.prepare("SELECT alias, version FROM model_aliases WHERE model_name = ? ORDER BY alias")
        .all<{ alias: string; version: number | string }>(row.name),
      this.db.prepare(`
      SELECT v.* FROM model_versions v
      JOIN (SELECT current_stage, MAX(version) AS version FROM model_versions WHERE name = ? AND current_stage != 'Deleted_Internal' GROUP BY current_stage) latest
        ON v.name = ? AND v.current_stage = latest.current_stage AND v.version = latest.version
      ORDER BY v.current_stage
      `).all<VersionRow>(row.name, row.name),
    ]);
    return {
      name: row.name,
      description: row.description,
      ...(row.deployment_job_id === null || row.deployment_job_id.length === 0
        ? {}
        : { deployment_job_id: row.deployment_job_id }),
      creation_timestamp: row.creation_timestamp,
      last_updated_timestamp: row.last_updated_timestamp,
      latest_versions: await Promise.all(latest.map(async (version) => await (this.toModelVersion(version)))),
      tags,
      aliases: aliases.map(({ alias, version }) => ({ alias, version: String(version) })),
    };
  }

  private async toRun(row: RunRow): Promise<Run> {
    // Look up the latest point once per key, even for runs with thousands of steps.
    const metrics = await (this.db.prepare(`
      SELECT m.* FROM (SELECT DISTINCT run_id, key FROM metrics WHERE run_id = ?) k
      JOIN metrics m ON m.metric_id = (
        SELECT m2.metric_id FROM metrics m2 WHERE m2.run_id = k.run_id AND m2.key = k.key
        ORDER BY m2.step DESC, m2.timestamp DESC, m2.value DESC, m2.metric_id DESC LIMIT 1
      ) ORDER BY m.key
    `).all(row.run_id)) as MetricRow[];
    const params = await (this.db.prepare("SELECT key, value FROM params WHERE run_id = ? ORDER BY key")
      .all(row.run_id)) as { key: string; value: string }[];
    const tags = await (this.db.prepare("SELECT key, value FROM run_tags WHERE run_id = ? ORDER BY key")
      .all(row.run_id)) as RunTag[];
    const info: RunInfo = {
      run_id: row.run_id,
      run_uuid: row.run_id,
      experiment_id: String(row.experiment_id),
      source_type: row.source_type,
      source_name: row.source_name,
      entry_point_name: row.entry_point_name,
      user_id: row.user_id,
      status: row.status,
      start_time: row.start_time,
      end_time: row.end_time,
      deleted_time: row.deleted_time,
      source_version: row.source_version,
      artifact_uri: row.artifact_uri,
      lifecycle_stage: row.lifecycle_stage,
      ...(row.run_name === null ? {} : { run_name: row.run_name }),
    };
    const run: Run = {
      info,
      data: { metrics: metrics.map(toMetric), params, tags },
      inputs: { dataset_inputs: [], model_inputs: [] },
      outputs: { model_outputs: [] },
    };
    const io = await (this.db.prepare("SELECT inputs_json, outputs_json FROM run_io WHERE run_id = ?")
      .get(row.run_id)) as { inputs_json: string; outputs_json: string } | undefined;
    if (io !== undefined) {
      run.inputs = JSON.parse(io.inputs_json) as RunInputs;
      run.outputs = JSON.parse(io.outputs_json) as RunOutputs;
    }
    return run;
  }

  private async getExperimentRow(experimentId: string): Promise<ExperimentRow> {
    const row = await (this.db.prepare("SELECT * FROM experiments WHERE experiment_id = ?").get(experimentId)) as ExperimentRow | undefined;
    if (row === undefined) throw missingResource("Experiment", experimentId);
    return row;
  }

  private async getActiveExperimentId(experimentId: string): Promise<number> {
    const id = Number(experimentId);
    if (!Number.isSafeInteger(id) || id < 0 || String(id) !== experimentId) {
      throw invalidParameter("'experiment_id' must be a valid integer.");
    }
    const row = await (this.db.prepare("SELECT experiment_id FROM experiments WHERE experiment_id = ? AND lifecycle_stage = 'active'")
      .get(id)) as { experiment_id: number } | undefined;
    if (row === undefined) throw missingResource("Experiment", experimentId);
    return row.experiment_id;
  }

  private async getLabelSchemaRow(schemaId: string): Promise<LabelSchemaRow> {
    const row = await (this.db.prepare("SELECT * FROM label_schemas WHERE schema_id = ?").get(schemaId)) as LabelSchemaRow | undefined;
    if (row === undefined) throw missingResource("Label schema", schemaId);
    return row;
  }

  private async getReviewQueueRow(queueId: string): Promise<ReviewQueueRow> {
    if (typeof queueId !== "string" || queueId.trim().length === 0) throw invalidParameter("queue_id must not be empty.");
    const row = await (this.db.prepare("SELECT * FROM review_queues WHERE queue_id = ?").get(queueId)) as ReviewQueueRow | undefined;
    if (row === undefined) throw missingResource("Review queue", queueId);
    return row;
  }

  private async toReviewQueue(row: ReviewQueueRow): Promise<MlflowReviewQueue> {
    const users = await (this.db.prepare("SELECT user_id FROM review_queue_users WHERE queue_id = ? ORDER BY user_id")
      .all(row.queue_id)) as Array<{ user_id: string }>;
    const schemas = await (this.db.prepare("SELECT schema_id FROM review_queue_label_schemas WHERE queue_id = ? ORDER BY schema_id")
      .all(row.queue_id)) as Array<{ schema_id: string }>;
    return {
      queue_id: row.queue_id,
      experiment_id: String(row.experiment_id),
      name: row.name,
      queue_type: row.queue_type,
      ...(row.created_by === null ? {} : { created_by: row.created_by }),
      creation_time_ms: row.creation_time_ms,
      last_update_time_ms: row.last_update_time_ms,
      users: users.map((user) => user.user_id),
      schema_ids: schemas.map((schema) => schema.schema_id),
    };
  }

  private toReviewQueueItem(row: ReviewQueueItemRow): MlflowReviewQueueItem {
    return {
      queue_id: row.queue_id,
      item_type: row.item_type,
      item_id: row.item_id,
      status: row.status,
      ...(row.completed_by === null ? {} : { completed_by: row.completed_by }),
      ...(row.completed_time_ms === null ? {} : { completed_time_ms: row.completed_time_ms }),
      creation_time_ms: row.creation_time_ms,
      last_update_time_ms: row.last_update_time_ms,
    };
  }

  private async validateReviewQueueSchemas(experimentId: number, schemaIds: string[]): Promise<void> {
    for (let offset = 0; offset < schemaIds.length; offset += 500) {
      const batch = schemaIds.slice(offset, offset + 500);
      const rows = await (this.db.prepare(`
        SELECT schema_id FROM label_schemas
        WHERE experiment_id = ? AND schema_id IN (${batch.map(() => "?").join(", ")})
      `).all(experimentId, ...batch)) as Array<{ schema_id: string }>;
      const found = new Set(rows.map((row) => row.schema_id));
      const missing = batch.filter((schemaId) => !found.has(schemaId));
      if (missing.length > 0) {
        throw invalidParameter(`Label schema id(s) ${missing.join(", ")} do not belong to experiment '${experimentId}'.`);
      }
    }
  }

  private async getIssueRow(issueId: string): Promise<IssueRow> {
    const row = await (this.db.prepare("SELECT * FROM issues WHERE issue_id = ?").get(issueId)) as IssueRow | undefined;
    if (row === undefined) throw missingResource("Issue", issueId);
    return row;
  }

  private async getIssueDetectionRunRow(runId: string): Promise<IssueDetectionRunRow> {
    const row = await (this.db.prepare("SELECT * FROM issue_detection_runs WHERE run_id = ?").get(runId)) as IssueDetectionRunRow | undefined;
    if (row === undefined) throw missingResource("Issue detection run", runId);
    return row;
  }

  private async getIssueDetectionScheduleRow(scheduleId: string): Promise<IssueDetectionScheduleRow> {
    const row = await (this.db.prepare("SELECT * FROM issue_detection_schedules WHERE schedule_id = ?").get(scheduleId)) as IssueDetectionScheduleRow | undefined;
    if (row === undefined) throw missingResource("Issue detection schedule", scheduleId);
    return row;
  }

  private async ensureDefaultLabelSchema(experimentId: number): Promise<void> {
    const exists = await (this.db.prepare("SELECT 1 FROM label_schemas WHERE experiment_id = ? AND (is_default = 1 OR name = 'Feedback') LIMIT 1")
      .get(experimentId));
    if (exists !== undefined) return;
    const now = Date.now();
    await (this.db.prepare(`
      INSERT OR IGNORE INTO label_schemas (
        schema_id, experiment_id, name, type, instruction, enable_comment,
        input_json, created_by, created_time, last_update_time, is_default
      ) VALUES (?, ?, 'Feedback', 'feedback', 'Share any feedback on this trace.', 0, ?, NULL, ?, ?, 1)
    `).run(`ls-${randomUUID().replaceAll("-", "")}`, experimentId, JSON.stringify({ text: {} }), now, now));
  }

  private async getRunRow(runId: string): Promise<RunRow> {
    const row = await (this.db.prepare("SELECT * FROM runs WHERE run_id = ?").get(runId)) as RunRow | undefined;
    if (row === undefined) throw missingResource("Run", runId);
    return row;
  }

  private async ensureRunWritable(runId: string): Promise<RunRow> {
    const row = await (this.getRunRow(runId));
    if (row.lifecycle_stage !== "active") throw new MlflowServiceError("INVALID_STATE", 400, "Run is deleted and cannot be modified.");
    return row;
  }

  private async setExperimentTags(experimentId: string, tags: ExperimentTag[]): Promise<void> {
    const statement = this.db.prepare(`
      INSERT INTO experiment_tags (experiment_id, key, value) VALUES (?, ?, ?)
      ON CONFLICT(experiment_id, key) DO UPDATE SET value = excluded.value
    `);
    for (const tag of tags) {
      assertMlflowName(tag.key, "Experiment tag key");
      assertBatchStringLength(tag.key, 250, "Experiment tag key");
      assertBatchStringLength(tag.value, 20_000, "Experiment tag value");
      validateTraceArchivalExperimentTag(tag.key, tag.value);
      await (statement.run(experimentId, tag.key, tag.value));
    }
  }

  private async setRunTags(runId: string, tags: RunTag[]): Promise<void> {
    const statement = this.db.prepare(`
      INSERT INTO run_tags (run_id, key, value) VALUES (?, ?, ?)
      ON CONFLICT(run_id, key) DO UPDATE SET value = excluded.value
    `);
    for (const tag of tags) {
      assertMlflowName(tag.key, "Run tag key");
      assertBatchStringLength(tag.key, 250, "Run tag key");
      assertBatchStringLength(tag.value, 8000, "Run tag value");
      if (tag.key === MLFLOW_RUN_NAME_TAG) assertBatchStringLength(tag.value, MAX_RUN_NAME_LENGTH, "Run name");
      await (statement.run(runId, tag.key, tag.value));
      if (tag.key === MLFLOW_RUN_NAME_TAG) {
        await (this.db.prepare("UPDATE runs SET run_name = ? WHERE run_id = ?").run(tag.value, runId));
      }
    }
    if (!tags.some((tag) => tag.key === MLFLOW_RUN_NAME_TAG)) {
      const run = await (this.getRunRow(runId));
      if (run.run_name !== null) {
        assertBatchStringLength(run.run_name, MAX_RUN_NAME_LENGTH, "Run name");
        await (statement.run(runId, MLFLOW_RUN_NAME_TAG, run.run_name));
      }
    }
  }

  private async withArtifactStoreLocation<T>(
    artifactUri: string,
    operation: (location: ArtifactStoreLocation) => Promise<T>,
  ): Promise<T> {
    const location = await this.resolveArtifactStoreLocation(artifactUri);
    try {
      return await operation(location);
    } finally {
      if (location.closeAfterUse) await location.store.close?.();
    }
  }

  private async findGarbageCollectionIds(
    table: "experiments" | "runs" | "logged_models",
    idColumn: "experiment_id" | "run_id" | "model_id",
    ids: string[] | undefined,
    timestampColumn: "last_update_time" | "deleted_time" | "last_updated_timestamp_ms",
    olderThan: number | undefined,
  ): Promise<string[]> {
    const batches = ids === undefined ? [undefined] : chunkValues(ids, 500);
    const found = new Set<string>();
    for (const batch of batches) {
      const conditions = ["lifecycle_stage = 'deleted'"];
      const parameters: Array<string | number> = [];
      if (batch !== undefined) {
        conditions.push(`${idColumn} IN (${batch.map(() => "?").join(", ")})`);
        parameters.push(...batch);
      }
      if (olderThan !== undefined) {
        conditions.push(`${timestampColumn} <= ?`);
        parameters.push(olderThan);
      }
      const rows = await (this.db.prepare(`
        SELECT ${idColumn} AS resource_id FROM ${table}
        WHERE ${conditions.join(" AND ")}
        ORDER BY ${idColumn}
      `).all(...parameters)) as Array<{ resource_id: string | number }>;
      for (const row of rows) found.add(String(row.resource_id));
    }
    return [...found].sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
  }

  private async garbageCollectPromptOptimizationJobs(jobIds: string[] | undefined, olderThan: number | undefined): Promise<number> {
    const terminalStatuses = ["JOB_STATUS_COMPLETED", "JOB_STATUS_FAILED", "JOB_STATUS_CANCELED"] as const;
    const batches = jobIds === undefined ? [undefined] : chunkValues(jobIds, 500);
    let deletedCount = 0;
    for (const batch of batches) {
      const conditions = [`status IN (${terminalStatuses.map(() => "?").join(", ")})`];
      const parameters: Array<string | number> = [...terminalStatuses];
      if (batch !== undefined) {
        conditions.push(`job_id IN (${batch.map(() => "?").join(", ")})`);
        parameters.push(...batch);
      }
      if (olderThan !== undefined) {
        conditions.push("creation_timestamp_ms <= ?");
        parameters.push(olderThan);
      }
      const result = await this.db.prepare(`
        DELETE FROM prompt_optimization_jobs
        WHERE ${conditions.join(" AND ")}
      `).run(...parameters);
      deletedCount += result.changes;
    }
    return deletedCount;
  }

  private async garbageCollectRun(runId: string, olderThan: number | undefined): Promise<boolean> {
    const transaction = this.db.transaction(async () => {
      const lock = this.db.dialect === "postgresql" || this.db.dialect === "mysql" ? " FOR UPDATE" : "";
      const tableHint = this.db.dialect === "mssql" ? " WITH (UPDLOCK, ROWLOCK)" : "";
      const row = await (this.db.prepare(`
        SELECT * FROM runs${tableHint} WHERE run_id = ? AND lifecycle_stage = 'deleted'
          ${olderThan === undefined ? "" : "AND deleted_time <= ?"}${lock}
      `).get(...(olderThan === undefined ? [runId] : [runId, olderThan]))) as RunRow | undefined;
      if (row === undefined) return false;

      await this.deleteArtifactLocationContents(row.artifact_uri);
      await (this.db.prepare("UPDATE traces SET run_id = NULL WHERE run_id = ?").run(runId));
      await (this.db.prepare("UPDATE trace_exports SET run_id = NULL WHERE run_id = ?").run(runId));
      await (this.db.prepare("UPDATE logged_models SET source_run_id = NULL WHERE source_run_id = ?").run(runId));
      await (this.db.prepare("DELETE FROM runs WHERE run_id = ?").run(runId));
      return true;
    });
    return await transaction.immediate();
  }

  private async garbageCollectLoggedModel(modelId: string, olderThan: number | undefined): Promise<boolean> {
    const transaction = this.db.transaction(async () => {
      const lock = this.db.dialect === "postgresql" || this.db.dialect === "mysql" ? " FOR UPDATE" : "";
      const tableHint = this.db.dialect === "mssql" ? " WITH (UPDLOCK, ROWLOCK)" : "";
      const row = await (this.db.prepare(`
        SELECT * FROM logged_models${tableHint} WHERE model_id = ? AND lifecycle_stage = 'deleted'
          ${olderThan === undefined ? "" : "AND last_updated_timestamp_ms <= ?"}${lock}
      `).get(...(olderThan === undefined ? [modelId] : [modelId, olderThan]))) as LoggedModelRow | undefined;
      if (row === undefined) return false;

      await this.deleteArtifactLocationContents(row.artifact_uri);
      await (this.db.prepare("DELETE FROM logged_models WHERE model_id = ?").run(modelId));
      return true;
    });
    return await transaction.immediate();
  }

  private async garbageCollectExperiment(
    experimentId: string,
    olderThan: number | undefined,
  ): Promise<{ runsDeleted: number; loggedModelsDeleted: number } | undefined> {
    const numericExperimentId = Number(experimentId);
    const transaction = this.db.transaction(async () => {
      const lock = this.db.dialect === "postgresql" || this.db.dialect === "mysql" ? " FOR UPDATE" : "";
      const tableHint = this.db.dialect === "mssql" ? " WITH (UPDLOCK, ROWLOCK)" : "";
      const experiment = await (this.db.prepare(`
        SELECT * FROM experiments${tableHint} WHERE experiment_id = ? AND lifecycle_stage = 'deleted'
          ${olderThan === undefined ? "" : "AND last_update_time <= ?"}${lock}
      `).get(...(olderThan === undefined ? [numericExperimentId] : [numericExperimentId, olderThan]))) as ExperimentRow | undefined;
      if (experiment === undefined) return undefined;

      const runs = await (this.db.prepare(`
        SELECT * FROM runs${tableHint} WHERE experiment_id = ? ORDER BY run_id${lock}
      `).all(numericExperimentId)) as RunRow[];
      const loggedModels = await (this.db.prepare(`
        SELECT * FROM logged_models${tableHint} WHERE experiment_id = ? ORDER BY model_id${lock}
      `).all(numericExperimentId)) as LoggedModelRow[];
      for (const run of runs) await this.deleteArtifactLocationContents(run.artifact_uri);
      for (const model of loggedModels) await this.deleteArtifactLocationContents(model.artifact_uri);

      const traces = await (this.db.prepare(`
        SELECT trace.trace_id, artifact.value AS artifact_uri
        FROM traces trace
        LEFT JOIN trace_tags artifact
          ON artifact.trace_id = trace.trace_id AND artifact.key = ?
        WHERE trace.experiment_id = ?
        ORDER BY trace.timestamp_ms, trace.trace_id
      `).all(TRACE_ARTIFACT_LOCATION_TAG, numericExperimentId)) as Array<{
        trace_id: string;
        artifact_uri: string | null;
      }>;
      for (const trace of traces) {
        if (trace.artifact_uri !== null) await this.deleteTraceArtifactLocation(trace.artifact_uri, trace.trace_id);
      }
      if (traces.length > 0) {
        let archiveFailure: unknown;
        const deletedTraceCount = await this.deleteTraces(String(numericExperimentId), {
          requestIds: traces.map((trace) => trace.trace_id),
          onArchiveCleanupFailure: (_traceId, error) => { archiveFailure ??= error; },
        });
        if (archiveFailure !== undefined || deletedTraceCount !== traces.length) {
          throw archiveFailure ?? new Error(`Only ${deletedTraceCount} of ${traces.length} experiment traces could be removed.`);
        }
      }

      for (const batch of chunkValues(runs.map((run) => run.run_id), 500)) {
        await (this.db.prepare(`
          UPDATE logged_models SET source_run_id = NULL
          WHERE source_run_id IN (${batch.map(() => "?").join(", ")})
        `).run(...batch));
      }
      await (this.db.prepare("DELETE FROM trace_exports WHERE experiment_id = ?").run(numericExperimentId));
      const runsDeleted = (await this.db.prepare("DELETE FROM runs WHERE experiment_id = ?").run(numericExperimentId)).changes;
      const loggedModelsDeleted = (await this.db.prepare("DELETE FROM logged_models WHERE experiment_id = ?").run(numericExperimentId)).changes;
      await (this.db.prepare("DELETE FROM traces WHERE experiment_id = ?").run(numericExperimentId));
      await (this.db.prepare("DELETE FROM experiments WHERE experiment_id = ? AND lifecycle_stage = 'deleted'")
        .run(numericExperimentId));
      return { runsDeleted, loggedModelsDeleted };
    });
    return await transaction.immediate();
  }

  private async deleteArtifactLocationContents(artifactUri: string): Promise<void> {
    try {
      await this.withArtifactStoreLocation(artifactUri, async ({ store, rootKey, closeAfterUse }) => {
        if (rootKey.length === 0) {
          if (!closeAfterUse) throw invalidParameter("Garbage collection requires a resource-specific artifact URI.");
          if (store.deleteAll !== undefined) {
            await store.deleteAll();
            return;
          }
          await this.deleteArtifactChildren(store, rootKey);
          return;
        }
        const segments = rootKey.split("/");
        const leaf = segments.pop();
        if (leaf === undefined) throw invalidParameter("Garbage collection requires a resource-specific artifact URI.");
        await store.delete(segments.join("/"), leaf);
      });
    } catch (error) {
      if (!isMissingArtifactResource(error)) throw error;
    }
  }

  private async deleteArtifactChildren(store: MlflowArtifactStore, rootKey: string): Promise<void> {
    const entries: FileInfo[] = [];
    let pageToken: string | undefined;
    do {
      const page = await store.list(rootKey, "", { maxResults: 1000, ...(pageToken === undefined ? {} : { pageToken }) });
      entries.push(...page.files);
      pageToken = page.nextPageToken;
    } while (pageToken !== undefined);
    for (const entry of entries) await store.delete(rootKey, entry.path);
  }

  private async deleteTraceArtifactLocation(artifactUri: string, traceId: string): Promise<void> {
    try {
      await deleteTraceArtifactContents(artifactUri, traceId, this.s3ArtifactStoreOptions, this.artifacts);
    } catch (error) {
      if (!isMissingArtifactResource(error)) throw error;
    }
  }

  private async openArtifactStreamAtLocation(artifactUri: string, artifactPath: string): Promise<Readable> {
    const location = await this.resolveArtifactStoreLocation(artifactUri);
    try {
      const stream = await location.store.open(location.rootKey, normalizeArtifactPath(artifactPath));
      if (location.closeAfterUse) closeArtifactRepositoryAfterStream(location.store, stream);
      return stream;
    } catch (error) {
      if (location.closeAfterUse) await location.store.close?.();
      throw error;
    }
  }

  private async resolveArtifactStoreLocation(artifactUri: string): Promise<ArtifactStoreLocation> {
    if (artifactUri.startsWith("mlflow-artifacts:/") && !artifactUri.startsWith("mlflow-artifacts://")) {
      let uri: URL;
      try {
        uri = new URL(artifactUri);
      } catch {
        throw invalidParameter("Artifact URI must be a valid MLflow artifact URI.");
      }
      if (uri.hostname.length > 0 || uri.search.length > 0 || uri.hash.length > 0) {
        throw invalidParameter("MLflow artifact URIs must not include a host, query, or fragment.");
      }
      const rootKey = uri.pathname.split("/").filter(Boolean).map(decodeArtifactUriSegment).join("/");
      return { store: this.artifacts, rootKey: normalizeArtifactPath(rootKey, true), closeAfterUse: false };
    }

    if (artifactUri.startsWith("file:")) {
      let uri: URL;
      try {
        uri = new URL(artifactUri);
      } catch {
        throw invalidParameter("Artifact URI must be a valid file URI.");
      }
      if (uri.hostname.length > 0 || uri.username.length > 0 || uri.password.length > 0
        || uri.search.length > 0 || uri.hash.length > 0) {
        throw invalidParameter("File artifact URIs must not include a host, credentials, query, or fragment.");
      }
      return {
        store: new FileSystemMlflowArtifactStore(fileURLToPath(uri)),
        rootKey: "",
        closeAfterUse: true,
      };
    }

    if (isRemoteArtifactUri(artifactUri)) {
      return {
        store: createRemoteArtifactStore(artifactUri, this.s3ArtifactStoreOptions),
        rootKey: "",
        closeAfterUse: true,
      };
    }

    throw invalidParameter(`Artifact URI '${artifactUri}' uses an unsupported storage scheme.`);
  }

  private async toTraceInfoV3(row: TraceRow): Promise<TraceInfoV3> {
    const metadataRows = await (this.db.prepare("SELECT key, value FROM trace_metadata WHERE trace_id = ? ORDER BY key")
      .all(row.trace_id)) as Array<{ key: string; value: string }>;
    const tagRows = await (this.db.prepare("SELECT key, value FROM trace_tags WHERE trace_id = ? ORDER BY key")
      .all(row.trace_id)) as Array<{ key: string; value: string }>;
    const assessmentRows = await (this.db.prepare(`
      SELECT assessment_json FROM trace_assessments
      WHERE trace_id = ? ORDER BY create_time, assessment_id
    `).all(row.trace_id)) as Array<{ assessment_json: string }>;
    const metadata = Object.fromEntries(metadataRows.map((entry) => [entry.key, entry.value]));
    if (metadata["mlflow.trace.tokenUsage"] === undefined || metadata["mlflow.trace.cost"] === undefined) {
      const spans = await this.getTraceUsageSpans(row.trace_id);
      const usage = aggregateTraceUsage(spans);
      const cost = aggregateTraceCost(spans);
      if (metadata["mlflow.trace.tokenUsage"] === undefined && usage !== undefined) {
        metadata["mlflow.trace.tokenUsage"] = formatAssessmentJson(usage, false)!;
      }
      if (metadata["mlflow.trace.cost"] === undefined && cost !== undefined) {
        metadata["mlflow.trace.cost"] = formatAssessmentJson(cost, true)!;
      }
    }
    const info: TraceInfoV3 = {
      trace_id: row.trace_id,
      trace_location: {
        type: "MLFLOW_EXPERIMENT",
        mlflow_experiment: { experiment_id: String(row.experiment_id) },
      },
      request_time: new Date(row.timestamp_ms).toISOString(),
      execution_duration: durationFromMilliseconds(row.execution_time_ms),
      state: row.status,
      trace_metadata: metadata,
      assessments: assessmentRows.map((entry) => JSON.parse(entry.assessment_json) as TraceAssessment),
      tags: Object.fromEntries(tagRows.map((entry) => [entry.key, entry.value])),
    };
    if (row.client_request_id !== null) info.client_request_id = row.client_request_id;
    if (row.request_preview !== null) {
      info.request_preview = row.request_preview;
      info.request = row.request_preview;
    }
    if (row.response_preview !== null) {
      info.response_preview = row.response_preview;
      info.response = row.response_preview;
    }
    return info;
  }

  private async independentTracePreviews(row: TraceRow | undefined) {
    const result = { request: row?.request_preview ?? null, response: row?.response_preview ?? null };
    if (row === undefined || (result.request === null && result.response === null)) return result;
    const root = await this.db.prepare(`
      SELECT span_id FROM trace_spans WHERE trace_id = ?
      ORDER BY CASE WHEN parent_span_id IS NULL THEN 0 ELSE 1 END, start_time_unix_nano, span_id LIMIT 1
    `).get<{ span_id: string }>(row.trace_id);
    if (!root) return result;
    const sources = await this.db.prepare(`
      SELECT DISTINCT attribute_key FROM trace_span_search_attributes
      WHERE trace_id = ? AND (
        ((key_hash = ? OR (span_id = ? AND key_hash = ?)) AND attribute_value = ?) OR
        ((key_hash = ? OR (span_id = ? AND key_hash = ?)) AND attribute_value = ?)
      )
    `).all<{ attribute_key: string }>(
      row.trace_id,
      spanAttributeKeyHash("gen_ai.input.messages"), root.span_id, spanAttributeKeyHash("mlflow.spanInputs"), result.request,
      spanAttributeKeyHash("gen_ai.output.messages"), root.span_id, spanAttributeKeyHash("mlflow.spanOutputs"), result.response,
    );
    for (const { attribute_key: key } of sources) {
      if (key === "gen_ai.input.messages" || key === "mlflow.spanInputs") result.request = null;
      if (key === "gen_ai.output.messages" || key === "mlflow.spanOutputs") result.response = null;
    }
    return result;
  }

  private async traceMessagePreview(traceId: string, side: "input" | "output"): Promise<string | undefined> {
    const order = side === "input" ? "ASC" : "DESC";
    const row = await this.db.prepare(`
      SELECT a.attribute_value FROM trace_spans s
      JOIN trace_span_search_attributes a ON a.trace_id = s.trace_id AND a.span_id = s.span_id
      WHERE s.trace_id = ? AND a.key_hash = ?
      ORDER BY s.start_time_unix_nano ${order}, s.span_id ${order} LIMIT 1
    `).get<{ attribute_value: string }>(traceId, spanAttributeKeyHash(`gen_ai.${side}.messages`));
    return row?.attribute_value;
  }

  private async getTraceUsageSpans(traceId: string): Promise<TraceUsageSpan[]> {
    const hashes = traceUsageAttributeKeys.map(spanAttributeKeyHash);
    const rows = await this.db.prepare(`
      SELECT s.span_id, s.parent_span_id, a.attribute_key, a.attribute_value
      FROM trace_spans s LEFT JOIN trace_span_search_attributes a
        ON a.trace_id = s.trace_id AND a.span_id = s.span_id
        AND a.key_hash IN (${hashes.map(() => "?").join(", ")})
      WHERE s.trace_id = ?
    `).all<{ span_id: string; parent_span_id: string | null; attribute_key: string | null; attribute_value: string | null }>(...hashes, traceId);
    const spans = new Map<string, { id: string; parentId?: string; attributes: Map<string, string> }>();
    for (const row of rows) {
      let span = spans.get(row.span_id);
      if (span === undefined) {
        span = { id: row.span_id, ...(row.parent_span_id === null ? {} : { parentId: row.parent_span_id }), attributes: new Map() };
        spans.set(row.span_id, span);
      }
      if (row.attribute_key !== null && row.attribute_value !== null) span.attributes.set(row.attribute_key, row.attribute_value);
    }
    return [...spans.values()];
  }

  private async toLoggedModel(row: LoggedModelRow): Promise<LoggedModel> {
    const tags = await (this.db.prepare("SELECT key, value FROM logged_model_tags WHERE model_id = ? ORDER BY key")
      .all(row.model_id)) as LoggedModelTag[];
    const params = await (this.db.prepare("SELECT key, value FROM logged_model_params WHERE model_id = ? ORDER BY key")
      .all(row.model_id)) as LoggedModelParameter[];
    const metrics = await (this.db.prepare("SELECT * FROM metrics WHERE model_id = ? ORDER BY timestamp, metric_id")
      .all(row.model_id)) as MetricRow[];
    const registrations = await (this.db.prepare(`
      SELECT name, CAST(version AS TEXT) AS version FROM model_versions WHERE model_id = ? ORDER BY name, version
    `).all(row.model_id)) as NonNullable<LoggedModel["info"]["registrations"]>;
    const info: LoggedModel["info"] = {
      model_id: row.model_id,
      experiment_id: String(row.experiment_id),
      name: row.name,
      creation_timestamp_ms: row.creation_timestamp_ms,
      last_updated_timestamp_ms: row.last_updated_timestamp_ms,
      artifact_uri: row.artifact_uri,
      status: row.status,
      tags,
      registrations,
    };
    if (row.model_type !== null) info.model_type = row.model_type;
    if (row.source_run_id !== null) info.source_run_id = row.source_run_id;
    if (row.status_message !== null) info.status_message = row.status_message;
    return { info, data: { params, metrics: metrics.map(toMetric) } };
  }

  private async validateAssessmentSpan(traceId: string, spanId: string | undefined): Promise<void> {
    if (spanId === undefined) return;
    const found = await (this.db.prepare("SELECT 1 FROM trace_spans WHERE trace_id = ? AND span_id = ?").get(traceId, spanId));
    if (found === undefined) throw missingResource("Trace span", spanId);
  }

  private async insertAssessmentRow(assessment: TraceAssessment): Promise<void> {
    const searchValues = assessmentSearchValues(assessment);
    await (this.db.prepare(`
      INSERT INTO trace_assessments (
        assessment_id, trace_id, assessment_name, create_time, last_update_time, valid, overrides, assessment_json,
        search_type, search_value_json, search_numeric_value
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      assessment.assessment_id,
      assessment.trace_id,
      assessment.assessment_name,
      assessment.create_time,
      assessment.last_update_time,
      assessment.valid ? 1 : 0,
      assessment.overrides ?? null,
      JSON.stringify(assessment),
      ...searchValues,
    ));
  }

  private async updateAssessmentRow(assessment: TraceAssessment): Promise<void> {
    const searchValues = assessmentSearchValues(assessment);
    await (this.db.prepare(`
      UPDATE trace_assessments
      SET assessment_name = ?, last_update_time = ?, valid = ?, overrides = ?, assessment_json = ?,
          search_type = ?, search_value_json = ?, search_numeric_value = ?
      WHERE trace_id = ? AND assessment_id = ?
    `).run(
      assessment.assessment_name,
      assessment.last_update_time,
      assessment.valid ? 1 : 0,
      assessment.overrides ?? null,
      JSON.stringify(assessment),
      ...searchValues,
      assessment.trace_id,
      assessment.assessment_id,
    ));
  }

  private async getTraceRow(traceId: string): Promise<TraceRow> {
    const candidate = traceId.trim().toLowerCase();
    const normalized = candidate.startsWith("tr-") ? candidate : "tr-" + candidate;
    if (!/^tr-[a-f0-9]{32}$/.test(normalized)) throw missingResource("Trace", traceId);
    const row = await (this.db.prepare("SELECT * FROM traces WHERE trace_id = ?").get(normalized)) as TraceRow | undefined;
    if (row === undefined) throw missingResource("Trace", traceId);
    return row;
  }

  private async upsertTraceKeyValues(table: "trace_metadata" | "trace_tags", traceId: string, values: Record<string, string>): Promise<void> {
    const insert = this.db.prepare(`
      INSERT INTO ${table} (trace_id, key, value) VALUES (?, ?, ?)
      ON CONFLICT(trace_id, key) DO UPDATE SET value = excluded.value
    `);
    for (const [key, value] of Object.entries(values)) {
      if (key.length > 0) await (insert.run(traceId, key, value));
    }
  }

  private async toModelVersion(row: VersionRow): Promise<ModelVersion> {
    const modelId = row.model_id;
    const [tags, aliases, params, metrics] = await Promise.all([
      this.db.prepare("SELECT key, value FROM model_version_tags WHERE version_id = ? ORDER BY key")
        .all<ModelVersionTag>(row.version_id),
      this.db.prepare("SELECT alias FROM model_aliases WHERE model_name = ? AND version = ? ORDER BY alias")
        .all<{ alias: string }>(row.name, row.version),
      modelId === null
        ? Promise.resolve([] as LoggedModelParameter[])
        : this.db.prepare("SELECT key, value FROM logged_model_params WHERE model_id = ? ORDER BY key")
          .all<LoggedModelParameter>(modelId),
      modelId === null
        ? Promise.resolve([] as MetricRow[])
        : this.db.prepare("SELECT * FROM metrics WHERE model_id = ? ORDER BY timestamp, metric_id")
          .all<MetricRow>(modelId),
    ]);
    return {
      name: row.name,
      version: String(row.version),
      creation_timestamp: row.creation_timestamp,
      last_updated_timestamp: row.last_updated_timestamp,
      description: row.description,
      current_stage: row.current_stage,
      source: row.source,
      status: row.status,
      status_message: row.status_message,
      run_link: row.run_link,
      tags,
      aliases: aliases.map(({ alias }) => alias),
      ...(row.run_id === null ? {} : { run_id: row.run_id }),
      ...(modelId === null ? {} : {
        model_id: modelId,
        model_params: params.map(({ key, value }) => ({ name: key, value })),
        model_metrics: metrics.map((metric) => ({
          ...toMetric(metric),
          model_id: modelId,
          run_id: metric.run_id,
          step: metric.step,
        })),
      }),
    };
  }

  private async getVersionRow(name: string, version: string): Promise<VersionRow> {
    validateRegisteredModelName(name);
    const row = await (this.db.prepare("SELECT * FROM model_versions WHERE name = ? AND version = ? AND current_stage != 'Deleted_Internal'")
      .get(name, version)) as VersionRow | undefined;
    if (row === undefined) throw missingResource("Model version", `${name}/${version}`);
    return row;
  }

  private async getLoggedModelRow(modelId: string, allowDeleted = false): Promise<LoggedModelRow> {
    const row = await (this.db.prepare(`
      SELECT * FROM logged_models WHERE model_id = ?${allowDeleted ? "" : " AND lifecycle_stage = 'active'"}
    `).get(modelId)) as LoggedModelRow | undefined;
    if (row === undefined) throw missingResource("Logged model", modelId);
    return row;
  }

  private async getModelRow(name: string): Promise<ModelRow> {
    validateRegisteredModelName(name);
    const row = await (this.db.prepare("SELECT * FROM registered_models WHERE name = ?").get(name)) as ModelRow | undefined;
    if (row === undefined) throw missingResource("Registered model", name);
    return row;
  }

  private async setModelVersionTagById(versionId: number, key: string, value: string): Promise<void> {
    validateModelRegistryTag(key, value, "Model version tag");
    await (this.db.prepare(`
      INSERT INTO model_version_tags (version_id, key, value) VALUES (?, ?, ?)
      ON CONFLICT(version_id, key) DO UPDATE SET value = excluded.value
    `).run(versionId, key, value));
  }
}

interface TraceSummary {
  name: string;
  timestampMs: number;
  executionTimeMs: number;
  status: "OK" | "ERROR";
  metadata: Record<string, string>;
  tags: Record<string, string>;
  clientRequestId?: string;
  requestPreview?: string;
  responsePreview?: string;
  runId?: string;
}

function summarizePersistedTrace(
  root: ParsedOtlpSpan,
  startNanos: string,
  endNanos: string,
  hasError: boolean,
  runId?: string,
): TraceSummary {
  const attributes = getSpanAttributeMap(root.span);
  const metadata: Record<string, string> = {};
  const tags: Record<string, string> = {};
  for (const entry of [...root.resourceAttributes, ...root.scope.attributes, ...root.span.attributes]) {
    const value = otlpAttributeValue(entry.value);
    if (value === undefined) continue;
    const stringValue = traceAttributeToString(value);
    if (entry.key.startsWith("mlflow.traceTag.")) {
      const key = entry.key.slice("mlflow.traceTag.".length);
      if (key.length > 0) tags[key] = stringValue;
    } else if (entry.key !== "mlflow.spanInputs" && entry.key !== "mlflow.spanOutputs") {
      metadata[entry.key] = stringValue;
    }
  }

  const start = BigInt(startNanos);
  const end = BigInt(endNanos);
  const summary: TraceSummary = {
    name: attributes.get("mlflow.traceTag.mlflow.traceName") ?? attributes.get("mlflow.traceName") ?? root.span.name,
    timestampMs: Number(start / 1_000_000n),
    executionTimeMs: Number((end > start ? end - start : 0n) / 1_000_000n),
    status: hasError ? "ERROR" : "OK",
    metadata,
    tags,
  };
  if (summary.name.length > 0) metadata["mlflow.traceName"] = summary.name;
  const clientRequestId = attributes.get("mlflow.traceRequestId");
  const requestPreview = attributes.get("mlflow.spanInputs");
  const responsePreview = attributes.get("mlflow.spanOutputs");
  if (clientRequestId !== undefined) summary.clientRequestId = clientRequestId;
  if (requestPreview !== undefined) summary.requestPreview = requestPreview;
  if (responsePreview !== undefined) summary.responsePreview = responsePreview;
  if (runId !== undefined) summary.runId = runId;
  return summary;
}

function getSpanAttributeMap(span: OtlpSpan): Map<string, string> {
  const result = new Map<string, string>();
  for (const entry of span.attributes) {
    const value = otlpAttributeValue(entry.value);
    if (value !== undefined) result.set(entry.key, traceAttributeToString(value));
  }
  return result;
}

function traceAttributeToString(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function durationFromMilliseconds(value: number): string {
  const duration = BigInt(Math.max(0, Math.trunc(value)));
  const seconds = duration / 1000n;
  const milliseconds = duration % 1000n;
  if (milliseconds === 0n) return seconds.toString() + "s";
  return seconds.toString() + "." + milliseconds.toString().padStart(3, "0").replace(/0+$/, "") + "s";
}

function metricStorageValues(metric: StoredMetric): [string, number, number, number, number, string | null, string | null, string | null] {
  return [metric.key, metric.value, metric.is_nan ? 1 : 0, metric.timestamp, metric.step,
    metric.model_id, metric.dataset_name, metric.dataset_digest];
}

function metricStorageIdentity(metric: StoredMetric): string {
  return JSON.stringify([metric.key, metric.value, Boolean(metric.is_nan), metric.timestamp, metric.step,
    metric.model_id ?? "", metric.dataset_name ?? "", metric.dataset_digest ?? ""]);
}

function toMetric(row: MetricRow): Metric {
  return {
    key: row.key,
    value: row.is_nan === true || row.is_nan === 1 ? Number.NaN : row.value,
    timestamp: row.timestamp,
    step: row.step,
    ...(row.model_id === null ? {} : { model_id: row.model_id }),
    ...(row.dataset_name === null ? {} : { dataset_name: row.dataset_name }),
    ...(row.dataset_digest === null ? {} : { dataset_digest: row.dataset_digest }),
  };
}

function sanitizeTrackingMetricValue(value: number): { value: number; isNaN: boolean } {
  if (typeof value !== "number") throw invalidParameter("Metric values must be numbers.");
  if (Number.isNaN(value)) return { value: 0, isNaN: true };
  if (value === Number.POSITIVE_INFINITY) return { value: Number.MAX_VALUE, isNaN: false };
  if (value === Number.NEGATIVE_INFINITY) return { value: -Number.MAX_VALUE, isNaN: false };
  return { value, isNaN: false };
}

function viewPredicate(column: string, viewType: SearchOptions["viewType"]): { sql: string; parameters: string[] } {
  if (viewType === "ALL") return { sql: "1 = 1", parameters: [] };
  return { sql: `${column} = ?`, parameters: [viewType === "DELETED_ONLY" ? "deleted" : "active"] };
}

function promptFromRow(row: PromptRow): MlflowPrompt {
  return {
    name: row.name,
    description: row.description,
    tags: parsePromptTags(row.tags_json),
    creation_time: row.creation_time,
    last_update_time: row.last_update_time,
    latest_version: row.latest_version,
  };
}

function validatePromptName(value: string): string {
  if (typeof value !== "string" || value.trim().length === 0 || value !== value.trim() || /[\u0000-\u001f/@]/.test(value)) {
    throw invalidParameter("Prompt name must be non-empty and must not contain '/', '@', or control characters.");
  }
  assertUtf8ByteLength(value, 500, "Prompt name");
  return value;
}

function validatePromptAlias(value: string): string {
  if (typeof value !== "string" || value.trim().length === 0 || value !== value.trim() || /[\u0000-\u001f/@]/.test(value) || value.toLowerCase() === "latest") {
    throw invalidParameter("Prompt alias must be non-empty and cannot be 'latest'.");
  }
  assertUtf8ByteLength(value, 256, "Prompt alias");
  return value;
}

function serializePromptTemplate(value: MlflowPromptTemplate): string {
  if (typeof value === "string") return serializePromptJson(value, "template");
  if (!Array.isArray(value) || value.length === 0) throw invalidParameter("Prompt template must be text or a non-empty list of chat messages.");
  for (const message of value) {
    if (!isPlainRecord(message) || typeof message.role !== "string" || message.role.trim().length === 0 || !Object.hasOwn(message, "content")) {
      throw invalidParameter("Each chat prompt message must include a non-empty role and content.");
    }
  }
  return serializePromptJson(value, "template");
}

function serializePromptObject(value: Record<string, unknown>, field: string): string {
  if (!isPlainRecord(value)) throw invalidParameter(`'${field}' must be a JSON object.`);
  return serializePromptJson(value, field);
}

function serializePromptJson(value: unknown, field: string): string {
  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) throw new TypeError("Not JSON serializable.");
    return serialized;
  } catch {
    throw invalidParameter(`'${field}' must contain JSON-compatible values.`);
  }
}

function normalizePromptTags(value: Record<string, string> | undefined): Record<string, string> {
  if (value === undefined) return {};
  if (!isPlainRecord(value)) throw invalidParameter("Prompt tags must be a string map.");
  const tags: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [key, entry] of Object.entries(value)) {
    if (key.trim().length === 0 || typeof entry !== "string") throw invalidParameter("Prompt tags must contain non-empty keys and string values.");
    Object.defineProperty(tags, key, { value: entry, enumerable: true, configurable: true, writable: true });
  }
  return tags;
}

function normalizePromptOptimizationConfig(value: unknown): MlflowPromptOptimizationConfig {
  if (!isPlainRecord(value)) throw invalidParameter("'config' must be an object.");
  const optimizerType = value.optimizer_type;
  if (optimizerType !== "OPTIMIZER_TYPE_GEPA" && optimizerType !== "OPTIMIZER_TYPE_METAPROMPT") {
    throw invalidParameter("'config.optimizer_type' must be OPTIMIZER_TYPE_GEPA or OPTIMIZER_TYPE_METAPROMPT.");
  }
  const datasetId = value.dataset_id;
  if (typeof datasetId !== "string" || datasetId.trim().length === 0) throw invalidParameter("'config.dataset_id' must be a non-empty string.");
  assertUtf8ByteLength(datasetId, 256, "Prompt optimization dataset ID");
  const scorers = value.scorers;
  if (!Array.isArray(scorers) || scorers.length === 0 || scorers.some((scorer) => typeof scorer !== "string" || scorer.trim().length === 0)) {
    throw invalidParameter("'config.scorers' must contain at least one non-empty scorer name.");
  }
  const normalizedScorers = scorers.map((scorer) => (scorer as string).trim());
  for (const scorer of normalizedScorers) assertUtf8ByteLength(scorer, 256, "Prompt optimization scorer name");
  if (new Set(normalizedScorers).size !== normalizedScorers.length) throw invalidParameter("'config.scorers' cannot contain duplicate scorer names.");
  const optimizerConfig = value.optimizer_config_json ?? "{}";
  if (typeof optimizerConfig !== "string") throw invalidParameter("'config.optimizer_config_json' must be a JSON string.");
  let parsedOptimizerConfig: unknown;
  try {
    parsedOptimizerConfig = JSON.parse(optimizerConfig);
  } catch {
    throw invalidParameter("'config.optimizer_config_json' must contain valid JSON.");
  }
  if (!isPlainRecord(parsedOptimizerConfig)) throw invalidParameter("'config.optimizer_config_json' must contain a JSON object.");
  return {
    optimizer_type: optimizerType,
    dataset_id: datasetId,
    scorers: normalizedScorers,
    optimizer_config_json: optimizerConfig,
  };
}

function normalizePromptOptimizationTags(value: unknown): MlflowPromptOptimizationTag[] {
  if (!Array.isArray(value)) throw invalidParameter("'tags' must be an array.");
  if (value.length > 100) throw invalidParameter("Prompt optimization jobs accept at most 100 tags.");
  const tags = new Map<string, MlflowPromptOptimizationTag>();
  for (const [index, entry] of value.entries()) {
    if (!isPlainRecord(entry) || typeof entry.key !== "string" || entry.key.trim().length === 0 || typeof entry.value !== "string") {
      throw invalidParameter(`'tags[${index}]' must contain a non-empty key and a string value.`);
    }
    assertUtf8ByteLength(entry.key, 250, "Prompt optimization tag key");
    assertUtf8ByteLength(entry.value, 5000, "Prompt optimization tag value");
    tags.set(entry.key, { key: entry.key, value: entry.value });
  }
  return [...tags.values()];
}

function parsePromptOptimizationSourceUri(value: unknown): { name: string; selector: string | number } {
  if (typeof value !== "string" || !value.startsWith("prompts:/")) {
    throw invalidParameter("'source_prompt_uri' must use the prompts:/name/version or prompts:/name@alias format.");
  }
  const resource = value.slice("prompts:/".length);
  const versionSeparator = resource.lastIndexOf("/");
  const aliasSeparator = resource.lastIndexOf("@");
  let name: string;
  let selector: string;
  if (versionSeparator > 0 && versionSeparator < resource.length - 1) {
    name = resource.slice(0, versionSeparator);
    selector = resource.slice(versionSeparator + 1);
  } else if (aliasSeparator > 0 && aliasSeparator < resource.length - 1) {
    name = resource.slice(0, aliasSeparator);
    selector = resource.slice(aliasSeparator + 1);
  } else {
    throw invalidParameter("'source_prompt_uri' must include a prompt version or alias.");
  }
  validatePromptName(name);
  if (selector === "latest") return { name, selector };
  if (/^\d+$/.test(selector)) {
    const version = Number(selector);
    if (!Number.isSafeInteger(version) || version < 1) throw invalidParameter("'source_prompt_uri' contains an invalid prompt version.");
    return { name, selector: version };
  }
  validatePromptAlias(selector);
  return { name, selector };
}

function validatePromptOptimizationUri(value: unknown, field: string): string {
  let parsed: { name: string; selector: string | number };
  try {
    parsed = parsePromptOptimizationSourceUri(value);
  } catch {
    throw invalidParameter(`'${field}' must use the prompts:/name/version or prompts:/name@alias format.`);
  }
  const selector = typeof parsed.selector === "number" ? String(parsed.selector) : parsed.selector;
  return `prompts:/${parsed.name}${selector === "latest" ? "@latest" : /^\d+$/.test(selector) ? `/${selector}` : `@${selector}`}`;
}

function normalizePromptOptimizationProgress(value: unknown): MlflowPromptOptimizationProgress {
  if (!isPlainRecord(value)) throw invalidParameter("Prompt optimization progress must be an object.");
  const progress: MlflowPromptOptimizationProgress = {};
  if (value.phase !== undefined) {
    if (typeof value.phase !== "string" || value.phase.length > 256) throw invalidParameter("Progress phase must be a string of at most 256 characters.");
    progress.phase = value.phase;
  }
  for (const key of ["completed", "total"] as const) {
    const number = value[key];
    if (number !== undefined) {
      if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 0) throw invalidParameter(`Progress '${key}' must be a non-negative safe integer.`);
      progress[key] = number;
    }
  }
  if (progress.completed !== undefined && progress.total !== undefined && progress.completed > progress.total) {
    throw invalidParameter("Progress completed cannot exceed total.");
  }
  if (value.unit !== undefined) {
    if (typeof value.unit !== "string" || value.unit.length > 64) throw invalidParameter("Progress unit must be a string of at most 64 characters.");
    progress.unit = value.unit;
  }
  return progress;
}

function validatePromptOptimizationMessage(value: string): string {
  if (typeof value !== "string" || [...value].length > 500) throw invalidParameter("Prompt optimization status messages must be at most 500 characters.");
  return value;
}

function validatePromptOptimizationError(value: unknown): string {
  const message = typeof value === "string" && value.trim().length > 0 ? value.trim() : "Prompt optimization failed.";
  return [...message].length > 1000 ? [...message].slice(0, 999).join("") + "…" : message;
}

function normalizePromptOptimizationScores(value: unknown): MlflowPromptOptimizationScore[] | undefined {
  if (value === undefined) return undefined;
  if (!isPlainRecord(value)) throw invalidParameter("Prompt optimization scores must be a map of scorer names to finite numbers.");
  const scores: MlflowPromptOptimizationScore[] = [];
  for (const [key, score] of Object.entries(value)) {
    if (key.trim().length === 0 || !Number.isFinite(score)) throw invalidParameter("Prompt optimization scores require non-empty names and finite numeric values.");
    assertUtf8ByteLength(key, 200, "Prompt optimization scorer name");
    scores.push({ key, value: score as number });
  }
  return scores;
}

function promptOptimizationScoresFromJson(value: string | null): MlflowPromptOptimizationScore[] | undefined {
  if (value === null) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.some((score) => !isPlainRecord(score) || typeof score.key !== "string" || typeof score.value !== "number")) {
      throw new TypeError("Stored prompt optimization scores are invalid.");
    }
    return parsed as MlflowPromptOptimizationScore[];
  } catch {
    throw new MlflowServiceError("INTERNAL_ERROR", 500, "Prompt optimization scores could not be read from the metadata store.");
  }
}

function toPromptOptimizationJob(row: PromptOptimizationJobRow): MlflowPromptOptimizationJob {
  let config: MlflowPromptOptimizationConfig;
  let tags: MlflowPromptOptimizationTag[];
  let progress: MlflowPromptOptimizationProgress | undefined;
  try {
    config = normalizePromptOptimizationConfig(JSON.parse(row.config_json) as unknown);
    tags = normalizePromptOptimizationTags(JSON.parse(row.tags_json) as unknown);
    progress = row.progress_json === null ? undefined : normalizePromptOptimizationProgress(JSON.parse(row.progress_json) as unknown);
  } catch {
    throw new MlflowServiceError("INTERNAL_ERROR", 500, "Prompt optimization job data could not be read from the metadata store.");
  }
  const state: MlflowPromptOptimizationJob["state"] = {
    status: row.status,
    ...(row.error_message === null ? {} : { error_message: row.error_message }),
    ...(row.status_message === null ? {} : { status_message: row.status_message }),
    ...(progress === undefined ? {} : { progress }),
    ...(row.progress_updated_at === null ? {} : { progress_updated_at: row.progress_updated_at }),
  };
  return {
    job_id: row.job_id,
    ...(row.run_id === null ? {} : { run_id: row.run_id }),
    state,
    experiment_id: String(row.experiment_id),
    source_prompt_uri: row.source_prompt_uri,
    ...(row.optimized_prompt_uri === null ? {} : { optimized_prompt_uri: row.optimized_prompt_uri }),
    config,
    creation_timestamp_ms: row.creation_timestamp_ms,
    ...(row.completion_timestamp_ms === null ? {} : { completion_timestamp_ms: row.completion_timestamp_ms }),
    tags,
    ...(row.initial_eval_scores_json === null ? {} : { initial_eval_scores: promptOptimizationScoresFromJson(row.initial_eval_scores_json) ?? [] }),
    ...(row.final_eval_scores_json === null ? {} : { final_eval_scores: promptOptimizationScoresFromJson(row.final_eval_scores_json) ?? [] }),
  };
}

function parsePromptTags(value: string): Record<string, string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new MlflowServiceError("INTERNAL_ERROR", 500, "Prompt tags could not be read from the metadata store.");
  }
  if (!isPlainRecord(parsed)) throw new MlflowServiceError("INTERNAL_ERROR", 500, "Prompt tags could not be read from the metadata store.");
  return normalizePromptTags(parsed as Record<string, string>);
}

function setPromptTagValue(tags: Record<string, string>, key: string, value: string): Record<string, string> {
  if (typeof key !== "string" || key.trim().length === 0 || typeof value !== "string") {
    throw invalidParameter("Prompt tags require a non-empty key and a string value.");
  }
  const result = normalizePromptTags(tags);
  Object.defineProperty(result, key, { value, enumerable: true, configurable: true, writable: true });
  return result;
}

function deletePromptTagValue(tags: Record<string, string>, key: string, resource: string): Record<string, string> {
  const result = normalizePromptTags(tags);
  if (!Object.hasOwn(result, key)) throw missingResource("Prompt tag", resource);
  delete result[key];
  return result;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function validateEvaluationDatasetName(value: string): string {
  if (typeof value !== "string" || value.trim().length === 0 || value !== value.trim() || /[\u0000-\u001f]/.test(value)) {
    throw invalidParameter("Dataset name must be non-empty and must not contain control characters.");
  }
  assertUtf8ByteLength(value, 500, "Dataset name");
  return value;
}

function validateDatasetText(value: string, field: string, allowEmpty = false): string {
  if (typeof value !== "string" || (!allowEmpty && value.trim().length === 0)) {
    throw invalidParameter(`'${field}' must be ${allowEmpty ? "a string" : "a non-empty string"}.`);
  }
  return value;
}

function validateDatasetJsonText(value: string, field: string): string {
  if (typeof value !== "string") throw invalidParameter(`'${field}' must be a JSON string.`);
  try {
    JSON.parse(value);
    return value;
  } catch {
    throw invalidParameter(`'${field}' must contain valid JSON.`);
  }
}

function normalizeDatasetActor(value: string | undefined, fallback = "unknown"): string {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || value.trim().length === 0) throw invalidParameter("Dataset actor must be a non-empty string.");
  assertUtf8ByteLength(value, 256, "Dataset actor");
  return value;
}

function normalizeEvaluationDatasetTags(value: Record<string, string> | undefined): Record<string, string> {
  if (value === undefined) return {};
  if (!isPlainRecord(value)) throw invalidParameter("Dataset tags must be a string map.");
  const result: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [key, entry] of Object.entries(value)) {
    if (key.trim().length === 0 || typeof entry !== "string") throw invalidParameter("Dataset tags require non-empty keys and string values.");
    assertUtf8ByteLength(key, 250, "Dataset tag key");
    Object.defineProperty(result, key, { value: entry, enumerable: true, configurable: true, writable: true });
  }
  return result;
}

function normalizeEvaluationDatasetRecordInput(value: MlflowEvaluationDatasetRecordInput): NormalizedEvaluationDatasetRecord {
  if (!isPlainRecord(value) || !isPlainRecord(value.inputs)) {
    throw invalidParameter("Each dataset record must include an inputs object.");
  }
  const inputsJson = canonicalJson(value.inputs);
  const expectations = value.expectations === undefined ? undefined : normalizeDatasetRecordObject(value.expectations, "expectations");
  const tags = value.tags === undefined ? {} : normalizeDatasetRecordObject(value.tags, "record tags");
  const sourceJson = value.source === undefined ? null : canonicalJson(value.source);
  const sourceId = value.source_id === undefined ? undefined : validateDatasetText(value.source_id, "source_id");
  const sourceType = value.source_type === undefined ? undefined : validateDatasetText(value.source_type, "source_type");
  const outputsJson = value.outputs === undefined ? null : canonicalJson(value.outputs);
  return {
    input_digest: createHash("sha256").update(inputsJson).digest("hex"),
    inputs_json: inputsJson,
    ...(expectations === undefined ? {} : { expectations }),
    tags,
    ...(value.source === undefined ? {} : { source: value.source }),
    source_json: sourceJson,
    ...(sourceId === undefined ? {} : { source_id: sourceId }),
    ...(sourceType === undefined ? {} : { source_type: sourceType }),
    ...(value.outputs === undefined ? {} : { outputs: value.outputs }),
    outputs_json: outputsJson,
  };
}

function normalizeDatasetRecordObject(value: unknown, field: string): Record<string, unknown> {
  if (!isPlainRecord(value)) throw invalidParameter(`Dataset record '${field}' must be a JSON object.`);
  const parsed: unknown = JSON.parse(canonicalJson(value));
  if (!isPlainRecord(parsed)) throw invalidParameter(`Dataset record '${field}' must be a JSON object.`);
  return parsed;
}

function validateEvaluationDatasetRecordId(value: string): string {
  if (typeof value !== "string" || value.trim().length === 0 || value !== value.trim()) {
    throw invalidParameter("Dataset record ID must be a non-empty string.");
  }
  assertUtf8ByteLength(value, 256, "Dataset record ID");
  return value;
}

function parseEvaluationDatasetObject(value: string, field: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!isPlainRecord(parsed)) throw new Error("not an object");
    return parsed;
  } catch {
    throw new MlflowServiceError("INTERNAL_ERROR", 500, `${field} could not be read from the metadata store.`);
  }
}

function updateEvaluationDatasetSchema(
  existingSchemaJson: string | null,
  records: MlflowEvaluationDatasetRecord[],
): string {
  const schema: Record<string, unknown> = existingSchemaJson === null
    ? { inputs: {}, outputs: {}, expectations: {}, version: "1.0" }
    : parseEvaluationDatasetObject(existingSchemaJson, "dataset schema");
  const addFields = (sectionName: "inputs" | "outputs" | "expectations", fields: Record<string, unknown>): void => {
    const existing = schema[sectionName];
    if (!isPlainRecord(existing)) {
      throw new MlflowServiceError("INTERNAL_ERROR", 500, `Dataset schema section '${sectionName}' must be an object.`);
    }
    for (const [key, value] of Object.entries(fields)) {
      if (!Object.hasOwn(existing, key)) {
        Object.defineProperty(existing, key, {
          value: inferDatasetFieldType(value),
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
    }
  };

  for (const record of records) {
    addFields("inputs", record.inputs);
    if (record.outputs !== undefined) {
      if (isPlainRecord(record.outputs)) {
        addFields("outputs", record.outputs);
      } else if (isPlainRecord(schema.outputs) && Object.keys(schema.outputs).length === 0) {
        schema.outputs = inferDatasetFieldType(record.outputs);
      }
    }
    if (record.expectations !== undefined) addFields("expectations", record.expectations);
  }
  return JSON.stringify(schema);
}

function inferDatasetFieldType(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "float";
  if (typeof value === "string") return "string";
  if (Array.isArray(value)) return "array";
  if (isPlainRecord(value)) return "object";
  return "unknown";
}

function evaluationDatasetDigest(name: string, lastUpdateTime: number): string {
  return createHash("sha256").update(`${name}:${lastUpdateTime}`).digest("hex").slice(0, 8);
}

function canonicalJson(value: unknown): string {
  const normalize = (entry: unknown): unknown => {
    if (entry === null || typeof entry === "string" || typeof entry === "boolean") return entry;
    if (typeof entry === "number") {
      if (!Number.isFinite(entry)) throw invalidParameter("Dataset records must contain finite JSON numbers.");
      return entry;
    }
    if (Array.isArray(entry)) return entry.map(normalize);
    if (!isPlainRecord(entry)) throw invalidParameter("Dataset records must contain JSON-compatible values.");
    const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(entry).sort()) {
      if (entry[key] === undefined) throw invalidParameter("Dataset records must not contain undefined values.");
      Object.defineProperty(result, key, { value: normalize(entry[key]), enumerable: true, configurable: true, writable: true });
    }
    return result;
  };
  try {
    const serialized = JSON.stringify(normalize(value));
    if (serialized === undefined) throw new TypeError("Value did not serialize.");
    return serialized;
  } catch (error) {
    if (error instanceof MlflowServiceError) throw error;
    throw invalidParameter("Dataset records must contain JSON-compatible values.");
  }
}

function inferDatasetRecordSourceType(record: NormalizedEvaluationDatasetRecord): string {
  if (isPlainRecord(record.source) && typeof record.source.source_type === "string") return record.source.source_type;
  if (isPlainRecord(record.source) && (record.source.trace !== undefined || record.source.trace_id !== undefined)) return "TRACE";
  return record.expectations === undefined ? "CODE" : "HUMAN";
}

function evaluationDatasetRecordFromRow(row: EvaluationDatasetRecordRow): MlflowEvaluationDatasetRecord {
  let inputs: unknown;
  let expectations: unknown;
  let tags: unknown;
  let source: unknown;
  let outputs: unknown;
  try {
    inputs = JSON.parse(row.inputs_json);
    expectations = row.expectations_json === null ? undefined : JSON.parse(row.expectations_json);
    tags = JSON.parse(row.tags_json);
    source = row.source_json === null ? undefined : JSON.parse(row.source_json);
    outputs = row.outputs_json === null ? undefined : JSON.parse(row.outputs_json);
  } catch {
    throw new MlflowServiceError("INTERNAL_ERROR", 500, "An evaluation dataset record could not be read from the metadata store.");
  }
  if (!isPlainRecord(inputs) || !isPlainRecord(tags) || (expectations !== undefined && !isPlainRecord(expectations))) {
    throw new MlflowServiceError("INTERNAL_ERROR", 500, "An evaluation dataset record has an invalid JSON shape.");
  }
  return {
    dataset_record_id: row.dataset_record_id,
    dataset_id: row.dataset_id,
    inputs,
    ...(expectations === undefined ? {} : { expectations }),
    tags,
    ...(source === undefined ? {} : { source }),
    ...(row.source_id === null ? {} : { source_id: row.source_id }),
    ...(row.source_type === null ? {} : { source_type: row.source_type }),
    created_time: row.created_time,
    last_update_time: row.last_update_time,
    created_by: row.created_by,
    last_updated_by: row.last_updated_by,
    ...(outputs === undefined ? {} : { outputs }),
  };
}

function validateIssueDetectionModel(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0 || [...value].length > 500) {
    throw invalidParameter("model must contain 1 to 500 characters.");
  }
  return value;
}

function validateIssueDetectionScheduleInterval(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 60 || (value as number) > 31_536_000) {
    throw invalidParameter("interval_seconds must be an integer between 60 and 31536000.");
  }
  return value as number;
}

function validateIssueDetectionFilter(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || [...value].length > 10_000) {
    throw invalidParameter("filter_string must be a string of at most 10000 characters.");
  }
  return value.trim().length === 0 ? undefined : value;
}

function validateIssueDetectionTraceIds(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 500 || value.some((traceId) => typeof traceId !== "string" || traceId.trim().length === 0)) {
    throw invalidParameter("trace_ids must contain at most 500 nonempty strings.");
  }
  return [...new Set(value as string[])];
}

function validateIssueDetectionIdempotencyToken(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || [...value].length > 64 || /\p{Cc}/u.test(value)) {
    throw invalidParameter("idempotency_token must be at most 64 characters and contain no control characters.");
  }
  return value;
}

function validateIssueDetectionError(value: unknown): string {
  const message = typeof value === "string" && value.trim().length > 0 ? value.trim() : "Issue detection failed.";
  return [...message].length > 500 ? [...message].slice(0, 499).join("") + "…" : message;
}

function toIssueDetectionRun(row: IssueDetectionRunRow): MlflowIssueDetectionRun {
  return {
    run_id: row.run_id,
    experiment_id: String(row.experiment_id),
    status: row.status,
    start_time: row.start_time,
    ...(row.end_time === null ? {} : { end_time: row.end_time }),
    ...(row.error_message === null ? {} : { error_message: row.error_message }),
  };
}

function toIssueDetectionSchedule(row: IssueDetectionScheduleRow): MlflowIssueDetectionSchedule {
  return {
    schedule_id: row.schedule_id,
    experiment_id: String(row.experiment_id),
    model: row.model,
    ...(row.filter_string === null ? {} : { filter_string: row.filter_string }),
    interval_seconds: Number(row.interval_seconds),
    enabled: row.enabled === true || Number(row.enabled) === 1,
    next_run_time_ms: Number(row.next_run_time_ms),
    ...(row.last_run_time_ms === null ? {} : { last_run_time_ms: Number(row.last_run_time_ms) }),
    ...(row.last_error_message === null ? {} : { last_error_message: row.last_error_message }),
    creation_timestamp_ms: Number(row.creation_timestamp_ms),
    last_update_timestamp_ms: Number(row.last_update_timestamp_ms),
  };
}

function pageLimit(value: number | undefined, fallback: number, max: number): number {
  const limit = value ?? fallback;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > max) throw invalidParameter(`max_results must be an integer between 1 and ${max}.`);
  return limit;
}

function parseNumericExperimentId(value: string): number {
  if (!/^\d+$/.test(value)) throw invalidParameter("'experiment_id' must be a valid integer.");
  const id = Number(value);
  if (!Number.isSafeInteger(id)) throw invalidParameter("'experiment_id' must be a valid integer.");
  return id;
}

function validateIssueName(value: unknown): string {
  if (typeof value !== "string" || [...value].length < 1 || [...value].length > 250) {
    throw invalidParameter("Issue name must contain 1 to 250 characters.");
  }
  return value;
}

function validateIssueStatus(value: unknown): MlflowIssueStatus {
  if (value !== "pending" && value !== "rejected" && value !== "resolved") {
    throw invalidParameter(`Invalid issue status: ${String(value)}.`);
  }
  return value;
}

function validateIssueSeverity(value: unknown): MlflowIssueSeverity {
  if (value !== "not_an_issue" && value !== "low" && value !== "medium" && value !== "high") {
    throw invalidParameter(`Invalid issue severity: ${String(value)}.`);
  }
  return value;
}

function validateIssueId(value: unknown): string {
  if (typeof value !== "string" || !/^iss-[A-Za-z0-9_-]{1,32}$/.test(value)) {
    throw invalidParameter("issue_id must start with 'iss-' and contain at most 36 characters.");
  }
  return value;
}

function validateIssueTimestamp(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw invalidParameter("last_seen_timestamp must be nonnegative milliseconds.");
  }
  return value as number;
}

function validateIssueActor(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || [...value].length > 255) throw invalidParameter(`Invalid ${field}.`);
  return value;
}

function validateIssueStringList(value: unknown, field: string, maxLength: number): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 100 || value.some((item) => typeof item !== "string" || [...item].length < 1 || [...item].length > maxLength)) {
    throw invalidParameter(`${field} must contain at most 100 nonempty strings of at most ${maxLength} characters.`);
  }
  return [...value] as string[];
}

function validateIssueCategories(value: unknown): string[] {
  return validateIssueStringList(value, "categories", 250);
}

function validateIssueRootCauses(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw invalidParameter("root_causes must be an array of strings.");
  }
  return [...value] as string[];
}

function validateIssueMetadata(value: unknown): Record<string, string> | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isPlainRecord(value) || Object.keys(value).length > 100) {
    throw invalidParameter("metadata must be a string map with at most 100 entries.");
  }
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if ([...key].length < 1 || [...key].length > 250 || typeof entry !== "string" || [...entry].length > 65_536) {
      throw invalidParameter("metadata must be a string map with keys up to 250 and values up to 65536 characters.");
    }
    Object.defineProperty(result, key, { value: entry, enumerable: true, configurable: true, writable: true });
  }
  return result;
}

function validateIssueMetadataKeys(value: unknown): string[] {
  return validateIssueStringList(value, "delete_metadata_keys", 250);
}

function parseIssueStringArray(value: string, field: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) throw new Error("shape");
    return parsed as string[];
  } catch {
    throw new MlflowServiceError("INTERNAL_ERROR", 500, `An issue ${field} value could not be read from the metadata store.`);
  }
}

function parseIssueMetadata(value: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!isPlainRecord(parsed) || Object.values(parsed).some((entry) => typeof entry !== "string")) throw new Error("shape");
    return parsed as Record<string, string>;
  } catch {
    throw new MlflowServiceError("INTERNAL_ERROR", 500, "Issue metadata could not be read from the metadata store.");
  }
}

function issueCategoryHash(category: string): string {
  return createHash("sha256").update(category.trim().toLowerCase()).digest("hex");
}

function escapeLike(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

function compileIssueOrderBy(orderBy: string[] | undefined): string[] {
  if (orderBy === undefined || orderBy.length === 0) return [];
  if (!Array.isArray(orderBy) || orderBy.length > 100) throw invalidParameter("order_by must contain at most 100 strings.");
  const statusRank = "CASE i.status WHEN 'pending' THEN 0 WHEN 'rejected' THEN 1 WHEN 'resolved' THEN 2 ELSE 3 END";
  const severityRank = "CASE i.severity WHEN 'not_an_issue' THEN 0 WHEN 'low' THEN 1 WHEN 'medium' THEN 2 WHEN 'high' THEN 3 ELSE -1 END";
  const fields: Record<string, string> = {
    name: "LOWER(i.name)",
    status: statusRank,
    severity: severityRank,
    created_timestamp: "i.created_timestamp",
    last_updated_timestamp: "i.last_updated_timestamp",
    last_seen_timestamp: "COALESCE(i.last_seen_timestamp, i.created_timestamp)",
  };
  return orderBy.map((entry) => {
    const match = /^([A-Za-z_]+)(?:\s+(ASC|DESC))?$/i.exec(entry.trim());
    if (match === null || fields[match[1]!] === undefined) throw invalidParameter(`Invalid issue order_by: ${JSON.stringify(entry)}.`);
    return `${fields[match[1]!]!} ${(match[2] ?? "ASC").toUpperCase()}`;
  });
}

function compileIssueFilter(filter: string): { sql: string; parameters: string[] } {
  const clauses = splitIssueFilter(filter).map((condition) => {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*(=|!=)\s*'((?:[^']|'')*)'$/.exec(condition.trim());
    if (match === null) throw invalidParameter(`Invalid issue filter expression '${condition.trim()}'.`);
    const field = match[1]!.toLowerCase();
    const operator = match[2]!;
    const value = match[3]!.replaceAll("''", "'");
    if (field === "status") validateIssueStatus(value);
    if (field !== "status" && field !== "source_run_id") throw invalidParameter(`Invalid issue filter field '${field}'.`);
    return { sql: `i.${field} ${operator} ?`, value };
  });
  return { sql: clauses.map((clause) => clause.sql).join(" AND "), parameters: clauses.map((clause) => clause.value) };
}

function splitIssueFilter(filter: string): string[] {
  const conditions: string[] = [];
  let inQuote = false;
  let start = 0;
  for (let index = 0; index < filter.length; index += 1) {
    if (filter[index] === "'") {
      if (inQuote && filter[index + 1] === "'") {
        index += 1;
        continue;
      }
      inQuote = !inQuote;
      continue;
    }
    if (inQuote || filter.slice(index, index + 3).toUpperCase() !== "AND") continue;
    const before = index === 0 ? " " : filter[index - 1]!;
    const after = filter[index + 3] ?? " ";
    if (/\s/.test(before) && /\s/.test(after)) {
      conditions.push(filter.slice(start, index).trim());
      index += 2;
      start = index + 1;
    }
  }
  if (inQuote) throw invalidParameter("Issue filters must use balanced single quotes.");
  conditions.push(filter.slice(start).trim());
  if (conditions.some((condition) => condition.length === 0)) throw invalidParameter("Issue filters must join conditions with AND.");
  return conditions;
}

function validateLabelSchemaType(value: unknown): MlflowLabelSchemaType {
  if (value !== "FEEDBACK" && value !== "EXPECTATION") {
    throw invalidParameter("Label schema 'type' must be FEEDBACK or EXPECTATION.");
  }
  return value;
}

function validateLabelSchemaName(value: unknown, reserveFeedback: boolean): string {
  if (typeof value !== "string" || [...value].length < 1) {
    throw invalidParameter("Label schema 'name' must be a non-empty string.");
  }
  if ([...value].length > 250) throw invalidParameter("Label schema 'name' must be at most 250 characters.");
  if (reserveFeedback && value.trim().toLowerCase() === "feedback") {
    throw invalidParameter("'Feedback' is reserved for the experiment's default question.");
  }
  return value;
}

function validateLabelSchemaInstruction(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw invalidParameter("Label schema 'instruction' must be a string.");
  if ([...value].length > 1000) throw invalidParameter("Label schema 'instruction' must be at most 1000 characters.");
  return value;
}

function validateLabelSchemaInput(value: unknown): MlflowLabelSchemaInput {
  if (!isPlainRecord(value)) throw invalidParameter("Label schema 'input' must be an object with one supported input type.");
  const variants = Object.keys(value);
  if (variants.length !== 1 || !["pass_fail", "categorical", "numeric", "text"].includes(variants[0] ?? "")) {
    throw invalidParameter("Label schema 'input' must contain exactly one supported input type.");
  }
  const variant = variants[0]!;
  const config = value[variant];
  if (!isPlainRecord(config)) throw invalidParameter(`Label schema input '${variant}' must be an object.`);
  if (variant === "pass_fail") {
    const positiveLabel = config.positive_label;
    const negativeLabel = config.negative_label;
    for (const [name, label] of [["positive_label", positiveLabel], ["negative_label", negativeLabel]] as const) {
      if (typeof label !== "string" || [...label].length < 1) throw invalidParameter(`'InputPassFail.${name}' must be a non-empty string.`);
      if ([...label].length > 64) throw invalidParameter(`'InputPassFail.${name}' must be at most 64 characters.`);
    }
    if (positiveLabel === negativeLabel) throw invalidParameter("'InputPassFail.positive_label' and 'negative_label' must be distinct.");
    return { pass_fail: { positive_label: positiveLabel as string, negative_label: negativeLabel as string } };
  }
  if (variant === "categorical") {
    const options = config.options;
    if (!Array.isArray(options) || options.length < 1 || options.length > 10) {
      throw invalidParameter("'InputCategorical.options' must contain between 1 and 10 entries.");
    }
    const seen = new Set<string>();
    for (const option of options) {
      if (typeof option !== "string" || [...option].length < 1 || [...option].length > 64) {
        throw invalidParameter("'InputCategorical.options' entries must be non-empty strings of at most 64 characters.");
      }
      if (seen.has(option)) throw invalidParameter(`'InputCategorical.options' must not repeat ${JSON.stringify(option)}.`);
      seen.add(option);
    }
    const multiSelect = config.multi_select ?? false;
    if (typeof multiSelect !== "boolean") throw invalidParameter("'InputCategorical.multi_select' must be a boolean.");
    return { categorical: { options: [...options] as string[], multi_select: multiSelect } };
  }
  if (variant === "numeric") {
    const minValue = config.min_value;
    const maxValue = config.max_value;
    for (const [name, bound] of [["min_value", minValue], ["max_value", maxValue]] as const) {
      if (bound !== undefined && bound !== null && (typeof bound !== "number" || !Number.isFinite(bound))) {
        throw invalidParameter(`'InputNumeric.${name}' must be a finite number.`);
      }
    }
    if (typeof minValue === "number" && typeof maxValue === "number" && minValue >= maxValue) {
      throw invalidParameter("'InputNumeric.min_value' must be strictly less than 'max_value'.");
    }
    return {
      numeric: {
        ...(typeof minValue === "number" ? { min_value: minValue } : {}),
        ...(typeof maxValue === "number" ? { max_value: maxValue } : {}),
      },
    };
  }
  const maxLength = config.max_length;
  if (maxLength !== undefined && maxLength !== null && (!Number.isSafeInteger(maxLength) || (maxLength as number) < 1)) {
    throw invalidParameter("'InputText.max_length' must be a positive integer.");
  }
  return { text: typeof maxLength === "number" ? { max_length: maxLength } : {} };
}

function parseLabelSchemaInputJson(value: string): MlflowLabelSchemaInput {
  try {
    return validateLabelSchemaInput(JSON.parse(value) as unknown);
  } catch (error) {
    if (error instanceof MlflowServiceError) throw error;
    throw new MlflowServiceError("INTERNAL_ERROR", 500, "A label schema input could not be read from the metadata store.");
  }
}

function scopeHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 20);
}

function presignedUrlsUnavailable(): MlflowServiceError {
  return new MlflowServiceError("NOT_IMPLEMENTED", 501, "Presigned artifact URLs require an artifact store that supports URL signing.");
}

function readOffset(token: string | undefined, scope: string): number {
  if (token === undefined || token.length === 0) return 0;
  try {
    const decoded = JSON.parse(Buffer.from(token, "base64url").toString("utf8")) as { offset?: unknown; scope?: unknown };
    if (decoded.scope !== scope || typeof decoded.offset !== "number" || !Number.isSafeInteger(decoded.offset) || decoded.offset < 0) {
      throw new Error("token scope");
    }
    return decoded.offset;
  } catch {
    throw invalidParameter("page_token is invalid or belongs to a different query.");
  }
}

function writeOffset(offset: number, scope: string): string {
  return Buffer.from(JSON.stringify({ offset, scope })).toString("base64url");
}

function readArtifactPageToken(token: string | undefined, scope: string): string | undefined {
  if (token === undefined || token.length === 0) return undefined;
  try {
    const decoded = JSON.parse(Buffer.from(token, "base64url").toString("utf8")) as { cursor?: unknown; scope?: unknown };
    if (decoded.scope !== scope || typeof decoded.cursor !== "string" || decoded.cursor.length === 0) {
      throw new Error("token scope");
    }
    return decoded.cursor;
  } catch {
    throw invalidParameter("page_token is invalid or belongs to a different artifact listing.");
  }
}

function writeArtifactPageToken(cursor: string, scope: string): string {
  return Buffer.from(JSON.stringify({ cursor, scope })).toString("base64url");
}

function deduplicateModelParameters(parameters: LoggedModelParameter[]): LoggedModelParameter[] {
  const byKey = new Map<string, LoggedModelParameter>();
  for (const parameter of parameters) {
    if (parameter.key.length === 0) throw invalidParameter("Logged model parameter keys must not be empty.");
    const previous = byKey.get(parameter.key);
    if (previous !== undefined && previous.value !== parameter.value) {
      throw invalidParameter(`Logged model parameter '${parameter.key}' was provided with conflicting values.`);
    }
    byKey.set(parameter.key, parameter);
  }
  return [...byKey.values()];
}

function deduplicateModelTags(tags: LoggedModelTag[]): LoggedModelTag[] {
  const byKey = new Map<string, LoggedModelTag>();
  for (const tag of tags) {
    if (tag.key.length === 0) throw invalidParameter("Logged model tag keys must not be empty.");
    byKey.set(tag.key, tag);
  }
  return [...byKey.values()];
}

function compileLoggedModelOrderBy(
  orderBy: LoggedModelOrderBy[] | undefined,
  datasets: LoggedModelDatasetFilter[],
): { sql: string; parameters: unknown[] } {
  const fields: Record<string, string> = {
    model_id: "m.model_id",
    experiment_id: "m.experiment_id",
    name: "m.name",
    creation_timestamp_ms: "m.creation_timestamp_ms",
    creation_timestamp: "m.creation_timestamp_ms",
    creation_time: "m.creation_timestamp_ms",
    last_updated_timestamp_ms: "m.last_updated_timestamp_ms",
    last_updated_timestamp: "m.last_updated_timestamp_ms",
    artifact_uri: "m.artifact_uri",
    model_type: "m.model_type",
    source_run_id: "m.source_run_id",
    status: "m.status",
  };
  const parameters: unknown[] = [];
  let hasCreationTimestamp = false;
  let hasModelId = false;
  const clauses = (orderBy ?? []).map((entry) => {
    if (typeof entry.ascending !== "undefined" && typeof entry.ascending !== "boolean") {
      throw invalidParameter("Logged model order_by ascending must be a boolean.");
    }
    if (entry.datasetDigest !== undefined && entry.datasetName === undefined) {
      throw invalidParameter("A dataset digest in order_by requires a dataset name.");
    }
    const direction = entry.ascending === false ? "DESC" : "ASC";
    const scoped = /^metrics\.(.+)$/.exec(entry.fieldName);
    if (scoped === null) {
      const column = fields[entry.fieldName];
      if (column === undefined) throw invalidParameter(`Unknown logged model order_by field '${entry.fieldName}'.`);
      if (entry.datasetName !== undefined) throw invalidParameter("Dataset ordering is available only for metrics.");
      if (entry.fieldName === "creation_timestamp_ms" || entry.fieldName === "creation_timestamp" || entry.fieldName === "creation_time") {
        hasCreationTimestamp = true;
      }
      if (entry.fieldName === "model_id") hasModelId = true;
      return `${column} ${direction} NULLS LAST`;
    }
    const key = scoped[1]!;
    parameters.push(key);
    const datasetClauses: string[] = [];
    for (const dataset of datasets) {
      parameters.push(dataset.datasetName);
      if (dataset.datasetDigest === undefined) {
        datasetClauses.push("fm.dataset_name = ?");
      } else {
        parameters.push(dataset.datasetDigest);
        datasetClauses.push("(fm.dataset_name = ? AND fm.dataset_digest = ?)");
      }
    }
    let datasetSql = datasetClauses.length === 0 ? "" : ` AND (${datasetClauses.join(" OR ")})`;
    if (entry.datasetName !== undefined) {
      parameters.push(entry.datasetName);
      datasetSql += " AND fm.dataset_name = ?";
      if (entry.datasetDigest !== undefined) {
        parameters.push(entry.datasetDigest);
        datasetSql += " AND fm.dataset_digest = ?";
      }
    }
    return `(SELECT fm.value FROM metrics fm WHERE fm.model_id = m.model_id AND fm.key = ?${datasetSql} ORDER BY fm.step DESC, fm.timestamp DESC, COALESCE(fm.value, 0) DESC, fm.metric_id DESC LIMIT 1) ${direction} NULLS LAST`;
  });
  if (!hasCreationTimestamp) clauses.push("m.creation_timestamp_ms DESC");
  if (!hasModelId) clauses.push("m.model_id ASC");
  return { sql: clauses.join(", "), parameters };
}

function normalizeTraceId(traceId: string): string {
  const candidate = traceId.trim().toLowerCase();
  const normalized = candidate.startsWith("tr-") ? candidate : `tr-${candidate}`;
  if (!/^tr-[a-f0-9]{32}$/.test(normalized)) throw invalidParameter(`'${traceId}' is not a valid trace ID.`);
  return normalized;
}

function normalizeGarbageCollectionIds(ids: string[] | undefined, field: string): string[] | undefined {
  if (ids === undefined) return undefined;
  if (ids.length === 0 || ids.some((id) => typeof id !== "string" || id.trim().length === 0 || id !== id.trim())) {
    throw invalidParameter(`${field} must contain non-empty IDs without surrounding whitespace.`);
  }
  return [...new Set(ids)];
}

function chunkValues<T>(values: T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let index = 0; index < values.length; index += size) batches.push(values.slice(index, index + size));
  return batches;
}

function isMissingArtifactResource(error: unknown): boolean {
  if (error instanceof MlflowServiceError) return error.errorCode === "RESOURCE_DOES_NOT_EXIST";
  return typeof error === "object" && error !== null && "code" in error
    && (error as { code: unknown }).code === "ENOENT";
}

function isMissingTraceArchiveArtifact(error: unknown): boolean {
  if (error instanceof MlflowServiceError) return error.errorCode === "RESOURCE_DOES_NOT_EXIST";
  return typeof error === "object" && error !== null && "code" in error
    && (error as { code: unknown }).code === "ENOENT";
}

function assessmentRecord(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw invalidParameter(`'${field}' must be an object.`);
  }
  return value as Record<string, unknown>;
}

function assessmentString(value: unknown, field: string, allowEmpty = false): string {
  if (typeof value !== "string" || (!allowEmpty && value.length === 0)) {
    throw invalidParameter(`'${field}' must be ${allowEmpty ? "a string" : "a non-empty string"}.`);
  }
  return value;
}

function validateAssessmentName(value: string): void {
  if (value.includes(".")) throw invalidParameter("Assessment names must not contain '.'.");
}

function normalizeAssessmentTimestamp(value: unknown, fallback: string, field: string): string {
  if (value === undefined) return fallback;
  let timestamp: number;
  if (typeof value === "string") timestamp = Date.parse(value);
  else if (typeof value === "number") timestamp = value;
  else if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const object = value as Record<string, unknown>;
    const seconds = Number(object.seconds);
    const nanos = object.nanos === undefined ? 0 : Number(object.nanos);
    if (!Number.isFinite(seconds) || !Number.isFinite(nanos)) throw invalidParameter(`'${field}' must be a valid timestamp.`);
    timestamp = seconds * 1000 + nanos / 1_000_000;
  } else throw invalidParameter(`'${field}' must be a valid timestamp.`);
  if (!Number.isFinite(timestamp)) throw invalidParameter(`'${field}' must be a valid timestamp.`);
  return new Date(timestamp).toISOString();
}

function parseAssessmentSource(value: unknown): TraceAssessmentSource {
  const source = assessmentRecord(value, "source");
  const sourceType = source.source_type;
  const normalizedType = typeof sourceType === "number"
    ? ({ 1: "HUMAN", 2: "LLM_JUDGE", 3: "CODE" } as Record<number, string>)[sourceType]
    : sourceType;
  if (normalizedType !== "HUMAN" && normalizedType !== "LLM_JUDGE" && normalizedType !== "CODE") {
    throw invalidParameter("'source.source_type' must be HUMAN, LLM_JUDGE, or CODE.");
  }
  return {
    source_type: normalizedType,
    source_id: assessmentString(source.source_id, "source.source_id", true),
  };
}

function parseAssessmentValue(
  value: unknown,
  allowEmptyList: boolean,
  ancestors = new WeakSet<object>(),
  depth = 0,
): TraceAssessmentValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "object" || depth > 100 || ancestors.has(value)) {
    throw invalidParameter("Assessment values must be finite, JSON-compatible values.");
  }

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (value.length === 0 && !allowEmptyList) {
        throw invalidParameter("Feedback values cannot be empty lists.");
      }
      return value.map((item) => parseAssessmentValue(item, true, ancestors, depth + 1));
    }
    if (!isPlainRecord(value)) {
      throw invalidParameter("Assessment values must be finite, JSON-compatible values.");
    }
    const result: Record<string, TraceAssessmentValue> = Object.create(null) as Record<string, TraceAssessmentValue>;
    for (const [key, entry] of Object.entries(value)) {
      result[key] = parseAssessmentValue(entry, true, ancestors, depth + 1);
    }
    return result;
  } finally {
    ancestors.delete(value);
  }
}

function parseAssessmentError(value: unknown, field: string): TraceAssessmentError {
  const error = assessmentRecord(value, field);
  const result: TraceAssessmentError = {};
  for (const key of ["error_code", "error_message", "stack_trace"] as const) {
    if (error[key] !== undefined) result[key] = assessmentString(error[key], `${field}.${key}`, true);
  }
  return result;
}

function parseAssessmentFeedback(value: unknown): TraceAssessmentFeedback {
  const feedback = assessmentRecord(value, "feedback");
  const result: TraceAssessmentFeedback = {};
  const hasError = feedback.error !== undefined && feedback.error !== null;
  if (feedback.value !== undefined) {
    if (feedback.value === null) {
      if (!hasError) throw invalidParameter("A null feedback value requires an assessment error.");
      result.value = null;
    } else result.value = parseAssessmentValue(feedback.value, false);
  } else if (!hasError) {
    throw invalidParameter("Feedback must include a value or an error.");
  }
  if (hasError) result.error = parseAssessmentError(feedback.error, "feedback.error");
  return result;
}

function parseAssessmentExpectation(value: unknown): TraceAssessmentExpectation {
  const expectation = assessmentRecord(value, "expectation");
  const hasValue = expectation.value !== undefined;
  const hasSerialized = expectation.serialized_value !== undefined;
  if (hasValue === hasSerialized) throw invalidParameter("Expectation must include exactly one of value or serialized_value.");
  if (hasValue) return { value: parseAssessmentValue(expectation.value, true) };
  const serialized = assessmentRecord(expectation.serialized_value, "expectation.serialized_value");
  return {
    serialized_value: {
      serialization_format: assessmentString(serialized.serialization_format, "expectation.serialized_value.serialization_format"),
      value: assessmentString(serialized.value, "expectation.serialized_value.value", true),
    },
  };
}

function parseAssessmentMetadata(value: unknown): Record<string, string> {
  const metadata = assessmentRecord(value, "metadata");
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(metadata)) {
    if (typeof entry !== "string") throw invalidParameter(`Assessment metadata '${key}' must be a string.`);
    result[key] = entry;
  }
  return result;
}

function normalizeAssessment(
  input: Record<string, unknown>,
  defaults: { traceId: string; assessmentId: string; createTime: string; lastUpdateTime: string },
): TraceAssessment {
  if (input.trace_id !== undefined && normalizeTraceId(assessmentString(input.trace_id, "trace_id")) !== defaults.traceId) {
    throw invalidParameter("The assessment trace_id does not match the requested trace.");
  }
  if (input.assessment_id !== undefined && input.assessment_id !== defaults.assessmentId) {
    throw invalidParameter("The assessment_id does not match the requested assessment.");
  }
  const assessmentName = assessmentString(input.assessment_name, "assessment_name");
  validateAssessmentName(assessmentName);
  const hasFeedback = input.feedback !== undefined && input.feedback !== null;
  const hasExpectation = input.expectation !== undefined && input.expectation !== null;
  const hasIssue = input.issue !== undefined && input.issue !== null;
  if (Number(hasFeedback) + Number(hasExpectation) + Number(hasIssue) !== 1) {
    throw invalidParameter("An assessment must contain exactly one of feedback, expectation, or issue.");
  }
  const result: TraceAssessment = {
    assessment_id: defaults.assessmentId,
    assessment_name: assessmentName,
    trace_id: defaults.traceId,
    source: parseAssessmentSource(input.source),
    create_time: normalizeAssessmentTimestamp(input.create_time, defaults.createTime, "create_time"),
    last_update_time: normalizeAssessmentTimestamp(input.last_update_time, defaults.lastUpdateTime, "last_update_time"),
    valid: input.valid === undefined ? true : typeof input.valid === "boolean" ? input.valid : (() => { throw invalidParameter("'valid' must be a boolean."); })(),
  };
  if (input.span_id !== undefined && input.span_id !== null) result.span_id = assessmentString(input.span_id, "span_id");
  if (hasFeedback) result.feedback = parseAssessmentFeedback(input.feedback);
  if (hasExpectation) result.expectation = parseAssessmentExpectation(input.expectation);
  if (hasIssue) {
    const issue = assessmentRecord(input.issue, "issue");
    result.issue = { issue_name: assessmentString(issue.issue_name, "issue.issue_name") };
  }
  if (input.rationale !== undefined && input.rationale !== null) result.rationale = assessmentString(input.rationale, "rationale", true);
  if (input.error !== undefined && input.error !== null) result.error = parseAssessmentError(input.error, "error");
  if (input.metadata !== undefined && input.metadata !== null) result.metadata = parseAssessmentMetadata(input.metadata);
  if (input.overrides !== undefined && input.overrides !== null) result.overrides = assessmentString(input.overrides, "overrides");
  return result;
}

function assertBatchStringLength(value: string, maxLength: number, label: string): void {
  if ([...value].length > maxLength) throw invalidParameter(`${label} must be at most ${maxLength} characters long.`);
}

function generateRunName(): string {
  const adjectives = ["bright", "calm", "curious", "nimble", "vivid"];
  const nouns = ["ant", "bird", "bear", "fox", "owl"];
  return `${adjectives[randomInt(adjectives.length)]}-${nouns[randomInt(nouns.length)]}-${randomInt(1001)}`;
}

function validateSkillIdentity(name: string, organization = ""): { name: string; organization: string } {
  if (typeof name !== "string" || name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || /[%?#]/.test(name)) {
    throw invalidParameter("Skill names must use 1-64 lowercase letters, digits, and single hyphens.");
  }
  if (typeof organization !== "string" || organization.length > 64 || (organization !== "" && !/^[a-z0-9]+(?:[-.][a-z0-9]+)*$/.test(organization))) {
    throw invalidParameter("Skill organizations must use lowercase letters, digits, hyphens, and periods.");
  }
  return { name, organization };
}

function validateUploadedSkillArtifactRoot(name: string, organization: string, artifactRoot: string): string {
  const identity = validateSkillIdentity(name, organization);
  const normalized = validateUploadedSkillArtifactRootFromPath(artifactRoot);
  const expectedPrefix = `${identity.organization ? `@${identity.organization}/` : ""}${identity.name}/`;
  if (!normalized.startsWith(expectedPrefix)) {
    throw invalidParameter("Uploaded Skill artifact path does not match the Skill identity.");
  }
  return normalized;
}

function validateUploadedSkillArtifactRootFromPath(artifactRoot: string): string {
  if (artifactRoot.includes("\\")) throw invalidParameter("Uploaded Skill artifact paths must use forward slashes.");
  const normalized = normalizeArtifactPath(artifactRoot);
  const segments = normalized.split("/");
  const hasOrganization = segments[0]?.startsWith("@") === true;
  if (segments.length !== (hasOrganization ? 3 : 2)) {
    throw invalidParameter("Uploaded Skill artifact roots must identify one Skill version.");
  }
  const organization = hasOrganization ? segments[0]!.slice(1) : "";
  const name = hasOrganization ? segments[1]! : segments[0]!;
  const token = segments.at(-1)!;
  validateSkillIdentity(name, organization);
  if (!/^[0-9a-f]{32}$/.test(token)) {
    throw invalidParameter("Uploaded Skill artifact roots must end with a 32-character hexadecimal token.");
  }
  return normalized;
}

function validateSkillIcons(icons: MlflowSkillIcon[] | null | undefined): MlflowSkillIcon[] | null {
  if (icons === null || icons === undefined) return null;
  if (!Array.isArray(icons) || icons.length > 100) throw invalidParameter("Skill icons must be an array of at most 100 items.");
  return icons.map((icon, index) => {
    if (!isPlainRecord(icon) || typeof icon.src !== "string" || icon.src.trim().length === 0) {
      throw invalidParameter(`Skill icon ${index} must include a non-empty src URL.`);
    }
    let parsed: URL;
    try {
      parsed = new URL(icon.src);
    } catch {
      throw invalidParameter(`Skill icon ${index} has an invalid URL.`);
    }
    if (parsed.protocol !== "https:" || !parsed.hostname || /^(localhost|127\.|10\.|192\.168\.|169\.254\.|\[::1\])$/i.test(parsed.hostname)) {
      throw invalidParameter(`Skill icon ${index} must use a public HTTPS URL.`);
    }
    if (icon.mimeType !== undefined && (typeof icon.mimeType !== "string" || !icon.mimeType.trim().toLowerCase().startsWith("image/"))) {
      throw invalidParameter(`Skill icon ${index} mimeType must use an image media type.`);
    }
    if (icon.sizes !== undefined && (!Array.isArray(icon.sizes) || icon.sizes.some((size) => typeof size !== "string"))) {
      throw invalidParameter(`Skill icon ${index} sizes must be an array of strings.`);
    }
    if (icon.theme !== undefined && icon.theme !== "light" && icon.theme !== "dark") {
      throw invalidParameter(`Skill icon ${index} theme must be 'light' or 'dark'.`);
    }
    return { ...icon, src: icon.src, ...(icon.mimeType === undefined ? {} : { mimeType: icon.mimeType.trim().toLowerCase() }) };
  });
}

function validateSkillSource(options: {
  sourceType?: MlflowSkillRemoteSourceType;
  source: string;
  ref?: string;
  subpath?: string;
  digest?: string;
}): { sourceType: MlflowSkillRemoteSourceType; source: string; ref: string | null; subpath: string | null; digest: string | null } {
  const source = options.source?.trim();
  if (typeof source !== "string" || source.length === 0 || [...source].length > 2048) {
    throw invalidParameter("Skill version source must be a non-empty string of at most 2048 characters.");
  }
  let inferredSourceType = options.sourceType;
  if (inferredSourceType === undefined) {
    if (source.startsWith("oci://")) inferredSourceType = "oci";
    else if (source.startsWith("git://")) inferredSourceType = "git";
    else {
      let sourcePath: string;
      try {
        sourcePath = new URL(source).pathname;
      } catch {
        sourcePath = source;
      }
      if (/\.git\/?$/i.test(sourcePath)) inferredSourceType = "git";
      else if (/\.zip$/i.test(sourcePath)) inferredSourceType = "zip";
      else throw invalidParameter("Cannot infer Skill source type; specify 'git', 'oci', or 'zip' or use a Git .git or ZIP .zip source.");
    }
  }
  if (!["git", "oci", "zip"].includes(inferredSourceType)) {
    throw invalidParameter(`Invalid Skill source type '${inferredSourceType}'. Skill source type 'mlflow' is assigned by the server for uploaded content.`);
  }
  for (const [field, value] of [["ref", options.ref], ["subpath", options.subpath]] as const) {
    if (value !== undefined && (typeof value !== "string" || [...value].length > 2048)) {
      throw invalidParameter(`Skill version ${field} must be a string of at most 2048 characters.`);
    }
  }
  if (options.ref !== undefined) {
    if (inferredSourceType !== "git") throw invalidParameter("Skill version ref is only supported for Git sources.");
    if (options.ref.length === 0 || options.ref.startsWith("-") || /[\s\x00-\x1f\x7f]/.test(options.ref)) {
      throw invalidParameter("Git ref must not be empty, start with '-', or contain whitespace or control characters.");
    }
  }
  const subpath = options.subpath === undefined ? null : normalizeSkillSubpath(options.subpath);
  if (options.digest !== undefined && !/^[0-9a-f]{64}$/.test(options.digest)) {
    throw invalidParameter("Skill version digest must be a 64-character lowercase hexadecimal string.");
  }
  validateSkillSourceLocation(source, inferredSourceType);
  return {
    sourceType: inferredSourceType,
    source: inferredSourceType === "oci" ? source.replace(/^oci:\/\//, "") : source,
    ref: options.ref ?? null,
    subpath,
    digest: options.digest ?? null,
  };
}

function validateSkillSourceLocation(source: string, sourceType: MlflowSkillRemoteSourceType): void {
  if (source.startsWith("-") || /[\s\x00-\x1f\x7f]/.test(source)) {
    throw invalidParameter("Skill source must not start with '-' or contain whitespace or control characters.");
  }
  if (sourceType === "oci") {
    validateSkillOciReference(source.replace(/^oci:\/\//, ""));
    return;
  }
  if (sourceType === "git") {
    const scpStyle = /^(?:[\w.-]+@[\w.-]+|[\w-]+(?:\.[\w-]+)+):/.test(source);
    if (scpStyle) return;
    let parsed: URL;
    try {
      parsed = new URL(source);
    } catch {
      throw invalidParameter("Git source must be a remote URL or an scp-style Git location.");
    }
    if (!["git:", "http:", "https:", "ssh:"].includes(parsed.protocol)) {
      throw invalidParameter(`Git source uses unsupported protocol '${parsed.protocol}'.`);
    }
    if (parsed.password !== "" || ((parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.username !== "")) {
      throw invalidParameter("Git source URLs must not contain credentials.");
    }
    return;
  }
  let parsed: URL;
  try {
    parsed = new URL(source);
  } catch {
    throw invalidParameter("ZIP Skill sources must be public HTTP or HTTPS URLs.");
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username !== "" || parsed.password !== "") {
    throw invalidParameter("ZIP Skill sources must be public HTTP or HTTPS URLs without credentials.");
  }
  const credentialParameters = new Set([
    "access_token", "googleaccessid", "sig", "signature", "token", "x-amz-credential",
    "x-amz-security-token", "x-amz-signature", "x-goog-credential", "x-goog-signature",
  ]);
  for (const key of parsed.searchParams.keys()) {
    if (credentialParameters.has(key.toLowerCase())) {
      throw invalidParameter("ZIP Skill source URLs must not contain credentials in the query string.");
    }
  }
}

function validateSkillOciReference(value: string): void {
  if (value.length === 0 || value.includes("?") || value.includes("#") || value.includes("\\")) {
    throw invalidParameter("OCI Skill source must include a valid image reference.");
  }
  let name = value;
  let reference: string;
  const digestSeparator = name.indexOf("@");
  if (digestSeparator !== -1) {
    reference = name.slice(digestSeparator + 1);
    name = name.slice(0, digestSeparator);
    if (!/^sha256:[0-9a-f]{64}$/.test(reference)) {
      throw invalidParameter("OCI Skill source must use a valid sha256 digest.");
    }
  } else {
    const slash = name.lastIndexOf("/");
    const colon = name.lastIndexOf(":");
    if (colon > slash) {
      reference = name.slice(colon + 1);
      name = name.slice(0, colon);
      if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(reference)) {
        throw invalidParameter("OCI Skill source contains an invalid image tag.");
      }
    }
  }
  const parts = name.split("/");
  if (parts.length === 0 || parts.some((part) => part.length === 0)) {
    throw invalidParameter("OCI Skill source must include a valid image reference.");
  }
  const firstPartIsRegistry = parts.length > 1 && (/\.|:|^localhost$/i.test(parts[0]!) || parts[0]!.startsWith("["));
  const repositoryParts = firstPartIsRegistry ? parts.slice(1) : parts;
  if (repositoryParts.some((part) => !/^[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*$/.test(part))) {
    throw invalidParameter("OCI Skill source contains an invalid repository name.");
  }
  if (firstPartIsRegistry && !/^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/.test(parts[0]!)) {
    throw invalidParameter("OCI Skill source contains an invalid registry host.");
  }
}

function normalizeSkillSubpath(value: string): string | null {
  const normalized = posix.normalize(value.replaceAll("\\", "/")).replace(/^\.\//, "");
  if (normalized === "." || normalized === "") return null;
  if (normalized.startsWith("/") || normalized === ".." || normalized.startsWith("../")) {
    throw invalidParameter("Skill version subpath must stay inside the source directory.");
  }
  return normalized;
}

function validateSkillTag(key: string, value: string): void {
  assertMlflowName(key, "Skill tag key");
  assertBatchStringLength(key, 250, "Skill tag key");
  assertBatchStringLength(value, 100_000, "Skill tag value");
}

function isValidSkillStatusTransition(current: MlflowSkillStatus, next: MlflowSkillStatus): boolean {
  const transitions: Record<MlflowSkillStatus, readonly MlflowSkillStatus[]> = {
    draft: ["active", "deleted"],
    active: ["draft", "deprecated"],
    deprecated: ["active", "deleted"],
    deleted: [],
  };
  return transitions[current].includes(next);
}

function assertMlflowName(value: string, label: string): void {
  const validCharacters = process.platform === "win32"
    ? /^[/\p{L}\p{N}_\-. ]*$/u
    : /^[/\p{L}\p{N}_\-.: ]*$/u;
  if (!validCharacters.test(value)) throw invalidParameter(`${label} contains characters that MLflow does not allow.`);
  const normalized = posix.normalize(value);
  if (normalized !== value || normalized === "." || normalized.startsWith("..") || normalized.startsWith("/")) {
    throw invalidParameter(`${label} must not resolve to another name when treated as a path.`);
  }
}

function validateTrackingTag(key: string, value: string, label: string, valueLimit: number): void {
  assertMlflowName(key, `${label} key`);
  assertBatchStringLength(key, 250, `${label} key`);
  assertBatchStringLength(value, valueLimit, `${label} value`);
}

function validateModelRegistryTag(key: string, value: string, label: string): void {
  assertMlflowName(key, `${label} key`);
  assertBatchStringLength(key, 250, `${label} key`);
  assertBatchStringLength(value, 100_000, `${label} value`);
}

function validateRegisteredModelName(name: string): void {
  if (name.trim().length === 0) throw invalidParameter("Registered model name must not be empty.");
  if (name.includes("/") || name.includes(":")) {
    throw invalidParameter("Registered model names cannot contain '/' or ':'.");
  }
  const normalized = posix.normalize(name);
  if (normalized !== name || normalized === "." || normalized.startsWith("..") || normalized.startsWith("/")) {
    throw invalidParameter("Registered model name must not resolve to another name when treated as a path.");
  }
  assertBatchStringLength(name, 256, "Registered model name");
}

function validateRegisteredModelAlias(alias: string, allowReserved = false): void {
  if (!/^[\p{L}\p{N}_-]+$/u.test(alias)) {
    throw invalidParameter("Registered model aliases may contain only letters, numbers, underscores, and dashes.");
  }
  assertBatchStringLength(alias, 255, "Registered model alias");
  if (!allowReserved && (alias.toLowerCase() === "latest" || /^[vV]\d+$/.test(alias))) {
    throw invalidParameter(`Registered model alias '${alias}' is reserved.`);
  }
}

async function ensureModelVersionStageTransitionColumn(database: MlflowDatabase): Promise<void> {
  const existingColumns = database.dialect === "sqlite"
    ? await database.prepare("PRAGMA table_info(model_versions)").all() as Array<{ name: string }>
    : await database.prepare(`
        SELECT column_name AS name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = ?
      `).all("model_versions") as Array<{ name: string }>;
  if (!existingColumns.some((column) => column.name === "last_stage_transition_timestamp")) {
    try {
      await database.exec("ALTER TABLE model_versions ADD COLUMN last_stage_transition_timestamp BIGINT NOT NULL DEFAULT 0");
    } catch (error) {
      if (!isDuplicateColumnError(error)) throw error;
    }
  }
  await database.prepare(`
    UPDATE model_versions
    SET last_stage_transition_timestamp = creation_timestamp
    WHERE last_stage_transition_timestamp = 0
  `).run();
}

async function ensureModelVersionStorageLocationColumn(database: MlflowDatabase): Promise<void> {
  const columns = database.dialect === "sqlite"
    ? await database.prepare("PRAGMA table_info(model_versions)").all() as Array<{ name: string }>
    : await database.prepare(`
        SELECT column_name AS name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = ?
      `).all("model_versions") as Array<{ name: string }>;
  if (columns.some((column) => column.name === "storage_location")) return;
  try {
    await database.exec("ALTER TABLE model_versions ADD COLUMN storage_location TEXT");
  } catch (error) {
    if (!isDuplicateColumnError(error)) throw error;
  }
}

async function ensureRegisteredModelDeploymentJobIdColumn(database: MlflowDatabase): Promise<void> {
  const existingColumns = database.dialect === "sqlite"
    ? await database.prepare("PRAGMA table_info(registered_models)").all() as Array<{ name: string }>
    : await database.prepare(`
        SELECT column_name AS name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = ?
      `).all("registered_models") as Array<{ name: string }>;
  if (existingColumns.some((column) => column.name === "deployment_job_id")) return;
  try {
    await database.exec("ALTER TABLE registered_models ADD COLUMN deployment_job_id TEXT");
  } catch (error) {
    if (!isDuplicateColumnError(error)) throw error;
  }
}

async function ensureWorkspaceTraceArchivalConfigColumn(database: MlflowDatabase): Promise<void> {
  const existingColumns = database.dialect === "sqlite"
    ? await database.prepare("PRAGMA table_info(workspaces)").all() as Array<{ name: string }>
    : await database.prepare(`
        SELECT column_name AS name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = ?
      `).all("workspaces") as Array<{ name: string }>;
  if (existingColumns.some((column) => column.name === "trace_archival_config_json")) return;
  try {
    await database.exec("ALTER TABLE workspaces ADD COLUMN trace_archival_config_json TEXT");
  } catch (error) {
    if (!isDuplicateColumnError(error)) throw error;
  }
}

async function ensureMetricNaNColumn(database: MlflowDatabase): Promise<void> {
  const existingColumns: Array<{ name: string; data_type?: string }> = database.dialect === "sqlite"
    ? await database.prepare("PRAGMA table_info(metrics)").all() as Array<{ name: string }>
    : await database.prepare(`
        SELECT column_name AS name, data_type FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = ?
      `).all("metrics") as Array<{ name: string; data_type: string }>;
  if (!existingColumns.some((column) => column.name === "is_nan")) {
    try {
      await database.exec("ALTER TABLE metrics ADD COLUMN is_nan INTEGER NOT NULL DEFAULT 0");
    } catch (error) {
      if (!isDuplicateColumnError(error)) throw error;
    }
  }
  if (database.dialect === "postgresql" && existingColumns.find((column) => column.name === "value")?.data_type === "real") {
    await database.exec("ALTER TABLE metrics ALTER COLUMN value TYPE DOUBLE PRECISION USING value::double precision");
  }
}

async function ensureRunMetadataColumns(database: MlflowDatabase): Promise<void> {
  const existingColumns = database.dialect === "sqlite"
    ? await database.prepare("PRAGMA table_info(runs)").all() as Array<{ name: string }>
    : await database.prepare(`
        SELECT column_name AS name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = ?
      `).all("runs") as Array<{ name: string }>;
  const columns = new Set(existingColumns.map((column) => column.name));
  const additions = [
    ["source_type", "VARCHAR(500) NOT NULL DEFAULT 'LOCAL'"],
    ["source_name", "VARCHAR(500) NOT NULL DEFAULT ''"],
    ["entry_point_name", "VARCHAR(500) NOT NULL DEFAULT ''"],
    ["deleted_time", "BIGINT"],
    ["source_version", "VARCHAR(500) NOT NULL DEFAULT ''"],
  ] as const;
  for (const [name, declaration] of additions) {
    if (columns.has(name)) continue;
    try {
      await database.exec(`ALTER TABLE runs ADD COLUMN ${name} ${declaration}`);
    } catch (error) {
      if (!isDuplicateColumnError(error)) throw error;
    }
  }
}

async function ensureScorerInvocationRunColumn(database: MlflowDatabase): Promise<void> {
  const columns = database.dialect === "sqlite"
    ? await database.prepare("PRAGMA table_info(scorer_invocation_jobs)").all() as Array<{ name: string }>
    : await database.prepare(
      "SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ?",
    ).all("scorer_invocation_jobs") as Array<{ name: string }>;
  if (columns.some((column) => column.name === "run_id")) return;
  try {
    await database.exec("ALTER TABLE scorer_invocation_jobs ADD COLUMN run_id VARCHAR(64)");
  } catch (error) {
    if (!isDuplicateColumnError(error)) throw error;
  }
}

async function ensureIssueDetectionLeaseColumns(database: MlflowDatabase): Promise<void> {
  const columns = database.dialect === "sqlite"
    ? await database.prepare("PRAGMA table_info(issue_detection_runs)").all() as Array<{ name: string }>
    : await database.prepare(
      "SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ?",
    ).all("issue_detection_runs") as Array<{ name: string }>;
  for (const [name, declaration] of [["owner_id", "VARCHAR(64)"], ["lease_until", "BIGINT"]] as const) {
    if (columns.some((column) => column.name === name)) continue;
    try {
      await database.exec(`ALTER TABLE issue_detection_runs ADD COLUMN ${name} ${declaration}`);
    } catch (error) {
      if (!isDuplicateColumnError(error)) throw error;
    }
  }
}

function isDuplicateColumnError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const value = error as { code?: unknown; errno?: unknown; number?: unknown; message?: unknown };
  return value.code === "42701" || value.code === "ER_DUP_FIELDNAME"
    || value.errno === 1060 || value.number === 2705
    || (typeof value.message === "string" && /duplicate column name|column .* already exists/i.test(value.message));
}

function normalizeWorkspaceName(name: string, allowDefault: boolean): string {
  if (typeof name !== "string" || name.length < 2 || name.length > 63
    || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(name)
    || name.includes("--")) {
    throw invalidParameter("Workspace names must be 2 to 63 characters of lowercase letters, numbers, and single dashes; a dash cannot start or end the name.");
  }
  if (name === "default" && allowDefault) return name;
  if (name === "default" || ["workspaces", "api", "ajax-api", "static-files"].includes(name)) {
    throw invalidParameter(`Workspace name '${name}' is reserved.`);
  }
  return name;
}

function workspaceScopedDatabase(database: MlflowDatabase, workspace: string): MlflowDatabase {
  if (workspace === "default") return database;
  const scope = (sql: string): string => sql
    .replace(/\bworkspace\s*=\s*'default'/gi, `workspace = '${workspace}'`)
    .replace(/\bVALUES\s*\(\s*'default'(?=\s*,)/gi, `VALUES ('${workspace}'`)
    .replace(/\bDEFAULT\s+'default'/gi, `DEFAULT '${workspace}'`);
  return {
    dialect: database.dialect,
    exec: (sql) => database.exec(scope(sql)),
    prepare: (sql) => database.prepare(scope(sql)),
    registerRegexp: () => database.registerRegexp(),
    transaction: (callback) => database.transaction(callback),
    ...(database.dropSchema === undefined ? {} : { dropSchema: () => database.dropSchema!() }),
    close: () => database.close(),
  };
}

function normalizeWorkspaceArtifactRoot(value: string | undefined): string | null {
  if (value === undefined) return null;
  if (value.trim().length === 0 || value !== value.trim()) {
    throw invalidParameter("Workspace default artifact root must be a non-empty URI or path without surrounding whitespace.");
  }
  if (value.startsWith("mlflow-artifacts:")) {
    throw invalidParameter("Workspace artifact roots must be external storage locations or filesystem paths.");
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(value) && !isRemoteArtifactUri(value)) {
    throw invalidParameter("Workspace artifact roots support S3, GCS, or local filesystem locations.");
  }
  return value;
}

function toWorkspace(row: WorkspaceRow): MlflowWorkspace {
  const traceArchivalConfig = readTraceArchivalWorkspaceConfig(row.trace_archival_config_json);
  return {
    name: row.name,
    description: row.description,
    default_artifact_root: row.default_artifact_root,
    ...(traceArchivalConfig === undefined ? {} : { trace_archival_config: traceArchivalConfig }),
    creation_timestamp: row.creation_timestamp,
    last_update_timestamp: row.last_update_timestamp,
  };
}

function assertUtf8ByteLength(value: string, maxLength: number, label: string): void {
  if (Buffer.byteLength(value, "utf8") > maxLength) throw invalidParameter(`${label} must be at most ${maxLength} bytes long.`);
}

function scorerVersionFromRow(row: ScorerVersionRow): MlflowScorerVersion {
  return {
    experiment_id: String(row.experiment_id),
    scorer_name: row.scorer_name,
    scorer_version: row.scorer_version,
    serialized_scorer: row.serialized_scorer,
    creation_time: row.creation_time,
    scorer_id: row.scorer_id,
  };
}

function onlineScoringConfigFromRow(row: OnlineScoringConfigRow): MlflowOnlineScoringConfig {
  return {
    online_scoring_config_id: row.config_id,
    scorer_id: row.scorer_id,
    experiment_id: String(row.experiment_id),
    sample_rate: row.sample_rate,
    ...(row.filter_string === null ? {} : { filter_string: row.filter_string }),
  };
}

function hasGatewayScorerModel(serialized: string): boolean {
  let data: unknown;
  try {
    data = JSON.parse(serialized) as unknown;
  } catch {
    return false;
  }
  for (let depth = 0; depth < 10 && typeof data === "object" && data !== null; depth++) {
    const record = data as Record<string, unknown>;
    for (const key of ["instructions_judge_pydantic_data", "builtin_scorer_pydantic_data", "third_party_scorer_data"]) {
      const judge = record[key];
      if (typeof judge === "object" && judge !== null) {
        const model = (judge as Record<string, unknown>).model;
        return typeof model === "string" && /^gateway:\/[^/\s]+/.test(model);
      }
    }
    const memory = record.memory_augmented_judge_data;
    data = typeof memory === "object" && memory !== null ? (memory as Record<string, unknown>).base_judge : undefined;
  }
  return false;
}

function appendArtifactUri(root: string, path: string): string {
  const scheme = /^([A-Za-z][A-Za-z\d+.-]*:\/{1,3})/.exec(root)?.[1];
  if (scheme === undefined) return `${root.replace(/\/+$/, "")}/${path}`;
  const remainder = root.slice(scheme.length).replace(/\/+$/, "");
  return remainder.length === 0 ? `${scheme}${path}` : `${scheme}${remainder}/${path}`;
}

function canonicalModelVersionStage(stage: string): string {
  const stages: Record<string, string> = {
    none: "None",
    staging: "Staging",
    production: "Production",
    archived: "Archived",
  };
  const key = stage.toLowerCase();
  if (!Object.hasOwn(stages, key)) {
    throw invalidParameter(`Invalid model version stage '${stage}'. Expected None, Staging, Production or Archived.`);
  }
  return stages[key]!;
}

function isUniqueConstraint(error: unknown): boolean {
  if (!(error instanceof Error) || !("code" in error)) return false;
  const code = String(error.code);
  const details = error as Error & { errno?: unknown; number?: unknown };
  return code === "23505" || code === "ER_DUP_ENTRY" || code.startsWith("SQLITE_CONSTRAINT_UNIQUE")
    || details.errno === 1062 || details.number === 2601 || details.number === 2627;
}

function isPrimaryKeyConstraint(error: unknown): boolean {
  if (!(error instanceof Error) || !("code" in error)) return false;
  const code = String(error.code);
  const details = error as Error & { errno?: unknown; number?: unknown };
  return code === "23505" || code === "ER_DUP_ENTRY" || code.startsWith("SQLITE_CONSTRAINT_PRIMARYKEY")
    || details.errno === 1062 || details.number === 2627;
}

function calculateNpmi(
  jointCount: number,
  filter1Count: number,
  filter2Count: number,
  totalCount: number,
): { npmi: number; npmiSmoothed: number } {
  if (totalCount <= 0 || filter1Count === 0 || filter2Count === 0) {
    return { npmi: Number.NaN, npmiSmoothed: Number.NaN };
  }

  const n11 = jointCount;
  const n10 = filter1Count - jointCount;
  const n01 = filter2Count - jointCount;
  const n00 = totalCount - filter1Count - filter2Count + jointCount;
  if (Math.min(n11, n10, n01, n00) < 0) {
    return { npmi: Number.NaN, npmiSmoothed: Number.NaN };
  }

  return {
    npmi: jointCount === 0 ? -1 : calculateNpmiCore(n11, n10, n01, n00, 0),
    npmiSmoothed: calculateNpmiCore(n11, n10, n01, n00, 0.5),
  };
}

function calculateNpmiCore(
  n11: number,
  n10: number,
  n01: number,
  n00: number,
  smoothing: number,
): number {
  const joint = n11 + smoothing;
  const filter1 = n11 + n10 + 2 * smoothing;
  const filter2 = n11 + n01 + 2 * smoothing;
  const total = n11 + n10 + n01 + n00 + 4 * smoothing;
  if (filter1 <= 0 || filter2 <= 0 || joint <= 0) return Number.NaN;
  if (n10 === 0 && n01 === 0 && n00 === 0) return 1;

  const pmi = Math.log(joint) + Math.log(total) - Math.log(filter1) - Math.log(filter2);
  const denominator = Math.log(total) - Math.log(joint);
  return Math.max(-1, Math.min(1, pmi / denominator));
}

function serializeCorrelationNumber(value: number): number | "NaN" {
  return Number.isFinite(value) ? value : "NaN";
}

interface TraceMetricEntityFilter {
  scope: "span" | "assessment";
  key: string;
  value: string;
}

function partitionTraceMetricFilters(
  filters: string[],
  viewType: TraceMetricViewType,
): { traceFilters: string[]; entityFilters: TraceMetricEntityFilter[] } {
  const traceFilters: string[] = [];
  const entityFilters: TraceMetricEntityFilter[] = [];
  for (const expression of filters) {
    const match = /^(trace|span|assessment)\.([a-z_]+)(?:\.([A-Za-z_][A-Za-z0-9_.-]*|`(?:[^`]|``)+`))?\s*=\s*(?:'((?:[^']|'')*)'|"((?:[^"]|"")*)")$/i.exec(expression.trim());
    if (match === null) throw invalidParameter(`Invalid trace metric filter '${expression}'.`);
    const scope = match[1]!.toLowerCase();
    const key = match[2]!.toLowerCase();
    const subkey = match[3];
    if (scope === "trace") {
      if ((key === "status" && subkey !== undefined) ||
        (!["tag", "metadata"].includes(key) && key !== "status") ||
        (["tag", "metadata"].includes(key) && subkey === undefined)) {
        throw invalidParameter(`Invalid trace metric filter field '${expression}'.`);
      }
      traceFilters.push(expression);
      continue;
    }
    if (scope === "span" && viewType !== "SPANS") {
      throw invalidParameter(`Filtering by span is supported only for the SPANS view, not ${viewType}.`);
    }
    if (scope === "assessment" && viewType !== "ASSESSMENTS") {
      throw invalidParameter(`Filtering by assessment is supported only for the ASSESSMENTS view, not ${viewType}.`);
    }
    const supportedKeys = scope === "span" ? ["name", "status", "type"] : ["name", "type"];
    if (!supportedKeys.includes(key) || subkey !== undefined) {
      throw invalidParameter(`Unknown ${scope} metric filter field '${key}'.`);
    }
    entityFilters.push({
      scope: scope as TraceMetricEntityFilter["scope"],
      key,
      value: (match[4] ?? match[5]!).replaceAll(match[4] === undefined ? '""' : "''", match[4] === undefined ? '"' : "'"),
    });
  }
  return { traceFilters, entityFilters };
}

function normalizeTraceMetricTraceFilter(expression: string): string {
  return expression
    .replace(/^\s*trace\.metadata\./i, "metadata.")
    .replace(/^\s*trace\.tag\.(?:mlflow\.traceName|`mlflow\.traceName`)(?=\s*=)/, "trace.name ")
    .replace(/^\s*trace\.tag\./i, "tag.");
}

function matchesTraceMetricEntityFilter(
  filter: TraceMetricEntityFilter,
  entity: Record<string, string>,
): boolean {
  return entity[filter.key] === filter.value;
}

type TraceTokenUsage = NonNullable<ReturnType<typeof parseUsage>>;

interface TraceMetricMetadata {
  caller?: string;
  sessionId?: string;
  usage?: TraceTokenUsage;
}

async function loadTraceMetricMetadata(
  db: MlflowDatabase,
  ids: string[],
  query: NormalizedTraceMetricQuery,
): Promise<Map<string, TraceMetricMetadata>> {
  const keys: string[] = [];
  if (query.dimensions.includes("gateway_caller")) { keys.push("mlflow.gateway.caller"); }
  if (query.metricName === "session_count") { keys.push("mlflow.trace.session", "session.id"); }
  if (isTokenTraceMetric(query.metricName)) { keys.push("mlflow.trace.tokenUsage"); }

  const metadata = new Map<string, TraceMetricMetadata>();
  if (keys.length === 0) { return metadata; }
  const rows = await db.prepare(`
    SELECT trace_id, key, value FROM trace_metadata
    WHERE trace_id IN (${ids.map(() => "?").join(", ")}) AND key IN (${keys.map(() => "?").join(", ")})
  `).all<{ trace_id: string; key: string; value: string }>(...ids, ...keys);
  for (const row of rows) {
    const entry = metadata.get(row.trace_id) ?? {};
    switch (row.key) {
      case "mlflow.gateway.caller": entry.caller = row.value; break;
      case "mlflow.trace.session": entry.sessionId = row.value; break;
      case "session.id": entry.sessionId ??= row.value; break;
      case "mlflow.trace.tokenUsage": {
        const usage = parseUsage(row.value);
        if (usage !== undefined) { entry.usage = usage; }
        break;
      }
    }
    metadata.set(row.trace_id, entry);
  }
  return metadata;
}

async function addTraceMetrics(
  db: MlflowDatabase,
  rows: TraceMetricRow[],
  metadata: Map<string, TraceMetricMetadata>,
  query: NormalizedTraceMetricQuery,
  aggregator: TraceMetricAggregator,
): Promise<void> {
  const sessions = query.metricName === "session_count";
  if (sessions || isTokenTraceMetric(query.metricName)) {
    const field = sessions ? "sessionId" : "usage";
    const missing = rows.map((row) => row.trace_id).filter((id) => metadata.get(id)?.[field] === undefined);
    if (missing.length > 0) {
      await fillTraceMetricMetadata(db, missing, metadata, sessions);
    }
  }

  for (const row of rows) {
    const entry = metadata.get(row.trace_id);
    const dimensions = { trace_name: row.name, trace_status: row.status, gateway_caller: entry?.caller };
    if (sessions) {
      if (entry?.sessionId !== undefined) {
        aggregator.add({ sessionId: entry.sessionId, timestampMs: row.timestamp_ms, dimensions });
      }
      continue;
    }
    let value: number | undefined;
    if (query.metricName === "trace_count") {
      value = 1;
    } else if (query.metricName === "latency") {
      value = row.execution_time_ms;
    } else {
      value = entry?.usage?.[query.metricName as keyof TraceTokenUsage];
    }
    if (value !== undefined) {
      aggregator.add({ value, timestampMs: row.timestamp_ms, dimensions });
    }
  }
}

async function fillTraceMetricMetadata(
  db: MlflowDatabase,
  ids: string[],
  metadata: Map<string, TraceMetricMetadata>,
  sessions: boolean,
): Promise<void> {
  const spans = await db.prepare(`
    SELECT trace_id, span_json FROM trace_spans WHERE trace_id IN (${ids.map(() => "?").join(", ")})
    ORDER BY trace_id, start_time_unix_nano, span_id
  `).all<{ trace_id: string; span_json: string }>(...ids);
  const usageSpans = new Map<string, TraceUsageSpan[]>();
  for (const row of spans) {
    if (sessions && metadata.get(row.trace_id)?.sessionId !== undefined) { continue; }
    const span = JSON.parse(row.span_json) as OtlpSpan;
    if (sessions) {
      const attributes = getSpanAttributeMap(span);
      const sessionId = attributes.get("session.id") ?? attributes.get("gen_ai.conversation.id");
      if (sessionId !== undefined && sessionId.length > 0) {
        metadata.set(row.trace_id, { ...metadata.get(row.trace_id), sessionId });
      }
    } else {
      const values = usageSpans.get(row.trace_id) ?? [];
      values.push(traceUsageSpan(span));
      usageSpans.set(row.trace_id, values);
    }
  }
  for (const [id, values] of usageSpans) {
    const usage = aggregateTraceUsage(values);
    if (usage !== undefined) { metadata.set(id, { ...metadata.get(id), usage }); }
  }
}

async function addSpanMetrics(
  db: MlflowDatabase,
  ids: string[],
  metadata: Map<string, TraceMetricMetadata>,
  query: NormalizedTraceMetricQuery,
  aggregator: TraceMetricAggregator,
  filters: TraceMetricEntityFilter[],
  spanCostMetric: boolean,
): Promise<void> {
  const needsModel = query.dimensions.includes("span_model_name");
  const needsProvider = query.dimensions.includes("span_model_provider");
  const needsJson = spanCostMetric || needsModel || needsProvider;
  const spans = await db.prepare(`
    SELECT trace_id, name, span_type, start_time_unix_nano, end_time_unix_nano, status_code${needsJson ? ", span_json" : ""}
    FROM trace_spans WHERE trace_id IN (${ids.map(() => "?").join(", ")})
    ORDER BY trace_id, start_time_unix_nano, span_id
  `).all<TraceMetricSpanRow>(...ids);
  const emptyAttributes = new Map<string, string>();
  for (const span of spans) {
    let status = "UNSET";
    if (span.status_code === 2) { status = "ERROR"; }
    if (span.status_code === 1) { status = "OK"; }
    const entity: Record<string, string> = { name: span.name, status };
    if (span.span_type !== null) { entity.type = span.span_type; }
    if (!filters.every((filter) => matchesTraceMetricEntityFilter(filter, entity))) { continue; }
    const startTimeMs = Number(BigInt(span.start_time_unix_nano) / 1_000_000n);
    if (spanCostMetric && query.startTimeMs !== undefined && startTimeMs < query.startTimeMs) { continue; }
    if (spanCostMetric && query.endTimeMs !== undefined && startTimeMs > query.endTimeMs) { continue; }
    const attributes = span.span_json === undefined ? emptyAttributes : getSpanAttributeMap(JSON.parse(span.span_json) as OtlpSpan);
    const value = spanMetricValue(query.metricName, span, attributes);
    if (value === undefined) { continue; }
    aggregator.add({
      value,
      timestampMs: startTimeMs,
      dimensions: {
        span_name: span.name,
        span_type: span.span_type ?? undefined,
        span_status: status,
        span_model_name: needsModel ? traceModelName(attributes)?.slice(0, 500) : undefined,
        span_model_provider: needsProvider ? traceModelProvider(attributes)?.slice(0, 500) : undefined,
        gateway_caller: metadata.get(span.trace_id)?.caller,
      },
    });
  }
}

async function addAssessmentMetrics(
  db: MlflowDatabase,
  rows: TraceMetricRow[],
  query: NormalizedTraceMetricQuery,
  aggregator: TraceMetricAggregator,
  filters: TraceMetricEntityFilter[],
): Promise<void> {
  const timestamps = new Map(rows.map((row) => [row.trace_id, row.timestamp_ms]));
  const needsDimension = query.dimensions.includes("assessment_value");
  const needsJson = needsDimension || query.metricName === "assessment_value";
  const assessments = await db.prepare(`
    SELECT trace_id, assessment_name, search_type${needsJson ? ", assessment_json" : ""} FROM trace_assessments
    WHERE valid = 1 AND trace_id IN (${rows.map(() => "?").join(", ")})
    ORDER BY trace_id, create_time, assessment_id
  `).all<{ trace_id: string; assessment_name: string; assessment_json?: string; search_type: string }>(...timestamps.keys());
  for (const row of assessments) {
    const entity = { name: row.assessment_name, type: row.search_type };
    if (!filters.every((filter) => matchesTraceMetricEntityFilter(filter, entity))) { continue; }
    const raw = row.assessment_json === undefined ? undefined : traceAssessmentValue(JSON.parse(row.assessment_json));
    const value = query.metricName === "assessment_count" ? 1 : traceAssessmentAggregate(raw);
    if (value === undefined) { continue; }
    aggregator.add({
      value,
      timestampMs: timestamps.get(row.trace_id)!,
      dimensions: {
        assessment_name: row.assessment_name,
        assessment_value: needsDimension ? traceMetricDimensionValue(raw, row.search_type === "feedback") : undefined,
      },
    });
  }
}

function isTokenTraceMetric(metricName: string): boolean {
  return ["input_tokens", "output_tokens", "total_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"].includes(metricName);
}

function traceUsageSpan(span: OtlpSpan): TraceUsageSpan {
  return {
    id: span.spanId,
    ...(span.parentSpanId === undefined ? {} : { parentId: span.parentSpanId }),
    attributes: getSpanAttributeMap(span),
  };
}

function spanMetricValue(
  metricName: string,
  span: TraceMetricSpanRow,
  attributes: Map<string, string>,
): number | undefined {
  if (metricName === "span_count") return 1;
  if (metricName === "latency") {
    const duration = BigInt(span.end_time_unix_nano) - BigInt(span.start_time_unix_nano);
    return Number(duration / 1_000_000n);
  }
  const costs = parseJsonRecord(attributes.get("mlflow.llm.cost"));
  const property = ({ input_cost: "input_cost", output_cost: "output_cost", total_cost: "total_cost" } as Record<string, string>)[metricName];
  return property === undefined ? undefined : firstNumber(costs, [property]);
}

function traceAssessmentValue(assessment: Record<string, unknown>): unknown {
  const value = assessment.feedback ?? assessment.expectation;
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return (value as Record<string, unknown>).value ?? null;
  }
  return assessment.issue;
}

function traceAssessmentAggregate(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "yes") return 1;
    if (normalized === "no") return 0;
  }
  return undefined;
}

function traceMetricDimensionValue(value: unknown, feedback: boolean): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "number" && Number.isInteger(value)) return String(value) + ".0";
  return formatAssessmentJson(value, feedback);
}

function formatAssessmentJson(value: unknown, floatNumbers: boolean): string | undefined {
  if (typeof value === "number" && floatNumbers && Number.isInteger(value)) return String(value) + ".0";
  if (Array.isArray(value)) return "[" + value.map((item) => formatAssessmentJson(item, floatNumbers) ?? "null").join(", ") + "]";
  if (typeof value === "object" && value !== null) {
    return "{" + Object.entries(value).map(([key, item]) =>
      (formatAssessmentJson(key, false) ?? '""') + ": " + (formatAssessmentJson(item, floatNumbers) ?? "null")
    ).join(", ") + "}";
  }
  return JSON.stringify(value)?.replace(/[\u007f-\uffff]/g, (character) =>
    "\\u" + character.charCodeAt(0).toString(16).padStart(4, "0")
  );
}

function firstAttribute(attributes: Map<string, string>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = telemetryString(attributes.get(key));
    if (value !== undefined && value.length > 0) return value;
  }
  return undefined;
}

function traceModelName(attributes: Map<string, string>): string | undefined {
  const named = firstAttribute(attributes, ["mlflow.llm.model", "llm.response.model_name", "llm.model_name", "llm.request.model_name", "gen_ai.response.model", "gen_ai.request.model"]);
  if (named !== undefined) return named;
  for (const key of ["mlflow.spanInputs", "mlflow.spanOutputs"]) {
    const model = parseJsonRecord(attributes.get(key)).model;
    if (typeof model === "string" && model.length > 0) return model;
  }
  return undefined;
}

function traceModelProvider(attributes: Map<string, string>): string | undefined {
  return firstAttribute(attributes, ["mlflow.llm.provider", "llm.provider", "gen_ai.provider.name", "gen_ai.system"]);
}

function firstNumber(record: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim().length > 0 && Number.isFinite(Number(value))) return Number(value);
  }
  return undefined;
}

function parseJsonRecord(value: string | undefined): Record<string, unknown> {
  if (value === undefined) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

function normalizeMcpServerJson(value: unknown): Record<string, unknown> {
  const serverJson = normalizeMcpJsonObject(value, "server_json");
  if (typeof serverJson.name !== "string" || serverJson.name.length === 0) {
    throw invalidParameter("server_json must contain a non-empty 'name' string.");
  }
  if (typeof serverJson.version !== "string" || serverJson.version.length === 0) {
    throw invalidParameter("server_json must contain a non-empty 'version' string.");
  }
  if (serverJson.icons !== undefined) serverJson.icons = normalizeMcpIcons(serverJson.icons, "server_json.icons");
  return serverJson;
}

function normalizeMcpIcons(value: unknown, field: string): MlflowMcpIcon[] | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) throw invalidParameter(`'${field}' must be an array of icons or null.`);
  return value.map((item, index) => {
    const icon = normalizeMcpJsonObject(item, `Each ${field} entry must be an object.`);
    const src = normalizeMcpRegistryIdentifier(icon.src, `${field}[${index}].src`, 2048);
    const normalized: MlflowMcpIcon = { src };
    if (icon.sizes !== undefined && icon.sizes !== null) {
      if (!Array.isArray(icon.sizes) || icon.sizes.some((size) => typeof size !== "string" || size.length === 0)) {
        throw invalidParameter(`'${field}[${index}].sizes' must be an array of non-empty strings.`);
      }
      normalized.sizes = [...icon.sizes] as string[];
    }
    if (icon.mimeType !== undefined && icon.mimeType !== null) {
      normalized.mimeType = normalizeMcpRegistryIdentifier(icon.mimeType, `${field}[${index}].mimeType`, 256);
    }
    if (icon.theme !== undefined && icon.theme !== null) {
      const theme = normalizeMcpRegistryIdentifier(icon.theme, `${field}[${index}].theme`, 32);
      if (theme !== "light" && theme !== "dark") {
        throw invalidParameter(`'${field}[${index}].theme' must be 'light' or 'dark'.`);
      }
      normalized.theme = theme;
    }
    return normalized;
  });
}

function resolveMcpServerIcons(
  serverIcons: MlflowMcpIcon[] | null,
  versionIcons: MlflowMcpIcon[] | null,
): MlflowMcpIcon[] | null {
  if (serverIcons !== null && serverIcons.length === 0) return [];
  const resolved: MlflowMcpIcon[] = [];
  const serverThemes = new Set<string | undefined>();
  for (const icon of serverIcons ?? []) {
    serverThemes.add(icon.theme);
    resolved.push({ ...icon, source: "server" });
  }
  for (const icon of versionIcons ?? []) {
    if (!serverThemes.has(icon.theme)) resolved.push({ ...icon, source: "version" });
  }
  return resolved.length === 0 ? null : resolved;
}

function normalizeMcpTools(value: unknown, field: string): MlflowMcpTool[] {
  if (!Array.isArray(value)) throw invalidParameter(`'${field}' must be an array.`);
  return value.map((item, index) => {
    const tool = normalizeMcpJsonObject(item, `Each ${field} entry must be an object.`);
    const normalized: MlflowMcpTool = {
      name: normalizeMcpRegistryIdentifier(tool.name, `${field}[${index}].name`, 256),
    };
    for (const key of ["title", "description"] as const) {
      const entry = tool[key];
      if (entry !== undefined && entry !== null) {
        normalized[key] = normalizeMcpRegistryIdentifier(entry, `${field}[${index}].${key}`, key === "title" ? 256 : 5000);
      }
    }
    for (const key of ["inputSchema", "outputSchema", "annotations", "execution"] as const) {
      const entry = tool[key];
      if (entry !== undefined && entry !== null) normalized[key] = normalizeMcpJsonObject(entry, `'${field}[${index}].${key}' must be an object.`);
    }
    if (tool.icons !== undefined && tool.icons !== null) {
      const icons = normalizeMcpIcons(tool.icons, `${field}[${index}].icons`);
      if (icons !== null) normalized.icons = icons;
    }
    return normalized;
  });
}

function normalizeMcpConnectOptions(value: unknown): Record<string, { hidden?: boolean }> {
  const options = normalizeMcpJsonObject(value, "'connect_options' must be an object.");
  const normalized: Record<string, { hidden?: boolean }> = {};
  for (const [key, rawSettings] of Object.entries(options)) {
    const settings = normalizeMcpJsonObject(rawSettings, `Connect option '${key}' must be an object.`);
    if (settings.hidden !== undefined && typeof settings.hidden !== "boolean") {
      throw invalidParameter(`Connect option '${key}'.hidden must be a boolean.`);
    }
    normalized[normalizeMcpRegistryIdentifier(key, "connect option name", 256)] = {
      hidden: settings.hidden === undefined ? false : settings.hidden,
    };
  }
  return normalized;
}

function normalizeMcpJsonObject(value: unknown, message: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalidParameter(message);
  return { ...(value as Record<string, unknown>) };
}

function parseMcpJsonRecord(value: string, field: string): Record<string, unknown> {
  return normalizeMcpJsonObject(parseMcpJsonValue(value, field), `Stored MCP ${field} must be an object.`);
}

function parseMcpJsonValue(value: string, field: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new MlflowServiceError("INTERNAL_ERROR", 500, `Stored MCP ${field} contains invalid JSON.`);
  }
}

function normalizeMcpNullableString(value: unknown, field: string, maxLength: number): string | null {
  if (value === undefined || value === null) return null;
  return normalizeMcpRegistryIdentifier(value, field, maxLength, true);
}

function normalizeMcpRegistryIdentifier(value: unknown, field: string, maxLength: number, allowEmpty = false): string {
  if (typeof value !== "string" || (!allowEmpty && value.length === 0)) {
    throw invalidParameter(`'${field}' must be ${allowEmpty ? "a string" : "a non-empty string"}.`);
  }
  if (value.length > maxLength) throw invalidParameter(`'${field}' must be at most ${maxLength} characters.`);
  return value;
}

function artifactUriIsWithinRoot(source: string, root: string): boolean {
  const sourceLocation = mlflowArtifactUriLocation(source);
  const rootLocation = mlflowArtifactUriLocation(root);
  if (sourceLocation === undefined || rootLocation === undefined
    || sourceLocation.protocol !== rootLocation.protocol
    || sourceLocation.host !== rootLocation.host
    || rootLocation.segments.length === 0
    || sourceLocation.segments.length < rootLocation.segments.length) {
    return false;
  }
  return rootLocation.segments.every((segment, index) => sourceLocation.segments[index] === segment);
}

function mlflowArtifactUriLocation(value: string): { protocol: string; host: string; segments: string[] } | undefined {
  let uri: URL;
  try {
    uri = new URL(value);
  } catch {
    return undefined;
  }
  if (uri.protocol !== "mlflow-artifacts:" || uri.hostname.length > 0 || uri.username.length > 0
    || uri.password.length > 0 || uri.search.length > 0 || uri.hash.length > 0) {
    return undefined;
  }
  const rawPath = value.slice(value.indexOf(":") + 1);
  if (!rawPath.startsWith("/") || rawPath.startsWith("//")) return undefined;
  const segments: string[] = [];
  try {
    for (const segment of rawPath.split("/")) {
      if (segment.length === 0) continue;
      const decoded = decodeURIComponent(segment);
      if (decoded === "." || decoded === ".." || decoded.includes("/") || decoded.includes("\\") || decoded.includes("\0")) {
        return undefined;
      }
      segments.push(decoded);
    }
  } catch {
    return undefined;
  }
  return { protocol: uri.protocol, host: uri.host.toLowerCase(), segments };
}

function localArtifactPathWithinRoot(source: string, root: string): string | undefined {
  const sourcePath = localArtifactSourcePath(source);
  const rootPath = localArtifactSourcePath(root);
  if (sourcePath === undefined || rootPath === undefined) return undefined;
  const resolvedRoot = resolve(rootPath);
  const relativePath = relative(resolvedRoot, resolve(sourcePath));
  if (relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) return undefined;
  return relativePath.split(sep).join("/");
}

function localArtifactSourcePath(value: string): string | undefined {
  if (value.startsWith("file:")) {
    let uri: URL;
    try {
      uri = new URL(value);
    } catch {
      return undefined;
    }
    if (uri.protocol !== "file:" || uri.hostname.length > 0 || uri.username.length > 0
      || uri.password.length > 0 || uri.search.length > 0 || uri.hash.length > 0) {
      return undefined;
    }
    try {
      return fileURLToPath(uri);
    } catch {
      return undefined;
    }
  }
  return isAbsolute(value) ? resolve(value) : undefined;
}

function chunks<T>(values: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) result.push(values.slice(index, index + size));
  return result;
}

function decodeArtifactUriSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw invalidParameter("Artifact URI contains an invalid encoded path segment.");
  }
}

function decodeArtifactUriPath(value: string): string {
  return value.split("/").map(decodeArtifactUriSegment).join("/");
}

async function writeArtifactStream(
  store: MlflowArtifactStore,
  rootKey: string,
  artifactPath: string,
  source: Readable,
): Promise<void> {
  if (store.writeStream !== undefined) {
    await store.writeStream(rootKey, artifactPath, source);
    return;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of source) chunks.push(Buffer.from(chunk));
  await store.write(rootKey, artifactPath, Buffer.concat(chunks));
}

function closeArtifactRepositoryAfterStream(repository: MlflowArtifactStore, stream: Readable): void {
  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    if (repository.close !== undefined) void repository.close().catch(() => undefined);
  };
  stream.once("end", close);
  stream.once("error", close);
  stream.once("close", close);
}

