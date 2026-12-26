import { createWriteStream, openAsBlob } from "node:fs";
import { randomUUID } from "node:crypto";
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { Buffer } from "node:buffer";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { clearActiveModel as clearActiveModelContext, getActiveModelId, setActiveModel as setActiveModelContext, withActiveModelContext } from "./active-model.js";
import {
  endActiveRunContext,
  enterActiveRunContext,
  getActiveRunContext,
  getActiveRunId,
  recordLastActiveRun,
  setActiveRunContextId,
  withActiveRunContext,
  type ActiveRunContext,
} from "./active-run.js";
import { MlflowGcsArtifactRepository, parseMlflowGcsArtifactUri } from "./gcs-artifacts.js";
import { MlflowS3ArtifactRepository, parseMlflowS3ArtifactUri } from "./s3-artifacts.js";
import { formatMlflowAzureArtifactUri, MlflowAzureArtifactRepository, parseMlflowAzureArtifactUri } from "./azure-artifacts.js";
import { evaluateMlflow, evaluateMlflowTraces } from "./evaluation.js";
import { MlflowError } from "./errors.js";
import { MlflowTransport } from "./http.js";
import { parseMlflowJson, serializeMlflowJson } from "./mlflow-json.js";
import { parseMlflowTraceData } from "./otlp.js";
import { patchMlflowModelFile, prepareMlflowInputExample, serializeMlflowSignature } from "./model-metadata.js";
import { MlflowPromptVersion } from "./prompt.js";
import { tracedAnthropic, type AnthropicTracingOptions } from "./anthropic.js";
import { tracedOpenAI, type OpenAITracingOptions } from "./openai.js";
import { traceMlflow } from "./tracing.js";
import { decodeTraceFromRest, decodeTraceInfoFromRest } from "./trace-wire.js";
import { parseSkillUri, pullSkillContent } from "./skill-pull.js";
import { appendMlflowUriPath } from "./artifact-uri.js";
import { parseDocument } from "yaml";
import { updateModelPipRequirementsFiles } from "./model-requirements.js";
import type { MlflowModelPipRequirementsOperation } from "./model-requirements.js";
import { startSystemMetricsMonitor, type SystemMetricsMonitor } from "./system-metrics.js";
import {
  mergeMlflowTableRows,
  normalizeMlflowTableData,
  parseMlflowJsonTable,
  parseMlflowParquetTable,
  serializeMlflowDictionary,
  serializeMlflowJsonTable,
  serializeMlflowParquetTable,
} from "./table-artifacts.js";
import type {
  BulkRegisterMlflowSkillsOptions,
  CreateExperimentOptions,
  CreateMlflowSkillOptions,
  CreateMlflowSkillVersionOptions,
  UploadMlflowSkillArchiveOptions,
  PullMlflowSkillOptions,
  CreateEvaluationDatasetOptions,
  CreateLabelSchemaOptions,
  CreateMlflowIssueOptions,
  CreateMlflowMcpAccessEndpointOptions,
  CreateMlflowMcpServerOptions,
  CreateMlflowMcpServerVersionOptions,
  CreateMlflowReviewQueueOptions,
  CreateMlflowWebhookOptions,
  CreateMlflowWorkspaceOptions,
  CreateMlflowWorkspaceAccessTokenOptions,
  CreateMlflowGatewayEndpointOptions,
  CreateMlflowGatewayGuardrailOptions,
  CreateMlflowGatewayBudgetPolicyOptions,
  CreateMlflowGatewayModelDefinitionOptions,
  CreateMlflowGatewaySecretOptions,
  ListMlflowGatewayBudgetPoliciesOptions,
  ListMlflowGatewayGuardrailsOptions,
  CreateMlflowPromptOptimizationJobOptions,
  AddMlflowReviewQueueItemsOptions,
  ListMlflowReviewQueueItemsOptions,
  ListMlflowReviewQueuesOptions,
  ListMlflowWebhooksOptions,
  DetectMlflowIssuesOptions,
  EndRunStatus,
  CreateMlflowIssueDetectionScheduleOptions,
  UpdateMlflowIssueDetectionScheduleOptions,
  CreateModelVersionOptions,
  RegisterModelOptions,
  CreateRegisteredModelOptions,
  CreateRunOptions,
  CreateLoggedModelOptions,
  CreateExternalModelOptions,
  ActiveModelSelection,
  DeleteTracesOptions,
  DatasetSummary,
  EndTraceV2Options,
  Experiment,
  FileInfo,
  ListScorersOptions,
  ListLabelSchemasOptions,
  LogBatchData,
  LogImageOptions,
  LogMlflowTypeScriptModelOptions,
  MlflowEvaluateOptions,
  MlflowEvaluateDatasetOptions,
  MlflowEvaluateTracesOptions,
  MlflowEvaluationResult,
  MlflowTraceEvaluationRowResult,
  MlflowImageData,
  LogMetricOptions,
  LogRunInputsOptions,
  LoadMlflowTableOptions,
  LoggedModel,
  LoggedModelStatus,
  LogMlflowModelOptions,
  MultipartArtifactUploadOptions,
  MultipartUploadCredential,
  MultipartUploadPart,
  UpdateLoggedModelMetadataOptions,
  Metric,
  MetricHistoryOptions,
  MetricHistoryBulkOptions,
  MetricHistoryBulkIntervalOptions,
  MlflowArtifactStream,
  QueryTraceMetricsOptions,
  MetricWithRunId,
  MlflowEvaluationDataset,
  MlflowEvaluationDatasetRecord,
  MlflowEvaluationDatasetRecordInput,
  MlflowIssue,
  MlflowMcpAccessEndpoint,
  MlflowSkill,
  MlflowSkillVersion,
  MlflowMcpServer,
  MlflowMcpServerVersion,
  MlflowIssueDetectionRun,
  MlflowIssueDetectionSchedule,
  MlflowIssuePage,
  MlflowPresignedArtifactDownloadUrlResponse,
  MlflowPresignedArtifactUrlResponse,
  MlflowTableData,
  MlflowTableRows,
  MlflowServerInfo,
  MlflowLabelSchema,
  MlflowReviewQueue,
  MlflowReviewQueueItem,
  MlflowLoggedModelMetadata,
  MlflowPrompt,
  MlflowPromptOptimizationJob,
  MlflowPromptTemplate,
  MlflowPromptVersionData,
  PromptVersionReference,
  MlflowTrace,
  MlflowWebhook,
  MlflowWebhookEventInput,
  MlflowWebhookTestResult,
  MlflowAuthUser,
  MlflowAuthPermission,
  MlflowAuthDirectPermission,
  MlflowAuthRole,
  MlflowAuthRoleAssignment,
  MlflowAuthRolePermission,
  MlflowWorkspace,
  MlflowWorkspaceAccessToken,
  MlflowWorkspaceAccessTokenWithSecret,
  MlflowGatewayEndpoint,
  MlflowGatewayBudgetPolicy,
  MlflowGatewayBudgetWindow,
  MlflowGatewayGuardrail,
  MlflowGatewayGuardrailConfig,
  MlflowGatewayEndpointBinding,
  MlflowGatewayModelConfig,
  MlflowGatewayModelDefinition,
  MlflowGatewayModelInfo,
  MlflowGatewayProviderConfigResponse,
  MlflowGatewaySecretsConfig,
  MlflowJob,
  InvokeMlflowScorerOptions,
  MlflowScorerInvocationJob,
  InvokeMlflowGenaiEvaluationOptions,
  MlflowGenaiEvaluationJob,
  InvokeMlflowIssueDetectionOptions,
  MlflowIssueDetectionJob,
  MlflowGatewaySecret,
  ListMlflowGatewayEndpointBindingsOptions,
  MlflowTraceContext,
  MlflowTraceOptions,
  StartTraceV2Options,
  StartTraceV3Options,
  MlflowScorerVersion,
  MlflowOnlineScoringConfig,
  ModelOutput,
  NewTraceAssessment,
  ModelVersion,
  Page,
  Param,
  RegisteredModel,
  Run,
  RunInfo,
  RunTag,
  SearchExperimentsOptions,
  SetExperimentOptions,
  SearchEvaluationDatasetsOptions,
  SearchMlflowIssuesOptions,
  SearchMlflowMcpAccessEndpointsOptions,
  SearchMlflowMcpRegistryOptions,
  SearchMlflowSkillsOptions,
  GetEvaluationDatasetOptions,
  GetEvaluationDatasetRecordsOptions,
  SearchModelVersionsOptions,
  SearchLoggedModelsOptions,
  SearchPromptVersionsOptions,
  SearchPromptsOptions,
  SearchRegisteredModelsOptions,
  SearchRunsOptions,
  SearchTracesOptions,
  StartRunOptions,
  TraceInfoV3,
  TraceInfoV2,
  TraceFilterCorrelationResult,
  TraceMetricDataPoint,
  TraceAssessment,
  UpdateRunOptions,
  WithRunOptions,
  UpdateLabelSchemaOptions,
  UpdateMlflowIssueOptions,
  UpdateMlflowReviewQueueOptions,
  UpdateMlflowWebhookOptions,
  UpdateMlflowGatewayEndpointOptions,
  UpdateMlflowGatewayGuardrailConfigOptions,
  UpdateMlflowGatewayBudgetPolicyOptions,
  UpdateMlflowGatewayModelDefinitionOptions,
  UpdateMlflowGatewaySecretOptions,
  UpdateMlflowWorkspaceOptions,
  ListMlflowGatewayResourcesOptions,
  UpdateMlflowMcpAccessEndpointOptions,
  UpdateMlflowMcpServerOptions,
  UpdateMlflowMcpServerVersionOptions,
  UpdateMlflowSkillOptions,
  UpdateMlflowSkillVersionOptions,
  SetMlflowReviewQueueItemStatusOptions,
  RegisterPromptOptions,
} from "./types.js";
import type { MlflowClientOptions } from "./types.js";

interface ExperimentResponse {
  experiment: Experiment;
}

interface LabelSchemaResponse {
  label_schema: MlflowLabelSchema;
}

interface LabelSchemasResponse {
  label_schemas: MlflowLabelSchema[];
  next_page_token?: string;
}

interface ReviewQueueResponse {
  review_queue: MlflowReviewQueue;
}

interface ReviewQueuesResponse {
  review_queues: MlflowReviewQueue[];
  next_page_token?: string;
}

interface ReviewQueueItemsResponse {
  items: MlflowReviewQueueItem[];
  next_page_token?: string;
}

interface ReviewQueueItemResponse {
  item: MlflowReviewQueueItem;
}

interface IssueResponse {
  issue: MlflowIssue;
}

interface IssuesResponse {
  issues: MlflowIssue[];
  next_page_token?: string;
  total_count?: number;
}

interface IssueDetectionRunResponse {
  issue_detection_run: MlflowIssueDetectionRun;
}

interface IssueDetectionScheduleResponse {
  schedule: MlflowIssueDetectionSchedule;
}

interface IssueDetectionSchedulesResponse {
  schedules: MlflowIssueDetectionSchedule[];
}

interface ExperimentIdResponse {
  experiment_id: string;
}

interface ExperimentsResponse {
  experiments: Experiment[];
  next_page_token?: string;
}

interface DatasetSummariesResponse {
  dataset_summaries: DatasetSummary[];
}

interface RunResponse {
  run: Run;
}

interface RunInfoResponse {
  run_info: RunInfo;
}

interface RunsResponse {
  runs: Run[];
  next_page_token?: string;
}

interface MetricHistoryResponse {
  metrics: Metric[];
  next_page_token?: string;
}

interface MetricHistoryBulkResponse {
  metrics: MetricWithRunId[];
}

interface MetricHistoryBulkIntervalResponse extends MetricHistoryBulkResponse {}

interface TraceMetricQueryResponse {
  data_points: TraceMetricDataPoint[];
  next_page_token?: string;
}

interface TracesResponse {
  traces: TraceInfoV3[];
  next_page_token?: string;
}

interface TraceInfoResponse {
  trace: { trace_info: TraceInfoV3; spans: [] };
}

interface TraceInfoV2Response {
  trace_info: TraceInfoV2;
}

interface TraceResponse {
  trace: MlflowTrace;
}

interface BatchTracesResponse {
  traces: MlflowTrace[];
}

interface BatchTraceInfosResponse {
  trace_infos: TraceInfoV3[];
}

interface ArtifactsResponse {
  root_uri?: string;
  files: FileInfo[];
  next_page_token?: string;
}

interface MultipartUploadResponse {
  upload_id: string;
  credentials: MultipartUploadCredential[];
}

interface RegisterScorerResponse {
  version: number;
  scorer_id: string;
  experiment_id: string;
  name: string;
  serialized_scorer: string;
  creation_time: number;
}

interface ScorersResponse {
  scorers: MlflowScorerVersion[];
}

interface ScorerResponse {
  scorer: MlflowScorerVersion;
}

interface EvaluationDatasetResponse {
  dataset: unknown;
}

interface EvaluationDatasetsResponse {
  datasets: unknown[];
  next_page_token?: string;
}

interface EvaluationDatasetRecordsResponse {
  records: string | unknown[];
  next_page_token?: string;
}

interface PromptVersionResponse {
  prompt_version: MlflowPromptVersionData;
}

interface PromptInfoResponse {
  prompt: MlflowPrompt;
}

interface PromptVersionsResponse {
  prompt_versions: MlflowPromptVersionData[];
  next_page_token?: string;
}

interface PromptsResponse {
  prompts: MlflowPrompt[];
  next_page_token?: string;
}

interface PromptCacheEntry {
  name: string;
  expiresAt: number;
  value: MlflowPromptVersion;
}

interface RegisteredModelResponse {
  registered_model: RegisteredModel;
}

interface RegisteredModelsResponse {
  registered_models: RegisteredModel[];
  next_page_token?: string;
}

interface ModelVersionResponse {
  model_version: ModelVersion;
}

interface ModelVersionsResponse {
  model_versions: ModelVersion[];
  next_page_token?: string;
}

interface WebhookResponse {
  webhook: MlflowWebhook;
}

interface WebhooksResponse {
  webhooks: MlflowWebhook[];
  next_page_token?: string;
}

interface WebhookTestResponse {
  result: MlflowWebhookTestResult;
}

interface GatewaySecretResponse {
  secret: MlflowGatewaySecret;
}

interface GatewaySecretsResponse {
  secrets: MlflowGatewaySecret[];
}

interface GatewayModelDefinitionResponse {
  model_definition: MlflowGatewayModelDefinition;
}

interface GatewayModelDefinitionsResponse {
  model_definitions: MlflowGatewayModelDefinition[];
}

interface GatewayEndpointResponse {
  endpoint: MlflowGatewayEndpoint;
}

interface GatewayEndpointsResponse {
  endpoints: MlflowGatewayEndpoint[];
}

interface GatewayBudgetPolicyResponse {
  budget_policy: MlflowGatewayBudgetPolicy;
}

interface GatewayBudgetPoliciesResponse {
  budget_policies: MlflowGatewayBudgetPolicy[];
  next_page_token?: string;
}

interface GatewayBudgetWindowsResponse {
  windows: MlflowGatewayBudgetWindow[];
}

interface GatewayGuardrailResponse {
  guardrail: MlflowGatewayGuardrail;
}

interface GatewayGuardrailsResponse {
  guardrails: MlflowGatewayGuardrail[];
  next_page_token?: string;
}

interface GatewayGuardrailConfigsResponse {
  configs: MlflowGatewayGuardrailConfig[];
}

interface LoggedModelResponse {
  model: LoggedModel;
}

interface LoggedModelsResponse {
  models: LoggedModel[];
  next_page_token?: string;
}

export type { MlflowClientOptions } from "./types.js";

export class MlflowClient {
  private readonly http: MlflowTransport;
  private readonly promptCache = new Map<string, PromptCacheEntry>();
  private readonly activeRunMonitors = new Map<ActiveRunContext, SystemMetricsMonitor>();
  private activeExperimentId: string | undefined;

  constructor(options: MlflowClientOptions) {
    this.http = new MlflowTransport(options);
  }

  async getServerInfo(): Promise<MlflowServerInfo> {
    return await this.get<MlflowServerInfo>("api/3.0/mlflow/server-info", {});
  }

  async listWorkspaces(): Promise<MlflowWorkspace[]> {
    const response = await this.get<{ workspaces: MlflowWorkspace[] }>("api/3.0/mlflow/workspaces", {});
    return response.workspaces;
  }

  async getWorkspace(name: string): Promise<MlflowWorkspace> {
    const response = await this.get<{ workspace: MlflowWorkspace }>(
      `api/3.0/mlflow/workspaces/${encodeURIComponent(name)}`,
      {},
    );
    return response.workspace;
  }

  async createWorkspace(options: CreateMlflowWorkspaceOptions): Promise<MlflowWorkspace> {
    const response = await this.post<{ workspace: MlflowWorkspace }>("api/3.0/mlflow/workspaces", {
      name: options.name,
      description: options.description,
      default_artifact_root: options.defaultArtifactRoot,
      trace_archival_config: options.traceArchivalConfig,
    });
    return response.workspace;
  }

  async updateWorkspace(name: string, options: UpdateMlflowWorkspaceOptions): Promise<MlflowWorkspace> {
    const response = await this.http.requestJson<{ workspace: MlflowWorkspace }>(
      `api/3.0/mlflow/workspaces/${encodeURIComponent(name)}`,
      {
        method: "PATCH",
        body: {
          description: options.description,
          default_artifact_root: options.defaultArtifactRoot,
          trace_archival_config: options.traceArchivalConfig,
        },
      },
    );
    return response.workspace;
  }

  async deleteWorkspace(name: string): Promise<void> {
    await this.http.requestJson<void>(`api/3.0/mlflow/workspaces/${encodeURIComponent(name)}`, { method: "DELETE" });
  }

  async createWorkspaceAccessToken(
    workspaceName: string,
    options: CreateMlflowWorkspaceAccessTokenOptions,
  ): Promise<MlflowWorkspaceAccessTokenWithSecret> {
    const response = await this.post<{ access_token: MlflowWorkspaceAccessTokenWithSecret }>(
      `api/3.0/mlflow/workspaces/${encodeURIComponent(workspaceName)}/access-tokens`,
      { name: options.name, role: options.role },
    );
    return response.access_token;
  }

  async listWorkspaceAccessTokens(workspaceName: string): Promise<MlflowWorkspaceAccessToken[]> {
    const response = await this.get<{ access_tokens: MlflowWorkspaceAccessToken[] }>(
      `api/3.0/mlflow/workspaces/${encodeURIComponent(workspaceName)}/access-tokens`,
      {},
    );
    return response.access_tokens;
  }

  async deleteWorkspaceAccessToken(workspaceName: string, tokenId: string): Promise<void> {
    await this.http.requestJson<void>(
      `api/3.0/mlflow/workspaces/${encodeURIComponent(workspaceName)}/access-tokens/${encodeURIComponent(tokenId)}`,
      { method: "DELETE" },
    );
  }

  async createAuthUser(username: string, password: string): Promise<MlflowAuthUser> {
    const response = await this.post<{ user: MlflowAuthUser }>("api/2.0/mlflow/users/create", { username, password });
    return response.user;
  }

  async getAuthUser(username: string): Promise<MlflowAuthUser> {
    const response = await this.get<{ user: MlflowAuthUser }>("api/2.0/mlflow/users/get", { username });
    return response.user;
  }

  async listAuthUsers(): Promise<MlflowAuthUser[]> {
    const response = await this.get<{ users: MlflowAuthUser[] }>("api/2.0/mlflow/users/list", {});
    return response.users;
  }

  async getCurrentAuthUser(): Promise<MlflowAuthUser> {
    const response = await this.get<{ user: MlflowAuthUser }>("api/2.0/mlflow/users/current", {});
    return response.user;
  }

  async updateAuthUserPassword(username: string, password: string): Promise<void> {
    await this.patch("api/2.0/mlflow/users/update-password", { username, password });
  }

  async updateAuthUserAdmin(username: string, isAdmin: boolean): Promise<void> {
    await this.patch("api/2.0/mlflow/users/update-admin", { username, is_admin: isAdmin });
  }

  async deleteAuthUser(username: string): Promise<void> {
    await this.delete("api/2.0/mlflow/users/delete", { username });
  }

  async createAuthRole(name: string, workspace = "default", description = ""): Promise<MlflowAuthRole> {
    const response = await this.post<{ role: MlflowAuthRole }>("api/3.0/mlflow/roles/create", { name, workspace, description });
    return response.role;
  }

  async getAuthRole(roleId: number): Promise<MlflowAuthRole> {
    const response = await this.get<{ role: MlflowAuthRole }>("api/3.0/mlflow/roles/get", { role_id: roleId });
    return response.role;
  }

  async listAuthRoles(workspace?: string): Promise<MlflowAuthRole[]> {
    const response = await this.get<{ roles: MlflowAuthRole[] }>(
      "api/3.0/mlflow/roles/list",
      workspace === undefined ? {} : { workspace },
    );
    return response.roles;
  }

  async updateAuthRole(roleId: number, description: string): Promise<MlflowAuthRole> {
    const response = await this.patch<{ role: MlflowAuthRole }>("api/3.0/mlflow/roles/update", {
      role_id: roleId,
      description,
    });
    return response.role;
  }

  async deleteAuthRole(roleId: number): Promise<void> {
    await this.delete("api/3.0/mlflow/roles/delete", { role_id: roleId });
  }

  async assignAuthRole(username: string, roleId: number, workspace?: string): Promise<MlflowAuthRoleAssignment> {
    const response = await this.post<{ assignment: MlflowAuthRoleAssignment }>("api/3.0/mlflow/roles/assign", {
      username,
      role_id: roleId,
      ...(workspace === undefined ? {} : { workspace }),
    });
    return response.assignment;
  }

  async unassignAuthRole(username: string, roleId: number): Promise<void> {
    await this.delete("api/3.0/mlflow/roles/unassign", { username, role_id: roleId });
  }

  async addAuthRolePermission(
    roleId: number,
    resourceType: string,
    resourcePattern: string,
    permission: MlflowAuthPermission,
  ): Promise<MlflowAuthRolePermission> {
    const response = await this.post<{ role_permission: MlflowAuthRolePermission }>("api/3.0/mlflow/roles/permissions/add", {
      role_id: roleId,
      resource_type: resourceType,
      resource_pattern: resourcePattern,
      permission,
    });
    return response.role_permission;
  }

  async listAuthRolePermissions(roleId: number): Promise<MlflowAuthRolePermission[]> {
    const response = await this.get<{ role_permissions: MlflowAuthRolePermission[] }>(
      "api/3.0/mlflow/roles/permissions/list",
      { role_id: roleId },
    );
    return response.role_permissions;
  }

  async updateAuthRolePermission(permissionId: number, permission: MlflowAuthPermission): Promise<MlflowAuthRolePermission> {
    const response = await this.patch<{ role_permission: MlflowAuthRolePermission }>("api/3.0/mlflow/roles/permissions/update", {
      role_permission_id: permissionId,
      permission,
    });
    return response.role_permission;
  }

  async removeAuthRolePermission(permissionId: number): Promise<void> {
    await this.delete("api/3.0/mlflow/roles/permissions/remove", { role_permission_id: permissionId });
  }

  async listAuthUserRoles(username: string, workspace?: string): Promise<MlflowAuthRole[]> {
    const response = await this.get<{ roles: MlflowAuthRole[] }>("api/3.0/mlflow/users/roles/list", {
      username,
      ...(workspace === undefined ? {} : { workspace }),
    });
    return response.roles;
  }

  async listAuthRoleUsers(roleId: number): Promise<MlflowAuthRoleAssignment[]> {
    const response = await this.get<{ assignments: MlflowAuthRoleAssignment[] }>("api/3.0/mlflow/roles/users/list", { role_id: roleId });
    return response.assignments;
  }

  async grantAuthUserPermission(
    username: string,
    resourceType: string,
    resourceId: string,
    permission: MlflowAuthPermission,
    workspace?: string,
  ): Promise<MlflowAuthDirectPermission> {
    const response = await this.post<{ permission: MlflowAuthDirectPermission }>("api/3.0/mlflow/users/permissions/grant", {
      username,
      resource_type: resourceType,
      resource_id: resourceId,
      permission,
      ...(workspace === undefined ? {} : { workspace }),
    });
    return response.permission;
  }

  async revokeAuthUserPermission(
    username: string,
    resourceType: string,
    resourceId: string,
    workspace?: string,
  ): Promise<void> {
    await this.post("api/3.0/mlflow/users/permissions/revoke", {
      username,
      resource_type: resourceType,
      resource_id: resourceId,
      ...(workspace === undefined ? {} : { workspace }),
    });
  }

  async getAuthUserPermission(
    username: string,
    resourceType: string,
    resourceId: string,
    workspace?: string,
  ): Promise<{ allowed: boolean; permission: MlflowAuthPermission | "NO_PERMISSIONS" }> {
    return await this.get("api/3.0/mlflow/users/permissions/get", {
      username,
      resource_type: resourceType,
      resource_id: resourceId,
      ...(workspace === undefined ? {} : { workspace }),
    });
  }

  async listAuthUserPermissions(username: string, workspace?: string): Promise<MlflowAuthDirectPermission[]> {
    const response = await this.get<{ permissions: MlflowAuthDirectPermission[] }>("api/3.0/mlflow/users/permissions/list", {
      username,
      ...(workspace === undefined ? {} : { workspace }),
    });
    return response.permissions;
  }

  async getCurrentAuthUserPermissions(workspace?: string): Promise<MlflowAuthDirectPermission[]> {
    const response = await this.get<{ permissions: MlflowAuthDirectPermission[] }>(
      "api/3.0/mlflow/users/current/permissions",
      workspace === undefined ? {} : { workspace },
    );
    return response.permissions;
  }

  async createLabelSchema(options: CreateLabelSchemaOptions): Promise<MlflowLabelSchema> {
    const response = await this.post<LabelSchemaResponse>("api/3.0/mlflow/label-schemas/create", {
      experiment_id: options.experimentId,
      name: options.name,
      type: options.type,
      input: options.input,
      instruction: options.instruction,
      enable_comment: options.enableComment,
    });
    return response.label_schema;
  }

  async getLabelSchema(schemaId: string): Promise<MlflowLabelSchema> {
    const response = await this.get<LabelSchemaResponse>("api/3.0/mlflow/label-schemas/get", { schema_id: schemaId });
    return response.label_schema;
  }

  async getLabelSchemaByName(experimentId: string, name: string): Promise<MlflowLabelSchema> {
    const response = await this.get<LabelSchemaResponse>("api/3.0/mlflow/label-schemas/get-by-name", {
      experiment_id: experimentId,
      name,
    });
    return response.label_schema;
  }

  async listLabelSchemas(experimentId: string, options: ListLabelSchemasOptions = {}): Promise<Page<MlflowLabelSchema>> {
    const response = await this.get<LabelSchemasResponse>("api/3.0/mlflow/label-schemas/list", {
      experiment_id: experimentId,
      max_results: options.maxResults,
      page_token: options.pageToken,
    });
    return page(response.label_schemas, response.next_page_token);
  }

  async updateLabelSchema(schemaId: string, options: UpdateLabelSchemaOptions): Promise<MlflowLabelSchema> {
    const response = await this.patch<LabelSchemaResponse>("api/3.0/mlflow/label-schemas/update", {
      schema_id: schemaId,
      name: options.name,
      instruction: options.instruction,
      enable_comment: options.enableComment,
      input: options.input,
    });
    return response.label_schema;
  }

  async deleteLabelSchema(schemaId: string): Promise<void> {
    await this.delete("api/3.0/mlflow/label-schemas/delete", { schema_id: schemaId });
  }

  async createReviewQueue(options: CreateMlflowReviewQueueOptions): Promise<MlflowReviewQueue> {
    const response = await this.post<ReviewQueueResponse>("api/3.0/mlflow/review-queues/create", {
      experiment_id: options.experimentId,
      name: options.name,
      queue_type: options.queueType,
      users: options.users,
      schema_ids: options.schemaIds,
    });
    return response.review_queue;
  }

  async getOrCreateUserReviewQueue(experimentId: string, user: string): Promise<MlflowReviewQueue> {
    const response = await this.post<ReviewQueueResponse>("api/3.0/mlflow/review-queues/get-or-create-user", {
      experiment_id: experimentId,
      user,
    });
    return response.review_queue;
  }

  async getReviewQueue(queueId: string): Promise<MlflowReviewQueue> {
    const response = await this.post<ReviewQueueResponse>("api/3.0/mlflow/review-queues/get", { queue_id: queueId });
    return response.review_queue;
  }

  async getReviewQueueByName(experimentId: string, name: string): Promise<MlflowReviewQueue> {
    const response = await this.post<ReviewQueueResponse>("api/3.0/mlflow/review-queues/get-by-name", {
      experiment_id: experimentId,
      name,
    });
    return response.review_queue;
  }

  async listReviewQueues(options: ListMlflowReviewQueuesOptions): Promise<Page<MlflowReviewQueue>> {
    const response = await this.post<ReviewQueuesResponse>("api/3.0/mlflow/review-queues/list", {
      experiment_id: options.experimentId,
      user: options.user,
      item_id: options.itemId,
      max_results: options.maxResults,
      page_token: options.pageToken,
    });
    return page(response.review_queues, response.next_page_token);
  }

  async updateReviewQueue(queueId: string, options: UpdateMlflowReviewQueueOptions = {}): Promise<MlflowReviewQueue> {
    const response = await this.post<ReviewQueueResponse>("api/3.0/mlflow/review-queues/update", {
      queue_id: queueId,
      name: options.name,
      new_owner: options.newOwner,
      ...(options.users === undefined ? {} : { update_users: true, users: options.users }),
      ...(options.schemaIds === undefined ? {} : { update_schema_ids: true, schema_ids: options.schemaIds }),
    });
    return response.review_queue;
  }

  async deleteReviewQueue(queueId: string): Promise<void> {
    await this.post("api/3.0/mlflow/review-queues/delete", { queue_id: queueId });
  }

  async addItemsToReviewQueue(queueId: string, options: AddMlflowReviewQueueItemsOptions): Promise<MlflowReviewQueueItem[]> {
    const response = await this.post<{ items: MlflowReviewQueueItem[] }>("api/3.0/mlflow/review-queues/items/add", {
      queue_id: queueId,
      item_type: options.itemType,
      item_ids: options.itemIds,
    });
    return response.items;
  }

  async removeItemsFromReviewQueue(queueId: string, itemIds: string[]): Promise<void> {
    await this.post("api/3.0/mlflow/review-queues/items/remove", { queue_id: queueId, item_ids: itemIds });
  }

  async listReviewQueueItems(queueId: string, options: ListMlflowReviewQueueItemsOptions = {}): Promise<Page<MlflowReviewQueueItem>> {
    const response = await this.post<ReviewQueueItemsResponse>("api/3.0/mlflow/review-queues/items/list", {
      queue_id: queueId,
      status: options.status,
      max_results: options.maxResults,
      page_token: options.pageToken,
    });
    return page(response.items, response.next_page_token);
  }

  async setReviewQueueItemStatus(
    queueId: string,
    itemId: string,
    options: SetMlflowReviewQueueItemStatusOptions,
  ): Promise<MlflowReviewQueueItem> {
    const response = await this.post<ReviewQueueItemResponse>("api/3.0/mlflow/review-queues/items/set-status", {
      queue_id: queueId,
      item_id: itemId,
      status: options.status,
      completed_by: options.completedBy,
    });
    return response.item;
  }

  async createIssue(options: CreateMlflowIssueOptions): Promise<MlflowIssue> {
    const response = await this.post<IssueResponse>("api/3.0/mlflow/issues", {
      experiment_id: options.experimentId,
      name: options.name,
      description: options.description,
      status: options.status,
      severity: options.severity,
      root_causes: options.rootCauses,
      source_run_id: options.sourceRunId,
      categories: options.categories,
      created_by: options.createdBy,
      issue_id: options.issueId,
      last_seen_timestamp: options.lastSeenTimestamp,
      metadata: options.metadata,
    });
    return response.issue;
  }

  async getIssue(issueId: string): Promise<MlflowIssue> {
    const response = await this.get<IssueResponse>(`api/3.0/mlflow/issues/${encodeURIComponent(issueId)}`, {});
    return response.issue;
  }

  async updateIssue(issueId: string, options: UpdateMlflowIssueOptions = {}): Promise<MlflowIssue> {
    const response = await this.patch<IssueResponse>(`api/3.0/mlflow/issues/${encodeURIComponent(issueId)}`, {
      issue_id: issueId,
      name: options.name,
      description: options.description,
      status: options.status,
      severity: options.severity,
      categories: options.categories,
      last_seen_timestamp: options.lastSeenTimestamp,
      last_updated_by: options.lastUpdatedBy,
      metadata: options.metadata,
      delete_metadata_keys: options.deleteMetadataKeys,
    });
    return response.issue;
  }

  async searchIssues(options: SearchMlflowIssuesOptions = {}): Promise<MlflowIssuePage> {
    const response = await this.post<IssuesResponse>("api/3.0/mlflow/issues/search", {
      experiment_id: options.experimentId,
      filter_string: options.filterString,
      max_results: options.maxResults,
      page_token: options.pageToken,
      include_trace_count: options.includeTraceCount,
      name: options.name,
      statuses: options.statuses,
      severities: options.severities,
      categories: options.categories,
      order_by: options.orderBy,
      include_total_count: options.includeTotalCount,
      view: options.view,
    });
    return {
      items: response.issues,
      ...(response.next_page_token === undefined ? {} : { nextPageToken: response.next_page_token }),
      ...(response.total_count === undefined ? {} : { totalCount: response.total_count }),
    };
  }

  async detectIssues(options: DetectMlflowIssuesOptions): Promise<MlflowIssueDetectionRun> {
    const response = await this.post<IssueDetectionRunResponse>("api/3.0/mlflow/issues/detect", {
      experiment_id: options.experimentId,
      model: options.model,
      filter_string: options.filterString,
      trace_ids: options.traceIds,
      idempotency_token: options.idempotencyToken,
    });
    return response.issue_detection_run;
  }

  async invokeIssueDetection(options: InvokeMlflowIssueDetectionOptions): Promise<MlflowIssueDetectionJob> {
    return this.post("ajax-api/3.0/mlflow/issues/invoke", {
      experiment_id: options.experimentId,
      trace_ids: options.traceIds,
      categories: options.categories,
      provider: options.provider,
      instructions: options.instructions,
      model: options.model,
      secret_id: options.secretId,
      endpoint_name: options.endpointName,
    });
  }

  async syncIssueDetectionScheduleState(experimentId: string): Promise<number | null> {
    const response = await this.post<{ next_fire_time_ms: number | null }>("ajax-api/3.0/mlflow/issues/schedule/state", {
      experiment_id: experimentId,
    });
    return response.next_fire_time_ms;
  }

  async getIssueDetectionRun(runId: string): Promise<MlflowIssueDetectionRun> {
    const response = await this.get<IssueDetectionRunResponse>(
      `api/3.0/mlflow/issues/detection-runs/${encodeURIComponent(runId)}`,
      {},
    );
    return response.issue_detection_run;
  }

  async cancelIssueDetectionRun(runId: string): Promise<MlflowIssueDetectionRun> {
    const response = await this.post<IssueDetectionRunResponse>(
      `api/3.0/mlflow/issues/detection-runs/${encodeURIComponent(runId)}/cancel`,
      {},
    );
    return response.issue_detection_run;
  }

  async createIssueDetectionSchedule(
    options: CreateMlflowIssueDetectionScheduleOptions,
  ): Promise<MlflowIssueDetectionSchedule> {
    const response = await this.post<IssueDetectionScheduleResponse>("api/3.0/mlflow/issues/detection-schedules", {
      experiment_id: options.experimentId,
      model: options.model,
      interval_seconds: options.intervalSeconds,
      ...(options.filterString === undefined ? {} : { filter_string: options.filterString }),
    });
    return response.schedule;
  }

  async listIssueDetectionSchedules(experimentId: string): Promise<MlflowIssueDetectionSchedule[]> {
    const response = await this.get<IssueDetectionSchedulesResponse>("api/3.0/mlflow/issues/detection-schedules", {
      experiment_id: experimentId,
    });
    return response.schedules;
  }

  async getIssueDetectionSchedule(scheduleId: string): Promise<MlflowIssueDetectionSchedule> {
    const response = await this.get<IssueDetectionScheduleResponse>(
      `api/3.0/mlflow/issues/detection-schedules/${encodeURIComponent(scheduleId)}`,
      {},
    );
    return response.schedule;
  }

  async updateIssueDetectionSchedule(
    scheduleId: string,
    options: UpdateMlflowIssueDetectionScheduleOptions,
  ): Promise<MlflowIssueDetectionSchedule> {
    const response = await this.patch<IssueDetectionScheduleResponse>(
      `api/3.0/mlflow/issues/detection-schedules/${encodeURIComponent(scheduleId)}`,
      {
        ...(options.model === undefined ? {} : { model: options.model }),
        ...(options.intervalSeconds === undefined ? {} : { interval_seconds: options.intervalSeconds }),
        ...(options.filterString === undefined ? {} : { filter_string: options.filterString }),
        ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
      },
    );
    return response.schedule;
  }

  async deleteIssueDetectionSchedule(scheduleId: string): Promise<void> {
    await this.http.requestJson(`api/3.0/mlflow/issues/detection-schedules/${encodeURIComponent(scheduleId)}`, {
      method: "DELETE",
    });
  }

  async createExperiment(name: string, options: CreateExperimentOptions = {}): Promise<string> {
    const tags = [...(options.tags ?? [])];
    if (options.traceArchivalRetention !== undefined) {
      tags.push({
        key: "mlflow.trace.archivalRetention",
        value: encodeTraceArchivalRetentionTag(options.traceArchivalRetention),
      });
    }
    const response = await this.post<ExperimentIdResponse>("api/2.0/mlflow/experiments/create", {
      name,
      artifact_location: options.artifactLocation,
      tags,
    });
    return response.experiment_id;
  }

  async searchExperiments(options: SearchExperimentsOptions = {}): Promise<Page<Experiment>> {
    const response = await this.post<ExperimentsResponse>("api/2.0/mlflow/experiments/search", {
      filter: options.filter,
      max_results: options.maxResults,
      order_by: options.orderBy,
      page_token: options.pageToken,
      view_type: options.viewType,
    });
    return page(response.experiments, response.next_page_token);
  }

  async searchDatasets(experimentIds: string[]): Promise<DatasetSummary[]> {
    const response = await this.post<DatasetSummariesResponse>("api/2.0/mlflow/experiments/search-datasets", {
      experiment_ids: experimentIds,
    });
    return response.dataset_summaries;
  }

  async getExperiment(experimentId: string): Promise<Experiment> {
    const response = await this.get<ExperimentResponse>("api/2.0/mlflow/experiments/get", {
      experiment_id: experimentId,
    });
    return response.experiment;
  }

  async getExperimentByName(name: string): Promise<Experiment> {
    const response = await this.get<ExperimentResponse>("api/2.0/mlflow/experiments/get-by-name", {
      experiment_name: name,
    });
    return response.experiment;
  }

  async getActiveExperimentId(): Promise<string> {
    return await this.resolveExperimentId();
  }

  async setExperiment(options: SetExperimentOptions): Promise<Experiment> {
    const hasExperimentId = options.experimentId !== undefined;
    const hasExperimentName = options.experimentName !== undefined;
    if (hasExperimentId === hasExperimentName) {
      throw new TypeError("Specify exactly one of experimentId or experimentName.");
    }

    let experiment: Experiment;
    if (hasExperimentId) {
      const experimentId = options.experimentId!.trim();
      if (experimentId.length === 0) throw new TypeError("experimentId must not be empty.");
      experiment = await this.getExperiment(experimentId);
    } else {
      const experimentName = options.experimentName!.trim();
      if (experimentName.length === 0) throw new TypeError("experimentName must not be empty.");
      experiment = await this.findOrCreateExperimentByName(experimentName);
    }
    if (experiment.lifecycle_stage !== "active") throw new TypeError(`Experiment '${experiment.experiment_id}' is deleted.`);
    this.activeExperimentId = experiment.experiment_id;
    return experiment;
  }

  async updateExperiment(experimentId: string, newName?: string): Promise<void> {
    await this.post("api/2.0/mlflow/experiments/update", {
      experiment_id: experimentId,
      ...(newName === undefined ? {} : { new_name: newName }),
    });
  }

  async setTraceArchivalRetention(experimentId: string, retention: string | null): Promise<void> {
    if (retention === null) {
      await this.deleteExperimentTag(experimentId, "mlflow.trace.archivalRetention");
      return;
    }
    await this.setExperimentTag(
      experimentId,
      "mlflow.trace.archivalRetention",
      encodeTraceArchivalRetentionTag(retention),
    );
  }

  async requestTraceArchiveNow(experimentId: string, olderThan?: string): Promise<void> {
    const normalizedOlderThan = olderThan?.trim();
    if (normalizedOlderThan !== undefined) validateTraceArchivalRetention(normalizedOlderThan);
    await this.setExperimentTag(
      experimentId,
      "mlflow.trace.archiveNow",
      JSON.stringify(normalizedOlderThan === undefined ? {} : { older_than: normalizedOlderThan }),
    );
  }

  async clearTraceArchiveNow(experimentId: string): Promise<void> {
    await this.deleteExperimentTag(experimentId, "mlflow.trace.archiveNow");
  }

  async deleteExperiment(experimentId: string): Promise<void> {
    await this.post("api/2.0/mlflow/experiments/delete", { experiment_id: experimentId });
  }

  async restoreExperiment(experimentId: string): Promise<void> {
    await this.post("api/2.0/mlflow/experiments/restore", { experiment_id: experimentId });
  }

  async setExperimentTag(experimentId: string, key: string, value: string): Promise<void> {
    await this.post("api/2.0/mlflow/experiments/set-experiment-tag", {
      experiment_id: experimentId,
      key,
      value,
    });
  }

  async deleteExperimentTag(experimentId: string, key: string): Promise<void> {
    await this.post("api/2.0/mlflow/experiments/delete-experiment-tag", {
      experiment_id: experimentId,
      key,
    });
  }

  async createRun(experimentId: string, options: CreateRunOptions = {}): Promise<Run> {
    if (options.startTime !== undefined) assertInteger(options.startTime, "startTime");
    const response = await this.post<RunResponse>("api/2.0/mlflow/runs/create", {
      experiment_id: experimentId,
      run_name: options.runName,
      user_id: options.userId,
      start_time: options.startTime ?? Date.now(),
      tags: options.tags,
    });
    return response.run;
  }

  async updateRun(runId: string, options: UpdateRunOptions): Promise<RunInfo> {
    if (options.endTime !== undefined) assertInteger(options.endTime, "endTime");
    const response = await this.post<RunInfoResponse>("api/2.0/mlflow/runs/update", {
      run_id: runId,
      status: options.status,
      end_time: options.endTime,
      run_name: options.runName,
    });
    return response.run_info;
  }

  async getRun(runId: string): Promise<Run> {
    const response = await this.get<RunResponse>("api/2.0/mlflow/runs/get", { run_id: runId });
    return response.run;
  }

  async getArtifactUri(runId: string, artifactPath?: string): Promise<string> {
    const run = await this.getRun(runId);
    return artifactPath === undefined
      ? run.info.artifact_uri
      : appendMlflowUriPath(run.info.artifact_uri, artifactPath);
  }

  async getParentRun(runId: string): Promise<Run | undefined> {
    const run = await this.getRun(runId);
    const parentRunId = run.data.tags.find((tag) => tag.key === "mlflow.parentRunId")?.value;
    if (parentRunId === undefined || parentRunId.length === 0) return undefined;
    try {
      return await this.getRun(parentRunId);
    } catch (error) {
      if (error instanceof MlflowError && error.status === 404) return undefined;
      throw error;
    }
  }

  getActiveRunId(): string | undefined {
    return getActiveRunId();
  }

  startRun(options: StartRunOptions = {}): Promise<Run> {
    const parentRunId = getActiveRunId();
    const context = enterActiveRunContext();
    const pending = (async (): Promise<Run> => {
      try {
        const { experimentId, ...runOptions } = options;
        const { run, resumed } = await this.createOrResumeRun(experimentId, runOptions, parentRunId);
        setActiveRunContextId(context, run.info.run_id);
        const monitor = await startSystemMetricsMonitor({
          ...(options.logSystemMetrics === undefined ? {} : { enabled: options.logSystemMetrics }),
          resumed,
          metricHistory: run.data.metrics,
          logMetrics: (metrics) => this.logBatch(run.info.run_id, { metrics }),
        });
        if (monitor !== undefined) this.activeRunMonitors.set(context, monitor);
        return run;
      } catch (error) {
        endActiveRunContext(context);
        throw error;
      }
    })();
    context.pendingRun = pending;
    return pending;
  }

  async endRun(status: EndRunStatus = "FINISHED"): Promise<void> {
    if (status !== "FINISHED" && status !== "FAILED" && status !== "KILLED") {
      throw new TypeError("endRun status must be FINISHED, FAILED, or KILLED.");
    }
    const context = getActiveRunContext();
    if (context === undefined || context.runId === undefined) return;
    const runId = context.runId;
    endActiveRunContext(context);
    const monitor = this.activeRunMonitors.get(context);
    this.activeRunMonitors.delete(context);
    await monitor?.stop();
    await this.updateRun(runId, { status, endTime: Date.now() });
    recordLastActiveRun(context, runId);
  }

  async withActiveRun<T>(runId: string, work: (run: Run) => T | Promise<T>): Promise<T> {
    if (typeof work !== "function") throw new TypeError("withActiveRun requires a callback.");
    const run = await this.getRun(runId);
    if (run.info.status !== "RUNNING") throw new TypeError(`Run '${runId}' is not active.`);
    return await withActiveRunContext(run.info.run_id, () => work(run));
  }

  async searchRuns(options: SearchRunsOptions = {}): Promise<Page<Run>> {
    const experimentIds = options.experimentIds ?? [await this.resolveExperimentId()];
    const response = await this.post<RunsResponse>("api/2.0/mlflow/runs/search", {
      experiment_ids: experimentIds,
      filter: options.filter,
      max_results: options.maxResults,
      order_by: options.orderBy,
      page_token: options.pageToken,
      run_view_type: options.viewType,
    });
    return page(response.runs, response.next_page_token);
  }

  async searchTraces(options: SearchTracesOptions): Promise<Page<MlflowTrace>> {
    const response = await this.post<TracesResponse>("api/3.0/mlflow/traces/search", {
      locations: options.experimentIds.map((experimentId) => ({
        type: "MLFLOW_EXPERIMENT",
        mlflow_experiment: { experiment_id: experimentId },
      })),
      filter: options.filter,
      model_id: options.modelId,
      max_results: options.maxResults,
      order_by: options.orderBy,
      page_token: options.pageToken,
    });
    const infos = (response.traces ?? []).map(decodeTraceInfoFromRest);
    const traces = options.includeSpans === false
      ? infos.map((trace_info) => ({ trace_info, spans: [] }))
      : await this.getTracesForInfos(infos);
    return page(traces, response.next_page_token);
  }

  async startTraceV2(options: StartTraceV2Options): Promise<TraceInfoV2> {
    const requestMetadata = { ...(options.requestMetadata ?? {}) };
    const modelId = options.modelId ?? requestMetadata["mlflow.modelId"] ?? getActiveModelId();
    if (modelId !== undefined) requestMetadata["mlflow.modelId"] = modelId;
    const runId = options.runId ?? requestMetadata["mlflow.sourceRun"] ?? getActiveRunId();
    if (runId !== undefined) requestMetadata["mlflow.sourceRun"] = runId;
    const response = await this.post<TraceInfoV2Response>("api/2.0/mlflow/traces", {
      experiment_id: options.experimentId,
      timestamp_ms: options.timestampMs,
      request_metadata: Object.keys(requestMetadata).length === 0
        ? undefined
        : Object.entries(requestMetadata).map(([key, value]) => ({ key, value })),
      tags: options.tags === undefined ? undefined : Object.entries(options.tags).map(([key, value]) => ({ key, value })),
    });
    return response.trace_info;
  }

  async endTraceV2(requestId: string, options: EndTraceV2Options = {}): Promise<TraceInfoV2> {
    const response = await this.patch<TraceInfoV2Response>(`api/2.0/mlflow/traces/${encodeURIComponent(requestId)}`, {
      request_id: requestId,
      timestamp_ms: options.timestampMs,
      status: options.status,
      request_metadata: options.requestMetadata === undefined
        ? undefined
        : Object.entries(options.requestMetadata).map(([key, value]) => ({ key, value })),
      tags: options.tags === undefined ? undefined : Object.entries(options.tags).map(([key, value]) => ({ key, value })),
    });
    return response.trace_info;
  }

  async startTraceV3(options: StartTraceV3Options): Promise<MlflowTrace> {
    const traceMetadata = { ...(options.traceMetadata ?? {}) };
    const modelId = options.modelId ?? traceMetadata["mlflow.modelId"] ?? getActiveModelId();
    if (modelId !== undefined) traceMetadata["mlflow.modelId"] = modelId;
    const runId = options.runId ?? traceMetadata["mlflow.sourceRun"] ?? getActiveRunId();
    if (runId !== undefined) traceMetadata["mlflow.sourceRun"] = runId;
    const traceInfo: TraceInfoV3 = {
      trace_id: options.traceId,
      trace_location: {
        type: "MLFLOW_EXPERIMENT",
        mlflow_experiment: { experiment_id: options.experimentId },
      },
      request_time: options.requestTime ?? new Date().toISOString(),
      execution_duration: options.executionDuration ?? "0s",
      state: options.state ?? "IN_PROGRESS",
      trace_metadata: traceMetadata,
      assessments: options.assessments ?? [],
      tags: options.tags ?? {},
    };
    if (options.clientRequestId !== undefined) traceInfo.client_request_id = options.clientRequestId;
    if (options.requestPreview !== undefined) traceInfo.request_preview = options.requestPreview;
    if (options.responsePreview !== undefined) traceInfo.response_preview = options.responsePreview;
    const response = await this.post<TraceResponse>("api/3.0/mlflow/traces", { trace: { trace_info: traceInfo } });
    return decodeTraceFromRest(response.trace);
  }

  async linkTracesToRun(traceIds: readonly string[], runId: string): Promise<void> {
    await this.post("api/2.0/mlflow/traces/link-to-run", {
      trace_ids: traceIds,
      run_id: runId,
    });
  }

  async linkPromptsToTrace(traceId: string, promptVersions: readonly PromptVersionReference[]): Promise<void> {
    await this.post("api/2.0/mlflow/traces/link-prompts", {
      trace_id: traceId,
      prompt_versions: promptVersions.map(({ name, version }) => ({ name, version: String(version) })),
    });
  }

  async getTraceInfo(traceId: string): Promise<TraceInfoV3> {
    const response = await this.get<TraceInfoResponse>(
      "api/3.0/mlflow/traces/" + encodeURIComponent(traceId),
      {},
    );
    return decodeTraceInfoFromRest(response.trace.trace_info);
  }

  async batchGetTraceInfos(traceIds: readonly string[], options: { experimentIds?: string[] } = {}): Promise<TraceInfoV3[]> {
    if (traceIds.length === 0 || options.experimentIds?.length === 0) return [];
    const response = await this.post<BatchTraceInfosResponse>("api/3.0/mlflow/traces/batchGetInfos", {
      trace_ids: traceIds,
      experiment_ids: options.experimentIds,
    });
    return (response.trace_infos ?? []).map(decodeTraceInfoFromRest);
  }

  async batchGetTraces(traceIds: readonly string[], options: { experimentIds?: string[] } = {}): Promise<MlflowTrace[]> {
    if (traceIds.length === 0 || options.experimentIds?.length === 0) return [];
    const infos = await this.batchGetTraceInfos(traceIds, options);
    return await this.getTracesForInfos(infos);
  }

  async calculateTraceFilterCorrelation(
    experimentIds: readonly string[],
    filterString1: string,
    filterString2: string,
    baseFilter?: string,
  ): Promise<TraceFilterCorrelationResult> {
    return this.post("api/3.0/mlflow/traces/calculate-filter-correlation", {
      experiment_ids: experimentIds,
      filter_string1: filterString1,
      filter_string2: filterString2,
      base_filter: baseFilter,
    });
  }

  async queryTraceMetrics(options: QueryTraceMetricsOptions): Promise<Page<TraceMetricDataPoint>> {
    const response = await this.post<TraceMetricQueryResponse>("api/3.0/mlflow/traces/metrics", {
      experiment_ids: options.experimentIds,
      view_type: options.viewType,
      metric_name: options.metricName,
      aggregations: options.aggregations,
      dimensions: options.dimensions,
      filters: options.filters,
      time_interval_seconds: options.timeIntervalSeconds,
      start_time_ms: options.startTimeMs,
      end_time_ms: options.endTimeMs,
      max_results: options.maxResults,
      page_token: options.pageToken,
    });
    return page(response.data_points, response.next_page_token);
  }

  async getTrace(traceId: string, options: { allowPartial?: boolean } = {}): Promise<MlflowTrace> {
    const info = await this.getTraceInfo(traceId);
    if (isArtifactBackedTrace(info)) return await this.readArtifactBackedTrace(info, options.allowPartial === true);
    const response = await this.get<TraceResponse>("api/3.0/mlflow/traces/get", {
      trace_id: traceId,
      allow_partial: options.allowPartial,
    });
    return decodeTraceFromRest(response.trace);
  }

  private async getTracesForInfos(infos: TraceInfoV3[]): Promise<MlflowTrace[]> {
    const stored = infos.filter((info) => !isArtifactBackedTrace(info));
    const byId = new Map<string, MlflowTrace>();
    for (let index = 0; index < stored.length; index += 10) {
      const response = await this.get<BatchTracesResponse>("api/3.0/mlflow/traces/batchGet", {
        trace_ids: stored.slice(index, index + 10).map((info) => info.trace_id),
      });
      for (const trace of response.traces ?? []) byId.set(trace.trace_info.trace_id, decodeTraceFromRest(trace));
    }
    for (const info of infos.filter(isArtifactBackedTrace)) {
      try {
        byId.set(info.trace_id, await this.readArtifactBackedTrace(info, false));
      } catch (error) {
        if (!isMissingTraceArtifact(error)) throw error;
      }
    }
    return infos.flatMap((info) => {
      const trace = byId.get(info.trace_id);
      return trace === undefined ? [] : [trace];
    });
  }

  private async readArtifactBackedTrace(info: TraceInfoV3, allowPartial: boolean): Promise<MlflowTrace> {
    const location = info.tags["mlflow.artifactLocation"];
    if (location === undefined) throw new MlflowError(`Trace '${info.trace_id}' has no artifact location.`);
    try {
      let contents: string;
      if (isDirectCloudArtifactUri(location)) {
        contents = await withDirectArtifactRepository(location, async (repository) =>
          new TextDecoder().decode(await repository.read("traces.json")));
      } else if (location.startsWith("file:") || isAbsolute(location) || !/^[a-z][a-z\d+.-]*:/i.test(location)) {
        const directory = location.startsWith("file:") ? fileURLToPath(location) : location;
        contents = await readFile(join(directory, "traces.json"), "utf8");
      } else {
        const route = this.artifactRouteFromUri(location, `Trace ${info.trace_id}`, "traces.json");
        contents = await (await this.http.requestRaw(route, { method: "GET" })).text();
      }
      return { trace_info: info, spans: parseMlflowTraceData(parseMlflowJson(contents), info.trace_id) };
    } catch (error) {
      if (allowPartial && info.state === "IN_PROGRESS" && isMissingTraceArtifact(error)) return { trace_info: info, spans: [] };
      throw error;
    }
  }

  async createAssessment(assessment: NewTraceAssessment): Promise<TraceAssessment> {
    const response = await this.post<{ assessment: TraceAssessment }>(
      `api/3.0/mlflow/traces/${encodeURIComponent(assessment.trace_id)}/assessments`,
      { assessment },
    );
    return response.assessment;
  }

  async getAssessment(traceId: string, assessmentId: string): Promise<TraceAssessment> {
    const response = await this.get<{ assessment: TraceAssessment }>(
      `api/3.0/mlflow/traces/${encodeURIComponent(traceId)}/assessments/${encodeURIComponent(assessmentId)}`,
      {},
    );
    return response.assessment;
  }

  async updateAssessment(
    traceId: string,
    assessmentId: string,
    updates: Partial<TraceAssessment>,
    updateMask: readonly (keyof TraceAssessment)[],
  ): Promise<TraceAssessment> {
    const response = await this.patch<{ assessment: TraceAssessment }>(
      `api/3.0/mlflow/traces/${encodeURIComponent(traceId)}/assessments/${encodeURIComponent(assessmentId)}`,
      {
        assessment: { ...updates, trace_id: traceId, assessment_id: assessmentId },
        update_mask: updateMask.map((path) => String(path).replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase())).join(","),
      },
    );
    return response.assessment;
  }

  async deleteAssessment(traceId: string, assessmentId: string): Promise<void> {
    await this.deleteWithBody(
      `api/3.0/mlflow/traces/${encodeURIComponent(traceId)}/assessments/${encodeURIComponent(assessmentId)}`,
      { trace_id: traceId, assessment_id: assessmentId },
    );
  }

  async setTraceTag(traceId: string, key: string, value: string): Promise<void> {
    await this.patch(`api/3.0/mlflow/traces/${encodeURIComponent(traceId)}/tags`, { trace_id: traceId, key, value });
  }

  async deleteTraceTag(traceId: string, key: string): Promise<void> {
    await this.deleteWithBody(`api/3.0/mlflow/traces/${encodeURIComponent(traceId)}/tags`, { trace_id: traceId, key });
  }

  async deleteTraces(experimentId: string, options: DeleteTracesOptions = {}): Promise<number> {
    const response = await this.post<{ traces_deleted: number }>("api/3.0/mlflow/traces/delete-traces", {
      experiment_id: experimentId,
      ...(options.requestIds === undefined ? {} : { request_ids: options.requestIds }),
      ...(options.maxTimestampMillis === undefined ? {} : { max_timestamp_millis: options.maxTimestampMillis }),
      ...(options.maxTraces === undefined ? {} : { max_traces: options.maxTraces }),
    });
    return response.traces_deleted;
  }

  async deleteRun(runId: string): Promise<void> {
    await this.post("api/2.0/mlflow/runs/delete", { run_id: runId });
  }

  async restoreRun(runId: string): Promise<void> {
    await this.post("api/2.0/mlflow/runs/restore", { run_id: runId });
  }

  async logMetric(runId: string, key: string, value: number, options?: LogMetricOptions): Promise<void>;
  async logMetric(key: string, value: number, options?: LogMetricOptions): Promise<void>;
  async logMetric(
    runIdOrKey: string,
    keyOrValue: string | number,
    valueOrOptions?: number | LogMetricOptions,
    explicitOptions: LogMetricOptions = {},
  ): Promise<void> {
    let runId: string;
    let key: string;
    let value: number;
    let options: LogMetricOptions;
    if (typeof keyOrValue === "string") {
      if (typeof valueOrOptions !== "number") throw new TypeError("logMetric requires a numeric value.");
      runId = runIdOrKey;
      key = keyOrValue;
      value = valueOrOptions;
      options = explicitOptions;
    } else {
      const activeRunId = getActiveRunId();
      if (activeRunId === undefined) throw new Error("logMetric without a run ID requires an active run context.");
      if (valueOrOptions !== undefined && (typeof valueOrOptions !== "object" || valueOrOptions === null)) {
        throw new TypeError("Active-run logMetric options must be an object.");
      }
      runId = activeRunId;
      key = runIdOrKey;
      value = keyOrValue;
      options = valueOrOptions ?? {};
    }
    assertMetricNumber(value);
    if (options.timestamp !== undefined) assertInteger(options.timestamp, "timestamp");
    if (options.step !== undefined) assertInteger(options.step, "step");
    await this.post("api/2.0/mlflow/runs/log-metric", {
      run_id: runId,
      key,
      value,
      timestamp: options.timestamp ?? Date.now(),
      step: options.step,
      model_id: options.modelId ?? getActiveModelId(),
      dataset_name: options.datasetName,
      dataset_digest: options.datasetDigest,
    });
  }

  async logMetrics(runId: string, metrics: Readonly<Record<string, number>>, options?: LogMetricOptions): Promise<void>;
  async logMetrics(metrics: Readonly<Record<string, number>>, options?: LogMetricOptions): Promise<void>;
  async logMetrics(
    runIdOrMetrics: string | Readonly<Record<string, number>>,
    metricsOrOptions?: Readonly<Record<string, number>> | LogMetricOptions,
    explicitOptions: LogMetricOptions = {},
  ): Promise<void> {
    const activeRun = typeof runIdOrMetrics !== "string";
    const runId = activeRun ? getActiveRunId() : runIdOrMetrics;
    if (runId === undefined) throw new Error("logMetrics without a run ID requires an active run context.");
    const metrics = activeRun ? runIdOrMetrics : metricsOrOptions as Readonly<Record<string, number>> | undefined;
    if (metrics === undefined || typeof metrics !== "object" || metrics === null || Array.isArray(metrics)) {
      throw new TypeError("logMetrics requires a record of metric values.");
    }
    const options = activeRun ? metricsOrOptions as LogMetricOptions | undefined ?? {} : explicitOptions;
    if (options.timestamp !== undefined) assertInteger(options.timestamp, "timestamp");
    if (options.step !== undefined) assertInteger(options.step, "step");
    const timestamp = options.timestamp ?? Date.now();
    const entries = Object.entries(metrics).map(([key, value]) => ({
      key,
      value,
      timestamp,
      step: options.step ?? 0,
      ...(options.modelId === undefined ? {} : { model_id: options.modelId }),
      ...(options.datasetName === undefined ? {} : { dataset_name: options.datasetName }),
      ...(options.datasetDigest === undefined ? {} : { dataset_digest: options.datasetDigest }),
    }));
    if (entries.length === 0) return;
    await this.logBatch(runId, { metrics: entries });
  }

  async logParam(runId: string, key: string, value: string | number | boolean): Promise<void>;
  async logParam(key: string, value: string | number | boolean): Promise<void>;
  async logParam(runIdOrKey: string, keyOrValue: string | number | boolean, explicitValue?: string | number | boolean): Promise<void> {
    const activeRun = explicitValue === undefined;
    const runId = activeRun ? getActiveRunId() : runIdOrKey;
    if (runId === undefined) throw new Error("logParam without a run ID requires an active run context.");
    const key = activeRun ? runIdOrKey : String(keyOrValue);
    const value = activeRun ? keyOrValue : explicitValue;
    await this.post("api/2.0/mlflow/runs/log-parameter", {
      run_id: runId,
      key,
      value: String(value),
    });
  }

  async logParams(runId: string, params: Readonly<Record<string, string | number | boolean>>): Promise<void>;
  async logParams(params: Readonly<Record<string, string | number | boolean>>): Promise<void>;
  async logParams(
    runIdOrParams: string | Readonly<Record<string, string | number | boolean>>,
    explicitParams?: Readonly<Record<string, string | number | boolean>>,
  ): Promise<void> {
    const activeRun = typeof runIdOrParams !== "string";
    const runId = activeRun ? getActiveRunId() : runIdOrParams;
    if (runId === undefined) throw new Error("logParams without a run ID requires an active run context.");
    const params = activeRun ? runIdOrParams : explicitParams;
    if (params === undefined || typeof params !== "object" || params === null || Array.isArray(params)) {
      throw new TypeError("logParams requires a record of parameter values.");
    }
    const entries = Object.entries(params).map(([key, value]) => ({ key, value: String(value) }));
    if (entries.length === 0) return;
    await this.logBatch(runId, { params: entries });
  }

  async logBatch(runId: string, data: LogBatchData): Promise<void>;
  async logBatch(data: LogBatchData): Promise<void>;
  async logBatch(runIdOrData: string | LogBatchData, explicitData?: LogBatchData): Promise<void> {
    const activeRun = typeof runIdOrData !== "string";
    const runId = activeRun ? getActiveRunId() : runIdOrData;
    const data = activeRun ? runIdOrData : explicitData;
    if (runId === undefined) throw new Error("logBatch without a run ID requires an active run context.");
    if (data === undefined) throw new TypeError("logBatch requires batch data.");
    const activeModelId = getActiveModelId();
    const metrics = (data.metrics ?? []).map((metric) => metric.model_id === undefined && activeModelId !== undefined
      ? { ...metric, model_id: activeModelId }
      : metric);
    const params = data.params ?? [];
    const tags = data.tags ?? [];
    validateLogBatch(metrics, params, tags);
    const batches = splitLogBatches(runId, metrics, params, tags);
    for (const batch of batches) {
      await this.post("api/2.0/mlflow/runs/log-batch", { run_id: runId, ...batch });
    }
  }

  async recordLoggedModel(runId: string, model: MlflowLoggedModelMetadata): Promise<void> {
    await this.post("api/2.0/mlflow/runs/log-model", {
      run_id: runId,
      model_json: JSON.stringify(model),
    });
  }

  async setTag(runId: string, key: string, value: string): Promise<void> {
    await this.post("api/2.0/mlflow/runs/set-tag", { run_id: runId, key, value });
  }

  async setTags(runId: string, tags: Readonly<Record<string, string>>): Promise<void>;
  async setTags(tags: Readonly<Record<string, string>>): Promise<void>;
  async setTags(
    runIdOrTags: string | Readonly<Record<string, string>>,
    explicitTags?: Readonly<Record<string, string>>,
  ): Promise<void> {
    const activeRun = typeof runIdOrTags !== "string";
    const runId = activeRun ? getActiveRunId() : runIdOrTags;
    if (runId === undefined) throw new Error("setTags without a run ID requires an active run context.");
    const tags = activeRun ? runIdOrTags : explicitTags;
    if (tags === undefined || typeof tags !== "object" || tags === null || Array.isArray(tags)) {
      throw new TypeError("setTags requires a record of tag values.");
    }
    const entries = Object.entries(tags).map(([key, value]) => ({ key, value }));
    if (entries.some((entry) => typeof entry.value !== "string")) throw new TypeError("Tag values must be strings.");
    if (entries.length === 0) return;
    await this.logBatch(runId, { tags: entries });
  }

  async deleteTag(runId: string, key: string): Promise<void> {
    await this.post("api/2.0/mlflow/runs/delete-tag", { run_id: runId, key });
  }

  async logInputs(runId: string, options: LogRunInputsOptions = {}): Promise<void> {
    await this.post("api/2.0/mlflow/runs/log-inputs", {
      run_id: runId,
      datasets: options.datasets,
      models: options.models,
    });
  }

  async logOutputs(runId: string, models: ModelOutput[]): Promise<void> {
    for (const model of models) assertInteger(model.step, "model output step");
    await this.post("api/2.0/mlflow/runs/outputs", { run_id: runId, models });
  }

  async getMetricHistory(runId: string, metricKey: string, options: MetricHistoryOptions = {}): Promise<Page<Metric>> {
    const response = await this.get<MetricHistoryResponse>("api/2.0/mlflow/metrics/get-history", {
      run_id: runId,
      metric_key: metricKey,
      max_results: options.maxResults,
      page_token: options.pageToken,
    });
    return page(response.metrics, response.next_page_token);
  }

  async getMetricHistoryBulk(
    runIds: readonly string[],
    metricKey: string,
    options: MetricHistoryBulkOptions = {},
  ): Promise<MetricWithRunId[]> {
    if (runIds.length === 0 || runIds.some((runId) => runId.trim().length === 0)) {
      throw new TypeError("runIds must contain at least one non-empty run ID.");
    }
    if (runIds.length > 100) throw new RangeError("runIds may contain at most 100 run IDs.");
    if (metricKey.trim().length === 0) throw new TypeError("metricKey must not be empty.");
    if (options.maxResults !== undefined && (!Number.isSafeInteger(options.maxResults) || options.maxResults < 1)) {
      throw new RangeError("maxResults must be a positive safe integer.");
    }
    const response = await this.get<MetricHistoryBulkResponse>("ajax-api/2.0/mlflow/metrics/get-history-bulk", {
      run_id: runIds,
      metric_key: metricKey,
      max_results: options.maxResults,
    });
    return response.metrics;
  }

  async getMetricHistoryBulkInterval(
    runIds: readonly string[],
    metricKey: string,
    options: MetricHistoryBulkIntervalOptions = {},
  ): Promise<MetricWithRunId[]> {
    if (runIds.length === 0 || runIds.some((runId) => runId.trim().length === 0)) {
      throw new TypeError("runIds must contain at least one non-empty run ID.");
    }
    if (runIds.length > 100) throw new RangeError("runIds may contain at most 100 run IDs.");
    if (metricKey.trim().length === 0) throw new TypeError("metricKey must not be empty.");
    if (options.maxResults !== undefined && (!Number.isSafeInteger(options.maxResults) || options.maxResults < 1 || options.maxResults > 2500)) {
      throw new RangeError("maxResults must be between 1 and 2500.");
    }
    if ((options.startStep === undefined) !== (options.endStep === undefined)) {
      throw new TypeError("startStep and endStep must be provided together.");
    }
    if (options.startStep !== undefined && options.endStep !== undefined) {
      assertInteger(options.startStep, "startStep");
      assertInteger(options.endStep, "endStep");
      if (options.endStep < options.startStep) throw new RangeError("endStep must be greater than or equal to startStep.");
    }
    const response = await this.get<MetricHistoryBulkIntervalResponse>("ajax-api/2.0/mlflow/metrics/get-history-bulk-interval", {
      run_ids: runIds,
      metric_key: metricKey,
      max_results: options.maxResults,
      start_step: options.startStep,
      end_step: options.endStep,
    });
    return response.metrics;
  }

  async withRun<T>(work: (run: Run) => T | Promise<T>, options?: WithRunOptions): Promise<T>;
  async withRun<T>(options: WithRunOptions, work: (run: Run) => T | Promise<T>): Promise<T>;
  async withRun<T>(experimentId: string, work: (run: Run) => T | Promise<T>, options?: WithRunOptions): Promise<T>;
  async withRun<T>(experimentId: string, options: WithRunOptions, work: (run: Run) => T | Promise<T>): Promise<T>;
  async withRun<T>(
    experimentIdOrWorkOrOptions: string | WithRunOptions | ((run: Run) => T | Promise<T>),
    workOrOptions?: WithRunOptions | ((run: Run) => T | Promise<T>),
    optionsOrWork?: WithRunOptions | ((run: Run) => T | Promise<T>),
  ): Promise<T> {
    const hasExperimentId = typeof experimentIdOrWorkOrOptions === "string";
    const experimentId = hasExperimentId ? experimentIdOrWorkOrOptions : undefined;
    const workArgument = hasExperimentId ? workOrOptions : experimentIdOrWorkOrOptions;
    const optionsArgument = hasExperimentId ? optionsOrWork : workOrOptions;
    const work = typeof workArgument === "function"
      ? workArgument
      : typeof optionsArgument === "function" ? optionsArgument : undefined;
    const options = typeof workArgument === "function"
      ? typeof optionsArgument === "object" && optionsArgument !== null ? optionsArgument : {}
      : typeof workArgument === "object" && workArgument !== null ? workArgument : {};
    if (work === undefined) throw new TypeError("withRun requires a callback.");
    const activeParentRunId = getActiveRunId();
    const { run, resumed } = await this.createOrResumeRun(experimentId, options, activeParentRunId);
    const systemMetricsMonitor = await startSystemMetricsMonitor({
      ...(options.logSystemMetrics === undefined ? {} : { enabled: options.logSystemMetrics }),
      resumed,
      metricHistory: run.data.metrics,
      logMetrics: (metrics) => this.logBatch(run.info.run_id, { metrics }),
    });
    const context = enterActiveRunContext();
    setActiveRunContextId(context, run.info.run_id);
    let result: T;
    try {
      result = await work(run);
    } catch (error) {
      endActiveRunContext(context);
      await systemMetricsMonitor?.stop();
      try {
        await this.updateRun(run.info.run_id, { status: "FAILED", endTime: Date.now() });
      } catch (closeError) {
        throw new AggregateError([error, closeError], "The run failed and its final status could not be recorded.");
      }
      recordLastActiveRun(context, run.info.run_id);
      throw error;
    }
    endActiveRunContext(context);
    await systemMetricsMonitor?.stop();
    await this.updateRun(run.info.run_id, { status: "FINISHED", endTime: Date.now() });
    recordLastActiveRun(context, run.info.run_id);
    return result;
  }

  private async createOrResumeRun(
    experimentId: string | undefined,
    options: WithRunOptions,
    activeParentRunId: string | undefined,
  ): Promise<{ run: Run; resumed: boolean }> {
    if (options.description !== undefined && typeof options.description !== "string") {
      throw new TypeError("description must be a string.");
    }
    if (options.logSystemMetrics !== undefined && typeof options.logSystemMetrics !== "boolean") {
      throw new TypeError("logSystemMetrics must be a boolean.");
    }
    const runNoteTagKey = "mlflow.note.content";
    if (options.description && options.tags?.some((tag) => tag.key === runNoteTagKey)) {
      throw new TypeError(`description cannot be combined with the '${runNoteTagKey}' tag.`);
    }
    const runTags = options.description
      ? [...(options.tags ?? []), { key: runNoteTagKey, value: options.description }]
      : options.tags;
    if (options.runId !== undefined && options.runId.trim().length === 0) throw new TypeError("runId must not be empty.");
    if (options.parentRunId !== undefined && options.parentRunId.trim().length === 0) throw new TypeError("parentRunId must not be empty.");
    let resumeRunId = options.runId?.trim();
    if (resumeRunId === undefined && activeParentRunId === undefined) {
      const environmentRunId = process.env.MLFLOW_RUN_ID?.trim();
      if (environmentRunId) {
        resumeRunId = environmentRunId;
        delete process.env.MLFLOW_RUN_ID;
      }
    }
    if (resumeRunId !== undefined) {
      if (activeParentRunId !== undefined) throw new TypeError("A run cannot be resumed inside another active run context.");
      const existingRun = await this.getRun(resumeRunId);
      if (existingRun.info.lifecycle_stage !== "active") throw new TypeError(`Run '${resumeRunId}' is deleted.`);
      if (this.activeExperimentId !== undefined && existingRun.info.experiment_id !== this.activeExperimentId) {
        throw new TypeError(`Run '${resumeRunId}' does not belong to the active experiment '${this.activeExperimentId}'.`);
      }
      await this.updateRun(resumeRunId, {
        status: "RUNNING",
        ...(options.runName === undefined ? {} : { runName: options.runName }),
      });
      if (runTags !== undefined && runTags.length > 0) await this.logBatch(resumeRunId, { tags: runTags });
      return { run: await this.getRun(resumeRunId), resumed: true };
    }

    if (activeParentRunId !== undefined && options.nested !== true) {
      throw new TypeError("A run is already active in this async context; pass nested: true to start a child run.");
    }
    const explicitParentRunId = options.parentRunId?.trim();
    if (activeParentRunId !== undefined && explicitParentRunId !== undefined && explicitParentRunId !== activeParentRunId) {
      throw new TypeError(`parentRunId '${explicitParentRunId}' does not match the active parent run '${activeParentRunId}'.`);
    }
    const parentRunId = explicitParentRunId ?? (options.nested === true ? activeParentRunId : undefined);
    if (options.nested === true && parentRunId === undefined) throw new TypeError("nested: true requires an active or explicit parent run.");
    const parent = parentRunId === undefined ? undefined : await this.getRun(parentRunId);
    if (parent !== undefined && parent.info.lifecycle_stage !== "active") {
      throw new TypeError(`Parent run '${parentRunId}' is deleted.`);
    }
    if (parent !== undefined && parent.info.status !== "RUNNING") throw new TypeError(`Parent run '${parentRunId}' is not active.`);
    const resolvedExperimentId = parent !== undefined && experimentId === undefined
      ? parent.info.experiment_id
      : await this.resolveExperimentId(experimentId);
    if (parent !== undefined && parent.info.experiment_id !== resolvedExperimentId) {
      throw new TypeError("Nested runs must use the parent's experiment.");
    }
    let tags = runTags;
    if (parentRunId !== undefined) {
      tags = [...(tags ?? []).filter((tag) => tag.key !== "mlflow.parentRunId"), { key: "mlflow.parentRunId", value: parentRunId }];
    }
    const {
      nested: _nested,
      parentRunId: _parentRunId,
      runId: _runId,
      description: _description,
      logSystemMetrics: _logSystemMetrics,
      ...createOptions
    } = options;
    const run = await this.createRun(resolvedExperimentId, { ...createOptions, ...(tags === undefined ? {} : { tags }) });
    return { run, resumed: false };
  }

  async evaluate(options: MlflowEvaluateOptions): Promise<MlflowEvaluationResult> {
    return evaluateMlflow(this, options);
  }

  async evaluateTraces(options: MlflowEvaluateTracesOptions): Promise<MlflowTraceEvaluationRowResult[]> {
    return evaluateMlflowTraces(this, options);
  }

  async evaluateDataset(options: MlflowEvaluateDatasetOptions): Promise<MlflowEvaluationResult> {
    if (options.datasetId.trim().length === 0) throw new TypeError("datasetId must not be empty.");
    const { datasetId, ...evaluationOptions } = options;
    const dataset = await this.getDataset(datasetId);
    const records: MlflowEvaluationDatasetRecord[] = [];
    const seenPageTokens = new Set<string>();
    let pageToken: string | undefined;

    while (true) {
      const page = await this.getDatasetRecords(datasetId, {
        maxResults: 1000,
        ...(pageToken === undefined ? {} : { pageToken }),
      });
      records.push(...page.items);
      const nextPageToken = page.nextPageToken;
      if (nextPageToken === undefined || nextPageToken.length === 0) break;
      if (seenPageTokens.has(nextPageToken)) throw new Error("The evaluation dataset returned a repeated page token.");
      seenPageTokens.add(nextPageToken);
      pageToken = nextPageToken;
    }

    const latestDataset = await this.getDataset(datasetId);
    if (latestDataset.digest !== dataset.digest) {
      throw new Error("The evaluation dataset changed while its records were being read. Retry against a stable dataset version.");
    }

    const data = records.map((record) => ({
      inputs: record.inputs,
      ...(record.expectations === undefined ? {} : { expectations: record.expectations }),
      ...(record.outputs === undefined ? {} : { outputs: record.outputs }),
      datasetRecordId: record.dataset_record_id,
    }));
    return evaluateMlflow(this, { ...evaluationOptions, data, datasetName: dataset.name }, dataset);
  }

  async createDataset(options: CreateEvaluationDatasetOptions): Promise<MlflowEvaluationDataset> {
    const response = await this.post<EvaluationDatasetResponse>("api/3.0/mlflow/datasets/create", {
      name: options.name,
      experiment_ids: options.experimentIds?.length === 0 ? undefined : options.experimentIds,
      tags: options.tags === undefined ? undefined : JSON.stringify(options.tags),
      schema: options.schema,
      profile: options.profile,
      source_type: options.sourceType,
      source: options.source,
      created_by: options.createdBy,
    });
    return evaluationDatasetFromRest(response.dataset);
  }

  async getDataset(datasetId: string, options: GetEvaluationDatasetOptions = {}): Promise<MlflowEvaluationDataset> {
    const response = await this.get<EvaluationDatasetResponse>(`api/3.0/mlflow/datasets/${encodeURIComponent(datasetId)}`, {
      page_token: options.pageToken,
    });
    return evaluationDatasetFromRest(response.dataset);
  }

  async searchEvaluationDatasets(options: SearchEvaluationDatasetsOptions = {}): Promise<Page<MlflowEvaluationDataset>> {
    const response = await this.post<EvaluationDatasetsResponse>("api/3.0/mlflow/datasets/search", {
      experiment_ids: options.experimentIds,
      filter_string: options.filter,
      order_by: options.orderBy,
      max_results: options.maxResults,
      page_token: options.pageToken,
    });
    return page((response.datasets ?? []).map(evaluationDatasetFromRest), response.next_page_token);
  }

  async deleteDataset(datasetId: string): Promise<void> {
    await this.http.requestJson(`api/3.0/mlflow/datasets/${encodeURIComponent(datasetId)}`, { method: "DELETE" });
  }

  async getDatasetRecords(datasetId: string, options: GetEvaluationDatasetRecordsOptions = {}): Promise<Page<MlflowEvaluationDatasetRecord>> {
    const response = await this.get<EvaluationDatasetRecordsResponse>(
      `api/3.0/mlflow/datasets/${encodeURIComponent(datasetId)}/records`,
      { max_results: options.maxResults, page_token: options.pageToken },
    );
    return page(parseEvaluationDatasetRecordsResponse(response.records), response.next_page_token);
  }

  async upsertDatasetRecords(
    datasetId: string,
    records: readonly MlflowEvaluationDatasetRecordInput[],
    updatedBy?: string,
  ): Promise<{ insertedCount: number; updatedCount: number }> {
    const response = await this.post<{ inserted_count: number; updated_count: number }>(
      `api/3.0/mlflow/datasets/${encodeURIComponent(datasetId)}/records`,
      {
        records: JSON.stringify(records.map(evaluationDatasetRecordToRestPayload)),
        updated_by: updatedBy,
      },
    );
    return { insertedCount: response.inserted_count, updatedCount: response.updated_count };
  }

  async deleteDatasetRecords(datasetId: string, datasetRecordIds: readonly string[]): Promise<number> {
    const response = await this.http.requestJson<{ deleted_count: number }>(
      `api/3.0/mlflow/datasets/${encodeURIComponent(datasetId)}/records`,
      { method: "DELETE", body: { dataset_record_ids: datasetRecordIds } },
    );
    return response.deleted_count;
  }

  async getDatasetExperimentIds(datasetId: string): Promise<string[]> {
    const response = await this.get<{ experiment_ids: string[] }>(
      `api/3.0/mlflow/datasets/${encodeURIComponent(datasetId)}/experiment-ids`,
      {},
    );
    return response.experiment_ids;
  }

  async addDatasetToExperiments(datasetId: string, experimentIds: readonly string[]): Promise<MlflowEvaluationDataset> {
    const response = await this.post<EvaluationDatasetResponse>(
      `api/3.0/mlflow/datasets/${encodeURIComponent(datasetId)}/add-experiments`,
      { experiment_ids: experimentIds },
    );
    return evaluationDatasetFromRest(response.dataset);
  }

  async removeDatasetFromExperiments(datasetId: string, experimentIds: readonly string[]): Promise<MlflowEvaluationDataset> {
    const response = await this.post<EvaluationDatasetResponse>(
      `api/3.0/mlflow/datasets/${encodeURIComponent(datasetId)}/remove-experiments`,
      { experiment_ids: experimentIds },
    );
    return evaluationDatasetFromRest(response.dataset);
  }

  async setDatasetTags(datasetId: string, tags: Record<string, string>): Promise<void> {
    await this.patch(`api/3.0/mlflow/datasets/${encodeURIComponent(datasetId)}/tags`, {
      tags: JSON.stringify(tags),
    });
  }

  async deleteDatasetTag(datasetId: string, key: string): Promise<void> {
    await this.http.requestJson(
      `api/3.0/mlflow/datasets/${encodeURIComponent(datasetId)}/tags/${encodeURIComponent(key)}`,
      { method: "DELETE" },
    );
  }

  async withTrace<T>(
    experimentId: string,
    options: MlflowTraceOptions,
    work: (context: MlflowTraceContext) => T | Promise<T>,
  ): Promise<T> {
    return traceMlflow(this, experimentId, options, work);
  }

  setActiveModel(modelId: string): void {
    setActiveModelContext(modelId);
  }

  getActiveModelId(): string | undefined {
    return getActiveModelId();
  }

  clearActiveModel(): void {
    clearActiveModelContext();
  }

  async withActiveModel<T>(
    selection: ActiveModelSelection,
    work: (model: LoggedModel) => T | Promise<T>,
  ): Promise<T> {
    if (typeof work !== "function") throw new TypeError("withActiveModel requires a callback.");
    const model = await this.resolveActiveModel(selection);
    return await withActiveModelContext(model.info.model_id, () => work(model));
  }

  tracedOpenAI<T extends object>(openAiClient: T, options: OpenAITracingOptions): T {
    return tracedOpenAI(openAiClient, this, options);
  }

  tracedAnthropic<T extends object>(anthropicClient: T, options: AnthropicTracingOptions): T {
    return tracedAnthropic(anthropicClient, this, options);
  }

  async registerPrompt(
    name: string,
    template: MlflowPromptTemplate,
    options: RegisterPromptOptions = {},
  ): Promise<MlflowPromptVersion> {
    const response = await this.post<PromptVersionResponse>("api/3.0/mlflow/prompts/register", {
      name,
      template,
      description: options.description,
      commit_message: options.commitMessage,
      tags: options.tags,
      model_config: options.modelConfig,
      response_format: options.responseFormat,
    });
    this.invalidatePromptCache(name);
    return new MlflowPromptVersion(response.prompt_version);
  }

  async getJob(jobId: string): Promise<MlflowJob> {
    return this.get(`ajax-api/3.0/mlflow/jobs/${encodeURIComponent(jobId)}`, {});
  }

  async cancelJob(jobId: string): Promise<MlflowJob> {
    return this.patch(`ajax-api/3.0/mlflow/jobs/cancel/${encodeURIComponent(jobId)}`, {});
  }

  async invokeScorer(options: InvokeMlflowScorerOptions): Promise<MlflowScorerInvocationJob[]> {
    const response = await this.post<{ jobs: MlflowScorerInvocationJob[] }>("ajax-api/3.0/mlflow/scorer/invoke", {
      experiment_id: options.experimentId,
      serialized_scorer: options.serializedScorer,
      trace_ids: options.traceIds,
      scorer_name: options.scorerName,
      scorer_version: options.scorerVersion,
      log_assessments: options.logAssessments,
    });
    return response.jobs;
  }

  async invokeGenaiEvaluation(options: InvokeMlflowGenaiEvaluationOptions): Promise<MlflowGenaiEvaluationJob> {
    return this.post("ajax-api/3.0/mlflow/genai/evaluate/invoke", {
      experiment_id: options.experimentId,
      trace_ids: options.traceIds,
      serialized_scorers: options.serializedScorers,
      scorer_versions: options.scorerVersions,
    });
  }

  async createPromptOptimizationJob(
    options: CreateMlflowPromptOptimizationJobOptions,
  ): Promise<MlflowPromptOptimizationJob> {
    const response = await this.post<{ job: MlflowPromptOptimizationJob }>("api/3.0/mlflow/prompt-optimization/jobs", {
      experiment_id: options.experimentId,
      source_prompt_uri: options.sourcePromptUri,
      config: options.config,
      ...(options.tags === undefined ? {} : { tags: options.tags }),
    });
    return response.job;
  }

  async getPromptOptimizationJob(jobId: string): Promise<MlflowPromptOptimizationJob> {
    const response = await this.get<{ job: MlflowPromptOptimizationJob }>(
      `api/3.0/mlflow/prompt-optimization/jobs/${encodeURIComponent(jobId)}`,
      {},
    );
    return response.job;
  }

  async searchPromptOptimizationJobs(experimentId?: string): Promise<MlflowPromptOptimizationJob[]> {
    const response = await this.post<{ jobs: MlflowPromptOptimizationJob[] }>(
      "api/3.0/mlflow/prompt-optimization/jobs/search",
      experimentId === undefined ? {} : { experiment_id: experimentId },
    );
    return response.jobs;
  }

  async cancelPromptOptimizationJob(jobId: string): Promise<MlflowPromptOptimizationJob> {
    const response = await this.post<{ job: MlflowPromptOptimizationJob }>(
      `api/3.0/mlflow/prompt-optimization/jobs/${encodeURIComponent(jobId)}/cancel`,
      {},
    );
    return response.job;
  }

  async deletePromptOptimizationJob(jobId: string): Promise<void> {
    await this.delete(`api/3.0/mlflow/prompt-optimization/jobs/${encodeURIComponent(jobId)}`, {});
  }

  async getPrompt(name: string): Promise<MlflowPrompt> {
    const response = await this.get<PromptInfoResponse>("api/3.0/mlflow/prompts/get-info", { name });
    return response.prompt;
  }

  async getPromptVersion(nameOrUri: string, version?: string | number): Promise<MlflowPromptVersion> {
    if (version !== undefined && nameOrUri.startsWith("prompts:/")) {
      throw new TypeError("Pass either a prompt URI or a separate version.");
    }
    const reference = version === undefined
      ? parsePromptReference(nameOrUri)
      : { name: nameOrUri, ...(version === undefined ? {} : { version: String(version) }) };
    const response = await this.get<PromptVersionResponse>("api/3.0/mlflow/prompts/get", {
      name: reference.name,
      version: reference.version,
    });
    return new MlflowPromptVersion(response.prompt_version);
  }

  async loadPrompt(
    nameOrUri: string,
    options: { cacheTtlSeconds?: number } = {},
  ): Promise<MlflowPromptVersion> {
    const reference = parsePromptReference(nameOrUri);
    const isVersion = reference.version !== undefined && /^\d+$/.test(reference.version);
    const ttlSeconds = options.cacheTtlSeconds ?? (isVersion ? undefined : 60);
    if (ttlSeconds !== undefined && (!Number.isFinite(ttlSeconds) || ttlSeconds < 0)) {
      throw new TypeError("cacheTtlSeconds must be a non-negative finite number.");
    }
    const cacheKey = `${reference.name}@${reference.version ?? "latest"}`;
    const cached = this.promptCache.get(cacheKey);
    if (ttlSeconds !== 0 && cached !== undefined && cached.expiresAt > Date.now()) return cached.value;

    const prompt = await this.getPromptVersion(reference.name, reference.version);
    if (ttlSeconds !== 0) {
      this.promptCache.set(cacheKey, {
        name: reference.name,
        expiresAt: ttlSeconds === undefined ? Number.POSITIVE_INFINITY : Date.now() + ttlSeconds * 1000,
        value: prompt,
      });
    }
    return prompt;
  }

  async searchPrompts(options: SearchPromptsOptions = {}): Promise<Page<MlflowPrompt>> {
    const response = await this.get<PromptsResponse>("api/3.0/mlflow/prompts/search", {
      max_results: options.maxResults,
      page_token: options.pageToken,
    });
    return page(response.prompts, response.next_page_token);
  }

  async searchPromptVersions(name: string, options: SearchPromptVersionsOptions = {}): Promise<Page<MlflowPromptVersion>> {
    const response = await this.get<PromptVersionsResponse>("api/3.0/mlflow/prompts/versions/search", {
      name,
      max_results: options.maxResults,
      page_token: options.pageToken,
    });
    const result = page(response.prompt_versions, response.next_page_token);
    return {
      items: result.items.map((version) => new MlflowPromptVersion(version)),
      ...(result.nextPageToken === undefined ? {} : { nextPageToken: result.nextPageToken }),
    };
  }

  async deletePrompt(name: string): Promise<void> {
    await this.delete("api/3.0/mlflow/prompts/delete", { name });
    this.invalidatePromptCache(name);
  }

  async deletePromptVersion(name: string, version: number): Promise<void> {
    await this.delete("api/3.0/mlflow/prompts/versions/delete", { name, version });
    this.invalidatePromptCache(name);
  }

  async setPromptAlias(name: string, alias: string, version: number): Promise<void> {
    await this.post("api/3.0/mlflow/prompts/aliases/set", { name, alias, version });
    this.invalidatePromptCache(name);
  }

  async deletePromptAlias(name: string, alias: string): Promise<void> {
    await this.delete("api/3.0/mlflow/prompts/aliases/delete", { name, alias });
    this.invalidatePromptCache(name);
  }

  async setPromptTag(name: string, key: string, value: string): Promise<void> {
    await this.http.requestJson("api/3.0/mlflow/prompts/tags/set", {
      method: "PUT",
      body: { name, key, value },
    });
    this.invalidatePromptCache(name);
  }

  async deletePromptTag(name: string, key: string): Promise<void> {
    await this.delete("api/3.0/mlflow/prompts/tags/delete", { name, key });
    this.invalidatePromptCache(name);
  }

  async setPromptVersionTag(name: string, version: number, key: string, value: string): Promise<void> {
    await this.http.requestJson("api/3.0/mlflow/prompts/versions/tags/set", {
      method: "PUT",
      body: { name, version, key, value },
    });
    this.invalidatePromptCache(name);
  }

  async deletePromptVersionTag(name: string, version: number, key: string): Promise<void> {
    await this.delete("api/3.0/mlflow/prompts/versions/tags/delete", { name, version, key });
    this.invalidatePromptCache(name);
  }

  async setPromptModelConfig(
    name: string,
    version: number,
    modelConfig: Record<string, unknown>,
  ): Promise<MlflowPromptVersion> {
    const response = await this.http.requestJson<PromptVersionResponse>("api/3.0/mlflow/prompts/model-config/set", {
      method: "PUT",
      body: { name, version, model_config: modelConfig },
    });
    this.invalidatePromptCache(name);
    return new MlflowPromptVersion(response.prompt_version);
  }

  async deletePromptModelConfig(name: string, version: number): Promise<MlflowPromptVersion> {
    const response = await this.http.requestJson<PromptVersionResponse>("api/3.0/mlflow/prompts/model-config/delete", {
      method: "DELETE",
      query: { name, version },
    });
    this.invalidatePromptCache(name);
    return new MlflowPromptVersion(response.prompt_version);
  }

  async createSkill(name: string, options: CreateMlflowSkillOptions = {}): Promise<MlflowSkill> {
    return await this.post<MlflowSkill>("api/3.0/mlflow/skills", {
      name,
      organization: options.organization,
      description: options.description,
      icons: options.icons,
    });
  }

  async searchSkills(options: SearchMlflowSkillsOptions = {}): Promise<Page<MlflowSkill>> {
    const response = await this.get<{ skills: MlflowSkill[]; next_page_token?: string }>(
      "api/3.0/mlflow/skills",
      {
        filter_string: options.filterString,
        max_results: options.maxResults,
        order_by: options.orderBy,
        page_token: options.pageToken,
      },
    );
    return page(response.skills, response.next_page_token);
  }

  async getSkill(name: string, organization = ""): Promise<MlflowSkill> {
    return await this.get<MlflowSkill>(this.skillPath(name, organization), {});
  }

  async updateSkill(name: string, options: UpdateMlflowSkillOptions, organization = ""): Promise<MlflowSkill> {
    return await this.patch<MlflowSkill>(this.skillPath(name, organization), {
      description: options.description,
      icons: options.icons,
    });
  }

  async deleteSkill(name: string, organization = ""): Promise<void> {
    await this.http.requestJson(this.skillPath(name, organization), { method: "DELETE" });
  }

  async createSkillVersion(name: string, options: CreateMlflowSkillVersionOptions): Promise<MlflowSkillVersion> {
    const { organization, sourceType, ...versionOptions } = options;
    return await this.post<MlflowSkillVersion>(`${this.skillPath(name, organization)}/versions`, {
      name,
      organization,
      source_type: sourceType,
      source: versionOptions.source,
      ref: versionOptions.ref,
      subpath: versionOptions.subpath,
      digest: versionOptions.digest,
      status: versionOptions.status,
    });
  }

  async uploadSkillArchive(
    name: string,
    archive: Blob | Uint8Array,
    options: UploadMlflowSkillArchiveOptions = {},
  ): Promise<MlflowSkillVersion> {
    const content = archive instanceof Blob ? archive : new Blob([Buffer.from(archive)]);
    const form = new FormData();
    form.set("metadata", JSON.stringify({
      name,
      organization: options.organization,
      digest: options.digest,
      status: options.status,
    }));
    form.set("content", content, "content.tar.gz");
    return await this.http.requestFormData<MlflowSkillVersion>(
      `${this.skillPath(name, options.organization)}/versions`,
      form,
    );
  }

  async bulkRegisterSkills(options: BulkRegisterMlflowSkillsOptions): Promise<MlflowSkillVersion[]> {
    const response = await this.post<{ skill_versions: MlflowSkillVersion[] }>("api/3.0/mlflow/skills/bulk-register", {
      organization: options.organization,
      skills: options.skills.map((skill) => ({
        name: skill.name,
        source_type: skill.sourceType,
        source: skill.source,
        ref: skill.ref,
        subpath: skill.subpath,
        digest: skill.digest,
        status: skill.status,
      })),
    });
    return response.skill_versions;
  }

  async searchSkillVersions(
    name: string,
    options: SearchMlflowSkillsOptions = {},
    organization = "",
  ): Promise<Page<MlflowSkillVersion>> {
    const response = await this.get<{ skill_versions: MlflowSkillVersion[]; next_page_token?: string }>(
      `${this.skillPath(name, organization)}/versions`,
      {
        filter_string: options.filterString,
        max_results: options.maxResults,
        order_by: options.orderBy,
        page_token: options.pageToken,
      },
    );
    return page(response.skill_versions, response.next_page_token);
  }

  async getSkillVersion(name: string, version: number, organization = ""): Promise<MlflowSkillVersion> {
    return await this.get<MlflowSkillVersion>(`${this.skillPath(name, organization)}/versions/${version}`, {});
  }

  async getSkillVersionByAlias(name: string, alias: string, organization = ""): Promise<MlflowSkillVersion> {
    return await this.get<MlflowSkillVersion>(
      `${this.skillPath(name, organization)}/aliases/${encodeURIComponent(alias)}`,
      {},
    );
  }

  async getLatestSkillVersion(name: string, organization = ""): Promise<MlflowSkillVersion> {
    return await this.getSkillVersionByAlias(name, "latest", organization);
  }

  async pullSkill(
    skillUri: string,
    destination?: string,
    options: PullMlflowSkillOptions = {},
  ): Promise<string> {
    const parsed = parseSkillUri(skillUri);
    const version = parsed.version !== undefined
      ? await this.getSkillVersion(parsed.name, parsed.version, parsed.organization)
      : parsed.alias !== undefined
        ? await this.getSkillVersionByAlias(parsed.name, parsed.alias, parsed.organization)
        : await this.getLatestSkillVersion(parsed.name, parsed.organization);
    const owner = `Skill ${parsed.name}/${version.version}`;
    return await pullSkillContent(version, destination ?? parsed.name, options, {
      requestExternal: async (url, request) => await this.http.requestExternalRaw(url, request),
      listArtifacts: async (source, path, pageToken) => {
        const artifactPath = path.length === 0 ? source : `${source.replace(/\/$/, "")}/${path}`;
        return await this.http.requestJson<ArtifactsResponse>("api/2.0/mlflow-artifacts/artifacts", {
          method: "GET",
          query: { path: artifactPath, page_token: pageToken },
          signal: AbortSignal.timeout(60_000),
        });
      },
      downloadArtifact: async (source, path) => {
        const route = this.artifactRouteFromUri(source, owner, path);
        return await this.http.requestRaw(route, { method: "GET", signal: AbortSignal.timeout(60_000) });
      },
    });
  }

  async listSkillArtifacts(
    name: string,
    version: number,
    path = "",
    pageToken?: string,
    organization = "",
  ): Promise<Page<FileInfo>> {
    const skillVersion = await this.getSkillVersion(name, version, organization);
    const source = this.skillArtifactUri(skillVersion);
    const artifactPath = path.length === 0 ? "" : `/${normalizeArtifactPath(path).join("/")}`;
    const response = await this.get<ArtifactsResponse>("api/2.0/mlflow-artifacts/artifacts", {
      path: `${source}${artifactPath}`,
      page_token: pageToken,
    });
    return page(response.files, response.next_page_token);
  }

  async downloadSkillArtifact(
    name: string,
    version: number,
    artifactPath: string,
    organization = "",
  ): Promise<Uint8Array> {
    const skillVersion = await this.getSkillVersion(name, version, organization);
    const route = this.artifactRouteFromUri(
      this.skillArtifactUri(skillVersion),
      `Skill ${name}/${version}`,
      artifactPath,
    );
    const response = await this.http.requestRaw(route, { method: "GET" });
    return new Uint8Array(await response.arrayBuffer());
  }

  async updateSkillVersion(
    name: string,
    version: number,
    options: UpdateMlflowSkillVersionOptions,
    organization = "",
  ): Promise<MlflowSkillVersion> {
    return await this.patch<MlflowSkillVersion>(`${this.skillPath(name, organization)}/versions/${version}`, {
      status: options.status,
    });
  }

  async deleteSkillVersion(name: string, version: number, organization = ""): Promise<void> {
    await this.http.requestJson(`${this.skillPath(name, organization)}/versions/${version}`, { method: "DELETE" });
  }

  async setSkillAlias(name: string, alias: string, version: number, organization = ""): Promise<void> {
    await this.post(`${this.skillPath(name, organization)}/aliases`, { alias, version });
  }

  async deleteSkillAlias(name: string, alias: string, organization = ""): Promise<void> {
    await this.http.requestJson(`${this.skillPath(name, organization)}/aliases/${encodeURIComponent(alias)}`, { method: "DELETE" });
  }

  async setSkillTag(name: string, key: string, value: string, organization = ""): Promise<void> {
    await this.post(`${this.skillPath(name, organization)}/tags`, { key, value });
  }

  async deleteSkillTag(name: string, key: string, organization = ""): Promise<void> {
    await this.http.requestJson(`${this.skillPath(name, organization)}/tags/${encodeURIComponent(key)}`, { method: "DELETE" });
  }

  async setSkillVersionTag(name: string, version: number, key: string, value: string, organization = ""): Promise<void> {
    await this.post(`${this.skillPath(name, organization)}/versions/${version}/tags`, { key, value });
  }

  async deleteSkillVersionTag(name: string, version: number, key: string, organization = ""): Promise<void> {
    await this.http.requestJson(
      `${this.skillPath(name, organization)}/versions/${version}/tags/${encodeURIComponent(key)}`,
      { method: "DELETE" },
    );
  }

  async createMcpServer(name: string, options: CreateMlflowMcpServerOptions = {}): Promise<MlflowMcpServer> {
    return await this.post<MlflowMcpServer>("api/3.0/mlflow/mcp-servers", {
      name,
      description: options.description,
      icons: options.icons,
    });
  }

  async searchMcpServers(options: SearchMlflowMcpRegistryOptions = {}): Promise<Page<MlflowMcpServer>> {
    const response = await this.get<{ mcp_servers: MlflowMcpServer[]; next_page_token?: string }>(
      "api/3.0/mlflow/mcp-servers",
      {
        filter_string: options.filterString,
        max_results: options.maxResults,
        order_by: options.orderBy,
        page_token: options.pageToken,
      },
    );
    return page(response.mcp_servers, response.next_page_token);
  }

  async getMcpServer(name: string): Promise<MlflowMcpServer> {
    return await this.get<MlflowMcpServer>(`api/3.0/mlflow/mcp-servers/${encodeURIComponent(name)}`, {});
  }

  async updateMcpServer(name: string, options: UpdateMlflowMcpServerOptions): Promise<MlflowMcpServer> {
    return await this.patch<MlflowMcpServer>(`api/3.0/mlflow/mcp-servers/${encodeURIComponent(name)}`, {
      display_name: options.displayName,
      description: options.description,
      icons: options.icons,
    });
  }

  async deleteMcpServer(name: string): Promise<void> {
    await this.http.requestJson(`api/3.0/mlflow/mcp-servers/${encodeURIComponent(name)}`, { method: "DELETE" });
  }

  async createMcpServerVersion(
    serverJson: Record<string, unknown>,
    options: CreateMlflowMcpServerVersionOptions = {},
  ): Promise<MlflowMcpServerVersion> {
    const name = serverJson.name;
    if (typeof name !== "string" || name.length === 0) {
      throw new TypeError("serverJson.name must be a non-empty string.");
    }
    return await this.post<MlflowMcpServerVersion>(
      `api/3.0/mlflow/mcp-servers/${encodeURIComponent(name)}/versions`,
      {
        server_json: serverJson,
        status: options.status,
        source: options.source,
        tools: options.tools,
        connect_options: options.connectOptions,
      },
    );
  }

  async searchMcpServerVersions(
    name: string,
    options: SearchMlflowMcpRegistryOptions = {},
  ): Promise<Page<MlflowMcpServerVersion>> {
    const response = await this.get<{ mcp_server_versions: MlflowMcpServerVersion[]; next_page_token?: string }>(
      `api/3.0/mlflow/mcp-servers/${encodeURIComponent(name)}/versions`,
      {
        filter_string: options.filterString,
        max_results: options.maxResults,
        order_by: options.orderBy,
        page_token: options.pageToken,
      },
    );
    return page(response.mcp_server_versions, response.next_page_token);
  }

  async getMcpServerVersion(name: string, version: string): Promise<MlflowMcpServerVersion> {
    return await this.get<MlflowMcpServerVersion>(
      `api/3.0/mlflow/mcp-servers/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}`,
      {},
    );
  }

  async getMcpServerVersionByAlias(name: string, alias: string): Promise<MlflowMcpServerVersion> {
    return await this.get<MlflowMcpServerVersion>(
      `api/3.0/mlflow/mcp-servers/${encodeURIComponent(name)}/aliases/${encodeURIComponent(alias)}`,
      {},
    );
  }

  async getLatestMcpServerVersion(name: string): Promise<MlflowMcpServerVersion> {
    return await this.getMcpServerVersionByAlias(name, "latest");
  }

  async updateMcpServerVersion(
    name: string,
    version: string,
    options: UpdateMlflowMcpServerVersionOptions,
  ): Promise<MlflowMcpServerVersion> {
    return await this.patch<MlflowMcpServerVersion>(
      `api/3.0/mlflow/mcp-servers/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}`,
      {
        status: options.status,
        tools: options.tools,
        connect_options: options.connectOptions,
      },
    );
  }

  async deleteMcpServerVersion(name: string, version: string): Promise<void> {
    await this.http.requestJson(
      `api/3.0/mlflow/mcp-servers/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}`,
      { method: "DELETE" },
    );
  }

  async setMcpServerTag(name: string, key: string, value: string): Promise<void> {
    await this.post(`api/3.0/mlflow/mcp-servers/${encodeURIComponent(name)}/tags`, { key, value });
  }

  async deleteMcpServerTag(name: string, key: string): Promise<void> {
    await this.http.requestJson(
      `api/3.0/mlflow/mcp-servers/${encodeURIComponent(name)}/tags/${encodeURIComponent(key)}`,
      { method: "DELETE" },
    );
  }

  async setMcpServerVersionTag(name: string, version: string, key: string, value: string): Promise<void> {
    await this.post(
      `api/3.0/mlflow/mcp-servers/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}/tags`,
      { key, value },
    );
  }

  async deleteMcpServerVersionTag(name: string, version: string, key: string): Promise<void> {
    await this.http.requestJson(
      `api/3.0/mlflow/mcp-servers/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}/tags/${encodeURIComponent(key)}`,
      { method: "DELETE" },
    );
  }

  async setMcpServerAlias(name: string, alias: string, version: string): Promise<void> {
    await this.post(`api/3.0/mlflow/mcp-servers/${encodeURIComponent(name)}/aliases`, { alias, version });
  }

  async deleteMcpServerAlias(name: string, alias: string): Promise<void> {
    await this.http.requestJson(
      `api/3.0/mlflow/mcp-servers/${encodeURIComponent(name)}/aliases/${encodeURIComponent(alias)}`,
      { method: "DELETE" },
    );
  }

  async createMcpAccessEndpoint(
    name: string,
    options: CreateMlflowMcpAccessEndpointOptions,
  ): Promise<MlflowMcpAccessEndpoint> {
    return await this.post<MlflowMcpAccessEndpoint>(
      `api/3.0/mlflow/mcp-servers/${encodeURIComponent(name)}/endpoints`,
      {
        server_version: options.serverVersion,
        server_alias: options.serverAlias,
        url: options.url,
        transport_type: options.transportType,
      },
    );
  }

  async searchMcpAccessEndpoints(options: SearchMlflowMcpAccessEndpointsOptions = {}): Promise<Page<MlflowMcpAccessEndpoint>> {
    const response = await this.get<{ mcp_access_endpoints: MlflowMcpAccessEndpoint[]; next_page_token?: string }>(
      "api/3.0/mlflow/mcp-servers/endpoints",
      {
        server_name: options.serverName,
        server_version: options.serverVersion,
        server_alias: options.serverAlias,
        filter_string: options.filterString,
        max_results: options.maxResults,
        order_by: options.orderBy,
        page_token: options.pageToken,
      },
    );
    return page(response.mcp_access_endpoints, response.next_page_token);
  }

  async getMcpAccessEndpoint(name: string, endpointId: string): Promise<MlflowMcpAccessEndpoint> {
    return await this.get<MlflowMcpAccessEndpoint>(
      `api/3.0/mlflow/mcp-servers/${encodeURIComponent(name)}/endpoints/${encodeURIComponent(endpointId)}`,
      {},
    );
  }

  async searchMcpServerAccessEndpoints(
    name: string,
    options: SearchMlflowMcpAccessEndpointsOptions = {},
  ): Promise<Page<MlflowMcpAccessEndpoint>> {
    const response = await this.get<{ mcp_access_endpoints: MlflowMcpAccessEndpoint[]; next_page_token?: string }>(
      `api/3.0/mlflow/mcp-servers/${encodeURIComponent(name)}/endpoints`,
      {
        server_version: options.serverVersion,
        server_alias: options.serverAlias,
        filter_string: options.filterString,
        max_results: options.maxResults,
        order_by: options.orderBy,
        page_token: options.pageToken,
      },
    );
    return page(response.mcp_access_endpoints, response.next_page_token);
  }

  async updateMcpAccessEndpoint(
    name: string,
    endpointId: string,
    options: UpdateMlflowMcpAccessEndpointOptions,
  ): Promise<MlflowMcpAccessEndpoint> {
    return await this.patch<MlflowMcpAccessEndpoint>(
      `api/3.0/mlflow/mcp-servers/${encodeURIComponent(name)}/endpoints/${encodeURIComponent(endpointId)}`,
      {
        server_version: options.serverVersion,
        server_alias: options.serverAlias,
        url: options.url,
        transport_type: options.transportType,
      },
    );
  }

  async deleteMcpAccessEndpoint(name: string, endpointId: string): Promise<void> {
    await this.http.requestJson(
      `api/3.0/mlflow/mcp-servers/${encodeURIComponent(name)}/endpoints/${encodeURIComponent(endpointId)}`,
      { method: "DELETE" },
    );
  }

  async listArtifacts(runId: string, path?: string, pageToken?: string): Promise<Page<FileInfo>> {
    const run = await this.getRun(runId);
    if (isDirectCloudArtifactUri(run.info.artifact_uri)) {
      return await withDirectArtifactRepository(run.info.artifact_uri, async (repository) => await repository.list(path, pageToken));
    }
    const response = await this.get<ArtifactsResponse>("api/2.0/mlflow/artifacts/list", {
      run_id: runId,
      path,
      page_token: pageToken,
    });
    return page(response.files, response.next_page_token);
  }

  async listArtifactsByUri(artifactUri: string, path?: string, pageToken?: string): Promise<Page<FileInfo>> {
    if (isDirectCloudArtifactUri(artifactUri)) {
      return await withDirectArtifactRepository(artifactUri, async (repository) => await repository.list(path, pageToken));
    }
    const root = this.artifactRootFromUri(artifactUri, "Model artifact URI");
    const relativePath = path === undefined || path.length === 0 ? [] : normalizeArtifactPath(path);
    const artifactPath = [...root, ...relativePath].join("/");
    const response = await this.get<ArtifactsResponse>("api/2.0/mlflow-artifacts/artifacts", {
      path: `mlflow-artifacts:/${artifactPath}`,
      page_token: pageToken,
    });
    const files = response.files?.map((file) => ({
      ...file,
      path: [...relativePath, file.path].join("/"),
    }));
    return page(files, response.next_page_token);
  }

  async downloadArtifactToFileByUri(artifactUri: string, artifactPath: string, destination: string): Promise<void> {
    if (isDirectCloudArtifactUri(artifactUri)) {
      await withDirectArtifactRepository(artifactUri, async (repository) => {
        await pipeline(await repository.open(artifactPath), createWriteStream(destination));
      });
      return;
    }
    const route = this.artifactRouteFromUri(artifactUri, "Model artifact URI", artifactPath);
    await this.writeArtifactStreamToFile(route, destination);
  }

  async downloadModelArtifactsToDirectory(modelUri: string, destinationDirectory: string): Promise<void> {
    const source = await this.resolveModelArtifactSource(modelUri, new Set());
    const destinationRoot = resolve(destinationDirectory);
    await mkdir(destinationRoot, { recursive: true });
    if (source.kind === "local") {
      await copyModelDirectory(source.path, destinationRoot);
      return;
    }

    if (source.kind === "run") {
      await this.downloadModelArtifactTree(
        source.artifactPath,
        destinationRoot,
        async (path, pageToken) => await this.listArtifacts(source.runId, path, pageToken),
        async (path, destination) => await this.downloadArtifactToFile(source.runId, path, destination),
      );
      return;
    }

    if (source.kind === "logged-model") {
      await this.downloadModelArtifactTree(
        source.artifactPath,
        destinationRoot,
        async (path, pageToken) => await this.listLoggedModelArtifacts(source.modelId, path, pageToken),
        async (path, destination) => await this.downloadLoggedModelArtifactToFile(source.modelId, path, destination),
      );
      return;
    }

    if (source.kind === "object-store") {
      await withDirectArtifactRepository(source.artifactUri, async (repository) => {
        await this.downloadModelArtifactTree(
          source.artifactPath,
          destinationRoot,
          async (path, pageToken) => await repository.list(path, pageToken),
          async (path, destination) => await pipeline(await repository.open(path), createWriteStream(destination)),
        );
      });
      return;
    }

    await this.downloadModelArtifactTree(
      source.artifactPath,
      destinationRoot,
      async (path, pageToken) => await this.listArtifactsByUri(source.artifactUri, path, pageToken),
      async (path, destination) => await this.downloadArtifactToFileByUri(source.artifactUri, path, destination),
    );
  }

  async updateModelPipRequirements(
    modelUri: string,
    operation: MlflowModelPipRequirementsOperation,
    requirements: string[],
  ): Promise<void> {
    const uri = modelUri.trim();
    if (operation !== "add" && operation !== "remove") {
      throw new TypeError("The requirements operation must be add or remove.");
    }
    if (!Array.isArray(requirements) || requirements.some((requirement) => typeof requirement !== "string")) {
      throw new TypeError("Model requirements must be an array of strings.");
    }
    if (uri.startsWith("models:/") && !isLoggedModelArtifactUri(uri)) {
      throw new MlflowError(
        "Registered model URI '" + uri + "' is read-only. Update the original run artifact or logged model instead.",
      );
    }

    const source = await this.resolveModelArtifactSource(uri, new Set());
    const [requirementsTxt, condaYaml] = await Promise.all([
      this.readResolvedModelArtifact(source, "requirements.txt"),
      this.readResolvedModelArtifact(source, "conda.yaml"),
    ]);
    const updated = updateModelPipRequirementsFiles(requirementsTxt, condaYaml, operation, requirements);
    await this.writeResolvedModelArtifact(source, "conda.yaml", updated.condaYaml, "application/yaml");
    await this.writeResolvedModelArtifact(source, "requirements.txt", updated.requirementsTxt, "text/plain; charset=utf-8");
  }

  async createLoggedModel(experimentId: string, options: CreateLoggedModelOptions = {}): Promise<LoggedModel> {
    const params = options.params ?? [];
    const response = await this.post<LoggedModelResponse>("api/2.0/mlflow/logged-models", {
      experiment_id: experimentId,
      name: options.name,
      model_type: options.modelType,
      source_run_id: options.sourceRunId,
      params: params.slice(0, 100),
      tags: options.tags,
    });
    if (params.length > 100) {
      await this.logLoggedModelParams(response.model.info.model_id, params.slice(100));
      return this.getLoggedModel(response.model.info.model_id);
    }
    return response.model;
  }

  async createExternalModel(experimentId: string, options: CreateExternalModelOptions = {}): Promise<LoggedModel> {
    const tags = [
      ...(options.tags ?? []).filter((tag) => tag.key !== "mlflow.modelIsExternal"),
      { key: "mlflow.modelIsExternal", value: "true" },
    ];
    const model = await this.createLoggedModel(experimentId, { ...options, tags });
    return await this.finalizeLoggedModel(model.info.model_id, "LOGGED_MODEL_READY");
  }

  private async resolveActiveModel(selection: ActiveModelSelection): Promise<LoggedModel> {
    if (typeof selection !== "object" || selection === null || Array.isArray(selection)) {
      throw new TypeError("Active model selection must be an object.");
    }
    const modelId = selection.modelId?.trim();
    const name = selection.name?.trim();
    if (modelId === "") throw new TypeError("modelId must not be empty.");
    if (name === "") throw new TypeError("model name must not be empty.");
    if (modelId === undefined && name === undefined) {
      throw new TypeError("Provide a modelId or model name.");
    }

    if (modelId !== undefined) {
      const model = await this.getLoggedModel(modelId);
      if (name !== undefined && model.info.name !== name) {
        throw new TypeError(`Logged model '${modelId}' is named '${model.info.name}', not '${name}'.`);
      }
      if (selection.experimentId !== undefined && model.info.experiment_id !== selection.experimentId) {
        throw new TypeError(`Logged model '${modelId}' does not belong to experiment '${selection.experimentId}'.`);
      }
      return model;
    }

    const experimentId = await this.resolveExperimentId(selection.experimentId);
    const models = await this.searchLoggedModels({
      experimentIds: [experimentId],
      filter: `name = '${name!.replaceAll("'", "''")}'`,
      maxResults: 1,
      orderBy: [{ fieldName: "creation_time", ascending: false }],
    });
    return models.items[0] ?? await this.createExternalModel(experimentId, { name: name! });
  }

  private async resolveExperimentId(experimentId?: string): Promise<string> {
    const requestedId = experimentId?.trim();
    if (experimentId !== undefined && requestedId === "") throw new TypeError("experimentId must not be empty.");
    if (requestedId !== undefined) {
      const experiment = await this.getExperiment(requestedId);
      if (experiment.lifecycle_stage !== "active") throw new TypeError(`Experiment '${requestedId}' is deleted.`);
      return requestedId;
    }

    if (this.activeExperimentId !== undefined) {
      const experiment = await this.getExperiment(this.activeExperimentId);
      if (experiment.lifecycle_stage !== "active") throw new TypeError(`Experiment '${this.activeExperimentId}' is deleted.`);
      return experiment.experiment_id;
    }

    const environmentName = process.env.MLFLOW_EXPERIMENT_NAME?.trim();
    if (environmentName) {
      const experiment = await this.findOrCreateExperimentByName(environmentName);
      if (experiment.lifecycle_stage !== "active") throw new TypeError(`Experiment '${experiment.experiment_id}' is deleted.`);
      return experiment.experiment_id;
    }
    const environmentId = process.env.MLFLOW_EXPERIMENT_ID?.trim();
    if (environmentId) {
      const experiment = await this.getExperiment(environmentId);
      if (experiment.lifecycle_stage !== "active") throw new TypeError(`Experiment '${environmentId}' is deleted.`);
      return environmentId;
    }
    const experiment = await this.getExperiment("0");
    if (experiment.lifecycle_stage !== "active") throw new TypeError("The default experiment is deleted.");
    return experiment.experiment_id;
  }

  private async findOrCreateExperimentByName(name: string): Promise<Experiment> {
    try {
      return await this.getExperimentByName(name);
    } catch (error) {
      if (!(error instanceof MlflowError) || (error.status !== 404 && error.errorCode !== "RESOURCE_DOES_NOT_EXIST")) throw error;
    }
    try {
      const experimentId = await this.createExperiment(name);
      return await this.getExperiment(experimentId);
    } catch (error) {
      if (!(error instanceof MlflowError) || (error.status !== 409 && error.errorCode !== "RESOURCE_ALREADY_EXISTS")) throw error;
      return await this.getExperimentByName(name);
    }
  }

  async logTypeScriptModel(
    experimentId: string,
    options: LogMlflowTypeScriptModelOptions,
  ): Promise<LoggedModel> {
    const modelDirectory = resolve(options.modelDirectory);
    const files = await listModelDirectoryFiles(modelDirectory);
    const entryPoint = await readTypeScriptModelEntryPoint(modelDirectory);
    if (!files.includes(entryPoint)) {
      throw new TypeError(`The TypeScript model entry point '${entryPoint}' is not present in the model directory.`);
    }

    return await this.logMlflowModel(experimentId, {
      ...options,
      modelType: "typescript",
    });
  }

  async logMlflowModel(experimentId: string, options: LogMlflowModelOptions): Promise<LoggedModel> {
    const modelDirectory = resolve(options.modelDirectory);
    const files = await listModelDirectoryFiles(modelDirectory);
    if (!files.includes("MLmodel")) throw new TypeError("The model directory must contain an MLmodel file.");
    await readMlflowModelFlavors(modelDirectory);
    if (options.registeredModelName !== undefined && options.registeredModelName.trim().length === 0) {
      throw new TypeError("registeredModelName must not be empty.");
    }

    const model = await this.createLoggedModel(experimentId, {
      ...(options.modelType === undefined ? {} : { modelType: options.modelType }),
      ...(options.name === undefined ? {} : { name: options.name }),
      ...(options.sourceRunId === undefined ? {} : { sourceRunId: options.sourceRunId }),
      ...(options.params === undefined ? {} : { params: options.params }),
      ...(options.tags === undefined ? {} : { tags: options.tags }),
    });
    const modelId = model.info.model_id;

    try {
      for (const artifactPath of files) {
        const body = await openAsBlob(resolve(modelDirectory, ...normalizeArtifactPath(artifactPath)));
        await this.uploadLoggedModelArtifactMultipart(modelId, artifactPath, body);
      }
      if (options.signature !== undefined || options.inputExample !== undefined) {
        await this.updateLoggedModelMetadata(modelId, {
          ...(options.signature === undefined ? {} : { signature: options.signature }),
          ...(options.inputExample === undefined ? {} : { inputExample: options.inputExample }),
        });
      }
      const loggedModel = await this.finalizeLoggedModel(modelId, "LOGGED_MODEL_READY");
      if (options.registeredModelName === undefined) return loggedModel;
      await this.registerModel(`models:/${modelId}`, options.registeredModelName);
      return await this.getLoggedModel(modelId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.finalizeLoggedModel(modelId, "LOGGED_MODEL_UPLOAD_FAILED", message).catch(() => undefined);
      throw error;
    }
  }

  async getLoggedModel(modelId: string, options: { allowDeleted?: boolean } = {}): Promise<LoggedModel> {
    const response = await this.get<LoggedModelResponse>(
      `api/2.0/mlflow/logged-models/${encodeURIComponent(modelId)}`,
      { allow_deleted: options.allowDeleted },
    );
    return response.model;
  }

  async searchLoggedModels(options: SearchLoggedModelsOptions): Promise<Page<LoggedModel>> {
    const response = await this.post<LoggedModelsResponse>("api/2.0/mlflow/logged-models/search", {
      experiment_ids: options.experimentIds,
      filter: options.filter,
      datasets: options.datasets?.map((dataset) => ({
        dataset_name: dataset.datasetName,
        dataset_digest: dataset.datasetDigest,
      })),
      max_results: options.maxResults,
      order_by: options.orderBy?.map((entry) => ({
        field_name: entry.fieldName,
        ascending: entry.ascending,
        dataset_name: entry.datasetName,
        dataset_digest: entry.datasetDigest,
      })),
      page_token: options.pageToken,
    });
    return page(response.models, response.next_page_token);
  }

  async finalizeLoggedModel(
    modelId: string,
    status: Exclude<LoggedModelStatus, "LOGGED_MODEL_PENDING">,
    statusMessage?: string,
  ): Promise<LoggedModel> {
    const response = await this.patch<LoggedModelResponse>(
      `api/2.0/mlflow/logged-models/${encodeURIComponent(modelId)}`,
      { status, status_message: statusMessage },
    );
    return response.model;
  }

  async updateLoggedModelMetadata(modelId: string, options: UpdateLoggedModelMetadataOptions): Promise<void> {
    if (options.signature === undefined && options.inputExample === undefined) {
      throw new TypeError("Provide a signature, an input example, or both to update logged model metadata.");
    }

    const signature = options.signature === undefined
      ? undefined
      : options.signature === null
        ? null
        : serializeMlflowSignature(options.signature);
    const inputExample = options.inputExample === undefined
      ? undefined
      : options.inputExample === null
        ? null
        : prepareMlflowInputExample(options.inputExample);

    const mlmodelBytes = await this.downloadLoggedModelArtifact(modelId, "MLmodel");
    const patched = patchMlflowModelFile(new TextDecoder().decode(mlmodelBytes), { signature, inputExample });

    if (inputExample !== undefined && inputExample !== null) {
      await this.uploadLoggedModelArtifact(modelId, "input_example.json", inputExample.inputExampleJson, "application/json");
      await this.uploadLoggedModelArtifact(modelId, "serving_input_example.json", inputExample.servingInputJson, "application/json");
    }

    await this.uploadLoggedModelArtifact(modelId, "MLmodel", patched.contents, "application/yaml");

    for (const artifactPath of patched.obsoleteInputExamplePaths) {
      try {
        await this.deleteLoggedModelArtifact(modelId, artifactPath);
      } catch (error) {
        if (error instanceof MlflowError && error.status === 404) continue;
        throw error;
      }
    }
  }

  async deleteLoggedModel(modelId: string): Promise<void> {
    await this.deleteWithBody(`api/2.0/mlflow/logged-models/${encodeURIComponent(modelId)}`, { model_id: modelId });
  }

  async setLoggedModelTags(modelId: string, tags: LoggedModel["info"]["tags"]): Promise<void> {
    await this.patch(`api/2.0/mlflow/logged-models/${encodeURIComponent(modelId)}/tags`, { tags });
  }

  async deleteLoggedModelTag(modelId: string, tagKey: string): Promise<void> {
    await this.http.requestJson(
      `api/2.0/mlflow/logged-models/${encodeURIComponent(modelId)}/tags/${encodeURIComponent(tagKey)}`,
      { method: "DELETE" },
    );
  }

  async logLoggedModelParams(modelId: string, params: LoggedModel["data"]["params"]): Promise<void> {
    for (let start = 0; start < params.length; start += 100) {
      await this.post(`api/2.0/mlflow/logged-models/${encodeURIComponent(modelId)}/params`, {
        model_id: modelId,
        params: params.slice(start, start + 100),
      });
    }
  }

  async listLoggedModelArtifacts(
    modelId: string,
    artifactDirectoryPath?: string,
    pageToken?: string,
  ): Promise<Page<FileInfo>> {
    const model = await this.getLoggedModel(modelId);
    if (isDirectCloudArtifactUri(model.info.artifact_uri)) {
      return await withDirectArtifactRepository(model.info.artifact_uri, async (repository) =>
        await repository.list(artifactDirectoryPath, pageToken));
    }
    const response = await this.get<ArtifactsResponse>(
      `api/2.0/mlflow/logged-models/${encodeURIComponent(modelId)}/artifacts/directories`,
      { artifact_directory_path: artifactDirectoryPath, page_token: pageToken },
    );
    return page(response.files, response.next_page_token);
  }

  async downloadLoggedModelArtifact(modelId: string, artifactPath: string): Promise<Uint8Array> {
    const model = await this.getLoggedModel(modelId);
    if (isDirectCloudArtifactUri(model.info.artifact_uri)) {
      return await withDirectArtifactRepository(model.info.artifact_uri, async (repository) => await repository.read(artifactPath));
    }
    const route = this.artifactRouteFromUri(model.info.artifact_uri, `Logged model ${modelId}`, artifactPath);
    const response = await this.http.requestRaw(route, { method: "GET" });
    return new Uint8Array(await response.arrayBuffer());
  }

  async downloadLoggedModelArtifactStream(modelId: string, artifactPath: string): Promise<ReadableStream<Uint8Array>> {
    const model = await this.getLoggedModel(modelId);
    if (isDirectCloudArtifactUri(model.info.artifact_uri)) {
      const repository = createDirectArtifactRepository(model.info.artifact_uri);
      try {
        const stream = await repository.open(artifactPath);
        stream.once("close", () => repository.close());
        return Readable.toWeb(stream) as ReadableStream<Uint8Array>;
      } catch (error) {
        repository.close();
        throw error;
      }
    }
    const route = this.artifactRouteFromUri(model.info.artifact_uri, `Logged model ${modelId}`, artifactPath);
    return this.requestArtifactStream(route);
  }

  async downloadLoggedModelArtifactToFile(modelId: string, artifactPath: string, destination: string): Promise<void> {
    const model = await this.getLoggedModel(modelId);
    if (isDirectCloudArtifactUri(model.info.artifact_uri)) {
      await withDirectArtifactRepository(model.info.artifact_uri, async (repository) => {
        await pipeline(await repository.open(artifactPath), createWriteStream(destination));
      });
      return;
    }
    const route = this.artifactRouteFromUri(model.info.artifact_uri, `Logged model ${modelId}`, artifactPath);
    await this.writeArtifactStreamToFile(route, destination);
  }

  async uploadLoggedModelArtifact(
    modelId: string,
    artifactPath: string,
    body: BodyInit,
    contentType = "application/octet-stream",
  ): Promise<void> {
    const model = await this.getLoggedModel(modelId);
    if (isDirectCloudArtifactUri(model.info.artifact_uri)) {
      await withDirectArtifactRepository(model.info.artifact_uri, async (repository) =>
        await repository.write(artifactPath, body, contentType));
      return;
    }
    const route = this.artifactRouteFromUri(model.info.artifact_uri, `Logged model ${modelId}`, artifactPath);
    const response = await this.http.requestRaw(route, {
      method: "PUT",
      body,
      headers: { "content-type": contentType },
    });
    await response.arrayBuffer();
  }

  async getPresignedLoggedModelArtifactUploadUrl(
    modelId: string,
    artifactPath: string,
    expiration = 900,
    contentType?: string,
  ): Promise<MlflowPresignedArtifactUrlResponse> {
    const model = await this.getLoggedModel(modelId);
    if (isDirectCloudArtifactUri(model.info.artifact_uri)) {
      return await withDirectArtifactRepository(model.info.artifact_uri, async (repository) =>
        await repository.presignUpload(artifactPath, expiration, contentType));
    }
    return await this.post("api/2.0/mlflow/artifacts/presigned-upload-url", {
      model_id: modelId,
      path: artifactPath,
      expiration,
      content_type: contentType,
    });
  }

  async uploadLoggedModelArtifactPresigned(
    modelId: string,
    artifactPath: string,
    body: BodyInit,
    contentType = "application/octet-stream",
  ): Promise<void> {
    const signed = await this.getPresignedLoggedModelArtifactUploadUrl(modelId, artifactPath, 900, contentType);
    const headers = new Headers(signed.headers.map(({ key, value }) => [key, value] as const));
    const response = await this.http.requestCredentialRaw(signed.presigned_url, { method: "PUT", body, headers });
    await response.arrayBuffer();
  }

  async downloadLoggedModelArtifactPresigned(modelId: string, artifactPath: string): Promise<Uint8Array> {
    const model = await this.getLoggedModel(modelId);
    if (isDirectCloudArtifactUri(model.info.artifact_uri)) {
      const signed = await withDirectArtifactRepository(model.info.artifact_uri, async (repository) =>
        await repository.presignDownload(artifactPath, 300));
      const response = await this.http.requestCredentialRaw(signed.presigned_url, {
        method: "GET",
        headers: new Headers(signed.headers.map(({ key, value }) => [key, value] as const)),
      });
      return new Uint8Array(await response.arrayBuffer());
    }
    const route = this.artifactRouteFromUri(model.info.artifact_uri, `Logged model ${modelId}`, artifactPath);
    const signed = await this.http.requestJson<{ url: string; headers: Array<{ key: string; value: string }> }>(
      route.replace("api/2.0/mlflow-artifacts/artifacts/", "api/2.0/mlflow-artifacts/presigned/"),
      { method: "GET" },
    );
    const response = await this.http.requestCredentialRaw(signed.url, {
      method: "GET",
      headers: new Headers(signed.headers.map(({ key, value }) => [key, value] as const)),
    });
    return new Uint8Array(await response.arrayBuffer());
  }

  async deleteLoggedModelArtifact(modelId: string, artifactPath: string): Promise<void> {
    const model = await this.getLoggedModel(modelId);
    if (isDirectCloudArtifactUri(model.info.artifact_uri)) {
      await withDirectArtifactRepository(model.info.artifact_uri, async (repository) => await repository.delete(artifactPath));
      return;
    }
    const route = this.artifactRouteFromUri(model.info.artifact_uri, `Logged model ${modelId}`, artifactPath);
    const response = await this.http.requestRaw(route, { method: "DELETE" });
    await response.arrayBuffer();
  }

  async downloadArtifact(runId: string, artifactPath: string): Promise<Uint8Array> {
    const run = await this.getRun(runId);
    if (isDirectCloudArtifactUri(run.info.artifact_uri)) {
      return await withDirectArtifactRepository(run.info.artifact_uri, async (repository) => await repository.read(artifactPath));
    }
    const route = this.artifactRouteFromUri(run.info.artifact_uri, `Run ${runId}`, artifactPath);
    const response = await this.http.requestRaw(route, { method: "GET" });
    return new Uint8Array(await response.arrayBuffer());
  }

  async downloadArtifactStream(runId: string, artifactPath: string): Promise<ReadableStream<Uint8Array>> {
    const run = await this.getRun(runId);
    if (isDirectCloudArtifactUri(run.info.artifact_uri)) {
      const repository = createDirectArtifactRepository(run.info.artifact_uri);
      try {
        const stream = await repository.open(artifactPath);
        stream.once("close", () => repository.close());
        return Readable.toWeb(stream) as ReadableStream<Uint8Array>;
      } catch (error) {
        repository.close();
        throw error;
      }
    }
    const route = this.artifactRouteFromUri(run.info.artifact_uri, `Run ${runId}`, artifactPath);
    return this.requestArtifactStream(route);
  }

  async downloadArtifactToFile(runId: string, artifactPath: string, destination: string): Promise<void> {
    const run = await this.getRun(runId);
    if (isDirectCloudArtifactUri(run.info.artifact_uri)) {
      await withDirectArtifactRepository(run.info.artifact_uri, async (repository) => {
        await pipeline(await repository.open(artifactPath), createWriteStream(destination));
      });
      return;
    }
    const route = this.artifactRouteFromUri(run.info.artifact_uri, `Run ${runId}`, artifactPath);
    await this.writeArtifactStreamToFile(route, destination);
  }

  async downloadArtifacts(runId: string, artifactPath: string, destinationDirectory?: string): Promise<string> {
    const artifactSegments = artifactPath.length === 0 || artifactPath === "."
      ? []
      : normalizeArtifactDirectoryPath(artifactPath);
    const temporary = destinationDirectory === undefined;
    const root = temporary
      ? await mkdtemp(join(tmpdir(), "mlflow-artifacts-"))
      : resolve(destinationDirectory);

    try {
      await this.getRun(runId);
      if (!temporary) {
        const metadata = await lstat(root);
        if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
          throw new TypeError("destinationDirectory must be an existing directory.");
        }
      }

      if (artifactSegments.length === 0) {
        await mkdir(root, { recursive: true });
        await this.downloadModelArtifactTree(
          "",
          root,
          async (path, pageToken) => await this.listArtifacts(runId, path, pageToken),
          async (path, destination) => await this.downloadArtifactToFile(runId, path, destination),
        );
        return root;
      }

      const normalizedArtifactPath = artifactSegments.join("/");
      const artifact = await this.findRunArtifactFile(runId, normalizedArtifactPath);
      if (artifact === undefined) throw new MlflowError(`Run '${runId}' has no artifact at '${normalizedArtifactPath}'.`, { status: 404 });
      const destination = safeLocalArtifactDestination(root, artifactSegments);
      if (artifact.is_dir) {
        await mkdir(destination, { recursive: true });
        await this.downloadModelArtifactTree(
          normalizedArtifactPath,
          destination,
          async (path, pageToken) => await this.listArtifacts(runId, path, pageToken),
          async (path, localPath) => await this.downloadArtifactToFile(runId, path, localPath),
        );
      } else {
        await mkdir(dirname(destination), { recursive: true });
        await this.downloadArtifactToFile(runId, normalizedArtifactPath, destination);
      }
      return destination;
    } catch (error) {
      if (temporary) await rm(root, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }

  async uploadArtifact(
    runId: string,
    artifactPath: string,
    body: BodyInit,
    contentType = "application/octet-stream",
  ): Promise<void> {
    const run = await this.getRun(runId);
    if (isDirectCloudArtifactUri(run.info.artifact_uri)) {
      await withDirectArtifactRepository(run.info.artifact_uri, async (repository) => await repository.write(artifactPath, body, contentType));
      return;
    }
    const route = this.artifactRouteFromUri(run.info.artifact_uri, `Run ${runId}`, artifactPath);
    const response = await this.http.requestRaw(route, {
      method: "PUT",
      body,
      headers: { "content-type": contentType },
    });
    await response.arrayBuffer();
  }

  async logArtifact(runId: string, localPath: string, artifactPath?: string): Promise<void> {
    if (localPath.trim().length === 0) throw new TypeError("localPath must not be empty.");
    const source = resolve(localPath);
    const metadata = await lstat(source);
    if (metadata.isSymbolicLink()) throw new TypeError("Artifact sources cannot be symbolic links.");
    if (metadata.isFile()) {
      const remotePath = joinRunArtifactPath(artifactPath, basename(source));
      await this.uploadArtifact(runId, remotePath, await openAsBlob(source));
      return;
    }
    if (!metadata.isDirectory()) throw new TypeError("localPath must identify a regular file or directory.");
    await this.logArtifacts(runId, source, artifactPath);
  }

  async logArtifacts(runId: string, localDirectory: string, artifactPath?: string): Promise<void> {
    if (localDirectory.trim().length === 0) throw new TypeError("localDirectory must not be empty.");
    const root = resolve(localDirectory);
    const metadata = await lstat(root);
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw new TypeError("localDirectory must identify a regular directory.");
    }
    const files = await collectLocalArtifactFiles(root);
    for (const file of files) {
      const remotePath = joinRunArtifactPath(artifactPath, file.relativePath);
      await this.uploadArtifact(runId, remotePath, await openAsBlob(file.localPath));
    }
  }

  async logStream(runId: string, stream: MlflowArtifactStream, artifactFile: string, contentType?: string): Promise<void>;
  async logStream(stream: MlflowArtifactStream, artifactFile: string, contentType?: string): Promise<void>;
  async logStream(
    runIdOrStream: string | MlflowArtifactStream,
    streamOrArtifactFile: MlflowArtifactStream | string,
    artifactFileOrContentType?: string,
    explicitContentType = "application/octet-stream",
  ): Promise<void> {
    const activeRun = typeof runIdOrStream !== "string";
    const runId = activeRun ? getActiveRunId() : runIdOrStream;
    if (runId === undefined) throw new Error("logStream without a run ID requires an active run context.");
    const stream = activeRun ? runIdOrStream : streamOrArtifactFile as MlflowArtifactStream;
    const artifactFileInput = activeRun ? streamOrArtifactFile : artifactFileOrContentType;
    if (typeof artifactFileInput !== "string") throw new TypeError("logStream requires an artifact file path.");
    const artifactFile = normalizeArtifactPath(artifactFileInput).join("/");
    const contentType = activeRun ? artifactFileOrContentType ?? "application/octet-stream" : explicitContentType;
    const body: BodyInit = stream instanceof Readable
      ? Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>
      : stream;
    await this.uploadArtifact(runId, artifactFile, body, contentType);
  }

  async logText(runId: string, text: string, artifactFile: string): Promise<void>;
  async logText(text: string, artifactFile: string): Promise<void>;
  async logText(runIdOrText: string, textOrArtifactFile: string, explicitArtifactFile?: string): Promise<void> {
    const activeRun = explicitArtifactFile === undefined;
    const runId = activeRun ? getActiveRunId() : runIdOrText;
    if (runId === undefined) throw new Error("logText without a run ID requires an active run context.");
    const text = activeRun ? runIdOrText : textOrArtifactFile;
    const artifactFile = normalizeArtifactPath(activeRun ? textOrArtifactFile : explicitArtifactFile!).join("/");
    await this.uploadArtifact(runId, artifactFile, text, "text/plain; charset=utf-8");
  }

  async logDict(runId: string, dictionary: Readonly<Record<string, unknown>>, artifactFile: string): Promise<void>;
  async logDict(dictionary: Readonly<Record<string, unknown>>, artifactFile: string): Promise<void>;
  async logDict(
    runIdOrDictionary: string | Readonly<Record<string, unknown>>,
    dictionaryOrArtifactFile: Readonly<Record<string, unknown>> | string,
    explicitArtifactFile?: string,
  ): Promise<void> {
    const activeRun = typeof runIdOrDictionary !== "string";
    const runId = activeRun ? getActiveRunId() : runIdOrDictionary;
    if (runId === undefined) throw new Error("logDict without a run ID requires an active run context.");
    const dictionary = activeRun ? runIdOrDictionary : dictionaryOrArtifactFile;
    if (typeof dictionary === "string" || !isPlainRecord(dictionary)) {
      throw new TypeError("logDict requires a dictionary object.");
    }
    const artifactFileInput = activeRun ? dictionaryOrArtifactFile : explicitArtifactFile;
    if (typeof artifactFileInput !== "string") throw new TypeError("logDict requires an artifact file path.");
    const artifactFile = normalizeArtifactPath(artifactFileInput).join("/");
    const serialized = serializeMlflowDictionary(dictionary, artifactFile);
    await this.uploadArtifact(runId, artifactFile, serialized.body, serialized.contentType);
  }

  async logTable(runId: string, data: MlflowTableData, artifactFile: string): Promise<void>;
  async logTable(data: MlflowTableData, artifactFile: string): Promise<void>;
  async logTable(
    runIdOrData: string | MlflowTableData,
    dataOrArtifactFile: MlflowTableData | string,
    explicitArtifactFile?: string,
  ): Promise<void> {
    const activeRun = typeof runIdOrData !== "string";
    const runId = activeRun ? getActiveRunId() : runIdOrData;
    if (runId === undefined) throw new Error("logTable without a run ID requires an active run context.");
    const data = activeRun ? runIdOrData : dataOrArtifactFile;
    if (typeof data === "string") throw new TypeError("logTable requires row or column data.");
    const artifactFileInput = activeRun ? dataOrArtifactFile : explicitArtifactFile;
    if (typeof artifactFileInput !== "string") throw new TypeError("logTable requires an artifact file path.");
    const artifactSegments = normalizeArtifactPath(artifactFileInput);
    const artifactFile = artifactSegments.join("/");
    const format = mlflowTableFormat(artifactFile);
    await this.getRun(runId);

    let table = normalizeMlflowTableData(data);
    const existingArtifact = await this.findRunArtifactFile(runId, artifactFile);
    if (existingArtifact?.is_dir) throw new TypeError(`Table artifact '${artifactFile}' is a directory.`);
    if (existingArtifact !== undefined) {
      const existingBytes = await this.downloadArtifact(runId, artifactFile);
      const existingTable = format === "json"
        ? parseMlflowJsonTable(new TextDecoder().decode(existingBytes))
        : await parseMlflowParquetTable(existingBytes);
      table = mergeMlflowTableRows(existingTable, table);
    }

    if (format === "json") {
      await this.uploadArtifact(runId, artifactFile, serializeMlflowJsonTable(table), "application/json");
    } else {
      await this.uploadArtifact(runId, artifactFile, await serializeMlflowParquetTable(table), "application/vnd.apache.parquet");
    }
    await this.addLoggedTableArtifactTag(runId, artifactFile);
  }

  async loadTable(
    experimentId: string,
    artifactFile: string,
    options: LoadMlflowTableOptions = {},
  ): Promise<MlflowTableRows> {
    if (experimentId.trim().length === 0) throw new TypeError("experimentId must not be empty.");
    const artifactSegments = normalizeArtifactDirectoryPath(artifactFile);
    if (artifactSegments.length === 0) throw new TypeError("artifactFile must identify a table artifact.");
    const normalizedArtifactFile = artifactSegments.join("/");
    const format = mlflowTableFormat(normalizedArtifactFile);

    const runIds = options.runIds ?? [];
    if (!Array.isArray(runIds) || runIds.some((runId) => typeof runId !== "string" || runId.trim().length === 0)) {
      throw new TypeError("runIds must contain non-empty strings.");
    }
    const extraColumns = options.extraColumns ?? [];
    if (!Array.isArray(extraColumns) || extraColumns.some((column) => typeof column !== "string" || column.length === 0)) {
      throw new TypeError("extraColumns must contain non-empty strings.");
    }

    const tagPattern = `%"path"%:%"${normalizedArtifactFile}"%,%"type"%:%"table"%`;
    const filters = [`tags.mlflow.loggedArtifacts LIKE '${tagPattern}'`];
    if (runIds.length > 0) {
      const runIdList = [...new Set(runIds)].map((runId) => `'${runId.replaceAll("'", "''")}'`).join(", ");
      filters.push(`attributes.run_id IN (${runIdList})`);
    }

    const runs: Run[] = [];
    const seenPageTokens = new Set<string>();
    let pageToken: string | undefined;
    do {
      const page = await this.searchRuns({
        experimentIds: [experimentId],
        filter: filters.join(" AND "),
        maxResults: 10_000,
        ...(pageToken === undefined ? {} : { pageToken }),
      });
      runs.push(...page.items);
      pageToken = page.nextPageToken;
      if (pageToken !== undefined) {
        if (seenPageTokens.has(pageToken)) throw new MlflowError("Run search returned a repeated page token.");
        seenPageTokens.add(pageToken);
      }
    } while (pageToken !== undefined);

    const tables: Array<{ run: Run; table: MlflowTableRows }> = [];
    for (const run of runs) {
      if (!runHasLoggedTableArtifact(run, normalizedArtifactFile)) continue;
      const artifact = await this.findRunArtifactFile(run.info.run_id, normalizedArtifactFile);
      if (artifact === undefined) {
        throw new MlflowError(`Table artifact '${normalizedArtifactFile}' is missing from run '${run.info.run_id}'.`, { status: 404 });
      }
      if (artifact.is_dir) throw new TypeError(`Table artifact '${normalizedArtifactFile}' is a directory in run '${run.info.run_id}'.`);
      const bytes = await this.downloadArtifact(run.info.run_id, normalizedArtifactFile);
      const table = format === "json"
        ? parseMlflowJsonTable(new TextDecoder().decode(bytes))
        : await parseMlflowParquetTable(bytes);
      tables.push({ run, table });
    }
    if (tables.length === 0) {
      throw new MlflowError(`No runs in experiment '${experimentId}' contain table artifact '${normalizedArtifactFile}'.`, { status: 404 });
    }

    const columns: string[] = [];
    const columnSet = new Set<string>();
    for (const { table } of tables) {
      for (const column of table.columns) {
        if (columnSet.has(column)) continue;
        columnSet.add(column);
        columns.push(column);
      }
    }

    const extraColumnNames: Array<{ requested: string; resolved: string }> = [];
    const requestedExtraColumns = new Set<string>();
    const resolvedExtraColumns = new Set<string>();
    for (const requested of extraColumns) {
      if (requestedExtraColumns.has(requested)) continue;
      requestedExtraColumns.add(requested);
      let resolved = requested;
      while (columnSet.has(resolved) || resolvedExtraColumns.has(resolved)) resolved += "_";
      resolvedExtraColumns.add(resolved);
      columnSet.add(resolved);
      columns.push(resolved);
      extraColumnNames.push({ requested, resolved });
    }

    const rows: Array<Record<string, unknown>> = [];
    for (const { run, table } of tables) {
      for (const tableRow of table.rows) {
        const row: Record<string, unknown> = {};
        for (const column of columns) {
          if (resolvedExtraColumns.has(column)) continue;
          row[column] = tableRow[column] === undefined ? null : tableRow[column];
        }
        for (const { requested, resolved } of extraColumnNames) {
          row[resolved] = getRunTableExtraColumnValue(run, requested) ?? null;
        }
        rows.push(row);
      }
    }
    return { columns, rows };
  }

  async logImage(runId: string, image: MlflowImageData, options: LogImageOptions): Promise<void>;
  async logImage(image: MlflowImageData, options: LogImageOptions): Promise<void>;
  async logImage(
    runIdOrImage: string | MlflowImageData,
    imageOrOptions: MlflowImageData | LogImageOptions,
    explicitOptions?: LogImageOptions,
  ): Promise<void> {
    const activeRun = explicitOptions === undefined;
    const runId = activeRun ? getActiveRunId() : runIdOrImage as string;
    if (runId === undefined) throw new Error("logImage without a run ID requires an active run context.");
    const image = activeRun ? runIdOrImage as MlflowImageData : imageOrOptions as MlflowImageData;
    const options = activeRun ? imageOrOptions as LogImageOptions : explicitOptions;
    if (options === undefined || typeof options !== "object" || options === null) {
      throw new TypeError("logImage requires an artifactFile or key option.");
    }

    const hasArtifactFile = typeof options.artifactFile === "string";
    const hasKey = typeof options.key === "string";
    if (hasArtifactFile === hasKey) {
      throw new TypeError("logImage requires exactly one of artifactFile or key.");
    }
    const imageBytes = await readMlflowImageData(image);
    const { default: sharp } = await import("sharp");
    if (hasArtifactFile) {
      if (options.step !== undefined || options.timestamp !== undefined) {
        throw new TypeError("step and timestamp can only be used with key-based image logging.");
      }
      const artifactFile = normalizeArtifactPath(options.artifactFile!).join("/");
      const { format, contentType } = imageFormatForArtifactFile(artifactFile);
      const contents = await sharp(imageBytes).toFormat(format).toBuffer();
      await this.uploadArtifact(runId, artifactFile, contents, contentType);
      return;
    }

    const key = options.key!;
    if (!/^[a-zA-Z0-9_\-./ ]+$/.test(key)) {
      throw new TypeError("Image keys may contain only letters, numbers, underscores, dashes, periods, spaces, and slashes.");
    }
    const step = options.step ?? 0;
    const timestamp = options.timestamp ?? Date.now();
    assertInteger(step, "step");
    assertInteger(timestamp, "timestamp");
    const sanitizedKey = key.replaceAll("/", "~");
    const filename = `images/${sanitizedKey}+step+${step}+timestamp+${timestamp}+${randomUUID()}`;
    const fullSizePng = await sharp(imageBytes).png().toBuffer();
    const compressedWebp = await sharp(fullSizePng)
      .resize({ width: 256, height: 256, fit: "inside" })
      .webp()
      .toBuffer();
    await this.uploadArtifact(runId, `${filename}.png`, fullSizePng, "image/png");
    await this.uploadArtifact(runId, `${filename}+compressed.webp`, compressedWebp, "image/webp");
    await this.setTag(runId, "mlflow.loggedImages", "true");
  }

  private async findRunArtifactFile(runId: string, artifactFile: string): Promise<FileInfo | undefined> {
    const expectedSegments = normalizeArtifactPath(artifactFile);
    const parentSegments = expectedSegments.slice(0, -1);
    const parentPath = parentSegments.join("/");
    let page: Page<FileInfo>;
    try {
      page = await this.listArtifacts(runId, parentPath.length === 0 ? undefined : parentPath);
    } catch (error) {
      if (error instanceof MlflowError && error.status === 404) return undefined;
      throw error;
    }

    const seenPageTokens = new Set<string>();
    while (true) {
      for (const file of page.items) {
        const listedSegments = normalizeArtifactPath(file.path);
        const fullSegments = startsWithSegments(listedSegments, parentSegments)
          ? listedSegments
          : [...parentSegments, ...listedSegments];
        if (fullSegments.length === expectedSegments.length && fullSegments.every((segment, index) => segment === expectedSegments[index])) {
          return file;
        }
      }

      const pageToken = page.nextPageToken;
      if (pageToken === undefined) return undefined;
      if (seenPageTokens.has(pageToken)) throw new MlflowError("Artifact listing returned a repeated page token.");
      seenPageTokens.add(pageToken);
      page = await this.listArtifacts(runId, parentPath.length === 0 ? undefined : parentPath, pageToken);
    }
  }

  private async addLoggedTableArtifactTag(runId: string, artifactFile: string): Promise<void> {
    const run = await this.getRun(runId);
    const currentTag = run.data.tags.find((tag) => tag.key === "mlflow.loggedArtifacts");
    let artifacts: unknown[] = [];
    if (currentTag !== undefined) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(currentTag.value) as unknown;
      } catch (error) {
        throw new MlflowError("The run's mlflow.loggedArtifacts tag is not valid JSON.", { responseBody: error });
      }
      if (!Array.isArray(parsed)) throw new MlflowError("The run's mlflow.loggedArtifacts tag must contain a JSON array.");
      artifacts = parsed;
    }

    const updatedArtifacts = artifacts.filter((artifact) =>
      !isPlainRecord(artifact) || artifact.path !== artifactFile || artifact.type !== "table");
    updatedArtifacts.push({ path: artifactFile, type: "table" });
    await this.setTag(runId, "mlflow.loggedArtifacts", JSON.stringify(updatedArtifacts));
  }

  async getPresignedArtifactUploadUrl(
    runId: string,
    artifactPath: string,
    expiration = 900,
    contentType?: string,
  ): Promise<MlflowPresignedArtifactUrlResponse> {
    const run = await this.getRun(runId);
    if (isDirectCloudArtifactUri(run.info.artifact_uri)) {
      return await withDirectArtifactRepository(run.info.artifact_uri, async (repository) =>
        await repository.presignUpload(artifactPath, expiration, contentType));
    }
    return await this.post("api/2.0/mlflow/artifacts/presigned-upload-url", {
      run_id: runId,
      path: artifactPath,
      expiration,
      content_type: contentType,
    });
  }

  async uploadArtifactPresigned(
    runId: string,
    artifactPath: string,
    body: BodyInit,
    contentType = "application/octet-stream",
  ): Promise<void> {
    const signed = await this.getPresignedArtifactUploadUrl(runId, artifactPath, 900, contentType);
    const headers = new Headers(signed.headers.map(({ key, value }) => [key, value] as const));
    const response = await this.http.requestCredentialRaw(signed.presigned_url, { method: "PUT", body, headers });
    await response.arrayBuffer();
  }

  async getPresignedArtifactDownloadUrl(
    runId: string,
    artifactPath: string,
    expiration = 300,
  ): Promise<MlflowPresignedArtifactUrlResponse> {
    const run = await this.getRun(runId);
    if (isDirectCloudArtifactUri(run.info.artifact_uri)) {
      return await withDirectArtifactRepository(run.info.artifact_uri, async (repository) =>
        await repository.presignDownload(artifactPath, expiration));
    }
    return await this.post("api/2.0/mlflow/artifacts/presigned-download-url", {
      run_id: runId,
      path: artifactPath,
      expiration,
    });
  }

  async downloadArtifactPresigned(runId: string, artifactPath: string): Promise<Uint8Array> {
    const signed = await this.getPresignedArtifactDownloadUrl(runId, artifactPath);
    const response = await this.http.requestCredentialRaw(signed.presigned_url, {
      method: "GET",
      headers: new Headers(signed.headers.map(({ key, value }) => [key, value] as const)),
    });
    return new Uint8Array(await response.arrayBuffer());
  }

  async uploadArtifactMultipart(
    runId: string,
    artifactPath: string,
    body: Blob,
    options: MultipartArtifactUploadOptions = {},
  ): Promise<void> {
    const run = await this.getRun(runId);
    if (isDirectCloudArtifactUri(run.info.artifact_uri)) {
      await withDirectArtifactRepository(run.info.artifact_uri, async (repository) => await repository.uploadBlob(artifactPath, body, options));
      return;
    }
    await this.uploadMultipartArtifact(run.info.artifact_uri, `Run ${runId}`, artifactPath, body, options);
  }

  async uploadLoggedModelArtifactMultipart(
    modelId: string,
    artifactPath: string,
    body: Blob,
    options: MultipartArtifactUploadOptions = {},
  ): Promise<void> {
    const model = await this.getLoggedModel(modelId);
    if (isDirectCloudArtifactUri(model.info.artifact_uri)) {
      await withDirectArtifactRepository(model.info.artifact_uri, async (repository) => await repository.uploadBlob(artifactPath, body, options));
      return;
    }
    await this.uploadMultipartArtifact(model.info.artifact_uri, `Logged model ${modelId}`, artifactPath, body, options);
  }

  async deleteArtifact(runId: string, artifactPath: string): Promise<void> {
    const run = await this.getRun(runId);
    if (isDirectCloudArtifactUri(run.info.artifact_uri)) {
      await withDirectArtifactRepository(run.info.artifact_uri, async (repository) => await repository.delete(artifactPath));
      return;
    }
    const route = this.artifactRouteFromUri(run.info.artifact_uri, `Run ${runId}`, artifactPath);
    const response = await this.http.requestRaw(route, { method: "DELETE" });
    await response.arrayBuffer();
  }

  async exportTraces(
    experimentId: string,
    payload: BodyInit,
    options: { runId?: string; contentType?: string; contentEncoding?: "gzip" | "deflate" } = {},
  ): Promise<void> {
    const headers = new Headers({
      "content-type": options.contentType ?? "application/x-protobuf",
      "x-mlflow-experiment-id": experimentId,
    });
    if (options.runId !== undefined) headers.set("x-mlflow-run-id", options.runId);
    if (options.contentEncoding !== undefined) headers.set("content-encoding", options.contentEncoding);
    const response = await this.http.requestRaw("v1/traces", { method: "POST", body: payload, headers });
    await response.arrayBuffer();
  }

  async registerScorer(experimentId: string, name: string, serializedScorer: string): Promise<MlflowScorerVersion> {
    const response = await this.post<RegisterScorerResponse>("api/3.0/mlflow/scorers/register", {
      experiment_id: experimentId,
      name,
      serialized_scorer: serializedScorer,
    });
    return {
      experiment_id: response.experiment_id,
      scorer_name: response.name,
      scorer_version: response.version,
      serialized_scorer: response.serialized_scorer,
      creation_time: response.creation_time,
      scorer_id: response.scorer_id,
    };
  }

  async listScorers(options: ListScorersOptions = {}): Promise<MlflowScorerVersion[]> {
    if (options.experimentId !== undefined && options.experimentIds !== undefined) {
      throw new TypeError("Provide either experimentId or experimentIds, not both.");
    }
    const response = await this.get<ScorersResponse>("api/3.0/mlflow/scorers/list", {
      experiment_id: options.experimentId,
      experiment_ids: options.experimentIds,
    });
    return response.scorers;
  }

  async listScorerVersions(experimentId: string, name: string): Promise<MlflowScorerVersion[]> {
    const response = await this.get<ScorersResponse>("api/3.0/mlflow/scorers/versions", {
      experiment_id: experimentId,
      name,
    });
    return response.scorers;
  }

  async getScorer(experimentId: string, name: string, version?: number): Promise<MlflowScorerVersion> {
    const response = await this.get<ScorerResponse>("api/3.0/mlflow/scorers/get", {
      experiment_id: experimentId,
      name,
      version,
    });
    return response.scorer;
  }

  async deleteScorer(experimentId: string, name: string, version?: number): Promise<void> {
    await this.http.requestJson("api/3.0/mlflow/scorers/delete", {
      method: "DELETE",
      query: { experiment_id: experimentId, name, version },
    });
  }

  async upsertOnlineScoringConfig(
    experimentId: string, name: string, sampleRate: number, filterString?: string,
  ): Promise<MlflowOnlineScoringConfig> {
    const response = await this.http.requestJson<{ config: MlflowOnlineScoringConfig }>(
      "api/3.0/mlflow/scorers/online-config",
      { method: "PUT", body: { experiment_id: experimentId, name, sample_rate: sampleRate, filter_string: filterString } },
    );
    return response.config;
  }

  async getOnlineScoringConfigs(scorerIds: readonly string[]): Promise<MlflowOnlineScoringConfig[]> {
    if (scorerIds.length === 0) return [];
    const response = await this.get<{ configs: MlflowOnlineScoringConfig[] }>(
      "api/3.0/mlflow/scorers/online-configs", { scorer_ids: scorerIds },
    );
    return response.configs;
  }

  async listGatewaySupportedProviders(): Promise<string[]> {
    const response = await this.get<{ providers: string[] }>("ajax-api/3.0/mlflow/gateway/supported-providers", {});
    return response.providers;
  }

  async listGatewaySupportedModels(provider?: string): Promise<MlflowGatewayModelInfo[]> {
    const response = await this.get<{ models: MlflowGatewayModelInfo[] }>(
      "ajax-api/3.0/mlflow/gateway/supported-models", { provider },
    );
    return response.models;
  }

  async getGatewayProviderConfig(provider: string): Promise<MlflowGatewayProviderConfigResponse> {
    return this.get("ajax-api/3.0/mlflow/gateway/provider-config", { provider });
  }

  async getGatewaySecretsConfig(): Promise<MlflowGatewaySecretsConfig> {
    return this.get("ajax-api/3.0/mlflow/gateway/secrets/config", {});
  }

  async createGatewaySecret(options: CreateMlflowGatewaySecretOptions): Promise<MlflowGatewaySecret> {
    const response = await this.post<GatewaySecretResponse>("api/3.0/mlflow/gateway/secrets/create", options);
    return response.secret;
  }

  async getGatewaySecret(secretId?: string, secretName?: string): Promise<MlflowGatewaySecret> {
    const response = await this.get<GatewaySecretResponse>("api/3.0/mlflow/gateway/secrets/get", {
      secret_id: secretId,
      secret_name: secretName,
    });
    return response.secret;
  }

  async listGatewaySecrets(provider?: string): Promise<MlflowGatewaySecret[]> {
    const response = await this.get<GatewaySecretsResponse>("api/3.0/mlflow/gateway/secrets/list", { provider });
    return response.secrets;
  }

  async updateGatewaySecret(secretId: string, options: UpdateMlflowGatewaySecretOptions): Promise<MlflowGatewaySecret> {
    const response = await this.post<GatewaySecretResponse>("api/3.0/mlflow/gateway/secrets/update", {
      secret_id: secretId,
      ...options,
    });
    return response.secret;
  }

  async deleteGatewaySecret(secretId: string): Promise<void> {
    await this.delete("api/3.0/mlflow/gateway/secrets/delete", { secret_id: secretId });
  }

  async createGatewayModelDefinition(options: CreateMlflowGatewayModelDefinitionOptions): Promise<MlflowGatewayModelDefinition> {
    const response = await this.post<GatewayModelDefinitionResponse>(
      "api/3.0/mlflow/gateway/model-definitions/create",
      options,
    );
    return response.model_definition;
  }

  async getGatewayModelDefinition(modelDefinitionId: string): Promise<MlflowGatewayModelDefinition> {
    const response = await this.get<GatewayModelDefinitionResponse>(
      "api/3.0/mlflow/gateway/model-definitions/get",
      { model_definition_id: modelDefinitionId },
    );
    return response.model_definition;
  }

  async listGatewayModelDefinitions(options: ListMlflowGatewayResourcesOptions = {}): Promise<MlflowGatewayModelDefinition[]> {
    const response = await this.get<GatewayModelDefinitionsResponse>(
      "api/3.0/mlflow/gateway/model-definitions/list",
      { provider: options.provider, secret_id: options.secret_id },
    );
    return response.model_definitions;
  }

  async updateGatewayModelDefinition(
    modelDefinitionId: string,
    options: UpdateMlflowGatewayModelDefinitionOptions,
  ): Promise<MlflowGatewayModelDefinition> {
    const response = await this.post<GatewayModelDefinitionResponse>(
      "api/3.0/mlflow/gateway/model-definitions/update",
      { model_definition_id: modelDefinitionId, ...options },
    );
    return response.model_definition;
  }

  async deleteGatewayModelDefinition(modelDefinitionId: string): Promise<void> {
    await this.delete("api/3.0/mlflow/gateway/model-definitions/delete", {
      model_definition_id: modelDefinitionId,
    });
  }

  async createGatewayEndpoint(options: CreateMlflowGatewayEndpointOptions): Promise<MlflowGatewayEndpoint> {
    const response = await this.post<GatewayEndpointResponse>(
      "api/3.0/mlflow/gateway/endpoints/create",
      options,
    );
    return response.endpoint;
  }

  async getGatewayEndpoint(endpointId?: string, name?: string): Promise<MlflowGatewayEndpoint> {
    const response = await this.get<GatewayEndpointResponse>("api/3.0/mlflow/gateway/endpoints/get", {
      endpoint_id: endpointId,
      name,
    });
    return response.endpoint;
  }

  async listGatewayEndpoints(options: ListMlflowGatewayResourcesOptions = {}): Promise<MlflowGatewayEndpoint[]> {
    const response = await this.get<GatewayEndpointsResponse>("api/3.0/mlflow/gateway/endpoints/list", {
      provider: options.provider,
      secret_id: options.secret_id,
    });
    return response.endpoints;
  }

  async updateGatewayEndpoint(options: UpdateMlflowGatewayEndpointOptions): Promise<MlflowGatewayEndpoint> {
    const response = await this.post<GatewayEndpointResponse>(
      "api/3.0/mlflow/gateway/endpoints/update",
      options,
    );
    return response.endpoint;
  }

  async deleteGatewayEndpoint(endpointId: string): Promise<void> {
    await this.delete("api/3.0/mlflow/gateway/endpoints/delete", { endpoint_id: endpointId });
  }

  async createGatewayBudgetPolicy(options: CreateMlflowGatewayBudgetPolicyOptions): Promise<MlflowGatewayBudgetPolicy> {
    const response = await this.post<GatewayBudgetPolicyResponse>("api/3.0/mlflow/gateway/budgets/create", options);
    return response.budget_policy;
  }

  async getGatewayBudgetPolicy(policyId: string): Promise<MlflowGatewayBudgetPolicy> {
    const response = await this.get<GatewayBudgetPolicyResponse>("api/3.0/mlflow/gateway/budgets/get", {
      budget_policy_id: policyId,
    });
    return response.budget_policy;
  }

  async listGatewayBudgetPolicies(
    options: ListMlflowGatewayBudgetPoliciesOptions = {},
  ): Promise<{ items: MlflowGatewayBudgetPolicy[]; nextPageToken?: string }> {
    const response = await this.get<GatewayBudgetPoliciesResponse>("api/3.0/mlflow/gateway/budgets/list", {
      max_results: options.maxResults,
      page_token: options.pageToken,
    });
    return page(response.budget_policies, response.next_page_token);
  }

  async updateGatewayBudgetPolicy(
    policyId: string,
    options: UpdateMlflowGatewayBudgetPolicyOptions,
  ): Promise<MlflowGatewayBudgetPolicy> {
    const response = await this.post<GatewayBudgetPolicyResponse>("api/3.0/mlflow/gateway/budgets/update", {
      budget_policy_id: policyId,
      ...options,
    });
    return response.budget_policy;
  }

  async deleteGatewayBudgetPolicy(policyId: string): Promise<void> {
    await this.delete("api/3.0/mlflow/gateway/budgets/delete", { budget_policy_id: policyId });
  }

  async listGatewayBudgetWindows(): Promise<MlflowGatewayBudgetWindow[]> {
    const response = await this.get<GatewayBudgetWindowsResponse>("api/3.0/mlflow/gateway/budgets/windows", {});
    return response.windows;
  }

  async createGatewayGuardrail(options: CreateMlflowGatewayGuardrailOptions): Promise<MlflowGatewayGuardrail> {
    const response = await this.post<GatewayGuardrailResponse>("api/3.0/mlflow/gateway/guardrails/create", options);
    return response.guardrail;
  }

  async getGatewayGuardrail(guardrailId: string): Promise<MlflowGatewayGuardrail> {
    const response = await this.get<GatewayGuardrailResponse>("api/3.0/mlflow/gateway/guardrails/get", {
      guardrail_id: guardrailId,
    });
    return response.guardrail;
  }

  async listGatewayGuardrails(
    options: ListMlflowGatewayGuardrailsOptions = {},
  ): Promise<{ items: MlflowGatewayGuardrail[]; nextPageToken?: string }> {
    const response = await this.get<GatewayGuardrailsResponse>("api/3.0/mlflow/gateway/guardrails/list", {
      max_results: options.maxResults,
      page_token: options.pageToken,
    });
    return page(response.guardrails, response.next_page_token);
  }

  async deleteGatewayGuardrail(guardrailId: string): Promise<void> {
    await this.delete("api/3.0/mlflow/gateway/guardrails/delete", { guardrail_id: guardrailId });
  }

  async addGatewayGuardrailToEndpoint(
    endpointId: string,
    guardrailId: string,
    executionOrder: number,
    createdBy?: string,
  ): Promise<MlflowGatewayGuardrailConfig> {
    const response = await this.post<{ config: MlflowGatewayGuardrailConfig }>(
      "api/3.0/mlflow/gateway/guardrails/add-to-endpoint",
      { endpoint_id: endpointId, guardrail_id: guardrailId, execution_order: executionOrder, created_by: createdBy },
    );
    return response.config;
  }

  async removeGatewayGuardrailFromEndpoint(endpointId: string, guardrailId: string): Promise<void> {
    await this.delete("api/3.0/mlflow/gateway/guardrails/remove-from-endpoint", {
      endpoint_id: endpointId,
      guardrail_id: guardrailId,
    });
  }

  async listGatewayEndpointGuardrails(endpointId: string): Promise<MlflowGatewayGuardrailConfig[]> {
    const response = await this.get<GatewayGuardrailConfigsResponse>(
      "api/3.0/mlflow/gateway/guardrails/list-for-endpoint",
      { endpoint_id: endpointId },
    );
    return response.configs;
  }

  async updateGatewayEndpointGuardrailConfig(options: UpdateMlflowGatewayGuardrailConfigOptions): Promise<void> {
    await this.patch("api/3.0/mlflow/gateway/guardrails/update-config", options);
  }

  async createGatewayEndpointBinding(
    endpointId: string,
    resourceType: string,
    resourceId: string,
    createdBy?: string,
  ): Promise<MlflowGatewayEndpointBinding> {
    const response = await this.post<{ binding: MlflowGatewayEndpointBinding }>(
      "api/3.0/mlflow/gateway/endpoints/bindings/create",
      { endpoint_id: endpointId, resource_type: resourceType, resource_id: resourceId, created_by: createdBy },
    );
    return response.binding;
  }

  async deleteGatewayEndpointBinding(endpointId: string, resourceType: string, resourceId: string): Promise<void> {
    await this.delete("api/3.0/mlflow/gateway/endpoints/bindings/delete", {
      endpoint_id: endpointId,
      resource_type: resourceType,
      resource_id: resourceId,
    });
  }

  async listGatewayEndpointBindings(
    endpointId: string,
    options: ListMlflowGatewayEndpointBindingsOptions = {},
  ): Promise<MlflowGatewayEndpointBinding[]> {
    const response = await this.get<{ bindings: MlflowGatewayEndpointBinding[] }>(
      "api/3.0/mlflow/gateway/endpoints/bindings/list",
      { endpoint_id: endpointId, resource_type: options.resourceType, resource_id: options.resourceId },
    );
    return response.bindings;
  }

  async attachGatewayModel(
    endpointId: string,
    modelConfig: MlflowGatewayModelConfig,
    createdBy?: string,
  ): Promise<MlflowGatewayEndpoint["model_mappings"][number]> {
    const response = await this.post<{ mapping: MlflowGatewayEndpoint["model_mappings"][number] }>(
      "api/3.0/mlflow/gateway/endpoints/models/attach",
      { endpoint_id: endpointId, model_config: modelConfig, created_by: createdBy },
    );
    return response.mapping;
  }

  async detachGatewayModel(endpointId: string, modelDefinitionId: string): Promise<void> {
    await this.post("api/3.0/mlflow/gateway/endpoints/models/detach", {
      endpoint_id: endpointId,
      model_definition_id: modelDefinitionId,
    });
  }

  async setGatewayEndpointTag(endpointId: string, key: string, value: string): Promise<void> {
    await this.post("api/3.0/mlflow/gateway/endpoints/set-tag", { endpoint_id: endpointId, key, value });
  }

  async deleteGatewayEndpointTag(endpointId: string, key: string): Promise<void> {
    await this.delete("api/3.0/mlflow/gateway/endpoints/delete-tag", { endpoint_id: endpointId, key });
  }

  async invokeGateway<T = unknown>(
    endpointName: string,
    payload: Record<string, unknown>,
    options: { signal?: AbortSignal } = {},
  ): Promise<T> {
    return this.http.requestJson<T>(
      "gateway/" + encodeURIComponent(endpointName) + "/mlflow/invocations",
      { method: "POST", body: payload, ...options },
    );
  }

  async createWebhook(options: CreateMlflowWebhookOptions): Promise<MlflowWebhook> {
    const response = await this.post<WebhookResponse>("api/2.0/mlflow/webhooks", {
      ...options,
      events: options.events.map(webhookEventToRequest),
    });
    return response.webhook;
  }

  async getWebhook(webhookId: string): Promise<MlflowWebhook> {
    const response = await this.get<WebhookResponse>(`api/2.0/mlflow/webhooks/${encodeURIComponent(webhookId)}`, {});
    return response.webhook;
  }

  async listWebhooks(options: ListMlflowWebhooksOptions = {}): Promise<Page<MlflowWebhook>> {
    const response = await this.get<WebhooksResponse>("api/2.0/mlflow/webhooks", {
      max_results: options.maxResults,
      page_token: options.pageToken,
    });
    return page(response.webhooks, response.next_page_token);
  }

  async updateWebhook(webhookId: string, options: UpdateMlflowWebhookOptions): Promise<MlflowWebhook> {
    const response = await this.patch<WebhookResponse>(`api/2.0/mlflow/webhooks/${encodeURIComponent(webhookId)}`, {
      ...options,
      ...(options.events === undefined ? {} : { events: options.events.map(webhookEventToRequest) }),
    });
    return response.webhook;
  }

  async deleteWebhook(webhookId: string): Promise<void> {
    await this.delete(`api/2.0/mlflow/webhooks/${encodeURIComponent(webhookId)}`, {});
  }

  async testWebhook(webhookId: string, event?: MlflowWebhookEventInput): Promise<MlflowWebhookTestResult> {
    const response = await this.post<WebhookTestResponse>(
      `api/2.0/mlflow/webhooks/${encodeURIComponent(webhookId)}/test`,
      event === undefined ? {} : { event: webhookEventToRequest(event) },
    );
    return response.result;
  }

  async createRegisteredModel(
    name: string,
    options: CreateRegisteredModelOptions = {},
  ): Promise<RegisteredModel> {
    const response = await this.post<RegisteredModelResponse>("api/2.0/mlflow/registered-models/create", {
      name,
      description: options.description,
      deployment_job_id: options.deploymentJobId,
      tags: options.tags,
    });
    return response.registered_model;
  }

  async getRegisteredModel(name: string): Promise<RegisteredModel> {
    const response = await this.get<RegisteredModelResponse>("api/2.0/mlflow/registered-models/get", { name });
    return response.registered_model;
  }

  async searchRegisteredModels(options: SearchRegisteredModelsOptions = {}): Promise<Page<RegisteredModel>> {
    const response = await this.get<RegisteredModelsResponse>("api/2.0/mlflow/registered-models/search", {
      filter: options.filter,
      max_results: options.maxResults,
      order_by: options.orderBy,
      page_token: options.pageToken,
    });
    return page(response.registered_models, response.next_page_token);
  }

  async updateRegisteredModel(name: string, description?: string, deploymentJobId?: string): Promise<RegisteredModel> {
    const response = await this.patch<RegisteredModelResponse>("api/2.0/mlflow/registered-models/update", {
      name,
      ...(description === undefined ? {} : { description }),
      ...(deploymentJobId === undefined ? {} : { deployment_job_id: deploymentJobId }),
    });
    return response.registered_model;
  }

  async renameRegisteredModel(name: string, newName?: string): Promise<RegisteredModel> {
    const response = await this.post<RegisteredModelResponse>("api/2.0/mlflow/registered-models/rename", {
      name,
      ...(newName === undefined ? {} : { new_name: newName }),
    });
    return response.registered_model;
  }

  async deleteRegisteredModel(name: string): Promise<void> {
    await this.delete("api/2.0/mlflow/registered-models/delete", { name });
  }

  async setRegisteredModelTag(name: string, key: string, value: string): Promise<void> {
    await this.post("api/2.0/mlflow/registered-models/set-tag", { name, key, value });
  }

  async deleteRegisteredModelTag(name: string, key: string): Promise<void> {
    await this.delete("api/2.0/mlflow/registered-models/delete-tag", { name, key });
  }

  async createModelVersion(
    name: string,
    source: string,
    options: CreateModelVersionOptions = {},
  ): Promise<ModelVersion> {
    const response = await this.post<ModelVersionResponse>("api/2.0/mlflow/model-versions/create", {
      name,
      source,
      run_id: options.runId,
      run_link: options.runLink,
      model_id: options.modelId,
      description: options.description,
      tags: options.tags,
    });
    return response.model_version;
  }

  async registerModel(modelUri: string, name: string, options: RegisterModelOptions = {}): Promise<ModelVersion> {
    const source = modelUri.trim();
    if (source.length === 0) throw new TypeError("modelUri must not be empty.");
    if (name.trim().length === 0) throw new TypeError("Registered model name must not be empty.");

    let sourceRunId: string | undefined;
    let sourceModelId: string | undefined;
    let versionSource = source;

    if (source.startsWith("runs:/")) {
      const reference = source.slice("runs:/".length);
      const separator = reference.indexOf("/");
      const encodedRunId = separator === -1 ? reference : reference.slice(0, separator);
      sourceRunId = decodeModelUriComponent(encodedRunId);
      await this.getRun(sourceRunId);
    } else if (source.startsWith("models:/")) {
      const reference = source.slice("models:/".length);
      const parts = reference.split("/");
      if (parts.length === 1) {
        const decodedReference = decodeModelUriComponent(parts[0]!);
        if (decodedReference.includes("@")) {
          const sourceVersion = await this.getModelVersionFromUri(source);
          sourceRunId = sourceVersion.run_id;
          sourceModelId = sourceVersion.model_id;
        } else {
          if (!/^m-[a-f\d]{32}$/i.test(decodedReference)) {
            throw new MlflowError("A models:/ URI must identify a logged model ID or a registered model version.");
          }
          const loggedModel = await this.getLoggedModel(decodedReference);
          sourceModelId = loggedModel.info.model_id;
          sourceRunId = loggedModel.info.source_run_id;
        }
      } else {
        const sourceVersion = await this.getModelVersionFromUri(source);
        sourceRunId = sourceVersion.run_id;
        sourceModelId = sourceVersion.model_id;
      }
    } else if (isDirectCloudArtifactUri(source)) {
      versionSource = source;
    } else if (source.startsWith("file:") || isAbsolute(source) || !/^[a-z][a-z0-9+.-]*:/i.test(source)) {
      const modelDirectory = source.startsWith("file:") ? fileURLToPath(source) : source;
      const activeRunId = getActiveRunId();
      const activeRun = activeRunId === undefined ? undefined : await this.getRun(activeRunId);
      const experimentId = activeRun?.info.experiment_id ?? await this.getActiveExperimentId();
      const loggedModel = await this.logMlflowModel(experimentId, {
        modelDirectory,
        name,
      });
      sourceModelId = loggedModel.info.model_id;
      sourceRunId = loggedModel.info.source_run_id;
      versionSource = `models:/${loggedModel.info.model_id}`;
    } else {
      throw new MlflowError("registerModel supports local model directories, runs:/ URIs, models:/ URIs, and direct cloud artifact URIs.");
    }

    await this.ensureRegisteredModelExists(name);
    return await this.createModelVersion(name, versionSource, {
      ...(options.description === undefined ? {} : { description: options.description }),
      ...(sourceRunId === undefined ? {} : { runId: sourceRunId }),
      ...(sourceModelId === undefined ? {} : { modelId: sourceModelId }),
      ...(options.tags === undefined
        ? {}
        : { tags: Object.entries(options.tags).map(([key, value]) => ({ key, value })) }),
    });
  }

  async copyModelVersion(sourceModelUri: string, destinationName: string): Promise<ModelVersion> {
    const sourceVersion = await this.getModelVersionFromUri(sourceModelUri);
    await this.ensureRegisteredModelExists(destinationName);

    const canonicalSourceUri = `models:/${encodeURIComponent(sourceVersion.name)}/${encodeURIComponent(sourceVersion.version)}`;
    return this.createModelVersion(destinationName, canonicalSourceUri, {
      ...(sourceVersion.description === undefined ? {} : { description: sourceVersion.description }),
      ...(sourceVersion.run_id === undefined ? {} : { runId: sourceVersion.run_id }),
      ...(sourceVersion.run_link === undefined ? {} : { runLink: sourceVersion.run_link }),
      ...(sourceVersion.model_id === undefined ? {} : { modelId: sourceVersion.model_id }),
      ...(sourceVersion.tags === undefined ? {} : { tags: sourceVersion.tags }),
    });
  }

  private async getModelVersionFromUri(modelUri: string): Promise<ModelVersion> {
    const sourceReference = parseModelVersionUri(modelUri);
    switch (sourceReference.selector.type) {
      case "version":
        return await this.getModelVersion(sourceReference.name, sourceReference.selector.version);
      case "alias":
        return await this.getModelVersionByAlias(sourceReference.name, sourceReference.selector.alias);
      case "stage":
        return latestModelVersion(
          await this.getLatestModelVersions(sourceReference.name, [canonicalModelStage(sourceReference.selector.stage)]),
          sourceReference.name,
        );
      case "latest":
        return latestModelVersion(await this.getLatestModelVersions(sourceReference.name), sourceReference.name);
    }
  }

  private async ensureRegisteredModelExists(name: string): Promise<void> {
    try {
      await this.createRegisteredModel(name);
    } catch (error) {
      if (!(error instanceof MlflowError) || error.errorCode !== "RESOURCE_ALREADY_EXISTS") throw error;
    }
  }

  async getModelVersion(name: string, version: string): Promise<ModelVersion> {
    const response = await this.get<ModelVersionResponse>("api/2.0/mlflow/model-versions/get", { name, version });
    return response.model_version;
  }

  async searchModelVersions(options: SearchModelVersionsOptions = {}): Promise<Page<ModelVersion>> {
    const response = await this.get<ModelVersionsResponse>("api/2.0/mlflow/model-versions/search", {
      filter: options.filter,
      max_results: options.maxResults,
      order_by: options.orderBy,
      page_token: options.pageToken,
    });
    return page(response.model_versions, response.next_page_token);
  }

  async getLatestModelVersions(name: string, stages?: string[]): Promise<ModelVersion[]> {
    const response = await this.post<ModelVersionsResponse>(
      "api/2.0/mlflow/registered-models/get-latest-versions",
      { name, stages },
    );
    return response.model_versions;
  }

  async updateModelVersion(name: string, version: string, description?: string): Promise<ModelVersion> {
    const response = await this.patch<ModelVersionResponse>("api/2.0/mlflow/model-versions/update", {
      name,
      version,
      ...(description === undefined ? {} : { description }),
    });
    return response.model_version;
  }

  async transitionModelVersionStage(
    name: string,
    version: string,
    stage: string,
    archiveExistingVersions = false,
  ): Promise<ModelVersion> {
    const response = await this.post<ModelVersionResponse>("api/2.0/mlflow/model-versions/transition-stage", {
      name,
      version,
      stage,
      archive_existing_versions: archiveExistingVersions,
    });
    return response.model_version;
  }

  async deleteModelVersion(name: string, version: string): Promise<void> {
    await this.delete("api/2.0/mlflow/model-versions/delete", { name, version });
  }

  async setModelVersionTag(name: string, version: string, key: string, value: string): Promise<void> {
    await this.post("api/2.0/mlflow/model-versions/set-tag", { name, version, key, value });
  }

  async deleteModelVersionTag(name: string, version: string, key: string): Promise<void> {
    await this.delete("api/2.0/mlflow/model-versions/delete-tag", { name, version, key });
  }

  async setRegisteredModelAlias(name: string, alias: string, version: string): Promise<void> {
    await this.post("api/2.0/mlflow/registered-models/alias", { name, alias, version });
  }

  async getModelVersionByAlias(name: string, alias: string): Promise<ModelVersion> {
    const response = await this.get<ModelVersionResponse>("api/2.0/mlflow/registered-models/alias", { name, alias });
    return response.model_version;
  }

  async deleteRegisteredModelAlias(name: string, alias: string): Promise<void> {
    await this.delete("api/2.0/mlflow/registered-models/alias", { name, alias });
  }

  async getModelVersionDownloadUri(name: string, version: string): Promise<string> {
    const response = await this.get<{ artifact_uri: string }>("api/2.0/mlflow/model-versions/get-download-uri", {
      name,
      version,
    });
    return response.artifact_uri;
  }

  async downloadModelVersionArtifact(name: string, version: string, artifactPath: string): Promise<Uint8Array> {
    const route = this.modelVersionArtifactRoute(name, version, artifactPath);
    const response = await this.http.requestRaw(route, { method: "GET" });
    return new Uint8Array(await response.arrayBuffer());
  }

  async downloadModelVersionArtifactStream(
    name: string,
    version: string,
    artifactPath: string,
  ): Promise<ReadableStream<Uint8Array>> {
    return await this.requestArtifactStream(this.modelVersionArtifactRoute(name, version, artifactPath));
  }

  async downloadModelVersionArtifactToFile(
    name: string,
    version: string,
    artifactPath: string,
    destination: string,
  ): Promise<void> {
    await this.writeArtifactStreamToFile(this.modelVersionArtifactRoute(name, version, artifactPath), destination);
  }

  async getPresignedModelVersionArtifactDownloadUrl(
    name: string,
    version: string,
    artifactPath: string,
  ): Promise<MlflowPresignedArtifactDownloadUrlResponse> {
    return await this.http.requestJson<MlflowPresignedArtifactDownloadUrlResponse>(
      this.modelVersionArtifactRoute(name, version, artifactPath, true),
      { method: "GET" },
    );
  }

  async downloadModelVersionArtifactPresigned(
    name: string,
    version: string,
    artifactPath: string,
  ): Promise<Uint8Array> {
    const stream = await this.downloadModelVersionArtifactPresignedStream(name, version, artifactPath);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async downloadModelVersionArtifactPresignedStream(
    name: string,
    version: string,
    artifactPath: string,
  ): Promise<ReadableStream<Uint8Array>> {
    const signed = await this.getPresignedModelVersionArtifactDownloadUrl(name, version, artifactPath);
    return await this.requestCredentialArtifactStream(signed.url, signed.headers);
  }

  async downloadModelVersionArtifactPresignedToFile(
    name: string,
    version: string,
    artifactPath: string,
    destination: string,
  ): Promise<void> {
    const stream = await this.downloadModelVersionArtifactPresignedStream(name, version, artifactPath);
    await pipeline(Readable.from(stream as AsyncIterable<Uint8Array>, { objectMode: false }), createWriteStream(destination));
  }

  private async resolveModelArtifactSource(
    modelUri: string,
    visited: Set<string>,
  ): Promise<ResolvedModelArtifactSource> {
    const uri = modelUri.trim();
    if (uri.length === 0) throw new MlflowError("A model URI is required.");
    if (visited.has(uri)) throw new MlflowError(`The model URI '${uri}' contains a source cycle.`);
    visited.add(uri);

    if (uri.startsWith("runs:/")) {
      const reference = uri.slice("runs:/".length);
      const separator = reference.indexOf("/");
      const runId = separator === -1 ? reference : reference.slice(0, separator);
      const artifactPath = separator === -1 ? "" : normalizeModelArtifactDirectory(reference.slice(separator + 1));
      if (runId.length === 0) throw new MlflowError(`The run URI '${uri}' does not include a run ID.`);
      const run = await this.getRun(runId);
      if (run.info.artifact_uri.startsWith("file:")) {
        return {
          kind: "local",
          path: resolve(fileURLToPath(run.info.artifact_uri), ...normalizeModelArtifactSegments(artifactPath, true)),
        };
      }
      if (isDirectCloudArtifactUri(run.info.artifact_uri)) {
        return resolveCloudModelArtifactSource(run.info.artifact_uri, artifactPath);
      }
      return { kind: "run", runId, artifactPath };
    }

    if (uri.startsWith("models:/")) {
      const reference = uri.slice("models:/".length);
      const parts = reference.split("/");
      if (parts.length === 1) {
        const at = parts[0]!.lastIndexOf("@");
        if (at > 0) {
          const name = decodeModelUriComponent(parts[0]!.slice(0, at));
          const alias = decodeModelUriComponent(parts[0]!.slice(at + 1));
          return await this.resolveRegisteredModelVersion(await this.getModelVersionByAlias(name, alias), visited);
        }
        return await this.resolveLoggedModelArtifactSource(decodeModelUriComponent(parts[0]!), "");
      }
      if (parts.length !== 2 || parts.some((part) => part.length === 0)) {
        throw new MlflowError(`The model URI '${uri}' must identify a model version, stage, alias, or logged model ID.`);
      }

      const name = decodeModelUriComponent(parts[0]!);
      const selector = decodeModelUriComponent(parts[1]!);
      if (/^\d+$/.test(selector)) {
        return await this.resolveRegisteredModelVersion(await this.getModelVersion(name, selector), visited);
      }
      if (selector.toLowerCase() === "latest") {
        return await this.resolveRegisteredModelVersion(latestModelVersion(await this.getLatestModelVersions(name), name), visited);
      }
      return await this.resolveRegisteredModelVersion(
        latestModelVersion(await this.getLatestModelVersions(name, [canonicalModelStage(selector)]), name),
        visited,
      );
    }

    if (uri.startsWith("mlflow-artifacts:/")) {
      const split = splitMlflowArtifactUri(uri);
      return { kind: "artifact-uri", artifactUri: split.artifactUri, artifactPath: split.artifactPath };
    }
    if (isDirectCloudArtifactUri(uri)) return resolveCloudModelArtifactSource(uri);
    if (uri.startsWith("file:")) return { kind: "local", path: fileURLToPath(uri) };
    if (isAbsolute(uri) || !/^[a-z][a-z0-9+.-]*:/i.test(uri)) {
      return { kind: "local", path: resolve(uri) };
    }
    throw new MlflowError(`Model URI '${uri}' uses an unsupported scheme. Use a local path, runs:/, models:/, mlflow-artifacts:/, s3://, gs://, or wasbs://.`);
  }

  private async resolveRegisteredModelVersion(
    version: ModelVersion,
    visited: Set<string>,
  ): Promise<ResolvedModelArtifactSource> {
    if (typeof version.model_id === "string" && version.model_id.length > 0) {
      try {
        return await this.resolveLoggedModelArtifactSource(version.model_id, "");
      } catch (error) {
        if (version.source.length === 0) throw error;
      }
    }
    return await this.resolveModelArtifactSource(version.source, visited);
  }

  private async resolveLoggedModelArtifactSource(
    modelId: string,
    artifactPath: string,
  ): Promise<ResolvedModelArtifactSource> {
    const model = await this.getLoggedModel(modelId);
    if (model.info.artifact_uri.startsWith("file:")) {
      return {
        kind: "local",
        path: resolve(fileURLToPath(model.info.artifact_uri), ...normalizeModelArtifactSegments(artifactPath, true)),
      };
    }
    if (isDirectCloudArtifactUri(model.info.artifact_uri)) {
      return resolveCloudModelArtifactSource(model.info.artifact_uri, artifactPath);
    }
    return { kind: "logged-model", modelId, artifactPath };
  }

  private async downloadModelArtifactTree(
    modelArtifactPath: string,
    destinationRoot: string,
    list: (path: string | undefined, pageToken?: string) => Promise<Page<FileInfo>>,
    download: (path: string, destination: string) => Promise<void>,
  ): Promise<void> {
    const modelRootSegments = normalizeModelArtifactSegments(modelArtifactPath, true);
    const pendingDirectories = [modelRootSegments];
    const visitedDirectories = new Set<string>();
    const files: Array<{ artifactPath: string; destination: string }> = [];

    while (pendingDirectories.length > 0) {
      const currentSegments = pendingDirectories.shift()!;
      const currentPath = currentSegments.join("/");
      if (visitedDirectories.has(currentPath)) continue;
      visitedDirectories.add(currentPath);

      let pageToken: string | undefined;
      const seenPageTokens = new Set<string>();
      do {
        const page = await list(currentPath.length === 0 ? undefined : currentPath, pageToken);
        for (const file of page.items) {
          const fileSegments = normalizeModelArtifactSegments(file.path, false);
          const fullSegments = startsWithSegments(fileSegments, currentSegments)
            ? fileSegments
            : [...currentSegments, ...fileSegments];
          if (!startsWithSegments(fullSegments, modelRootSegments)) {
            throw new MlflowError(`Artifact listing returned '${file.path}' outside the requested model directory.`);
          }
          const relativeSegments = fullSegments.slice(modelRootSegments.length);
          if (relativeSegments.length === 0) {
            throw new MlflowError("Artifact listing returned the model directory as a file.");
          }
          const destination = resolve(destinationRoot, ...relativeSegments);
          if (!destination.startsWith(`${destinationRoot}${sep}`)) {
            throw new MlflowError(`Artifact path '${file.path}' escapes the model directory.`);
          }

          if (file.is_dir) {
            pendingDirectories.push(fullSegments);
          } else {
            files.push({ artifactPath: fullSegments.join("/"), destination });
          }
        }

        pageToken = page.nextPageToken;
        if (pageToken !== undefined) {
          if (seenPageTokens.has(pageToken)) throw new MlflowError("Artifact listing returned a repeated page token.");
          seenPageTokens.add(pageToken);
        }
      } while (pageToken !== undefined);
    }

    let nextFile = 0;
    let failure: unknown;
    let hasFailure = false;
    const workers = Array.from({ length: Math.min(8, files.length) }, async () => {
      while (!hasFailure) {
        const index = nextFile;
        nextFile += 1;
        const file = files[index];
        if (file === undefined) return;
        try {
          await mkdir(dirname(file.destination), { recursive: true });
          await download(file.artifactPath, file.destination);
        } catch (error) {
          hasFailure = true;
          failure = error;
        }
      }
    });
    await Promise.all(workers);
    if (hasFailure) throw failure;
  }

  private async readResolvedModelArtifact(source: ResolvedModelArtifactSource, artifactPath: string): Promise<string> {
    const path = source.kind === "local"
      ? resolve(source.path, ...normalizeArtifactPath(artifactPath))
      : joinModelArtifactPath(source.artifactPath, artifactPath);
    if (source.kind === "local") return await readFile(path, "utf8");
    if (source.kind === "run") return new TextDecoder().decode(await this.downloadArtifact(source.runId, path));
    if (source.kind === "logged-model") return new TextDecoder().decode(await this.downloadLoggedModelArtifact(source.modelId, path));
    if (source.kind === "object-store") {
      return await withDirectArtifactRepository(source.artifactUri, async (repository) =>
        new TextDecoder().decode(await repository.read(path)));
    }
    const route = this.artifactRouteFromUri(source.artifactUri, "Model artifact URI", path);
    const response = await this.http.requestRaw(route, { method: "GET" });
    return await response.text();
  }

  private async writeResolvedModelArtifact(
    source: ResolvedModelArtifactSource,
    artifactPath: string,
    contents: string,
    contentType: string,
  ): Promise<void> {
    const path = source.kind === "local"
      ? resolve(source.path, ...normalizeArtifactPath(artifactPath))
      : joinModelArtifactPath(source.artifactPath, artifactPath);
    if (source.kind === "local") {
      await writeFile(path, contents, "utf8");
      return;
    }
    if (source.kind === "run") {
      await this.uploadArtifact(source.runId, path, contents, contentType);
      return;
    }
    if (source.kind === "logged-model") {
      await this.uploadLoggedModelArtifact(source.modelId, path, contents, contentType);
      return;
    }
    if (source.kind === "object-store") {
      await withDirectArtifactRepository(source.artifactUri, async (repository) =>
        await repository.write(path, contents, contentType));
      return;
    }
    const route = this.artifactRouteFromUri(source.artifactUri, "Model artifact URI", path);
    const response = await this.http.requestRaw(route, {
      method: "PUT",
      body: contents,
      headers: { "content-type": contentType },
    });
    await response.arrayBuffer();
  }

  private invalidatePromptCache(name: string): void {
    for (const [key, entry] of this.promptCache) {
      if (entry.name === name) this.promptCache.delete(key);
    }
  }

  private skillPath(name: string, organization = ""): string {
    const identity = organization.length === 0
      ? encodeURIComponent(name)
      : `@${encodeURIComponent(organization)}/${encodeURIComponent(name)}`;
    return `api/3.0/mlflow/skills/${identity}`;
  }

  private skillArtifactUri(version: MlflowSkillVersion): string {
    if (version.source_type !== "mlflow" || !version.source?.startsWith("mlflow-artifacts:/skills/")) {
      throw new MlflowError(`Skill ${version.name}/${version.version} does not use stored content.`);
    }
    return version.source;
  }

  private async get<T>(
    path: string,
    query: Record<string, string | number | boolean | readonly (string | number | boolean)[] | undefined>,
  ): Promise<T> {
    return this.http.requestJson<T>(path, { method: "GET", query });
  }

  private async post<T = void>(path: string, body: unknown): Promise<T> {
    return this.http.requestJson<T>(path, { method: "POST", body });
  }

  private async patch<T>(path: string, body: unknown): Promise<T> {
    return this.http.requestJson<T>(path, { method: "PATCH", body });
  }

  private async delete(path: string, query: Record<string, string | number | boolean | undefined>): Promise<void> {
    await this.http.requestJson(path, { method: "DELETE", query });
  }

  private async deleteWithBody(path: string, body: unknown): Promise<void> {
    await this.http.requestJson(path, { method: "DELETE", body });
  }

  private artifactRouteFromUri(artifactUri: string, owner: string, artifactPath: string): string {
    const root = this.artifactRootFromUri(artifactUri, owner);
    const relativePath = normalizeArtifactPath(artifactPath);
    const path = [...root, ...relativePath].map(encodeURIComponent).join("/");
    return `api/2.0/mlflow-artifacts/artifacts/${path}`;
  }

  private modelVersionArtifactRoute(
    name: string,
    version: string,
    artifactPath: string,
    presigned = false,
  ): string {
    const query = new URLSearchParams({ name, version, path: artifactPath });
    if (presigned) query.set("presigned", "true");
    return `model-versions/get-artifact?${query.toString()}`;
  }

  private async requestCredentialArtifactStream(
    url: string,
    headers: Array<{ key: string; value: string }>,
  ): Promise<ReadableStream<Uint8Array>> {
    const response = await this.http.requestCredentialRaw(url, {
      method: "GET",
      headers: new Headers(headers.map(({ key, value }) => [key, value] as const)),
    });
    if (response.body === null) throw new MlflowError("The artifact store returned an empty response body for a model-version artifact download.");
    return response.body;
  }

  private artifactMultipartRouteFromUri(
    artifactUri: string,
    owner: string,
    operation: "create" | "complete" | "abort",
    directoryPath: string[],
  ): string {
    const path = [...this.artifactRootFromUri(artifactUri, owner), ...directoryPath].map(encodeURIComponent).join("/");
    return `api/2.0/mlflow-artifacts/mpu/${operation}/${path}`;
  }

  private artifactRootFromUri(artifactUri: string, owner: string): string[] {
    const prefix = "mlflow-artifacts:";
    if (!artifactUri.startsWith(prefix)) {
      throw new MlflowError(
        `${owner} uses the ${artifactUri} artifact store. Use an MLflow tracking server configured to proxy artifact transfers.`,
      );
    }

    const root = artifactUri.slice(prefix.length).split("/").filter(Boolean);
    if (root.length === 0) throw new MlflowError(`${owner} does not have an artifact directory URI.`);
    return root;
  }

  private async uploadMultipartArtifact(
    artifactUri: string,
    owner: string,
    artifactPath: string,
    body: Blob,
    options: MultipartArtifactUploadOptions,
  ): Promise<void> {
    const filePath = normalizeArtifactPath(artifactPath);
    const fileName = filePath.pop()!;
    const partSizeBytes = options.partSizeBytes ?? 8 * 1024 * 1024;
    if (!Number.isSafeInteger(partSizeBytes) || partSizeBytes < 1) {
      throw new RangeError("partSizeBytes must be a positive safe integer.");
    }
    if (!Number.isSafeInteger(body.size)) throw new RangeError("The Blob size must be a safe integer.");
    const numParts = Math.max(1, Math.ceil(body.size / partSizeBytes));
    if (numParts > 10_000) throw new RangeError("Multipart uploads support at most 10,000 parts.");

    const createEndpoint = this.artifactMultipartRouteFromUri(artifactUri, owner, "create", filePath);
    const completeEndpoint = this.artifactMultipartRouteFromUri(artifactUri, owner, "complete", filePath);
    const abortEndpoint = this.artifactMultipartRouteFromUri(artifactUri, owner, "abort", filePath);
    const upload = await this.post<MultipartUploadResponse>(createEndpoint, { path: fileName, num_parts: numParts });
    if (typeof upload.upload_id !== "string" || upload.upload_id.length === 0) {
      throw new MlflowError(`The tracking server did not return a multipart upload ID for ${owner}.`);
    }
    const abort = async (): Promise<void> => {
      await this.post(abortEndpoint, { path: fileName, upload_id: upload.upload_id });
    };

    try {
      if (!Array.isArray(upload.credentials) || upload.credentials.length !== numParts) {
        throw new MlflowError(`The tracking server returned an incomplete set of multipart credentials for ${owner}.`);
      }
      const credentials = [...upload.credentials].sort((left, right) => left.part_number - right.part_number);
      if (credentials.some((credential, index) => credential.part_number !== index + 1 || typeof credential.url !== "string" ||
        credential.url.length === 0)) {
        throw new MlflowError(`The tracking server returned invalid multipart credentials for ${owner}.`);
      }
      const credentialHeaders = credentials.map((credential) => multipartCredentialHeaders(credential.headers, owner));

      const parts = new Array<MultipartUploadPart>(credentials.length);
      let nextPart = 0;
      let uploadError: unknown;
      let hasUploadError = false;
      const uploadWorker = async (): Promise<void> => {
        while (!hasUploadError) {
          const index = nextPart;
          nextPart += 1;
          if (index >= credentials.length) return;
          const credential = credentials[index]!;
          const start = (credential.part_number - 1) * partSizeBytes;
          const chunk = body.slice(start, Math.min(start + partSizeBytes, body.size));
          const headers = credentialHeaders[index]!;
          if (!headers.has("content-type")) headers.set("content-type", "application/octet-stream");
          try {
            const response = await this.http.requestCredentialRaw(credential.url, { method: "PUT", body: chunk, headers });
            const etag = response.headers.get("etag");
            if (etag === null || etag.length === 0) throw new MlflowError(`The tracking server did not return an ETag for multipart part ${credential.part_number}.`);
            parts[index] = {
              part_number: credential.part_number,
              etag,
              url: credential.url,
            };
            await response.arrayBuffer();
          } catch (error) {
            if (!hasUploadError) uploadError = error;
            hasUploadError = true;
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, credentials.length) }, () => uploadWorker()));
      if (hasUploadError) throw uploadError;
      await this.post(completeEndpoint, { path: fileName, upload_id: upload.upload_id, parts });
    } catch (error) {
      try {
        await abort();
      } catch {
        // Preserve the original upload error; the server also expires unfinished sessions.
      }
      throw error;
    }
  }

  private async requestArtifactStream(route: string): Promise<ReadableStream<Uint8Array>> {
    const response = await this.http.requestRaw(route, { method: "GET" });
    if (response.body === null) throw new MlflowError("The tracking server returned an empty response body for an artifact download.");
    return response.body;
  }

  private async writeArtifactStreamToFile(route: string, destination: string): Promise<void> {
    const stream = await this.requestArtifactStream(route);
    await pipeline(Readable.from(stream as AsyncIterable<Uint8Array>, { objectMode: false }), createWriteStream(destination));
  }
}

function multipartCredentialHeaders(value: unknown, owner: string): Headers {
  const invalid = (): never => {
    throw new MlflowError(`The tracking server returned invalid multipart headers for ${owner}.`);
  };
  if (value === undefined) return new Headers();
  if (value === null || typeof value !== "object") return invalid();
  const entries: Array<[string, string]> = [];
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (entry === null || typeof entry !== "object" || typeof entry.key !== "string" || typeof entry.value !== "string") return invalid();
      entries.push([entry.key, entry.value]);
    }
  } else {
    for (const [key, header] of Object.entries(value)) {
      if (typeof header !== "string") return invalid();
      entries.push([key, header]);
    }
  }
  try {
    return new Headers(entries);
  } catch {
    return invalid();
  }
}

function parsePromptReference(reference: string): { name: string; version?: string } {
  if (typeof reference !== "string" || reference.trim().length === 0) throw new TypeError("Prompt name or URI must not be empty.");
  if (reference.startsWith("prompts:") && !reference.startsWith("prompts:/")) {
    throw new TypeError("Prompt URIs must use the prompts:/name/version format.");
  }
  const target = reference.startsWith("prompts:/") ? reference.slice("prompts:/".length) : reference;
  const aliasIndex = target.lastIndexOf("@");
  if (aliasIndex >= 0) {
    const name = target.slice(0, aliasIndex);
    const version = target.slice(aliasIndex + 1);
    if (name.length === 0 || version.length === 0 || version.includes("/")) throw new TypeError("Prompt alias URI is malformed.");
    return { name, version };
  }
  const versionIndex = target.lastIndexOf("/");
  if (versionIndex >= 0) {
    const name = target.slice(0, versionIndex);
    const version = target.slice(versionIndex + 1);
    if (name.length === 0 || version.length === 0 || version.includes("/")) throw new TypeError("Prompt version URI is malformed.");
    return { name, version };
  }
  return { name: target };
}

function evaluationDatasetFromRest(value: unknown): MlflowEvaluationDataset {
  const dataset = clientRecord(value, "The dataset response must be an object.");
  const tagsValue = clientJsonValue(dataset.tags, "dataset tags");
  const tags = clientRecord(tagsValue, "Dataset tags must be an object.");
  if (Object.values(tags).some((tag) => typeof tag !== "string")) {
    throw new TypeError("Dataset tag values must be strings.");
  }
  return { ...dataset, tags: tags as Record<string, string> } as unknown as MlflowEvaluationDataset;
}

function evaluationDatasetRecordFromRest(value: unknown): MlflowEvaluationDatasetRecord {
  const datasetRecord = clientRecord(value, "Each dataset record response must be an object.");
  const inputs = clientRecord(clientJsonValue(datasetRecord.inputs, "record inputs"), "Dataset record inputs must be an object.");
  const tags = clientRecord(clientJsonValue(datasetRecord.tags ?? "{}", "record tags"), "Dataset record tags must be an object.");
  const expectations = datasetRecord.expectations === undefined
    ? undefined
    : clientRecord(clientJsonValue(datasetRecord.expectations, "record expectations"), "Dataset record expectations must be an object.");
  const recordValue: Record<string, unknown> = { ...datasetRecord, inputs, tags };
  if (expectations === undefined) delete recordValue.expectations;
  else recordValue.expectations = expectations;
  if (datasetRecord.source !== undefined) recordValue.source = clientJsonValue(datasetRecord.source, "record source");
  if (datasetRecord.outputs !== undefined) recordValue.outputs = clientJsonValue(datasetRecord.outputs, "record outputs");
  return recordValue as unknown as MlflowEvaluationDatasetRecord;
}

function evaluationDatasetRecordToRestPayload(value: MlflowEvaluationDatasetRecordInput): Record<string, unknown> {
  return {
    inputs: value.inputs,
    ...(value.expectations === undefined ? {} : { expectations: value.expectations }),
    tags: value.tags ?? {},
    ...(value.source === undefined ? {} : { source: value.source }),
    ...(value.source_id === undefined ? {} : { source_id: value.source_id }),
    ...(value.source_type === undefined ? {} : { source_type: value.source_type }),
    ...(value.outputs === undefined ? {} : { outputs: value.outputs }),
  };
}

function parseEvaluationDatasetRecordsResponse(value: string | unknown[]): MlflowEvaluationDatasetRecord[] {
  const parsed = clientJsonValue(value, "dataset records");
  if (!Array.isArray(parsed)) throw new TypeError("Dataset records must be an array.");
  return parsed.map(evaluationDatasetRecordFromRest);
}

function clientRecord(value: unknown, message: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError(message);
  return value as Record<string, unknown>;
}

function clientJsonValue(value: unknown, field: string): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new TypeError(`The ${field} response contains invalid JSON.`);
  }
}

function page<T>(items: T[] | undefined, nextPageToken?: string): Page<T> {
  const result: Page<T> = { items: items ?? [] };
  if (nextPageToken !== undefined && nextPageToken.length > 0) result.nextPageToken = nextPageToken;
  return result;
}

async function withDirectArtifactRepository<T>(
  artifactUri: string,
  operation: (repository: DirectArtifactRepository) => Promise<T>,
): Promise<T> {
  const repository = createDirectArtifactRepository(artifactUri);
  try {
    return await operation(repository);
  } finally {
    repository.close();
  }
}

type DirectArtifactRepository = MlflowS3ArtifactRepository | MlflowGcsArtifactRepository | MlflowAzureArtifactRepository;

function isDirectCloudArtifactUri(uri: string): boolean {
  return /^s3:/i.test(uri) || /^gs:/i.test(uri) || /^wasbs:/i.test(uri);
}

function isArtifactBackedTrace(info: TraceInfoV3): boolean {
  const location = info.tags["mlflow.trace.spansLocation"];
  return location === "ARTIFACT_REPO" || (location === undefined && info.tags["mlflow.artifactLocation"] !== undefined);
}

function isMissingTraceArtifact(error: unknown): boolean {
  if (error instanceof MlflowError) return error.status === 404;
  if (typeof error !== "object" || error === null) return false;
  const detail = error as { code?: string | number; statusCode?: number; $metadata?: { httpStatusCode?: number } };
  return detail.code === "ENOENT" || detail.code === "NoSuchKey" || detail.code === 404
    || detail.statusCode === 404 || detail.$metadata?.httpStatusCode === 404;
}

function createDirectArtifactRepository(uri: string): DirectArtifactRepository {
  if (/^s3:/i.test(uri)) return new MlflowS3ArtifactRepository(uri);
  if (/^gs:/i.test(uri)) return new MlflowGcsArtifactRepository(uri);
  if (/^wasbs:/i.test(uri)) return new MlflowAzureArtifactRepository(uri);
  throw new MlflowError(`Artifact URI '${uri}' uses an unsupported cloud storage scheme.`);
}

function webhookEventToRequest(event: MlflowWebhookEventInput): { entity: string; action: string } {
  if (typeof event === "string") {
    const [entity, action] = event.split(".");
    return { entity: (entity ?? "").toUpperCase(), action: (action ?? "").toUpperCase() };
  }
  return { entity: event.entity.toUpperCase(), action: event.action.toUpperCase() };
}

function assertMetricNumber(value: number): void {
  if (typeof value !== "number") throw new TypeError("Metric values must be numbers.");
}

function validateLogBatch(metrics: Metric[], params: Param[], tags: RunTag[]): void {
  if (new Set(params.map((param) => param.key)).size !== params.length) {
    throw new TypeError("Log batch parameter keys must be unique.");
  }

  for (const metric of metrics) {
    assertMetricNumber(metric.value);
    assertInteger(metric.timestamp, "metric timestamp");
    if (metric.step !== undefined) assertInteger(metric.step, "metric step");
  }
  for (const entry of metrics) assertKeyLength(entry.key, 250, "metric key");
  for (const entry of params) {
    assertKeyLength(entry.key, 250, "param key");
    assertKeyLength(entry.value, 6000, "param value");
  }
  for (const entry of tags) {
    assertKeyLength(entry.key, 250, "tag key");
    assertKeyLength(entry.value, 8000, "tag value");
  }

}

function splitLogBatches(runId: string, metrics: Metric[], params: Param[], tags: RunTag[]): Array<Required<LogBatchData>> {
  const maxBytes = 1_000_000;
  const emptySize = Buffer.byteLength(serializeMlflowJson({ run_id: runId, metrics: [], params: [], tags: [] }));
  const batches: Array<Required<LogBatchData>> = [];
  let metricOffset = 0;
  let paramOffset = 0;
  let tagOffset = 0;
  while (metricOffset < metrics.length || paramOffset < params.length || tagOffset < tags.length) {
    const batch: Required<LogBatchData> = { metrics: [], params: [], tags: [] };
    let size = emptySize;
    let count = 0;
    const append = <T>(source: T[], target: T[], offset: number, limit: number): number => {
      while (offset < source.length && target.length < limit && count < 1000) {
        const entry = source[offset]!;
        const entrySize = Buffer.byteLength(serializeMlflowJson(entry)) + (target.length === 0 ? 0 : 1);
        if (size + entrySize > maxBytes) break;
        target.push(entry);
        size += entrySize;
        count += 1;
        offset += 1;
      }
      return offset;
    };
    paramOffset = append(params, batch.params, paramOffset, 100);
    tagOffset = append(tags, batch.tags, tagOffset, 100);
    metricOffset = append(metrics, batch.metrics, metricOffset, 1000);
    if (count === 0) throw new RangeError("An individual MLflow log entry exceeds the 1 MB request limit.");
    batches.push(batch);
  }
  return batches;
}

function assertInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) throw new TypeError(`${label} must be a safe integer.`);
}

function assertKeyLength(value: string, maxLength: number, label: string): void {
  if ([...value].length > maxLength) throw new RangeError(`${label} must be at most ${maxLength} characters long.`);
}

function normalizeArtifactPath(path: string): string[] {
  const segments = path.replaceAll("\\", "/").split("/").filter((segment) => segment.length > 0);
  if (segments.length === 0 || segments.some((segment) => segment === "." || segment === "..")) {
    throw new TypeError("artifactPath must be a non-empty relative path without dot segments.");
  }
  return segments;
}

function normalizeArtifactDirectoryPath(path: string): string[] {
  const normalized = path.replaceAll("\\", "/");
  if (normalized.startsWith("/") || /^[a-z]:\//i.test(normalized)) {
    throw new TypeError("artifactPath must be relative to the run's artifact root.");
  }
  const segments = normalized.split("/").filter((segment) => segment.length > 0);
  if (segments.some((segment) => segment === "." || segment === "..")) {
    throw new TypeError("artifactPath cannot contain dot segments.");
  }
  return segments;
}

function joinRunArtifactPath(directory: string | undefined, filePath: string): string {
  const directorySegments = directory === undefined ? [] : normalizeArtifactDirectoryPath(directory);
  const fileSegments = normalizeArtifactDirectoryPath(filePath);
  if (fileSegments.length === 0) throw new TypeError("Artifact file paths must not be empty.");
  return [...directorySegments, ...fileSegments].join("/");
}

async function collectLocalArtifactFiles(root: string): Promise<Array<{ localPath: string; relativePath: string }>> {
  const files: Array<{ localPath: string; relativePath: string }> = [];
  const visit = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const localPath = join(directory, entry.name);
      const metadata = await lstat(localPath);
      if (metadata.isSymbolicLink()) throw new TypeError("Artifact upload directories cannot contain symbolic links.");
      if (metadata.isDirectory()) await visit(localPath);
      else if (metadata.isFile()) {
        files.push({ localPath, relativePath: relative(root, localPath).split(sep).join("/") });
      } else {
        throw new TypeError("Artifact upload directories can contain only regular files and directories.");
      }
    }
  };
  await visit(root);
  return files;
}

function safeLocalArtifactDestination(root: string, artifactSegments: readonly string[]): string {
  const destinationRoot = resolve(root);
  const destination = resolve(destinationRoot, ...artifactSegments);
  const fromRoot = relative(destinationRoot, destination);
  if (fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) {
    throw new MlflowError("Artifact path escapes the destination directory.");
  }
  return destination;
}

function runHasLoggedTableArtifact(run: Run, artifactFile: string): boolean {
  const value = run.data.tags.find((tag) => tag.key === "mlflow.loggedArtifacts")?.value;
  if (value === undefined) return false;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.some((artifact) =>
      isPlainRecord(artifact) && artifact.path === artifactFile && artifact.type === "table");
  } catch {
    return false;
  }
}

function getRunTableExtraColumnValue(run: Run, column: string): unknown {
  if (column === "parent_run_id") return run.data.tags.find((tag) => tag.key === "mlflow.parentRunId")?.value;
  const attribute = column.startsWith("attributes.") ? column.slice("attributes.".length) : column;
  if (attribute.startsWith("metrics.")) {
    const key = attribute.slice("metrics.".length);
    return run.data.metrics.find((metric) => metric.key === key)?.value;
  }
  if (attribute.startsWith("params.")) {
    const key = attribute.slice("params.".length);
    return run.data.params.find((param) => param.key === key)?.value;
  }
  if (attribute.startsWith("tags.")) {
    const key = attribute.slice("tags.".length);
    return run.data.tags.find((tag) => tag.key === key)?.value;
  }
  return run.info[attribute];
}

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function mlflowTableFormat(artifactFile: string): "json" | "parquet" {
  if (/["',:\[\]{}]/.test(artifactFile)) {
    throw new TypeError("Table artifact paths cannot contain quotes, commas, colons, or brackets.");
  }
  const fileName = artifactFile.slice(artifactFile.lastIndexOf("/") + 1).toLowerCase();
  if (fileName.endsWith(".json")) return "json";
  if (fileName.endsWith(".parquet")) return "parquet";
  throw new TypeError("Table artifact paths must end in .json or .parquet.");
}

type ModelVersionUriReference =
  | { name: string; selector: { type: "version"; version: string } }
  | { name: string; selector: { type: "alias"; alias: string } }
  | { name: string; selector: { type: "stage"; stage: string } }
  | { name: string; selector: { type: "latest" } };

type ResolvedModelArtifactSource =
  | { kind: "run"; runId: string; artifactPath: string }
  | { kind: "logged-model"; modelId: string; artifactPath: string }
  | { kind: "artifact-uri"; artifactUri: string; artifactPath: string }
  | { kind: "object-store"; artifactUri: string; artifactPath: string }
  | { kind: "local"; path: string };

function isLoggedModelArtifactUri(uri: string): boolean {
  const reference = uri.slice("models:/".length);
  return reference.length > 0 && !reference.includes("/") && !reference.includes("@");
}

function joinModelArtifactPath(modelPath: string, artifactPath: string): string {
  return [...normalizeModelArtifactSegments(modelPath, true), ...normalizeArtifactPath(artifactPath)].join("/");
}

function resolveCloudModelArtifactSource(uri: string, nestedArtifactPath = ""): Extract<ResolvedModelArtifactSource, { kind: "object-store" }> {
  const isS3 = /^s3:/i.test(uri);
  const isGcs = /^gs:/i.test(uri);
  const isAzure = /^wasbs:/i.test(uri);
  const location = isS3 ? parseMlflowS3ArtifactUri(uri)
    : isGcs ? parseMlflowGcsArtifactUri(uri)
      : parseMlflowAzureArtifactUri(uri);
  const artifactPath = normalizeModelArtifactDirectory(nestedArtifactPath);
  if (location.prefix.length === 0 && artifactPath.length === 0) {
    throw new MlflowError(`Model source '${uri}' must identify an artifact directory inside the cloud storage bucket.`);
  }
  if (isAzure) {
    const azureLocation = location as ReturnType<typeof parseMlflowAzureArtifactUri>;
    return {
      kind: "object-store",
      artifactUri: formatMlflowAzureArtifactUri(azureLocation),
      artifactPath,
    };
  }
  const bucket = (location as ReturnType<typeof parseMlflowS3ArtifactUri> | ReturnType<typeof parseMlflowGcsArtifactUri>).bucket;
  const scheme = isS3 ? "s3" : "gs";
  const encodedPrefix = location.prefix.split("/").map(encodeURIComponent).join("/");
  return {
    kind: "object-store",
    artifactUri: `${scheme}://${bucket}${encodedPrefix.length === 0 ? "" : `/${encodedPrefix}`}`,
    artifactPath,
  };
}

function normalizeModelArtifactDirectory(path: string): string {
  return normalizeModelArtifactSegments(path, true).join("/");
}

function normalizeModelArtifactSegments(path: string, allowEmpty: boolean): string[] {
  const normalized = path.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
  if (normalized.length === 0) {
    if (allowEmpty) return [];
    throw new MlflowError("Model artifact paths must identify a file or directory.");
  }
  const segments = normalized.split("/");
  if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) {
    throw new MlflowError("Model artifact paths must stay inside their model directory.");
  }
  return segments;
}

function startsWithSegments(value: string[], prefix: string[]): boolean {
  return prefix.length <= value.length && prefix.every((segment, index) => value[index] === segment);
}

function decodeModelUriComponent(value: string): string {
  try {
    const decoded = decodeURIComponent(value);
    if (decoded.length === 0 || decoded.includes("/")) throw new Error();
    return decoded;
  } catch {
    throw new MlflowError("The model URI contains an invalid encoded name or selector.");
  }
}

function splitMlflowArtifactUri(uri: string): { artifactUri: string; artifactPath: string } {
  const segments = uri.split("/");
  const markerIndex = segments.findIndex((segment, index) => index > 0 && segment === "artifacts");
  if (markerIndex === -1) throw new MlflowError("The MLflow artifact URI must include an artifacts directory.");
  const artifactUri = segments.slice(0, markerIndex + 1).join("/");
  const artifactPath = normalizeModelArtifactDirectory(segments.slice(markerIndex + 1).join("/"));
  return { artifactUri, artifactPath };
}

async function listModelDirectoryFiles(root: string, directory = ""): Promise<string[]> {
  const directoryPath = resolve(root, ...normalizeModelArtifactSegments(directory, true));
  const entries = await readdir(directoryPath, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    if (entry.isSymbolicLink()) continue;
    if (entry.name.includes("\\")) throw new TypeError("Model artifact file names must use portable path characters.");
    const artifactPath = directory.length === 0 ? entry.name : `${directory}/${entry.name}`;
    if (entry.isDirectory()) {
      files.push(...await listModelDirectoryFiles(root, artifactPath));
    } else if (entry.isFile()) {
      normalizeArtifactPath(artifactPath);
      files.push(artifactPath);
    }
  }
  return files;
}

async function readMlflowModelFlavors(root: string): Promise<Record<string, unknown>> {
  const contents = await readFile(resolve(root, "MLmodel"), "utf8");
  const document = parseDocument(contents, { logLevel: "error" });
  if (document.errors.length > 0) {
    throw new TypeError(`MLmodel is not valid YAML: ${document.errors[0]?.message ?? "parse error"}.`);
  }
  const metadata = asPlainRecord(document.toJS(), "MLmodel must contain a YAML mapping at its root.");
  const flavors = asPlainRecord(metadata.flavors, "MLmodel.flavors must contain a model flavor.");
  if (Object.keys(flavors).length === 0) throw new TypeError("MLmodel.flavors must contain at least one model flavor.");
  return flavors;
}

async function readTypeScriptModelEntryPoint(root: string): Promise<string> {
  const contents = await readFile(resolve(root, "MLmodel"), "utf8");
  const document = parseDocument(contents, { logLevel: "error" });
  if (document.errors.length > 0) {
    throw new TypeError(`MLmodel is not valid YAML: ${document.errors[0]?.message ?? "parse error"}.`);
  }
  const metadata = asPlainRecord(document.toJS(), "MLmodel must contain a YAML mapping at its root.");
  const flavors = asPlainRecord(metadata.flavors, "MLmodel.flavors must contain the TypeScript model flavor.");
  const flavor = asPlainRecord(flavors.typescript, "MLmodel.flavors.typescript must be a mapping.");
  const entryPoint = typeof flavor.entry_point === "string" ? flavor.entry_point : flavor.entryPoint;
  if (typeof entryPoint !== "string") {
    throw new TypeError("MLmodel.flavors.typescript.entry_point must name a model module.");
  }
  return normalizeTypeScriptModelEntryPoint(entryPoint);
}

function normalizeTypeScriptModelEntryPoint(value: string): string {
  const normalized = value.replaceAll("\\", "/").replace(/^(\.\/)+/, "");
  const segments = normalized.split("/");
  if (isAbsolute(normalized) || /^[a-zA-Z]:/.test(normalized) || segments.some((segment) =>
    segment.length === 0 || segment === "." || segment === "..")) {
    throw new TypeError("MLmodel.flavors.typescript.entry_point must stay inside the model directory.");
  }
  return segments.join("/");
}

function asPlainRecord(value: unknown, message: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError(message);
  return value as Record<string, unknown>;
}

async function copyModelDirectory(sourcePath: string, destinationRoot: string): Promise<void> {
  const source = resolve(sourcePath);
  await copyModelDirectoryContents(source, destinationRoot);
}

async function copyModelDirectoryContents(source: string, destination: string): Promise<void> {
  const entries = await readdir(source, { withFileTypes: true });
  await mkdir(destination, { recursive: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const sourcePath = resolve(source, entry.name);
    const destinationPath = resolve(destination, entry.name);
    if (!destinationPath.startsWith(`${resolve(destination)}${sep}`)) {
      throw new MlflowError("A local model file path escapes its model directory.");
    }
    if (entry.isDirectory()) await copyModelDirectoryContents(sourcePath, destinationPath);
    else if (entry.isFile()) {
      await mkdir(dirname(destinationPath), { recursive: true });
      await copyFile(sourcePath, destinationPath);
    }
  }
}

function parseModelVersionUri(uri: string): ModelVersionUriReference {
  const prefix = "models:/";
  if (!uri.startsWith(prefix)) {
    throw new MlflowError("The model URI must use the 'models:/' scheme.");
  }
  const path = uri.slice(prefix.length);
  const parts = path.split("/");
  const rawName = parts[0] ?? "";
  if (rawName.trim().length === 0 || parts.length > 2) {
    throw new MlflowError("The source model URI must use models:/name/version, models:/name/stage, or models:/name@alias.");
  }
  const name = decodeModelUriComponent(rawName);
  if (parts.length === 1 && name.includes("@")) {
    const separator = name.lastIndexOf("@");
    const modelName = name.slice(0, separator);
    const alias = name.slice(separator + 1);
    if (modelName.trim().length === 0 || alias.trim().length === 0) {
      throw new MlflowError("The source model alias URI must include a model name and alias.");
    }
    return { name: modelName, selector: { type: "alias", alias } };
  }
  if (parts.length === 1) {
    throw new MlflowError("The source model URI must identify a registered-model version, stage, latest version, or alias.");
  }
  const suffix = decodeModelUriComponent(parts[1]!);
  if (suffix.trim().length === 0) {
    throw new MlflowError("The source model URI must include a version, stage, latest selector, or alias.");
  }
  if (/^\d+$/.test(suffix)) return { name, selector: { type: "version", version: suffix } };
  if (suffix.toLowerCase() === "latest") return { name, selector: { type: "latest" } };
  return { name, selector: { type: "stage", stage: suffix } };
}

function canonicalModelStage(stage: string): string {
  return ({
    none: "None",
    staging: "Staging",
    production: "Production",
    archived: "Archived",
  } as Record<string, string>)[stage.toLowerCase()] ?? stage;
}

function latestModelVersion(versions: ModelVersion[], modelName: string): ModelVersion {
  if (versions.length === 0) throw new MlflowError(`No versions of model '${modelName}' matched the source URI.`);
  return versions.reduce((latest, candidate) =>
    BigInt(candidate.version) > BigInt(latest.version) ? candidate : latest,
  );
}

function validateTraceArchivalRetention(value: string): void {
  const match = /^(\d+)(s|m|h|d|w)$/i.exec(value.trim());
  if (match === null) throw new TypeError("Trace archival retention must use a duration such as 12h, 7d, or 4w.");
  const amount = Number(match[1]);
  const unit = match[2]!.toLowerCase();
  const multiplier = unit === "s" ? 1_000
    : unit === "m" ? 60_000
      : unit === "h" ? 3_600_000
        : unit === "d" ? 86_400_000
          : 604_800_000;
  if (!Number.isSafeInteger(amount * multiplier) || amount < 1) {
    throw new TypeError("Trace archival retention must be a positive safe duration.");
  }
}

function encodeTraceArchivalRetentionTag(retention: string): string {
  const normalized = retention.trim();
  validateTraceArchivalRetention(normalized);
  return JSON.stringify({ type: "duration", value: normalized });
}

async function readMlflowImageData(image: MlflowImageData): Promise<Buffer> {
  if (typeof image === "string") {
    if (image.trim().length === 0) throw new TypeError("Image file path must not be empty.");
    const path = resolve(image);
    const metadata = await lstat(path);
    if (metadata.isSymbolicLink() || !metadata.isFile()) {
      throw new TypeError("Image file path must identify a regular file.");
    }
    return await readFile(path);
  }
  if (image instanceof Blob) return Buffer.from(await image.arrayBuffer());
  if (image instanceof ArrayBuffer) return Buffer.from(image);
  if (image instanceof Uint8Array) return Buffer.from(image.buffer, image.byteOffset, image.byteLength);
  throw new TypeError("Image data must be an encoded Blob, Uint8Array, ArrayBuffer, or local file path.");
}

function imageFormatForArtifactFile(artifactFile: string): {
  format: "avif" | "gif" | "jpeg" | "png" | "tiff" | "webp";
  contentType: string;
} {
  const extension = extname(artifactFile).toLowerCase();
  switch (extension) {
    case ".avif": return { format: "avif", contentType: "image/avif" };
    case ".gif": return { format: "gif", contentType: "image/gif" };
    case ".jpg":
    case ".jpeg": return { format: "jpeg", contentType: "image/jpeg" };
    case ".png": return { format: "png", contentType: "image/png" };
    case ".tif":
    case ".tiff": return { format: "tiff", contentType: "image/tiff" };
    case ".webp": return { format: "webp", contentType: "image/webp" };
    default: throw new TypeError("Image artifact files must use .avif, .gif, .jpg, .jpeg, .png, .tif, .tiff, or .webp.");
  }
}
