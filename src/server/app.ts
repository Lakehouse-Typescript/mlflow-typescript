import Fastify from "fastify";
import { executeMlflowGraphql } from "./mlflow-graphql.js";
import { handleMlflowDemo } from "./demo-api.js";
import multipart from "@fastify/multipart";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Buffer } from "node:buffer";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createWriteStream, mkdtempSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { gunzipSync, inflateSync } from "node:zlib";
import { parse as parseYaml } from "yaml";
import { encodeTraceForRest } from "../trace-wire.js";
import { parseJsonWithInt64 } from "../mlflow-json.js";
import { autoMigrateFileStoreToSqlite } from "./file-store-migration.js";
import {
  allowedCorsMethods,
  appendVaryHeader,
  corsHeadersForOrigin,
  isAllowedHostHeader,
  isHealthEndpoint,
  normalizeMlflowNetworkSecurityOptions,
  shouldBlockCrossOriginRequest,
} from "./security.js";
import type { MlflowNetworkSecurityOptions, NormalizedMlflowNetworkSecurityOptions } from "./security.js";
import type {
  CreateEvaluationDatasetOptions,
  DetectMlflowIssuesOptions,
  CreateLabelSchemaOptions,
  CreateMlflowIssueOptions,
  CreateMlflowReviewQueueOptions,
  CreateMlflowWebhookOptions,
  CreateMlflowWorkspaceAccessTokenOptions,
  CreateMlflowWorkspaceOptions,
  CreateMlflowSkillBulkRegistration,
  CreateMlflowMcpAccessEndpointOptions,
  CreateMlflowMcpServerOptions,
  CreateMlflowMcpServerVersionOptions,
  CreateMlflowGatewayEndpointOptions,
  CreateMlflowGatewayGuardrailOptions,
  CreateMlflowGatewayBudgetPolicyOptions,
  ListMlflowGatewayGuardrailsOptions,
  ListMlflowGatewayBudgetPoliciesOptions,
  MlflowGatewayBudgetDuration,
  MlflowGatewayBudgetTargetScope,
  MlflowGatewayBudgetAction,
  MlflowGatewayEndpoint,
  MlflowGatewayGuardrail,
  MlflowGatewayGuardrailConfig,
  MlflowGatewayModelDefinition,
  CreateMlflowGatewayModelDefinitionOptions,
  CreateMlflowGatewaySecretOptions,
  CreateMlflowPromptOptimizationJobOptions,
  MlflowGatewayModelConfig,
  MlflowGatewayGuardrailAction,
  MlflowGatewayGuardrailStage,
  OtlpSpan,
  AddMlflowReviewQueueItemsOptions,
  ListMlflowReviewQueueItemsOptions,
  ListMlflowReviewQueuesOptions,
  MlflowWebhookEventInput,
  MlflowWorkspace,
  MlflowWorkspaceAccessRole,
  MlflowAuthUser,
  MlflowAuthPermission,
  MlflowAuthDirectPermission,
  MlflowAuthRoleAssignment,
  MlflowAuthRolePermission,
  CreateLoggedModelOptions,
  DatasetInput,
  Experiment,
  ExperimentTag,
  MlflowIssue,
  LoggedModelDatasetFilter,
  LoggedModel,
  LoggedModelOrderBy,
  LoggedModelParameter,
  LoggedModelStatus,
  LoggedModelTag,
  Metric,
  MlflowEvaluationDataset,
  MlflowEvaluationDatasetRecord,
  MlflowEvaluationDatasetRecordInput,
  MlflowLabelSchemaInput,
  MlflowLabelSchemaType,
  MlflowPromptOptimizationJob,
  MlflowReviewItemType,
  MlflowReviewQueueStatus,
  MlflowReviewQueueType,
  MlflowIssueSeverity,
  MlflowIssueStatus,
  MlflowIssueDetector,
  MlflowIssueFinding,
  MlflowJob,
  MlflowMcpIcon,
  MlflowMcpAccessEndpoint,
  MlflowMcpServer,
  MlflowMcpStatus,
  MlflowMcpTool,
  MlflowMcpTransportType,
  MlflowSkillIcon,
  MlflowSkillInitialStatus,
  MlflowSkillRemoteSourceType,
  MlflowSkillStatus,
  MlflowPromptTemplate,
  MlflowPrompt,
  MlflowPromptOptimizationTag,
  MlflowScorerVersion,
  MlflowOnlineScorer,
  ModelInput,
  ModelOutput,
  RegisteredModel,
  ModelVersionTag,
  QueryTraceMetricsOptions,
  RegisterPromptOptions,
  ListLabelSchemasOptions,
  SearchEvaluationDatasetsOptions,
  SearchMlflowMcpAccessEndpointsOptions,
  SearchMlflowMcpRegistryOptions,
  SearchMlflowSkillsOptions,
  SearchMlflowIssuesOptions,
  SearchPromptVersionsOptions,
  SearchPromptsOptions,
  Run,
  RunStatus,
  RunTag,
  TraceState,
  TraceInfoV3,
  TraceMetricAggregation,
  TraceMetricViewType,
  TraceStatus,
  UpdateLabelSchemaOptions,
  UpdateMlflowReviewQueueOptions,
  UpdateMlflowIssueOptions,
  UpdateMlflowWebhookOptions,
  UpdateMlflowMcpAccessEndpointOptions,
  UpdateMlflowMcpServerOptions,
  UpdateMlflowMcpServerVersionOptions,
  UpdateMlflowGatewayEndpointOptions,
  UpdateMlflowGatewayGuardrailConfigOptions,
  UpdateMlflowGatewayBudgetPolicyOptions,
  UpdateMlflowGatewayModelDefinitionOptions,
  UpdateMlflowGatewaySecretOptions,
  UpdateMlflowWorkspaceOptions,
} from "../types.js";
import type { ParsedOtlpSpan } from "./otlp.js";
import { parseOtlpJson, parseOtlpProtobuf } from "./otlp.js";
import { renderMlflowHome } from "./ui.js";
import { MlflowIssueDetectionService } from "./issue-detection.js";
import { MlflowOnlineScoringService } from "./online-scoring.js";
import { createInvocationPlan, MlflowScorerInvocationService } from "./scorer-invocation.js";
import { defaultMlflowIssueDetector } from "./default-issue-detector.js";
import { createMlflowGatewayIssueDetector } from "./gateway-issue-detector.js";
import { MlflowTaggedIssueScheduler, experimentTag } from "./tagged-issue-scheduler.js";
import {
  issueCheckpointTag, issueScheduleFilterTag, issueScheduleFingerprint, issueSchedulePrioritiesTag,
  issueScheduleStateTag, issueScheduleTag, parseTaggedIssueSchedule,
} from "./issue-schedule-tags.js";
import { issueSchedulePollMs } from "./issue-schedule-tags.js";
import type { TaggedIssueSchedule } from "./issue-schedule-tags.js";
import { MlflowPromptOptimizationService } from "./prompt-optimization.js";
import type { MlflowPromptOptimizer } from "../types.js";
import type { MlflowTraceArchivalServerConfig, MlflowTraceArchivalWorkspaceConfig } from "../types.js";
import type { CreateMlflowIssueDetectionScheduleOptions, UpdateMlflowIssueDetectionScheduleOptions } from "../types.js";
import type { MlflowArtifactStore } from "./artifact-store.js";
import type { S3MlflowArtifactStoreOptions } from "./s3-artifact-store.js";
import { MlflowStore, type ProxiedTraceArtifact } from "./store.js";
import { MlflowNativeAuthStore } from "./auth-store.js";
import { sqlitePathFromUri } from "./database.js";
import {
  decodeTraceArchiveNowTag,
  decodeTraceArchivalRetentionTag,
  MalformedTraceArchiveError,
  normalizeTraceArchivalServerConfig,
  normalizeTraceArchivalWorkspaceConfig,
  traceRetentionMilliseconds,
  type NormalizedTraceArchivalServerConfig,
} from "./trace-archival.js";
import {
  workspaceArtifactNamespace,
  workspaceArtifactNamespacesOverlap,
  workspaceArtifactOptions,
  workspaceBackendStoreUri,
  workspaceDatabaseSchema,
} from "./workspaces.js";
import {
  MlflowGateway,
  gatewayJudgeEndpointName,
  parseGatewayInstructionJudge,
  type MlflowGatewayRuntimeEndpoint,
  type MlflowGatewayRuntimeModel,
} from "./gateway.js";
import { estimateGatewayCost, gatewayCostBreakdown, MlflowGatewayBudgets, type MlflowGatewayUsage } from "./gateway-budgets.js";
import { invokeMlflowGateway, type MlflowGatewayInvocation, type MlflowGatewayProviderResponse } from "./gateway-providers.js";
import { gatewayProviderConfig, listGatewayModels, listGatewayProviders } from "./gateway-catalog.js";
import { promptOptimizationJobStatus } from "./job-status.js";
import { GatewayGuardrailViolation, runGatewayGuardrails } from "./gateway-guardrails.js";
import type { LoggedModelSearchOptions, TraceSearchOptions } from "./store.js";
import { invalidParameter, missingResource, MlflowServiceError } from "./service-error.js";
import { encodeMetricSpecialValues } from "../mlflow-json.js";
import { MlflowWebhookDispatcher, normalizeWebhookEvent, testWebhook, validateWebhookUrl } from "./webhooks.js";
import { extractSkillArchive } from "./skill-content.js";

const rawJsonPayloads = new WeakMap<object, Buffer>();
const rawRequestPayloads = new WeakMap<object, Buffer>();
const packageVersion = (JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }).version;
const skillArchiveUploadSlack = 1024 * 1024;
const readOnlyWorkspacePostPaths = new Set([
  "/graphql",
  "/api/2.0/mlflow/experiments/search",
  "/api/2.0/mlflow/experiments/search-datasets",
  "/api/2.0/mlflow/runs/search",
  "/api/2.0/mlflow/logged-models/search",
  "/api/2.0/mlflow/registered-models/get-latest-versions",
  "/api/3.0/mlflow/traces/search",
  "/api/3.0/mlflow/traces/calculate-filter-correlation",
  "/api/3.0/mlflow/traces/metrics",
  "/api/3.0/mlflow/traces/batchgetinfos",
  "/api/3.0/mlflow/issues/search",
  "/api/3.0/mlflow/review-queues/get",
  "/api/3.0/mlflow/review-queues/get-by-name",
  "/api/3.0/mlflow/review-queues/list",
  "/api/3.0/mlflow/review-queues/items/list",
  "/api/3.0/mlflow/datasets/search",
  "/api/3.0/mlflow/prompt-optimization/jobs/search",
]);

type ResolvedArtifact =
  | { kind: "run"; runId: string }
  | { kind: "logged-model"; modelId: string }
  | { kind: "skill"; artifactRoot: string };
type WritableArtifact = Exclude<ResolvedArtifact, { kind: "skill" }>;

interface ResolvedScorerInvocation {
  scorer: MlflowScorerVersion;
  configured: MlflowOnlineScorer | undefined;
}
type MultipartArtifact = WritableArtifact | { kind: "trace"; trace: ProxiedTraceArtifact };
type ResolvedArtifactPath = ResolvedArtifact & { artifactPath: string; matchedUriLength: number };

interface GatewayInvocationTracking {
  store: MlflowStore;
  endpoint: MlflowGatewayRuntimeEndpoint;
  request: Record<string, unknown>;
  model?: MlflowGatewayRuntimeModel;
  startedAt: number;
  statusCode: number;
  trace: boolean;
  onError: (error: unknown) => void;
  onComplete?: (response: Buffer) => Promise<void>;
  capture: GatewayResponseCapture;
}

class GatewayResponseCapture {
  private readonly prefix: Buffer[] = [];
  private prefixSize = 0;
  private tail: Buffer = Buffer.alloc(0);
  private totalSize = 0;
  private static readonly maximumPreviewBytes = 64 * 1024;

  add(chunk: Buffer): void {
    this.totalSize += chunk.byteLength;
    const remaining = GatewayResponseCapture.maximumPreviewBytes - this.prefixSize;
    if (remaining > 0) {
      const prefix = chunk.subarray(0, remaining);
      this.prefix.push(prefix);
      this.prefixSize += prefix.byteLength;
    }
    if (chunk.byteLength >= GatewayResponseCapture.maximumPreviewBytes) {
      this.tail = chunk.subarray(chunk.byteLength - GatewayResponseCapture.maximumPreviewBytes);
      return;
    }
    this.tail = Buffer.concat([this.tail, chunk]).subarray(-GatewayResponseCapture.maximumPreviewBytes);
  }

  finish(): Buffer {
    if (this.totalSize <= GatewayResponseCapture.maximumPreviewBytes) return Buffer.concat(this.prefix, this.prefixSize);
    const overlap = Math.max(0, GatewayResponseCapture.maximumPreviewBytes * 2 - this.totalSize);
    return Buffer.concat([
      Buffer.concat(this.prefix, this.prefixSize),
      this.tail.subarray(Math.min(overlap, this.tail.byteLength)),
    ]);
  }

  usageTail(): Buffer {
    return this.tail;
  }
}

interface MultipartUploadSession {
  uploadId: string;
  artifact: MultipartArtifact;
  artifactPath: string;
  partCount: number;
  directory: string;
  partUrls: string[];
  parts: Map<number, { path: string; etag: string; url: string }>;
  expiresAt: number;
}

interface MultipartArtifactContext {
  artifact: MultipartArtifact;
  directoryPath: string[];
}

const multipartUploadLifetimeMs = 24 * 60 * 60 * 1000;

export interface MlflowServerOptions {
  host?: string;
  port?: number;
  allowedHosts?: readonly string[];
  corsAllowedOrigins?: readonly string[];
  xFrameOptions?: MlflowNetworkSecurityOptions["xFrameOptions"];
  disableSecurityMiddleware?: boolean;
  backendStoreUri?: string;
  databasePath?: string;
  artifactRoot?: string;
  artifactStore?: MlflowArtifactStore;
  artifactsDestination?: string;
  s3ArtifactStoreOptions?: S3MlflowArtifactStoreOptions;
  auth?: MlflowServerAuthenticationOptions;
  nativeAuth?: MlflowNativeAuthOptions;
  logger?: boolean;
  bodyLimit?: number;
  issueDetector?: MlflowIssueDetector;
  issueDetectionConcurrency?: number;
  onlineScorers?: readonly MlflowOnlineScorer[];
  onlineScoringIntervalMs?: number;
  onlineScoringCompletionBufferMs?: number;
  promptOptimizer?: MlflowPromptOptimizer;
  promptOptimizationConcurrency?: number;
  webhookSecretEncryptionKey?: string;
  webhookSecretKeyPath?: string;
  allowPrivateWebhookTargets?: boolean;
  allowPrivateGatewayTargets?: boolean;
  gatewayApiBaseAllowedSchemes?: string[];
  enableWorkspaces?: boolean;
  workspaceArtifactStoreFactory?: (workspaceName: string, defaultArtifactLocation: string) => MlflowArtifactStore;
  traceArchivalConfig?: MlflowTraceArchivalServerConfig;
  traceArchivalConfigPath?: string;
}

export interface MlflowServerAuthenticationOptions {
  token?: string;
  username?: string;
  password?: string;
}

export interface MlflowNativeAuthOptions {
  adminUsername?: string;
  adminPassword: string;
}

type NormalizedServerAuthentication =
  | { mode: "bearer"; token: string }
  | { mode: "basic"; username: string; password: string };

type MlflowRequestPrincipal =
  | { kind: "server"; actor: string }
  | { kind: "native-user"; actor: string; username: string; isAdmin: boolean }
  | { kind: "workspace"; actor: string; workspaceName: string; role: MlflowWorkspaceAccessRole; tokenId: string };

interface NativeAuthResourceContainer {
  resourceType: string;
  resourceId: string;
  container?: NativeAuthResourceContainer;
}

interface MlflowWorkspaceRuntime {
  name: string;
  store: MlflowStore;
  gateway: MlflowGateway;
  issueDetection: MlflowIssueDetectionService;
  taggedIssueScheduler: MlflowTaggedIssueScheduler;
  onlineScoring: MlflowOnlineScoringService;
  scorerInvocation: MlflowScorerInvocationService;
  promptOptimization: MlflowPromptOptimizationService;
  webhookDelivery: MlflowWebhookDispatcher;
  gatewayBudgets: MlflowGatewayBudgets;
  ready: Promise<void>;
  activeRequests: number;
  closing: boolean;
  whenIdle: (() => void) | undefined;
}

export class MlflowTrackingServer {
  readonly app: FastifyInstance;
  readonly host: string;
  readonly port: number;
  private readonly defaultStore: MlflowStore;
  private readonly defaultRuntime: MlflowWorkspaceRuntime;
  private readonly nativeAuthStore: MlflowNativeAuthStore | undefined;
  private readonly workspaceContext = new AsyncLocalStorage<MlflowWorkspaceRuntime>();
  private readonly workspaceRuntimes = new Map<string, MlflowWorkspaceRuntime>();
  private taggedWorkspaceTimer: NodeJS.Timeout | undefined;
  private taggedWorkspaceRefresh: Promise<void> | undefined;
  private readonly closingWorkspaceNames = new Set<string>();
  private readonly requestWorkspaceRuntimes = new WeakMap<FastifyRequest, MlflowWorkspaceRuntime>();
  private readonly requestPrincipals = new WeakMap<FastifyRequest, MlflowRequestPrincipal>();
  private readonly auth: NormalizedServerAuthentication | undefined;
  private readonly networkSecurity: NormalizedMlflowNetworkSecurityOptions;
  private readonly workspacesEnabled: boolean;
  private readonly backendStoreUri: string;
  private readonly backendStoreUriExplicit: boolean;
  private readonly artifactRoot: string;
  private readonly artifactsDestination: string | undefined;
  private readonly s3ArtifactStoreOptions: S3MlflowArtifactStoreOptions | undefined;
  private readonly artifactStore: MlflowArtifactStore | undefined;
  private readonly workspaceArtifactStoreFactory: MlflowServerOptions["workspaceArtifactStoreFactory"];
  private readonly webhookSecretEncryptionKey: string | undefined;
  private readonly webhookSecretKeyPath: string | undefined;
  private readonly issueDetector: MlflowIssueDetector;
  private readonly issueDetectionConcurrency: number;
  private readonly onlineScorers: readonly MlflowOnlineScorer[];
  private readonly onlineScoringIntervalMs: number;
  private readonly onlineScoringCompletionBufferMs: number;
  private readonly promptOptimizer: MlflowPromptOptimizer | undefined;
  private readonly promptOptimizationConcurrency: number;
  private readonly allowPrivateWebhookTargets: boolean;
  private readonly allowPrivateGatewayTargets: boolean;
  private readonly promptOptimizationEnabled: boolean;
  private readonly gatewayApiBaseAllowedSchemes: string[];
  private readonly bodyLimit: number;
  private readonly multipartTempRoot: string;
  private readonly multipartCleanupTimer: NodeJS.Timeout;
  private readonly multipartUploads = new Map<string, MultipartUploadSession>();
  private readonly traceArchivalConfigPath: string | undefined;
  private traceArchivalConfig: NormalizedTraceArchivalServerConfig | undefined;
  private traceArchivalConfigCheckedAt = 0;
  private traceArchivalTimer: NodeJS.Timeout | undefined;
  private traceArchivalNextPassAt = 0;
  private traceArchivalRunning = false;
  private traceArchivalCurrentPass: Promise<void> | undefined;
  private traceArchivalWorkspaceCursor: string | undefined;
  private readonly traceArchivalExperimentCursors = new Map<string, string>();

  get store(): MlflowStore {
    return this.workspaceContext.getStore()?.store ?? this.defaultStore;
  }

  get gateway(): MlflowGateway {
    return this.workspaceContext.getStore()?.gateway ?? this.defaultRuntime.gateway;
  }

  private get issueDetection(): MlflowIssueDetectionService {
    return this.workspaceContext.getStore()?.issueDetection ?? this.defaultRuntime.issueDetection;
  }

  private get onlineScoring(): MlflowOnlineScoringService {
    return this.workspaceContext.getStore()?.onlineScoring ?? this.defaultRuntime.onlineScoring;
  }

  private get scorerInvocation(): MlflowScorerInvocationService {
    return this.workspaceContext.getStore()?.scorerInvocation ?? this.defaultRuntime.scorerInvocation;
  }

  private get promptOptimization(): MlflowPromptOptimizationService {
    return this.workspaceContext.getStore()?.promptOptimization ?? this.defaultRuntime.promptOptimization;
  }

  private get webhookDelivery(): MlflowWebhookDispatcher {
    return this.workspaceContext.getStore()?.webhookDelivery ?? this.defaultRuntime.webhookDelivery;
  }

  private get gatewayBudgets(): MlflowGatewayBudgets {
    return this.workspaceContext.getStore()?.gatewayBudgets ?? this.defaultRuntime.gatewayBudgets;
  }

  constructor(options: MlflowServerOptions = {}) {
    const issueDetectionConcurrency = options.issueDetectionConcurrency ?? 2;
    if (!Number.isSafeInteger(issueDetectionConcurrency) || issueDetectionConcurrency < 1 || issueDetectionConcurrency > 32) {
      throw invalidParameter("issueDetectionConcurrency must be an integer between 1 and 32.");
    }
    this.host = options.host ?? "127.0.0.1";
    this.port = options.port ?? 5000;
    this.auth = normalizeServerAuthentication(options.auth);
    this.networkSecurity = normalizeMlflowNetworkSecurityOptions(options);
    this.workspacesEnabled = options.enableWorkspaces ?? false;
    const traceArchivalConfigPath = options.traceArchivalConfigPath ?? process.env.MLFLOW_TRACE_ARCHIVAL_CONFIG;
    if (options.traceArchivalConfig !== undefined && traceArchivalConfigPath !== undefined) {
      throw new TypeError("Configure trace archival with either traceArchivalConfig or traceArchivalConfigPath.");
    }
    this.traceArchivalConfigPath = traceArchivalConfigPath;
    this.traceArchivalConfig = options.traceArchivalConfig === undefined
      ? undefined
      : normalizeTraceArchivalServerConfig(options.traceArchivalConfig);
    this.backendStoreUriExplicit = options.backendStoreUri !== undefined || options.databasePath !== undefined;
    this.backendStoreUri = options.backendStoreUri ?? options.databasePath ?? "./mlflow.db";
    this.artifactRoot = resolve(options.artifactRoot ?? "./mlflow-artifacts");
    this.artifactsDestination = options.artifactsDestination;
    this.s3ArtifactStoreOptions = options.s3ArtifactStoreOptions;
    this.artifactStore = options.artifactStore;
    this.workspaceArtifactStoreFactory = options.workspaceArtifactStoreFactory;
    this.webhookSecretEncryptionKey = options.webhookSecretEncryptionKey;
    this.webhookSecretKeyPath = options.webhookSecretKeyPath;
    this.issueDetector = options.issueDetector ?? defaultMlflowIssueDetector;
    this.issueDetectionConcurrency = issueDetectionConcurrency;
    this.onlineScorers = options.onlineScorers ?? [];
    this.onlineScoringIntervalMs = options.onlineScoringIntervalMs ?? 5_000;
    if (!Number.isSafeInteger(this.onlineScoringIntervalMs)
      || this.onlineScoringIntervalMs < 1_000 || this.onlineScoringIntervalMs > 3_600_000) {
      throw invalidParameter("onlineScoringIntervalMs must be an integer between 1000 and 3600000.");
    }
    this.onlineScoringCompletionBufferMs = options.onlineScoringCompletionBufferMs ?? 300_000;
    if (!Number.isSafeInteger(this.onlineScoringCompletionBufferMs)
      || this.onlineScoringCompletionBufferMs < 0 || this.onlineScoringCompletionBufferMs > 86_400_000) {
      throw invalidParameter("onlineScoringCompletionBufferMs must be an integer between 0 and 86400000.");
    }
    this.promptOptimizer = options.promptOptimizer;
    this.promptOptimizationConcurrency = options.promptOptimizationConcurrency ?? 2;
    if (this.workspacesEnabled && this.artifactStore !== undefined && this.workspaceArtifactStoreFactory === undefined) {
      throw new TypeError("Workspace mode with a custom artifact store requires workspaceArtifactStoreFactory.");
    }
    this.allowPrivateWebhookTargets = options.allowPrivateWebhookTargets ?? false;
    this.allowPrivateGatewayTargets = options.allowPrivateGatewayTargets ?? false;
    this.promptOptimizationEnabled = options.promptOptimizer !== undefined;
    this.gatewayApiBaseAllowedSchemes = options.gatewayApiBaseAllowedSchemes ?? ["https"];
    this.defaultStore = new MlflowStore({
      backendStoreUri: this.backendStoreUri,
      artifactRoot: this.artifactRoot,
      ...(options.artifactStore === undefined ? {} : { artifactStore: options.artifactStore }),
      ...(options.artifactsDestination === undefined ? {} : { artifactsDestination: options.artifactsDestination }),
      ...(options.s3ArtifactStoreOptions === undefined ? {} : { s3ArtifactStoreOptions: options.s3ArtifactStoreOptions }),
      ...(options.webhookSecretEncryptionKey === undefined
        ? {}
        : { webhookSecretEncryptionKey: options.webhookSecretEncryptionKey }),
      ...(options.webhookSecretKeyPath === undefined ? {} : { webhookSecretKeyPath: options.webhookSecretKeyPath }),
    });
    this.nativeAuthStore = options.nativeAuth === undefined
      ? undefined
      : new MlflowNativeAuthStore(this.defaultStore.db);
    this.multipartTempRoot = mkdtempSync(join(tmpdir(), "mlflow-ts-multipart-"));
    this.bodyLimit = options.bodyLimit ?? 100 * 1024 * 1024;
    this.multipartCleanupTimer = setInterval(() => {
      void this.cleanupExpiredMultipartUploads().catch(() => undefined);
    }, 15 * 60 * 1000);
    this.multipartCleanupTimer.unref();
    this.app = Fastify({
      logger: options.logger ?? false,
      bodyLimit: this.bodyLimit,
      pluginTimeout: 120_000,
      rewriteUrl: (request) => {
        const url = request.url ?? "/";
        const path = url.split("?", 1)[0];
        if (
          path === "/ajax-api/2.0/mlflow/metrics/get-history-bulk"
          || path === "/ajax-api/2.0/mlflow/metrics/get-history-bulk-interval"
        ) return url;
        return url.replace(/^\/ajax-api(?=\/)/, "/api");
      },
    });
    this.app.addHook("preSerialization", async (_request, _reply, payload) => encodeMetricSpecialValues(payload));
    this.app.addHook("onSend", async (request, reply, payload) => {
      if (!this.networkSecurity.disabled) {
        reply.header("x-content-type-options", "nosniff");
        if (this.networkSecurity.xFrameOptions !== "NONE") {
          reply.header("x-frame-options", this.networkSecurity.xFrameOptions);
        }
        const origin = request.headers.origin;
        if (typeof origin === "string") {
          const corsHeaders = corsHeadersForOrigin(origin, this.networkSecurity.corsAllowedOrigins);
          if (corsHeaders !== undefined) {
            for (const [name, value] of Object.entries(corsHeaders)) {
              if (name === "vary") reply.header(name, appendVaryHeader(reply.getHeader(name), value));
              else reply.header(name, value);
            }
          }
        }
      }
      return payload;
    });
    this.app.register(multipart, {
      throwFileSizeLimit: true,
      limits: {
        fileSize: this.bodyLimit + skillArchiveUploadSlack,
        fieldSize: 1024 * 1024,
        fieldNameSize: 100,
        fields: 1,
        files: 1,
        parts: 2,
      },
    });
    this.app.removeContentTypeParser("application/json");
    this.app.addContentTypeParser("application/json", { parseAs: "buffer" }, (request, body, done) => {
      try {
        const raw = Buffer.from(body);
        const decoded = decodeContentEncoding(raw, request.headers["content-encoding"], this.bodyLimit);
        const parsed = parseJsonWithInt64(decoded.toString("utf8"));
        rawJsonPayloads.set(request, decoded);
        rawRequestPayloads.set(request, raw);
        if (typeof parsed === "object" && parsed !== null) {
          rawJsonPayloads.set(parsed, decoded);
          rawRequestPayloads.set(parsed, raw);
        }
        done(null, parsed);
      } catch (error) {
        if (error instanceof MlflowServiceError) {
          done(error);
          return;
        }
        const parseError = new Error("Request body contains invalid JSON.") as Error & { statusCode: number };
        parseError.statusCode = 400;
        done(parseError);
      }
    });
    for (const contentType of ["application/octet-stream", "application/x-protobuf", "application/protobuf"]) {
      this.app.addContentTypeParser(contentType, { parseAs: "buffer" }, (_request, body, done) => {
        done(null, body);
      });
    }
    this.app.setErrorHandler((error, request, reply) => {
      if (request.url.split("?", 1)[0] === "/v1/traces") {
        sendOtlpError(request, reply, error);
        return;
      }
      sendError(reply, error);
    });
    this.app.setNotFoundHandler((request, reply) => {
      if (request.url.split("?", 1)[0] === "/v1/traces") {
        sendOtlpError(request, reply, new MlflowServiceError("ENDPOINT_NOT_FOUND", 404, "The requested endpoint does not exist."));
        return;
      }
      reply.status(404).send({ error_code: "ENDPOINT_NOT_FOUND", message: "The requested endpoint does not exist." });
    });
    this.app.addHook("onRequest", async (request, reply) => {
      if (this.networkSecurity.disabled) return;
      const path = request.url.split("?", 1)[0]!;
      if (!isHealthEndpoint(path) && !isAllowedHostHeader(this.networkSecurity.allowedHosts, request.headers.host)) {
        return reply.code(403).type("text/plain; charset=utf-8").send("Invalid Host header - possible DNS rebinding attack detected");
      }

      const origin = request.headers.origin;
      if (shouldBlockCrossOriginRequest(
        path,
        request.method,
        typeof origin === "string" ? origin : undefined,
        this.networkSecurity.corsAllowedOrigins,
      )) {
        return reply.code(403).type("text/plain; charset=utf-8").send("Cross-origin request blocked");
      }

      const requestedMethod = request.headers["access-control-request-method"];
      if (request.method !== "OPTIONS" || typeof origin !== "string" || typeof requestedMethod !== "string") return;
      const corsHeaders = corsHeadersForOrigin(origin, this.networkSecurity.corsAllowedOrigins);
      if (corsHeaders === undefined || !allowedCorsMethods().includes(requestedMethod.toUpperCase())) {
        return reply.code(400).type("text/plain; charset=utf-8").send("Disallowed CORS request");
      }
      for (const [name, value] of Object.entries(corsHeaders)) {
        if (name === "vary") reply.header(name, appendVaryHeader(reply.getHeader(name), value));
        else reply.header(name, value);
      }
      reply.header("access-control-allow-methods", allowedCorsMethods().join(", "));
      reply.header("access-control-max-age", "600");
      const requestedHeaders = request.headers["access-control-request-headers"];
      if (typeof requestedHeaders === "string" && requestedHeaders.length > 0) {
        reply.header("access-control-allow-headers", requestedHeaders);
      }
      return reply.code(path.startsWith("/api/") || path.startsWith("/ajax-api/") || path.startsWith("/gateway/") ? 204 : 200).send();
    });
    this.defaultRuntime = this.createWorkspaceRuntime("default", this.defaultStore);
    this.workspaceRuntimes.set("default", this.defaultRuntime);
    this.app.addHook("onReady", async () => {
      await this.defaultRuntime.ready;
      if (!this.backendStoreUriExplicit) {
        const migration = await autoMigrateFileStoreToSqlite({
          source: resolve("./mlruns"),
          target: this.backendStoreUri,
        });
        if (migration.status === "migrated") {
          this.app.log.info({ source: migration.source, stats: migration.stats }, "Imported the existing MLflow FileStore into SQLite.");
        } else if (migration.status === "database-populated") {
          this.app.log.info({ source: migration.source }, "Continuing with the populated SQLite backend.");
        }
      }
      if (this.nativeAuthStore !== undefined && options.nativeAuth !== undefined) {
        await this.nativeAuthStore.initialize(options.nativeAuth.adminUsername ?? "admin", options.nativeAuth.adminPassword);
        const workspaces = await this.defaultStore.listWorkspaces();
        for (const workspace of workspaces) await this.nativeAuthStore.seedWorkspaceRoles(workspace.name);
      }
      this.defaultRuntime.taggedIssueScheduler.start();
      if (this.workspacesEnabled) {
        await this.refreshTaggedIssueWorkspaces();
        this.taggedWorkspaceTimer = setInterval(() => {
          void this.refreshTaggedIssueWorkspaces().catch((error: unknown) => this.app.log.warn({ err: error }, "Workspace schedule discovery failed."));
        }, issueSchedulePollMs);
        this.taggedWorkspaceTimer.unref();
      }
      await this.refreshTraceArchivalConfig(true);
      this.traceArchivalTimer = setInterval(() => {
        void this.runTraceArchivalTick().catch((error: unknown) => {
          this.app.log.error({ err: error }, "Trace archival scheduler failed.");
        });
      }, 5_000);
      this.traceArchivalTimer.unref();
    });
    const authentication = this.auth;
    this.app.addHook("onRequest", async (request, reply) => {
      const path = request.url.split("?", 1)[0]!;
      const nativeAuthStore = this.nativeAuthStore;
      if (authentication === undefined && nativeAuthStore === undefined) {
        this.requestPrincipals.set(request, { kind: "server", actor: "local-admin" });
        return;
      }
      if (
        path === "/health"
        || path === "/version"
        || path === "/api/3.0/mlflow/server-info"
        || path === "/ajax-api/3.0/mlflow/server-info"
        || (path === "/" && authentication?.mode === "bearer" && request.method === "GET")
      ) return;
      if (authentication !== undefined && isAuthenticated(request.headers.authorization, authentication)) {
        this.requestPrincipals.set(request, {
          kind: "server",
          actor: authentication.mode === "basic" ? authentication.username : "server-admin",
        });
        return;
      }
      const credentials = basicCredentials(request.headers.authorization);
      if (nativeAuthStore !== undefined && credentials !== undefined) {
        const user = await nativeAuthStore.authenticate(credentials.username, credentials.password);
        if (user !== undefined) {
          this.requestPrincipals.set(request, {
            kind: "native-user",
            actor: user.username,
            username: user.username,
            isAdmin: user.is_admin,
          });
          return;
        }
      }
      const bearer = request.headers.authorization === undefined
        ? undefined
        : /^Bearer\s+(.+)$/i.exec(request.headers.authorization)?.[1];
      const workspaceName = this.workspaceAuthorizationTarget(request);
      if (this.workspacesEnabled && bearer !== undefined && workspaceName !== undefined) {
        const accessToken = await this.defaultStore.authenticateWorkspaceAccessToken(workspaceName, bearer);
        if (accessToken !== undefined) {
          const principal: MlflowRequestPrincipal = {
            kind: "workspace",
            actor: accessToken.name,
            workspaceName: accessToken.workspace_name,
            role: accessToken.role,
            tokenId: accessToken.token_id,
          };
          this.assertWorkspacePrincipalAccess(request, principal);
          this.requestPrincipals.set(request, principal);
          return;
        }
      }
      const challenges: string[] = [];
      if (nativeAuthStore !== undefined || authentication?.mode === "basic") {
        challenges.push('Basic realm="MLflow", charset="UTF-8"');
      }
      if (authentication?.mode === "bearer") challenges.push('Bearer realm="MLflow"');
      const challenge = challenges.length === 1 ? challenges[0]! : challenges;
      reply.header("www-authenticate", challenge);
      throw new MlflowServiceError("PERMISSION_DENIED", 401, "Authentication is required.");
    });
    this.app.addHook("onRequest", (request, _reply, done) => {
      void this.resolveWorkspaceRuntime(request).then((runtime) => {
        if (runtime.closing) {
          done(new MlflowServiceError("RESOURCE_CONFLICT", 409, `Workspace '${runtime.name}' is being updated.`));
          return;
        }
        runtime.activeRequests += 1;
        this.requestWorkspaceRuntimes.set(request, runtime);
        this.workspaceContext.run(runtime, () => done());
      }, done);
    });
    this.app.addHook("onResponse", async (request) => {
      const runtime = this.requestWorkspaceRuntimes.get(request);
      if (runtime === undefined) return;
      this.requestWorkspaceRuntimes.delete(request);
      this.releaseWorkspaceRuntime(runtime);
    });
    this.app.addHook("onClose", async () => {
      clearInterval(this.multipartCleanupTimer);
      if (this.taggedWorkspaceTimer !== undefined) clearInterval(this.taggedWorkspaceTimer);
      await this.taggedWorkspaceRefresh?.catch(() => undefined);
      if (this.traceArchivalTimer !== undefined) clearInterval(this.traceArchivalTimer);
      await this.traceArchivalCurrentPass?.catch(() => undefined);
      await rm(this.multipartTempRoot, { recursive: true, force: true });
      this.multipartUploads.clear();
      await Promise.all([...new Set(this.workspaceRuntimes.values())].map((runtime) => this.closeWorkspaceRuntime(runtime)));
    });
    this.app.addHook("preHandler", async (request) => {
      const principal = this.requestPrincipals.get(request);
      if (principal?.kind !== "native-user" || principal.isAdmin) return;
      const path = request.url.split("?", 1)[0]!;
      const userManagementPath = /^\/api\/2\.0\/mlflow\/users\/(?:current|get|update-password)$/.test(path);
      const nativeAuthManagementPath = /^\/api\/3\.0\/mlflow\/(?:roles(?:\/|$)|users\/(?:roles|permissions)\/)/.test(path);
      const nativeWorkspaceManagementPath = /^\/api\/3\.0\/mlflow\/workspaces(?:\/[^/]+)?(?:\/access-tokens(?:\/[^/]+)?)?$/.test(path);
      if (userManagementPath || nativeAuthManagementPath || nativeWorkspaceManagementPath) return;
      if (this.workspacesEnabled) {
        await this.requireNativeAuthWorkspaceMembership(principal);
      }
      if (await this.authorizeNativeAuthResourceRequest(request, principal)) return;
      if (path === "/" || isReadOnlyWorkspaceRequest(request.method, path)) return;
      throw new MlflowServiceError("PERMISSION_DENIED", 403, "The authenticated user has read-only access.");
    });
    this.registerRoutes();
  }

  listen(): Promise<string> {
    return this.app.listen({ host: this.host, port: this.port });
  }

  /** Calls `close()` at the end of an `await using` scope. */
  [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }

  close(): Promise<void> {
    return this.app.close();
  }

  runOnlineScoringOnce(workspace = "default"): Promise<void> {
    const runtime = this.workspaceRuntimes.get(workspace);
    if (runtime === undefined) throw new TypeError(`Workspace '${workspace}' is not open.`);
    return runtime.onlineScoring.runOnce();
  }

  runTaggedIssueSchedulesOnce(workspace = "default", now = Date.now()): Promise<void> {
    const runtime = this.workspaceRuntimes.get(workspace);
    if (runtime === undefined) throw new TypeError(`Workspace '${workspace}' is not open.`);
    return runtime.taggedIssueScheduler.runOnce(now);
  }

  private async refreshTraceArchivalConfig(force = false): Promise<void> {
    if (this.traceArchivalConfigPath === undefined) return;
    const now = Date.now();
    if (!force && now - this.traceArchivalConfigCheckedAt < 5_000) return;
    this.traceArchivalConfigCheckedAt = now;
    try {
      const document: unknown = parseYaml(await readFile(this.traceArchivalConfigPath, "utf8"));
      const root = record(document, "Trace archival YAML must contain a 'trace_archival' object.");
      if (!Object.hasOwn(root, "trace_archival")) {
        throw invalidParameter("Trace archival YAML must contain a 'trace_archival' object.");
      }
      const next = normalizeTraceArchivalServerConfig(root.trace_archival);
      if (traceArchivalConfigSignature(next) !== traceArchivalConfigSignature(this.traceArchivalConfig)) {
        this.traceArchivalConfig = next;
        this.traceArchivalNextPassAt = 0;
      }
    } catch (error) {
      if (force) throw error;
      this.app.log.warn({ err: error, path: this.traceArchivalConfigPath }, "Trace archival config reload failed; keeping the last valid config.");
    }
  }

  private async runTraceArchivalTick(): Promise<void> {
    if (this.traceArchivalRunning) return;
    this.traceArchivalRunning = true;
    const pass = (async () => {
      await this.refreshTraceArchivalConfig();
      const config = this.traceArchivalConfig;
      const now = Date.now();
      if (config === undefined || now < this.traceArchivalNextPassAt) return;
      this.traceArchivalNextPassAt = now + config.intervalSeconds * 1_000;
      await this.runTraceArchivalPass(config, now);
    })();
    this.traceArchivalCurrentPass = pass;
    try {
      await pass;
    } finally {
      this.traceArchivalRunning = false;
      if (this.traceArchivalCurrentPass === pass) this.traceArchivalCurrentPass = undefined;
    }
  }

  private async runTraceArchivalPass(config: NormalizedTraceArchivalServerConfig, now: number): Promise<void> {
    const workspaces = this.workspacesEnabled
      ? await this.defaultStore.listWorkspaces()
      : [await this.defaultStore.getWorkspace("default")];
    const workspaceCursorIndex = workspaces.findIndex((workspace) => workspace.name === this.traceArchivalWorkspaceCursor);
    const orderedWorkspaces = workspaceCursorIndex < 0
      ? workspaces
      : [...workspaces.slice(workspaceCursorIndex + 1), ...workspaces.slice(0, workspaceCursorIndex + 1)];
    let processed = 0;
    for (const workspace of orderedWorkspaces) {
      if (config.maxTracesPerPass !== undefined && processed >= config.maxTracesPerPass) return;
      this.traceArchivalWorkspaceCursor = workspace.name;
      const runtime = workspace.name === "default" ? this.defaultRuntime : await this.getWorkspaceRuntime(workspace);
      if (runtime.closing) continue;
      runtime.activeRequests += 1;
      try {
        const workspaceConfig = workspace.trace_archival_config;
        const location = workspaceConfig?.location ?? config.location;
        const baseRetention = workspaceConfig?.retention ?? config.retention;
        const experiments = await runtime.store.listTraceArchivalExperiments();
        const experimentCursor = this.traceArchivalExperimentCursors.get(workspace.name);
        const experimentCursorIndex = experiments.findIndex((experiment) => experiment.experiment_id === experimentCursor);
        const orderedExperiments = experimentCursorIndex < 0
          ? experiments
          : [...experiments.slice(experimentCursorIndex + 1), ...experiments.slice(0, experimentCursorIndex + 1)];
        for (const experiment of orderedExperiments) {
          if (config.maxTracesPerPass !== undefined && processed >= config.maxTracesPerPass) return;
          this.traceArchivalExperimentCursors.set(workspace.name, experiment.experiment_id);
          let experimentRetention: string | undefined;
          try {
            experimentRetention = decodeTraceArchivalRetentionTag(experiment.retention_tag);
          } catch (error) {
            this.app.log.warn({ err: error, experimentId: experiment.experiment_id, workspace: workspace.name }, "Ignoring invalid experiment trace retention.");
          }
          const effectiveRetention = resolveEffectiveTraceArchivalRetention(
            config,
            baseRetention,
            experiment.experiment_id,
            experimentRetention,
          );
          const archiveNow = decodeTraceArchiveNowTag(experiment.archive_now_tag);
          let cutoffTimeMs = now - traceRetentionMilliseconds(effectiveRetention);
          if (archiveNow.requested) {
            cutoffTimeMs = archiveNow.olderThan === undefined
              ? now
              : Math.max(cutoffTimeMs, now - traceRetentionMilliseconds(archiveNow.olderThan));
          }

          let cursor: { timestampMs: number; traceId: string } | undefined;
          let completedExperiment = false;
          let retryableFailure = false;
          while (config.maxTracesPerPass === undefined || processed < config.maxTracesPerPass) {
            const pageLimit = config.maxTracesPerPass === undefined
              ? 500
              : Math.min(500, config.maxTracesPerPass - processed);
            if (pageLimit < 1) break;
            const candidates = await runtime.store.searchTraceArchivalCandidates(
              cutoffTimeMs,
              cursor,
              pageLimit,
              experiment.experiment_id,
            );
            if (candidates.length === 0) {
              completedExperiment = true;
              break;
            }
            for (const candidate of candidates) {
              processed += 1;
              try {
                const archived = await runtime.store.archiveTraceSpans(candidate.trace_id, location);
                if (!archived) retryableFailure = true;
              } catch (error) {
                if (error instanceof MalformedTraceArchiveError) {
                  await runtime.store.markTraceArchivalFailure(candidate.trace_id, "MALFORMED_TRACE");
                } else {
                  retryableFailure = true;
                  this.app.log.warn({ err: error, traceId: candidate.trace_id, workspace: workspace.name }, "Trace archival will retry on a later pass.");
                }
              }
              if (config.maxTracesPerPass !== undefined && processed >= config.maxTracesPerPass) break;
            }
            const last = candidates[candidates.length - 1]!;
            cursor = { timestampMs: last.timestamp_ms, traceId: last.trace_id };
            if (candidates.length < pageLimit) {
              completedExperiment = true;
              break;
            }
          }
          if (archiveNow.requested && completedExperiment && !retryableFailure) {
            await runtime.store.clearTraceArchiveNow(experiment.experiment_id);
          }
        }
      } finally {
        this.releaseWorkspaceRuntime(runtime);
      }
    }
  }

  private async withEffectiveTraceArchivalRetention(experiment: Experiment): Promise<Experiment> {
    const config = this.traceArchivalConfig;
    if (config === undefined) return experiment;
    const workspaceName = this.workspaceContext.getStore()?.name ?? "default";
    const workspace = await this.defaultStore.getWorkspace(workspaceName);
    let experimentRetention: string | undefined;
    try {
      experimentRetention = decodeTraceArchivalRetentionTag(
        experiment.tags?.find((tag) => tag.key === "mlflow.trace.archivalRetention")?.value,
      );
    } catch (error) {
      this.app.log.warn({ err: error, experimentId: experiment.experiment_id }, "Ignoring invalid experiment trace retention.");
    }
    return {
      ...experiment,
      effective_trace_archival_retention: resolveEffectiveTraceArchivalRetention(
        config,
        workspace.trace_archival_config?.retention ?? config.retention,
        experiment.experiment_id,
        experimentRetention,
      ),
    };
  }

  private createWorkspaceRuntime(name: string, store: MlflowStore): MlflowWorkspaceRuntime {
    const gateway = new MlflowGateway(store.db, store.secretVault, {
      ...(this.allowPrivateGatewayTargets ? { allowPrivateTargets: true } : {}),
      ...(this.gatewayApiBaseAllowedSchemes.length === 1 && this.gatewayApiBaseAllowedSchemes[0] === "https"
        ? {}
        : { allowedSchemes: this.gatewayApiBaseAllowedSchemes }),
    }, store.ready);
    const issueDetection = new MlflowIssueDetectionService(store, this.issueDetector, this.issueDetectionConcurrency);
    let runtime: MlflowWorkspaceRuntime;
    const taggedIssueScheduler = new MlflowTaggedIssueScheduler(store, issueDetection, {
      authorize: (experimentId, raw, schedule, fingerprint) => this.authorizeTaggedIssueSchedule(runtime, experimentId, raw, schedule, fingerprint),
      detector: async (schedule, settings, userId, authorize) => {
        if (schedule.model === undefined) {
          if (this.issueDetector !== defaultMlflowIssueDetector) return this.issueDetector;
          return await this.createConfiguredIssueDetector(runtime, "openai", "gpt-5-mini", undefined, undefined,
            settings.categories, settings.instructions, userId, authorize);
        }
        const model = schedule.model;
        const detector = await this.createConfiguredIssueDetector(
          runtime, "endpointName" in model ? "" : model.provider,
          "endpointName" in model ? undefined : model.model,
          "endpointName" in model ? undefined : model.secretId,
          "endpointName" in model ? model.endpointName : undefined,
          settings.categories, settings.instructions, userId, authorize,
        );
        return (context) => this.workspaceContext.run(runtime, () => detector(context));
      },
      reportError: (error) => this.app.log.warn({ err: error }, "Scheduled issue detection failed."),
    });
    const onlineScoring = new MlflowOnlineScoringService(
      store,
      this.onlineScorers.filter((scorer) => (scorer.workspace ?? "default") === name),
      (error) => this.app.log.warn({ err: error }, "Online scoring failed."),
      this.onlineScoringIntervalMs,
      this.onlineScoringCompletionBufferMs,
    );
    const scorerInvocation = new MlflowScorerInvocationService(
      store, (error) => this.app.log.warn({ err: error }, "Scorer invocation failed."),
    );
    const promptOptimization = new MlflowPromptOptimizationService(
      store,
      this.promptOptimizer,
      this.promptOptimizationConcurrency,
    );
    const webhookDelivery = new MlflowWebhookDispatcher(
      (event) => store.findWebhookDeliveryTargets(event),
      (message, error) => this.app.log.warn({ err: error, message }, message),
      this.allowPrivateWebhookTargets,
    );
    const gatewayBudgets = new MlflowGatewayBudgets(store.db, (event) => {
      void webhookDelivery.dispatch("budget_policy.exceeded", event);
    }, name);
    const ready = (async () => {
      await Promise.all([store.ready, gateway.ready, gatewayBudgets.ready, promptOptimization.ready]);
      await store.failInterruptedIssueDetectionRuns();
    })();
    runtime = {
      name,
      store,
      gateway,
      issueDetection,
      taggedIssueScheduler,
      onlineScoring,
      scorerInvocation,
      promptOptimization,
      webhookDelivery,
      gatewayBudgets,
      ready,
      activeRequests: 0,
      closing: false,
      whenIdle: undefined,
    };
    return runtime;
  }

  private async resolveWorkspaceRuntime(request: FastifyRequest): Promise<MlflowWorkspaceRuntime> {
    const path = request.url.split("?", 1)[0]!;
    if (
      path === "/health"
      || path === "/version"
      || path === "/api/3.0/mlflow/server-info"
      || path === "/ajax-api/3.0/mlflow/server-info"
      || path === "/api/3.0/mlflow/workspaces"
      || path.startsWith("/api/3.0/mlflow/workspaces/")
    ) return this.defaultRuntime;

    const header = request.headers["x-mlflow-workspace"];
    if (Array.isArray(header)) throw invalidParameter("Provide exactly one X-MLFLOW-WORKSPACE header.");
    const name = header ?? "default";
    if (name === "default") return this.defaultRuntime;
    if (!this.workspacesEnabled) {
      throw new MlflowServiceError("ENDPOINT_NOT_FOUND", 404, "Workspace support is disabled on this MLflow server.");
    }

    const workspace = await this.defaultStore.getWorkspace(name);
    return await this.getWorkspaceRuntime(workspace);
  }

  private async getWorkspaceRuntime(workspace: MlflowWorkspace): Promise<MlflowWorkspaceRuntime> {
    if (this.closingWorkspaceNames.has(workspace.name)) {
      throw new MlflowServiceError("RESOURCE_CONFLICT", 409, `Workspace '${workspace.name}' is being updated.`);
    }
    let runtime = this.workspaceRuntimes.get(workspace.name);
    if (runtime === undefined) {
      const backendStoreUri = workspaceBackendStoreUri(this.backendStoreUri, workspace.name);
      const databaseSchema = backendStoreUri.startsWith("postgres://")
        || backendStoreUri.startsWith("postgresql://")
        || backendStoreUri.startsWith("mysql://")
        || backendStoreUri.startsWith("mssql://")
        || backendStoreUri.startsWith("mssql+tedious://")
        ? workspaceDatabaseSchema(workspace.name)
        : undefined;
      const artifactOptions = workspaceArtifactOptions(
        workspace.name,
        workspace.default_artifact_root,
        this.artifactRoot,
        this.artifactsDestination,
      );
      const defaultArtifactLocation = artifactOptions.artifactsDestination ?? artifactOptions.artifactRoot;
      const artifactStore = this.workspaceArtifactStoreFactory?.(workspace.name, defaultArtifactLocation);
      const store = new MlflowStore({
        backendStoreUri,
        ...(databaseSchema === undefined ? {} : { databaseSchema }),
        workspaceName: workspace.name,
        artifactRoot: artifactOptions.artifactRoot,
        ...(artifactOptions.artifactsDestination === undefined ? {} : { artifactsDestination: artifactOptions.artifactsDestination }),
        ...(artifactStore === undefined ? {} : { artifactStore }),
        ...(this.s3ArtifactStoreOptions === undefined ? {} : { s3ArtifactStoreOptions: this.s3ArtifactStoreOptions }),
        ...(this.webhookSecretEncryptionKey === undefined ? {} : { webhookSecretEncryptionKey: this.webhookSecretEncryptionKey }),
        ...(this.webhookSecretKeyPath === undefined ? {} : { webhookSecretKeyPath: this.webhookSecretKeyPath }),
      });
      runtime = this.createWorkspaceRuntime(workspace.name, store);
      this.workspaceRuntimes.set(workspace.name, runtime);
    }
    try {
      await runtime.ready;
      runtime.taggedIssueScheduler.start();
    } catch (error) {
      this.workspaceRuntimes.delete(workspace.name);
      await this.closeWorkspaceRuntime(runtime).catch(() => undefined);
      throw error;
    }
    return runtime;
  }

  private refreshTaggedIssueWorkspaces(): Promise<void> {
    if (this.taggedWorkspaceRefresh !== undefined) return this.taggedWorkspaceRefresh;
    const task = (async () => {
      for (const workspace of await this.defaultStore.listWorkspaces()) {
        if (workspace.name === "default" || this.closingWorkspaceNames.has(workspace.name)) continue;
        try { await this.getWorkspaceRuntime(workspace); }
        catch (error) { this.app.log.warn({ err: error, workspace: workspace.name }, "Workspace schedule discovery failed."); }
      }
    })().finally(() => { if (this.taggedWorkspaceRefresh === task) this.taggedWorkspaceRefresh = undefined; });
    this.taggedWorkspaceRefresh = task;
    return task;
  }

  private async pauseWorkspaceRuntime(runtime: MlflowWorkspaceRuntime): Promise<void> {
    if (runtime.closing) {
      throw new MlflowServiceError("RESOURCE_CONFLICT", 409, `Workspace '${runtime.name}' is already being updated.`);
    }
    runtime.closing = true;
    this.closingWorkspaceNames.add(runtime.name);
    if (runtime.activeRequests === 0) return;
    await new Promise<void>((resolveIdle) => {
      runtime.whenIdle = resolveIdle;
    });
  }

  private releaseWorkspaceRuntime(runtime: MlflowWorkspaceRuntime): void {
    runtime.activeRequests = Math.max(0, runtime.activeRequests - 1);
    if (runtime.activeRequests !== 0) return;
    const whenIdle = runtime.whenIdle;
    runtime.whenIdle = undefined;
    whenIdle?.();
  }

  private resumeWorkspaceRuntime(runtime: MlflowWorkspaceRuntime): void {
    runtime.closing = false;
    this.closingWorkspaceNames.delete(runtime.name);
  }

  private async closeWorkspaceRuntime(runtime: MlflowWorkspaceRuntime): Promise<void> {
    await runtime.taggedIssueScheduler.close();
    await Promise.all([
      runtime.issueDetection.close(),
      runtime.onlineScoring.close(),
      runtime.scorerInvocation.close(),
      runtime.promptOptimization.close(),
      runtime.webhookDelivery.close(),
    ]);
    await runtime.store.close();
  }

  private async destroyWorkspaceRuntime(runtime: MlflowWorkspaceRuntime): Promise<void> {
    await runtime.taggedIssueScheduler.close();
    await Promise.all([
      runtime.issueDetection.close(),
      runtime.onlineScoring.close(),
      runtime.scorerInvocation.close(),
      runtime.promptOptimization.close(),
      runtime.webhookDelivery.close(),
    ]);
    await runtime.store.destroy();
    if (runtime.store.databaseSchema === undefined
      && runtime.store.backendStoreUri !== ":memory:"
      && !runtime.store.backendStoreUri.startsWith("postgres://")
      && !runtime.store.backendStoreUri.startsWith("postgresql://")
      && !runtime.store.backendStoreUri.startsWith("mysql://")
      && !runtime.store.backendStoreUri.startsWith("mssql://")
      && !runtime.store.backendStoreUri.startsWith("mssql+tedious://")) {
      const databasePath = sqlitePathFromUri(runtime.store.backendStoreUri);
      await rm(dirname(databasePath), { recursive: true, force: true });
    }
  }

  private workspaceProxy<T extends object>(fallback: T, current: () => T): T {
    return new Proxy(fallback, {
      get: (_target, property) => {
        const target = current();
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }

  private requireWorkspacesEnabled(): void {
    if (!this.workspacesEnabled) {
      throw new MlflowServiceError("ENDPOINT_NOT_FOUND", 404, "Workspace support is disabled on this MLflow server.");
    }
  }

  private requireWorkspaceTokenAuthentication(): void {
    this.requireWorkspacesEnabled();
    if (this.auth === undefined && this.nativeAuthStore === undefined) {
      throw new MlflowServiceError("INVALID_STATE", 400, "Configure server authentication before managing workspace access tokens.");
    }
  }

  private requireNativeAuthStore(): MlflowNativeAuthStore {
    if (this.nativeAuthStore === undefined) {
      throw new MlflowServiceError("ENDPOINT_NOT_FOUND", 404, "Native MLflow authentication is disabled.");
    }
    return this.nativeAuthStore;
  }

  private requireNativeAuthAdministrator(request: FastifyRequest): void {
    const principal = this.requestPrincipals.get(request);
    if (principal?.kind === "server" || (principal?.kind === "native-user" && principal.isAdmin)) return;
    throw new MlflowServiceError("PERMISSION_DENIED", 403, "Administrator access is required.");
  }

  private async requireNativeAuthWorkspaceManager(request: FastifyRequest, workspace: string): Promise<void> {
    const principal = this.requestPrincipals.get(request);
    if (principal?.kind === "server" || (principal?.kind === "native-user" && principal.isAdmin)) return;
    if (principal?.kind === "native-user") {
      const permission = await this.requireNativeAuthStore().resolvePermission(
        principal.username,
        workspace,
        "workspace",
        "*",
        "NO_PERMISSIONS",
      );
      if (permission.permission === "MANAGE") return;
    }
    throw new MlflowServiceError("PERMISSION_DENIED", 403, `Workspace manager access is required for '${workspace}'.`);
  }

  private async requireNativeAuthWorkspaceMembership(
    principal: Extract<MlflowRequestPrincipal, { kind: "native-user" }>,
    requestedWorkspace?: string,
  ): Promise<void> {
    const workspace = requestedWorkspace ?? this.workspaceContext.getStore()?.name ?? "default";
    const permission = await this.requireNativeAuthStore().resolvePermission(
      principal.username,
      workspace,
      "workspace",
      "*",
      "NO_PERMISSIONS",
    );
    if (permission.permission === "USE" || permission.permission === "MANAGE") return;
    throw new MlflowServiceError("PERMISSION_DENIED", 403, `Workspace access is required for '${workspace}'.`);
  }

  private async requireNativeAuthResourceManager(
    request: FastifyRequest,
    workspace: string,
    resourceType: string,
    resourceId: string,
  ): Promise<void> {
    const principal = this.requestPrincipals.get(request);
    if (principal?.kind === "server" || (principal?.kind === "native-user" && principal.isAdmin)) return;
    if (principal?.kind === "native-user") {
      const permission = await this.requireNativeAuthStore().resolvePermission(
        principal.username,
        workspace,
        resourceType,
        resourceId,
        "READ",
        this.workspacesEnabled,
      );
      if (permission.permission === "MANAGE") return;
    }
    throw new MlflowServiceError("PERMISSION_DENIED", 403, `MANAGE permission is required for '${resourceType}:${resourceId}'.`);
  }

  private isNativeAuthSelf(request: FastifyRequest, username: string): boolean {
    const principal = this.requestPrincipals.get(request);
    return principal?.kind === "native-user" && principal.username === username;
  }

  private authWorkspace(request: FastifyRequest, explicit?: string): string {
    const header = request.headers["x-mlflow-workspace"];
    if (Array.isArray(header)) throw invalidParameter("Provide exactly one X-MLFLOW-WORKSPACE header.");
    return explicit ?? header ?? "default";
  }

  private async authorizeNativeAuthResourceRequest(
    request: FastifyRequest,
    principal: Extract<MlflowRequestPrincipal, { kind: "native-user" }>,
  ): Promise<boolean> {
    const requestPath = request.url.split("?", 1)[0]!;
    const path = requestPath.startsWith("/ajax-api/") ? `/api/${requestPath.slice("/ajax-api/".length)}` : requestPath;
    const workspace = this.workspaceContext.getStore()?.name ?? "default";
    const read: MlflowAuthPermission = "READ";
    const edit: MlflowAuthPermission = "EDIT";
    const manage: MlflowAuthPermission = "MANAGE";

    if (path === "/graphql") return true;
    if (path === "/api/3.0/mlflow/demo/generate" || path === "/api/3.0/mlflow/demo/delete") {
      await this.requireNativeAuthPermission(request, principal, "workspace", "*", path.endsWith("/delete") ? manage : "USE");
      return true;
    }

    if (hasResourcePathPrefix(path, "/api/2.0/mlflow-artifacts")) {
      if (path.includes("/mpu/upload/")) {
        const params = request.params as Record<string, string>;
        const artifact = this.getMultipartSession(requiredPathParameter(params.upload_id, "upload_id")).artifact;
        if (artifact.kind === "trace") {
          await this.requireNativeAuthTracePermission(request, principal, artifact.trace.experimentId, edit);
          return true;
        }
      } else if (/\/mpu\/(?:create|complete|abort)\//.test(path)) {
        const trace = await this.store.findProxiedTraceArtifact((request.params as Record<string, string>)["*"] ?? "", true);
        if (trace !== undefined) {
          await this.requireNativeAuthTracePermission(request, principal, trace.experimentId, edit);
          return true;
        }
      }
      if (path === "/api/2.0/mlflow-artifacts/artifacts" || path.startsWith("/api/2.0/mlflow-artifacts/artifacts/")) {
        const rawPath = path === "/api/2.0/mlflow-artifacts/artifacts"
          ? requiredString(queryOf(request), "path")
          : (request.params as Record<string, string>)["*"] ?? "";
        const tracePath = rawPath.replace(/^mlflow-artifacts:\//, "");
        const traceArtifact = await this.store.findProxiedTraceArtifact(tracePath, true);
        if (traceArtifact !== undefined) {
          await this.requireNativeAuthTracePermission(request, principal, traceArtifact.experimentId, request.method === "GET" || request.method === "HEAD" ? read : edit);
          return true;
        }
      }
      let artifact: ResolvedArtifact;
      if (path === "/api/2.0/mlflow-artifacts/artifacts") {
        const artifactUri = requiredString(queryOf(request), "path");
        const wildcard = artifactUri.startsWith("mlflow-artifacts:/")
          ? artifactUri.slice("mlflow-artifacts:/".length)
          : artifactUri;
        artifact = await this.resolveArtifactPath(wildcard, true);
      } else if (path.includes("/mpu/upload/")) {
        const params = request.params as Record<string, string>;
        const sessionArtifact = this.getMultipartSession(requiredPathParameter(params.upload_id, "upload_id")).artifact;
        if (sessionArtifact.kind === "trace") throw invalidParameter("Invalid multipart artifact context.");
        artifact = sessionArtifact;
      } else {
        const wildcard = (request.params as Record<string, string>)["*"] ?? "";
        if (path.includes("/mpu/create/") || path.includes("/mpu/complete/") || path.includes("/mpu/abort/")) {
          const multipartArtifact = (await this.multipartArtifactContext(wildcard)).artifact;
          if (multipartArtifact.kind === "trace") throw invalidParameter("Invalid multipart artifact context.");
          artifact = multipartArtifact;
        } else {
          artifact = await this.resolveArtifactPath(wildcard);
        }
      }
      const required = request.method === "GET" || request.method === "HEAD" ? read
        : request.method === "DELETE" ? manage : edit;
      if (artifact.kind === "run") {
        const run = await this.store.getRun(artifact.runId);
        await this.requireNativeAuthPermission(request, principal, "run", "*", required, {
          resourceType: "experiment",
          resourceId: run.info.experiment_id,
        });
      } else if (artifact.kind === "logged-model") {
        const loggedModel = await this.store.getLoggedModel(artifact.modelId);
        await this.requireNativeAuthPermission(request, principal, "logged_model", "*", required, {
          resourceType: "experiment",
          resourceId: loggedModel.info.experiment_id,
        });
      } else {
        await this.requireNativeAuthPermission(
          request,
          principal,
          "skill",
          nativeAuthSkillResourceIdFromArtifactRoot(artifact.artifactRoot),
          required,
        );
      }
      return true;
    }

    const data = request.isMultipart() || request.method === "GET" || request.method === "HEAD" || request.body === undefined
      ? queryOf(request)
      : bodyOf(request);

    if (path === "/get-artifact" && request.method === "GET") {
      const run = await this.store.getRun(requiredRunIdentifier(data));
      await this.requireNativeAuthPermission(request, principal, "run", "*", read, {
        resourceType: "experiment",
        resourceId: run.info.experiment_id,
      });
      return true;
    }
    if (path === "/model-versions/get-artifact" && request.method === "GET") {
      await this.requireNativeAuthPermission(request, principal, "registered_model_version", "*", read, {
        resourceType: "registered_model",
        resourceId: requiredString(data, "name"),
      });
      return true;
    }
    if (path === "/api/2.0/mlflow/upload-artifact" && request.method === "POST") {
      const run = await this.store.getRun(requiredRunIdentifier(data));
      await this.requireNativeAuthPermission(request, principal, "run", "*", edit, {
        resourceType: "experiment",
        resourceId: run.info.experiment_id,
      });
      return true;
    }
    if ((path === "/api/2.0/mlflow/get-trace-artifact" || path === "/api/3.0/mlflow/get-trace-artifact")
      && request.method === "GET") {
      const traceId = optionalString(data, "request_id") ?? requiredString(data, "trace_id");
      await this.requireNativeAuthTracePermission(request, principal, "", read, traceId);
      return true;
    }

    const skillApiRoot = "/api/3.0/mlflow/skills";
    if (path === skillApiRoot) {
      if (request.method === "GET") return true;
      if (request.method === "POST") {
        const name = requiredString(data, "name");
        const organization = optionalString(data, "organization") ?? "";
        await this.requireNativeAuthPermission(request, principal, "workspace", "*", "USE");
        await this.requireNativeAuthSkillPermission(request, principal, name, organization, read);
        return true;
      }
    }
    if (path === `${skillApiRoot}/bulk-register` && request.method === "POST") {
      if (!Array.isArray(data.skills)) throw invalidParameter("'skills' must be an array.");
      const organization = optionalString(data, "organization") ?? "";
      for (const value of data.skills) {
        const skill = record(value, "Each bulk Skill registration must be an object.");
        await this.requireNativeAuthSkillWrite(
          request,
          principal,
          requiredString(skill, "name"),
          organization,
        );
      }
      return true;
    }
    const skillRoute = /^\/api\/3\.0\/mlflow\/skills\/(?:@[^/]+\/)?[^/]+(?:\/(.*))?$/.exec(path);
    if (skillRoute !== null) {
      const identity = skillRouteIdentity(request);
      const subpath = skillRoute[1];
      if (subpath === undefined) {
        const required = request.method === "GET" ? read : request.method === "PATCH" ? edit
          : request.method === "DELETE" ? manage : undefined;
        if (required !== undefined) {
          await this.requireNativeAuthSkillPermission(request, principal, identity.name, identity.organization, required);
          return true;
        }
      } else if (subpath === "versions") {
        if (request.method === "GET") {
          await this.requireNativeAuthSkillPermission(request, principal, identity.name, identity.organization, read);
          return true;
        }
        if (request.method === "POST") {
          await this.requireNativeAuthSkillWrite(request, principal, identity.name, identity.organization);
          return true;
        }
      } else {
        const versionTags = /^versions\/(\d+)\/tags(?:\/[^/]+)?$/.test(subpath);
        const versionRoute = /^versions\/(\d+)$/.test(subpath);
        const aliasRoute = /^aliases(?:\/[^/]+)?$/.test(subpath);
        const tagRoute = /^tags(?:\/[^/]+)?$/.test(subpath);
        if (versionRoute) {
          const required = request.method === "GET" ? read : request.method === "PATCH" ? edit
            : request.method === "DELETE" ? manage : undefined;
          if (required !== undefined) {
            await this.requireNativeAuthSkillPermission(request, principal, identity.name, identity.organization, required);
            return true;
          }
        } else if (versionTags || aliasRoute || tagRoute) {
          const readOnlyAlias = aliasRoute && request.method === "GET";
          const mutatingMethod = (versionTags || tagRoute || aliasRoute)
            && (request.method === "POST" || request.method === "DELETE");
          if (readOnlyAlias || mutatingMethod) {
            await this.requireNativeAuthSkillPermission(
              request,
              principal,
              identity.name,
              identity.organization,
              readOnlyAlias ? read : edit,
            );
            return true;
          }
        }
      }
    }

    const issueRoot = "/api/3.0/mlflow/issues";
    const requireIssueRunRead = async (experimentId: string): Promise<void> => {
      await this.requireNativeAuthPermission(request, principal, "run", "*", read, {
        resourceType: "experiment",
        resourceId: experimentId,
      });
    };
    const requireIssueDetectionPermissions = async (experimentId: string): Promise<void> => {
      await this.requireNativeAuthPermission(request, principal, "experiment", experimentId, edit);
      await this.requireNativeAuthPermission(request, principal, "run", "*", edit, {
        resourceType: "experiment",
        resourceId: experimentId,
      });
      await this.requireNativeAuthPermission(request, principal, "trace", "*", read, {
        resourceType: "experiment",
        resourceId: experimentId,
      });
      await this.requireNativeAuthPermission(request, principal, "assessment", "*", edit, {
        resourceType: "trace",
        resourceId: "*",
        container: { resourceType: "experiment", resourceId: experimentId },
      });
    };
    if (path === issueRoot && request.method === "POST") {
      const experimentId = requiredString(data, "experiment_id");
      await this.requireNativeAuthPermission(request, principal, "experiment", experimentId, edit);
      const sourceRunId = optionalString(data, "source_run_id");
      if (sourceRunId !== undefined) {
        const run = await this.store.getRun(sourceRunId);
        if (run.info.experiment_id !== experimentId) throw invalidParameter("The issue's source_run_id must belong to the same experiment.");
        await requireIssueRunRead(experimentId);
      }
      return true;
    }
    if (path === `${issueRoot}/search` && request.method === "POST") {
      const experimentId = optionalString(data, "experiment_id");
      if (experimentId === undefined) {
        const grants = await this.requireNativeAuthStore().listUserPermissions(principal.username, workspace);
        const isWorkspaceManager = grants.some((grant) => grant.resource_type === "workspace"
          && grant.resource_pattern === "*"
          && grant.permission === "MANAGE");
        if (!isWorkspaceManager && grants.some((grant) => grant.resource_type === "experiment"
          && grant.resource_pattern !== "*"
          && grant.permission === "DENY")) {
          throw new MlflowServiceError(
            "PERMISSION_DENIED",
            403,
            "Experiment-specific DENY grants require experiment-scoped issue searches.",
          );
        }
        await this.requireNativeAuthPermission(request, principal, "experiment", "*", read);
      } else {
        await this.requireNativeAuthPermission(request, principal, "experiment", experimentId, read);
      }
      const includeTraceCount = optionalBoolean(data, "include_trace_count") ?? false;
      if (includeTraceCount) {
        await this.requireNativeAuthPermission(request, principal, "trace", "*", read, {
          resourceType: "experiment",
          resourceId: experimentId ?? "*",
        });
      }
      if (optionalString(data, "filter_string")?.toLowerCase().includes("source_run_id") === true) {
        if (experimentId !== undefined) await requireIssueRunRead(experimentId);
        else await this.requireNativeAuthPermission(request, principal, "run", "*", read, {
          resourceType: "experiment",
          resourceId: "*",
        });
      }
      return true;
    }
    const issuePath = /^\/api\/3\.0\/mlflow\/issues\/([^/]+)$/.exec(path);
    if (issuePath !== null
      && !["search", "detect", "detection-runs", "detection-schedules"].includes(issuePath[1]!)
      && (request.method === "GET" || request.method === "PATCH")) {
      const params = request.params as Record<string, string>;
      const issue = await this.store.getIssue(requiredPathParameter(params.issue_id ?? issuePath[1], "issue_id"));
      await this.requireNativeAuthPermission(
        request,
        principal,
        "experiment",
        issue.experiment_id,
        request.method === "GET" ? read : edit,
      );
      return true;
    }
    if (path === `${issueRoot}/detect` && request.method === "POST") {
      const experimentId = requiredString(data, "experiment_id");
      await requireIssueDetectionPermissions(experimentId);
      const traceIds = data.trace_ids === undefined || data.trace_ids === null
        ? [] : stringArray(data.trace_ids, "trace_ids");
      for (const traceId of traceIds) {
        const trace = await this.store.getTraceInfoV3(traceId);
        if (trace.trace_location.mlflow_experiment.experiment_id !== experimentId) {
          throw invalidParameter("Every trace_id must belong to the requested experiment.");
        }
      }
      return true;
    }
    if (path === `${issueRoot}/invoke` && request.method === "POST") {
      await requireIssueDetectionPermissions(requiredString(data, "experiment_id"));
      const endpoint = optionalString(data, "endpoint_name");
      const secret = optionalString(data, "secret_id");
      if (endpoint !== undefined) {
        await this.requireNativeAuthGatewayEndpoint(request, principal, undefined, endpoint, "USE");
      } else if (secret !== undefined) {
        await this.requireNativeAuthPermission(request, principal, "gateway_secret", secret, "USE");
      }
      return true;
    }
    const detectionRunPath = /^\/api\/3\.0\/mlflow\/issues\/detection-runs\/([^/]+)(?:\/(cancel))?$/.exec(path);
    if (detectionRunPath !== null && (request.method === "GET" || (request.method === "POST" && detectionRunPath[2] === "cancel"))) {
      const params = request.params as Record<string, string>;
      const run = await this.issueDetection.get(requiredPathParameter(params.run_id ?? detectionRunPath[1], "run_id"));
      await this.requireNativeAuthPermission(request, principal, "run", "*", request.method === "GET" ? read : edit, {
        resourceType: "experiment",
        resourceId: run.experiment_id,
      });
      return true;
    }
    if (path === `${issueRoot}/detection-schedules` && request.method === "POST") {
      await requireIssueDetectionPermissions(requiredString(data, "experiment_id"));
      return true;
    }
    if (path === `${issueRoot}/detection-schedules` && request.method === "GET") {
      await this.requireNativeAuthPermission(request, principal, "experiment", requiredString(data, "experiment_id"), read);
      return true;
    }
    const detectionSchedulePath = /^\/api\/3\.0\/mlflow\/issues\/detection-schedules\/([^/]+)$/.exec(path);
    if (detectionSchedulePath !== null && (request.method === "GET" || request.method === "PATCH" || request.method === "DELETE")) {
      const params = request.params as Record<string, string>;
      const schedule = await this.issueDetection.getSchedule(requiredPathParameter(params.schedule_id ?? detectionSchedulePath[1], "schedule_id"));
      const required = request.method === "GET" ? read : request.method === "PATCH" ? edit : manage;
      await this.requireNativeAuthPermission(
        request,
        principal,
        "experiment",
        schedule.experiment_id,
        required,
      );
      if (request.method === "PATCH") {
        const requestedEnabled = optionalBoolean(data, "enabled");
        if (requestedEnabled ?? schedule.enabled) await requireIssueDetectionPermissions(schedule.experiment_id);
      }
      return true;
    }

    const mcpServerRoot = "/api/3.0/mlflow/mcp-servers";
    const requireMcpServerPermission = async (name: string, required: MlflowAuthPermission): Promise<void> => {
      await this.requireNativeAuthPermission(request, principal, "mcp_server", name, required);
    };
    const requireMcpServerVersionPermission = async (name: string, required: MlflowAuthPermission): Promise<void> => {
      await this.requireNativeAuthPermission(request, principal, "mcp_server_version", "*", required, {
        resourceType: "mcp_server",
        resourceId: name,
      });
    };
    if (path === mcpServerRoot && request.method === "POST") {
      await this.requireNativeAuthPermission(request, principal, "workspace", "*", "USE");
      return true;
    }
    if (path === mcpServerRoot && request.method === "GET") return true;
    if (path === `${mcpServerRoot}/endpoints` && request.method === "GET") return true;
    const mcpServerPath = /^\/api\/3\.0\/mlflow\/mcp-servers\/([^/]+)(?:\/(.*))?$/.exec(path);
    if (mcpServerPath !== null) {
      const params = request.params as Record<string, string>;
      const name = requiredPathParameter(params.name ?? mcpServerPath[1], "name");
      const subpath = mcpServerPath[2];
      if (subpath === undefined) {
        const required = request.method === "GET" ? read : request.method === "PATCH" ? edit
          : request.method === "DELETE" ? manage : undefined;
        if (required !== undefined) {
          await requireMcpServerPermission(name, required);
          if (request.method === "DELETE") {
            const versions = await this.store.searchMcpServerVersions(name, { maxResults: 1 });
            if (versions.mcp_server_versions.length > 0) await requireMcpServerVersionPermission(name, manage);
          }
          return true;
        }
      } else if (subpath === "versions" && request.method === "POST") {
        await requireMcpServerVersionPermission(name, edit);
        return true;
      } else if (subpath === "versions" && request.method === "GET") {
        await requireMcpServerVersionPermission(name, read);
        return true;
      } else if (/^versions\/[^/]+$/.test(subpath)) {
        await requireMcpServerVersionPermission(
          name,
          request.method === "GET" ? read : request.method === "PATCH" ? edit
            : request.method === "DELETE" ? manage : "READ",
        );
        return true;
      } else if (/^versions\/[^/]+\/tags(?:\/[^/]+)?$/.test(subpath)) {
        if (request.method === "POST" || request.method === "DELETE") {
          await requireMcpServerVersionPermission(name, edit);
          return true;
        }
      } else if (subpath === "tags" || /^tags\/[^/]+$/.test(subpath)) {
        if (request.method === "POST" || request.method === "DELETE") {
          await requireMcpServerPermission(name, edit);
          return true;
        }
      } else if (subpath === "aliases") {
        if (request.method === "POST") {
          await requireMcpServerPermission(name, edit);
          await requireMcpServerVersionPermission(name, read);
          return true;
        }
      } else if (/^aliases\/[^/]+$/.test(subpath)) {
        if (request.method === "GET") await requireMcpServerVersionPermission(name, read);
        else if (request.method === "DELETE") await requireMcpServerPermission(name, edit);
        else return false;
        return true;
      } else if (subpath === "endpoints") {
        if (request.method === "GET") {
          await requireMcpServerVersionPermission(name, read);
          return true;
        }
        if (request.method === "POST") {
          await requireMcpServerPermission(name, edit);
          await requireMcpServerVersionPermission(name, read);
          return true;
        }
      } else if (/^endpoints\/[^/]+$/.test(subpath)) {
        if (request.method === "GET") await requireMcpServerVersionPermission(name, read);
        else if (request.method === "PATCH") {
          await requireMcpServerPermission(name, edit);
          await requireMcpServerVersionPermission(name, read);
        } else if (request.method === "DELETE") await requireMcpServerPermission(name, edit);
        else return false;
        return true;
      }
    }

    const labelSchemaRoot = "/api/3.0/mlflow/label-schemas";
    if (path === `${labelSchemaRoot}/create` && request.method === "POST") {
      await this.requireNativeAuthPermission(
        request,
        principal,
        "experiment",
        requiredString(data, "experiment_id"),
        edit,
      );
      return true;
    }
    if (path === `${labelSchemaRoot}/get` && request.method === "GET") {
      const schema = await this.store.getLabelSchema(requiredString(data, "schema_id"));
      await this.requireNativeAuthPermission(request, principal, "experiment", schema.experiment_id, read);
      return true;
    }
    if (path === `${labelSchemaRoot}/get-by-name` && request.method === "GET") {
      await this.requireNativeAuthPermission(request, principal, "experiment", requiredString(data, "experiment_id"), read);
      return true;
    }
    if (path === `${labelSchemaRoot}/list` && request.method === "GET") {
      await this.requireNativeAuthPermission(request, principal, "experiment", requiredString(data, "experiment_id"), read);
      return true;
    }
    if (path === `${labelSchemaRoot}/update` && request.method === "PATCH") {
      const schema = await this.store.getLabelSchema(requiredString(data, "schema_id"));
      await this.requireNativeAuthPermission(request, principal, "experiment", schema.experiment_id, edit);
      return true;
    }
    if (path === `${labelSchemaRoot}/delete` && request.method === "DELETE") {
      let schema;
      try {
        schema = await this.store.getLabelSchema(requiredString(data, "schema_id"));
      } catch (error) {
        if (error instanceof MlflowServiceError && error.errorCode === "RESOURCE_DOES_NOT_EXIST") return true;
        throw error;
      }
      await this.requireNativeAuthPermission(request, principal, "experiment", schema.experiment_id, edit);
      return true;
    }

    const reviewQueueRoot = "/api/3.0/mlflow/review-queues";
    const requireReviewQueuePermission = async (queueId: string, required: MlflowAuthPermission) => {
      const queue = await this.store.getReviewQueue(queueId);
      await this.requireNativeAuthPermission(request, principal, "review_queue", "*", required, {
        resourceType: "experiment",
        resourceId: queue.experiment_id,
      });
      return queue;
    };
    const requireReviewQueueTraceRead = async (experimentId: string, traceId: string): Promise<void> => {
      const trace = await this.store.getTraceInfoV3(traceId);
      const traceExperimentId = trace.trace_location.mlflow_experiment.experiment_id;
      if (traceExperimentId !== experimentId) {
        throw invalidParameter("Review queue items must belong to the queue's experiment.");
      }
      await this.requireNativeAuthPermission(request, principal, "trace", "*", read, {
        resourceType: "experiment",
        resourceId: experimentId,
      });
    };
    if (path === `${reviewQueueRoot}/create` && request.method === "POST") {
      await this.requireNativeAuthPermission(request, principal, "review_queue", "*", edit, {
        resourceType: "experiment",
        resourceId: requiredString(data, "experiment_id"),
      });
      return true;
    }
    if (path === `${reviewQueueRoot}/get-or-create-user` && request.method === "POST") {
      await this.requireNativeAuthPermission(request, principal, "review_queue", "*", edit, {
        resourceType: "experiment",
        resourceId: requiredString(data, "experiment_id"),
      });
      return true;
    }
    if (path === `${reviewQueueRoot}/get` && (request.method === "GET" || request.method === "POST")) {
      await requireReviewQueuePermission(requiredString(data, "queue_id"), read);
      return true;
    }
    if (path === `${reviewQueueRoot}/get-by-name` && (request.method === "GET" || request.method === "POST")) {
      const experimentId = requiredString(data, "experiment_id");
      await this.requireNativeAuthPermission(request, principal, "experiment", experimentId, read);
      const queue = await this.store.getReviewQueueByName(experimentId, requiredString(data, "name"));
      await this.requireNativeAuthPermission(request, principal, "review_queue", "*", read, {
        resourceType: "experiment",
        resourceId: queue.experiment_id,
      });
      return true;
    }
    if (path === `${reviewQueueRoot}/list` && (request.method === "GET" || request.method === "POST")) {
      const experimentId = requiredString(data, "experiment_id");
      await this.requireNativeAuthPermission(request, principal, "experiment", experimentId, read);
      const itemId = optionalString(data, "item_id");
      if (itemId !== undefined) {
        const trace = await this.store.getTraceInfoV3(itemId);
        if (trace.trace_location.mlflow_experiment.experiment_id !== experimentId) {
          throw invalidParameter("The review queue item must belong to the requested experiment.");
        }
        await this.requireNativeAuthTracePermission(request, principal, experimentId, read, itemId);
      }
      return true;
    }
    if (path === `${reviewQueueRoot}/update` && request.method === "POST") {
      await requireReviewQueuePermission(requiredString(data, "queue_id"), edit);
      return true;
    }
    if (path === `${reviewQueueRoot}/delete` && request.method === "POST") {
      await requireReviewQueuePermission(requiredString(data, "queue_id"), manage);
      return true;
    }
    if (path === `${reviewQueueRoot}/items/add` && request.method === "POST") {
      const queue = await requireReviewQueuePermission(requiredString(data, "queue_id"), edit);
      for (const traceId of stringArray(data.item_ids, "item_ids")) await requireReviewQueueTraceRead(queue.experiment_id, traceId);
      return true;
    }
    if (path === `${reviewQueueRoot}/items/remove` && request.method === "POST") {
      const queue = await requireReviewQueuePermission(requiredString(data, "queue_id"), edit);
      for (const traceId of stringArray(data.item_ids, "item_ids")) await requireReviewQueueTraceRead(queue.experiment_id, traceId);
      return true;
    }
    if (path === `${reviewQueueRoot}/items/list` && (request.method === "GET" || request.method === "POST")) {
      await requireReviewQueuePermission(requiredString(data, "queue_id"), read);
      return true;
    }
    if (path === `${reviewQueueRoot}/items/set-status` && request.method === "POST") {
      const queue = await requireReviewQueuePermission(requiredString(data, "queue_id"), edit);
      await requireReviewQueueTraceRead(queue.experiment_id, requiredString(data, "item_id"));
      return true;
    }

    if (hasResourcePathPrefix(path, "/api/3.0/mlflow/gateway")
      && await this.authorizeNativeAuthGatewayResourceRequest(request, principal, path, data, read, edit, manage)) return true;
    if (path === "/gateway/mlflow/v1/models" && request.method === "GET") return true;
    if (path === "/gateway/mlflow/v1/chat/completions"
      || path === "/gateway/openai/v1/chat/completions"
      || path === "/gateway/openai/v1/embeddings"
      || path === "/gateway/openai/v1/responses"
      || path === "/gateway/openai/v1/responses/compact"
      || path === "/gateway/anthropic/v1/messages") {
      const endpointName = requiredString(data, "model");
      await this.requireNativeAuthGatewayEndpoint(request, principal, undefined, endpointName, "USE");
      return true;
    }
    const gatewayInvocationPath = /^\/gateway\/([^/]+)\/mlflow\/invocations$/.exec(path);
    if (gatewayInvocationPath !== null && request.method === "POST") {
      const params = request.params as Record<string, string>;
      const endpointName = requiredPathParameter(params.endpoint_name ?? gatewayInvocationPath[1], "endpoint_name");
      await this.requireNativeAuthGatewayEndpoint(request, principal, undefined, endpointName, "USE");
      return true;
    }

    if (path === "/api/3.0/mlflow/prompts/register") {
      const name = requiredString(data, "name");
      if (await this.store.promptExists(name)) {
        await this.requireNativeAuthPermission(request, principal, "prompt_version", "*", "EDIT", {
          resourceType: "prompt",
          resourceId: name,
        });
      } else {
        await this.requireNativeAuthPermission(request, principal, "prompt", name, read);
        await this.requireNativeAuthPermission(request, principal, "prompt_version", "*", read, {
          resourceType: "prompt",
          resourceId: name,
        });
        await this.requireNativeAuthPermission(request, principal, "workspace", "*", "USE");
      }
      return true;
    }
    if (path === "/api/3.0/mlflow/prompts/search") return true;
    if (path === "/api/3.0/mlflow/prompts/get-info") {
      await this.requireNativeAuthPermission(request, principal, "prompt", requiredString(data, "name"), read);
      return true;
    }
    if (path === "/api/3.0/mlflow/prompts/get" || path === "/api/3.0/mlflow/prompts/versions/search") {
      await this.requireNativeAuthPermission(request, principal, "prompt_version", "*", read, {
        resourceType: "prompt",
        resourceId: requiredString(data, "name"),
      });
      return true;
    }
    if (path === "/api/3.0/mlflow/prompts/delete") {
      await this.requireNativeAuthPermission(request, principal, "prompt", requiredString(data, "name"), manage);
      return true;
    }
    if (path === "/api/3.0/mlflow/prompts/versions/delete") {
      await this.requireNativeAuthPermission(request, principal, "prompt_version", "*", manage, {
        resourceType: "prompt",
        resourceId: requiredString(data, "name"),
      });
      return true;
    }
    if (path === "/api/3.0/mlflow/prompts/aliases/set" || path === "/api/3.0/mlflow/prompts/aliases/delete"
      || path === "/api/3.0/mlflow/prompts/tags/set" || path === "/api/3.0/mlflow/prompts/tags/delete") {
      await this.requireNativeAuthPermission(request, principal, "prompt", requiredString(data, "name"), edit);
      return true;
    }
    if (path === "/api/3.0/mlflow/prompts/versions/tags/set" || path === "/api/3.0/mlflow/prompts/versions/tags/delete"
      || path === "/api/3.0/mlflow/prompts/model-config/set" || path === "/api/3.0/mlflow/prompts/model-config/delete") {
      await this.requireNativeAuthPermission(request, principal, "prompt_version", "*", edit, {
        resourceType: "prompt",
        resourceId: requiredString(data, "name"),
      });
      return true;
    }

    if (path === "/api/3.0/mlflow/scorers/register") {
      const experimentId = requiredString(data, "experiment_id");
      const name = requiredString(data, "name");
      const scorer = (await this.store.listScorers([experimentId])).find((item) => item.scorer_name === name);
      if (scorer === undefined) {
        await this.requireNativeAuthPermission(request, principal, "experiment", experimentId, edit);
      } else {
        await this.requireNativeAuthPermission(request, principal, "scorer_version", "*", edit, {
          resourceType: "scorer",
          resourceId: scorer.scorer_id,
        });
      }
      return true;
    }
    if (path === "/api/3.0/mlflow/scorers/list") return true;
    if (path === "/api/3.0/mlflow/scorers/online-configs") return true;
    if (path === "/api/3.0/mlflow/scorers/online-config") {
      const scorer = await this.store.getScorer(requiredString(data, "experiment_id"), requiredString(data, "name"));
      await this.requireNativeAuthPermission(request, principal, "scorer_version", "*", edit, {
        resourceType: "scorer",
        resourceId: scorer.scorer_id,
      });
      return true;
    }
    if (path === "/api/3.0/mlflow/scorers/versions") {
      const scorer = await this.store.getScorer(requiredString(data, "experiment_id"), requiredString(data, "name"));
      await this.requireNativeAuthPermission(request, principal, "scorer_version", "*", read, {
        resourceType: "scorer",
        resourceId: scorer.scorer_id,
      });
      return true;
    }
    if (path === "/api/3.0/mlflow/scorers/get" || path === "/api/3.0/mlflow/scorers/delete") {
      const scorer = await this.store.getScorer(
        requiredString(data, "experiment_id"),
        requiredString(data, "name"),
        optionalInteger(data, "version"),
      );
      if (path === "/api/3.0/mlflow/scorers/delete" && data.version === undefined) {
        await this.requireNativeAuthPermission(request, principal, "scorer", scorer.scorer_id, manage);
      } else {
        await this.requireNativeAuthPermission(request, principal, "scorer_version", "*",
          path === "/api/3.0/mlflow/scorers/get" ? read : manage, {
            resourceType: "scorer",
            resourceId: scorer.scorer_id,
          });
      }
      return true;
    }

    if (path === "/api/3.0/mlflow/datasets/create") {
      await this.requireNativeAuthPermission(request, principal, "workspace", "*", "USE");
      const experimentIds = data.experiment_ids === undefined ? ["0"] : stringArray(data.experiment_ids, "experiment_ids");
      for (const experimentId of experimentIds.length === 0 ? ["0"] : experimentIds) {
        await this.requireNativeAuthPermission(request, principal, "experiment", experimentId, read);
      }
      return true;
    }
    if (path === "/api/3.0/mlflow/datasets/search") return true;
    const evaluationDatasetPath = /^\/api\/3\.0\/mlflow\/datasets\/([^/]+)(?:\/(.*))?$/.exec(path);
    if (evaluationDatasetPath !== null) {
      const params = request.params as Record<string, string>;
      const datasetId = requiredPathParameter(params.dataset_id ?? evaluationDatasetPath[1], "dataset_id");
      const subpath = evaluationDatasetPath[2];
      const required = request.method === "GET" ? read
        : request.method === "DELETE" && subpath === undefined ? manage : edit;
      await this.requireNativeAuthDatasetPermission(request, principal, datasetId, required);
      if (subpath === "add-experiments" || subpath === "remove-experiments") {
        for (const experimentId of stringArray(data.experiment_ids, "experiment_ids", true)) {
          await this.requireNativeAuthPermission(request, principal, "experiment", experimentId, edit);
        }
      }
      return true;
    }

    if (path === "/api/3.0/mlflow/prompt-optimization/jobs") {
      const experimentId = requiredString(data, "experiment_id");
      await this.requireNativeAuthPermission(request, principal, "experiment", experimentId, edit);
      const config = record(data.config, "'config' must be an object.");
      const dataset = await this.requireNativeAuthDatasetPermission(request, principal, requiredString(config, "dataset_id"), read);
      if (!dataset.experiment_ids.includes(experimentId)) {
        throw invalidParameter("The evaluation dataset must be associated with the prompt optimization experiment.");
      }
      const promptName = promptNameFromOptimizationUri(requiredString(data, "source_prompt_uri"));
      await this.requireNativeAuthPermission(request, principal, "prompt_version", "*", edit, {
        resourceType: "prompt",
        resourceId: promptName,
      });
      return true;
    }
    if (path === "/api/3.0/mlflow/prompt-optimization/jobs/search") return true;
    const genericJobPath = /^\/api\/3\.0\/mlflow\/jobs\/(cancel\/)?([^/]+)$/.exec(path);
    if (genericJobPath !== null) {
      if (genericJobPath[2]!.startsWith("issue_")) {
        const job = await this.getIssueInvocationJob(genericJobPath[2]!);
        const permission = request.method === "GET" ? read : edit;
        await this.requireNativeAuthPermission(request, principal, "run", "*", permission, {
          resourceType: "experiment", resourceId: job.experimentId,
        });
        await this.requireNativeAuthTracePermission(request, principal, job.experimentId, read);
        return true;
      }
      if (genericJobPath[2]!.startsWith("score_")) {
        const job = await this.scorerInvocation.get(genericJobPath[2]!);
        const permission = request.method === "GET" ? read : edit;
        await this.requireNativeAuthPermission(request, principal, "experiment", job.experimentId, permission);
        await this.requireNativeAuthTracePermission(request, principal, job.experimentId, permission);
        await this.requireNativeAuthPermission(request, principal, "assessment", "*", permission, {
          resourceType: "trace", resourceId: "*",
          container: { resourceType: "experiment", resourceId: job.experimentId },
        });
        if (job.runId !== undefined) {
          await this.requireNativeAuthPermission(request, principal, "run", "*", permission, {
            resourceType: "experiment", resourceId: job.experimentId,
          });
        }
        return true;
      }
      const job = await this.promptOptimization.get(genericJobPath[2]!);
      await this.requireNativeAuthPromptOptimizationJobPermission(request, principal, job, request.method === "GET" ? read : edit);
      return true;
    }
    if (path === "/api/3.0/mlflow/scorer/invoke" && request.method === "POST") {
      const experimentId = requiredString(data, "experiment_id");
      const resolved = await this.resolveScorerInvocation(data);
      await this.requireNativeAuthPermission(request, principal, "experiment", experimentId, read);
      await this.requireNativeAuthTracePermission(request, principal, experimentId, read);
      if (optionalBoolean(data, "log_assessments") === true) {
        await this.requireNativeAuthPermission(request, principal, "assessment", "*", edit, {
          resourceType: "trace", resourceId: "*", container: { resourceType: "experiment", resourceId: experimentId },
        });
      }
      await this.requireNativeAuthInvocationDependencies(request, principal, resolved);
      return true;
    }
    if (path === "/api/3.0/mlflow/genai/evaluate/invoke" && request.method === "POST") {
      const experimentId = requiredString(data, "experiment_id");
      await this.requireNativeAuthPermission(request, principal, "run", "*", edit, {
        resourceType: "experiment", resourceId: experimentId,
      });
      await this.requireNativeAuthTracePermission(request, principal, experimentId, edit);
      await this.requireNativeAuthPermission(request, principal, "assessment", "*", edit, {
        resourceType: "trace", resourceId: "*", container: { resourceType: "experiment", resourceId: experimentId },
      });
      for (const resolved of await this.resolveEvaluationScorers(data)) {
        await this.requireNativeAuthInvocationDependencies(request, principal, resolved);
      }
      return true;
    }
    const promptOptimizationJobPath = /^\/api\/3\.0\/mlflow\/prompt-optimization\/jobs\/([^/]+)(?:\/(.*))?$/.exec(path);
    if (promptOptimizationJobPath !== null) {
      const params = request.params as Record<string, string>;
      const job = await this.promptOptimization.get(requiredPathParameter(params.job_id ?? promptOptimizationJobPath[1], "job_id"));
      const required = request.method === "GET" ? read
        : promptOptimizationJobPath[2] === undefined && request.method === "DELETE" ? manage : edit;
      await this.requireNativeAuthPromptOptimizationJobPermission(request, principal, job, required);
      return true;
    }

    if (path === "/v1/traces") {
      const experimentId = requiredHeader(request, "x-mlflow-experiment-id");
      const runId = optionalHeader(request, "x-mlflow-run-id");
      if (runId !== undefined) {
        const run = await this.store.getRun(runId);
        await this.requireNativeAuthPermission(request, principal, "run", "*", edit, {
          resourceType: "experiment",
          resourceId: run.info.experiment_id,
        });
        if (run.info.experiment_id !== experimentId) throw invalidParameter("The run must belong to the trace experiment.");
      }
      await this.requireNativeAuthTracePermission(request, principal, experimentId, edit);
      return true;
    }
    if (path === "/api/2.0/mlflow/traces" && request.method === "POST") {
      await this.requireNativeAuthTracePermission(request, principal, requiredString(data, "experiment_id"), edit);
      return true;
    }
    if (path === "/api/3.0/mlflow/traces" && request.method === "POST") {
      const trace = record(data.trace, "'trace' must be an object.");
      const info = record(trace.trace_info, "'trace.trace_info' must be an object.");
      const location = record(info.trace_location, "'trace_info.trace_location' must be an object.");
      const mlflowExperiment = record(location.mlflow_experiment, "'trace_info.trace_location.mlflow_experiment' must be an object.");
      const experimentId = requiredString(mlflowExperiment, "experiment_id");
      await this.requireNativeAuthTracePermission(request, principal, experimentId, edit);
      if (Array.isArray(info.assessments) && info.assessments.length > 0) {
        await this.requireNativeAuthPermission(request, principal, "assessment", "*", edit, {
          resourceType: "trace",
          resourceId: "*",
          container: { resourceType: "experiment", resourceId: experimentId },
        });
      }
      return true;
    }
    if (path === "/api/2.0/mlflow/traces" && request.method === "GET") return true;
    if (path === "/api/3.0/mlflow/traces/search" || path === "/api/3.0/mlflow/traces/calculate-filter-correlation"
      || path === "/api/3.0/mlflow/traces/metrics" || path === "/api/3.0/mlflow/traces/batchGet"
      || path === "/api/3.0/mlflow/traces/batchGetInfos") return true;
    if (path === "/api/2.0/mlflow/traces/link-to-run") {
      const run = await this.store.getRun(requiredString(data, "run_id"));
      await this.requireNativeAuthPermission(request, principal, "run", "*", edit, {
        resourceType: "experiment",
        resourceId: run.info.experiment_id,
      });
      for (const traceId of stringArray(data.trace_ids, "trace_ids")) {
        const traceInfo = await this.store.getTraceInfoV3(traceId);
        const experimentId = traceInfo.trace_location.mlflow_experiment.experiment_id;
        await this.requireNativeAuthTracePermission(request, principal, experimentId, edit);
        if (experimentId !== run.info.experiment_id) throw invalidParameter("Every linked trace must belong to the run experiment.");
      }
      return true;
    }
    if (path === "/api/2.0/mlflow/traces/link-prompts") {
      const traceId = requiredString(data, "trace_id");
      await this.requireNativeAuthTracePermission(request, principal, "", edit, traceId);
      if (!Array.isArray(data.prompt_versions)) throw invalidParameter("'prompt_versions' must be an array.");
      for (const value of data.prompt_versions) {
        const prompt = record(value, "Each prompt version must be an object.");
        await this.requireNativeAuthPermission(request, principal, "prompt_version", "*", read, {
          resourceType: "prompt",
          resourceId: requiredString(prompt, "name"),
        });
      }
      return true;
    }
    if (path === "/api/2.0/mlflow/traces/delete-traces" || path === "/api/3.0/mlflow/traces/delete-traces") {
      await this.requireNativeAuthTracePermission(request, principal, requiredString(data, "experiment_id"), manage);
      return true;
    }
    if (/^\/api\/2\.0\/mlflow\/traces\/[^/]+\/info$/.test(path)) {
      const params = request.params as Record<string, string>;
      await this.requireNativeAuthTracePermission(request, principal, "", read, requiredPathParameter(params.request_id, "request_id"));
      return true;
    }
    if (path === "/api/3.0/mlflow/traces/get") {
      await this.requireNativeAuthTracePermission(request, principal, "", read, requiredString(data, "trace_id"));
      return true;
    }
    if (/^\/api\/3\.0\/mlflow\/traces\/[^/]+(?:\/.*)?$/.test(path)) {
      const params = request.params as Record<string, string>;
      const traceId = requiredPathParameter(params.trace_id, "trace_id");
      if (path.includes("/assessments")) {
        const action = request.method === "GET" ? read : request.method === "DELETE" ? manage : edit;
        await this.requireNativeAuthAssessmentPermission(request, principal, traceId, action);
      } else {
        await this.requireNativeAuthTracePermission(
          request,
          principal,
          "",
          request.method === "GET" ? read : edit,
          traceId,
        );
      }
      return true;
    }
    if (/^\/api\/2\.0\/mlflow\/traces\/[^/]+(?:\/tags)?$/.test(path)) {
      const params = request.params as Record<string, string>;
      await this.requireNativeAuthTracePermission(
        request,
        principal,
        "",
        request.method === "GET" ? read : edit,
        requiredPathParameter(params.request_id, "request_id"),
      );
      return true;
    }

    if (path === "/api/2.0/mlflow/experiments/create") {
      const artifactLocation = optionalString(data, "artifact_location");
      await this.requireNativeAuthPermission(
        request,
        principal,
        "workspace",
        "*",
        artifactLocation === undefined ? "USE" : "MANAGE",
      );
      return true;
    }
    if (path === "/api/2.0/mlflow/experiments/search" || path === "/api/2.0/mlflow/experiments/search-datasets") return true;
    if (path === "/api/2.0/mlflow/experiments/get") {
      await this.requireNativeAuthPermission(request, principal, "experiment", requiredString(data, "experiment_id"), read);
      return true;
    }
    if (path === "/api/2.0/mlflow/experiments/get-by-name") {
      const experiment = await this.store.getExperimentByName(requiredString(data, "experiment_name"));
      await this.requireNativeAuthPermission(request, principal, "experiment", experiment.experiment_id, read);
      return true;
    }
    if (path === "/api/2.0/mlflow/experiments/update" || path === "/api/2.0/mlflow/experiments/set-experiment-tag" || path === "/api/2.0/mlflow/experiments/delete-experiment-tag") {
      await this.requireNativeAuthPermission(request, principal, "experiment", requiredString(data, "experiment_id"), edit);
      return true;
    }
    if (path === "/api/3.0/mlflow/issues/schedule/state" && request.method === "POST") {
      await this.requireNativeAuthPermission(request, principal, "experiment", requiredString(data, "experiment_id"), edit);
      return true;
    }
    if (path === "/api/2.0/mlflow/experiments/delete" || path === "/api/2.0/mlflow/experiments/restore") {
      await this.requireNativeAuthPermission(request, principal, "experiment", requiredString(data, "experiment_id"), manage);
      return true;
    }

    if (path === "/api/2.0/mlflow/runs/create") {
      await this.requireNativeAuthPermission(request, principal, "run", "*", edit, {
        resourceType: "experiment",
        resourceId: requiredString(data, "experiment_id"),
      });
      return true;
    }
    if (path === "/api/2.0/mlflow/runs/search") {
      return true;
    }
    if (path === "/api/2.0/mlflow/artifacts/list") {
      const run = await this.store.getRun(requiredRunIdentifier(data));
      await this.requireNativeAuthPermission(request, principal, "run", "*", read, {
        resourceType: "experiment",
        resourceId: run.info.experiment_id,
      });
      return true;
    }
    if (path === "/api/2.0/mlflow/artifacts/presigned-download-url") {
      const run = await this.store.getRun(requiredRunIdentifier(data));
      await this.requireNativeAuthPermission(request, principal, "run", "*", read, {
        resourceType: "experiment",
        resourceId: run.info.experiment_id,
      });
      return true;
    }
    if (path === "/api/2.0/mlflow/artifacts/presigned-upload-url") {
      const runId = optionalString(data, "run_id");
      const modelId = optionalString(data, "model_id");
      if ((runId === undefined) === (modelId === undefined)) {
        throw invalidParameter("Exactly one of 'run_id' and 'model_id' must be provided.");
      }
      if (runId !== undefined) {
        const run = await this.store.getRun(runId);
        await this.requireNativeAuthPermission(request, principal, "run", "*", edit, {
          resourceType: "experiment",
          resourceId: run.info.experiment_id,
        });
      } else if (modelId !== undefined) {
        const model = await this.store.getLoggedModel(modelId);
        await this.requireNativeAuthPermission(request, principal, "logged_model", "*", edit, {
          resourceType: "experiment",
          resourceId: model.info.experiment_id,
        });
      }
      return true;
    }
    if (path === "/api/2.0/mlflow/runs/get" || path === "/api/2.0/mlflow/runs/delete" || path === "/api/2.0/mlflow/runs/restore"
      || path === "/api/2.0/mlflow/runs/update" || path === "/api/2.0/mlflow/runs/log-metric"
      || path === "/api/2.0/mlflow/runs/log-parameter" || path === "/api/2.0/mlflow/runs/log-batch"
      || path === "/api/2.0/mlflow/runs/log-model" || path === "/api/2.0/mlflow/runs/set-tag"
      || path === "/api/2.0/mlflow/runs/delete-tag" || path === "/api/2.0/mlflow/runs/log-inputs"
      || path === "/api/2.0/mlflow/runs/outputs" || path === "/api/2.0/mlflow/metrics/get-history") {
      const runId = requiredRunIdentifier(data);
      const run = await this.store.getRun(runId);
      const operation = path === "/api/2.0/mlflow/runs/get" || path === "/api/2.0/mlflow/metrics/get-history" ? read
        : path === "/api/2.0/mlflow/runs/delete" || path === "/api/2.0/mlflow/runs/restore" ? manage
          : edit;
      await this.requireNativeAuthPermission(
        request,
        principal,
        "run",
        "*",
        operation,
        { resourceType: "experiment", resourceId: run.info.experiment_id },
      );
      return true;
    }
    if (path === "/api/2.0/mlflow/metrics/get-history-bulk"
      || path === "/api/2.0/mlflow/metrics/get-history-bulk-interval"
      || path === "/api/2.11/mlflow/metrics/get-history-bulk-interval") {
      const runIds = stringArray(data.run_id ?? data.run_ids, "run_id");
      for (const runId of runIds) {
        const run = await this.store.getRun(runId);
        await this.requireNativeAuthPermission(
          request,
          principal,
          "run",
          "*",
          read,
          { resourceType: "experiment", resourceId: run.info.experiment_id },
        );
      }
      return true;
    }

    if (path === "/api/2.0/mlflow/logged-models") {
      const experimentId = requiredString(data, "experiment_id");
      await this.requireNativeAuthPermission(request, principal, "logged_model", "*", edit, {
        resourceType: "experiment",
        resourceId: experimentId,
      });
      if (optionalString(data, "source_run_id") !== undefined) {
        await this.requireNativeAuthPermission(request, principal, "run", "*", read, {
          resourceType: "experiment",
          resourceId: experimentId,
        });
      }
      return true;
    }
    if (path === "/api/2.0/mlflow/logged-models/search") {
      return true;
    }
    const loggedModelPath = /^\/api\/2\.0\/mlflow\/logged-models\/([^/]+)(?:\/(.*))?$/.exec(path);
    if (loggedModelPath !== null) {
      const params = request.params as Record<string, string>;
      const modelId = requiredPathParameter(params.model_id ?? loggedModelPath[1], "model_id");
      const loggedModel = await this.store.getLoggedModel(modelId);
      const resourceAction = request.method === "GET" ? read : loggedModelPath[2] === undefined && request.method === "DELETE"
        ? manage : edit;
      await this.requireNativeAuthPermission(request, principal, "logged_model", "*", resourceAction, {
        resourceType: "experiment",
        resourceId: loggedModel.info.experiment_id,
      });
      return true;
    }

    if (path === "/api/2.0/mlflow/registered-models/create") {
      await this.requireNativeAuthPermission(request, principal, "workspace", "*", "USE");
      return true;
    }
    if (path === "/api/2.0/mlflow/registered-models/search") return true;
    if (path === "/api/2.0/mlflow/registered-models/get"
      || path === "/api/2.0/mlflow/registered-models/get-latest-versions") {
      await this.requireNativeAuthPermission(request, principal, "registered_model", requiredString(data, "name"), read);
      return true;
    }
    if (path === "/api/2.0/mlflow/registered-models/alias") {
      const name = requiredString(data, "name");
      await this.requireNativeAuthPermission(request, principal, "registered_model", name, read);
      await this.requireNativeAuthPermission(request, principal, "registered_model_version", "*",
        request.method === "GET" ? read : edit, {
        resourceType: "registered_model",
        resourceId: name,
      });
      return true;
    }
    if (path === "/api/2.0/mlflow/registered-models/update" || path === "/api/2.0/mlflow/registered-models/set-tag"
      || (path === "/api/2.0/mlflow/registered-models/delete-tag" && request.method === "DELETE")) {
      await this.requireNativeAuthPermission(request, principal, "registered_model", requiredString(data, "name"), edit);
      return true;
    }
    if (path === "/api/2.0/mlflow/model-versions/create") {
      const name = requiredString(data, "name");
      await this.requireNativeAuthPermission(request, principal, "registered_model_version", "*", edit, {
        resourceType: "registered_model",
        resourceId: name,
      });

      const source = requiredString(data, "source");
      const runIds = new Set<string>();
      const modelIds = new Set<string>();
      const requestedRunId = optionalString(data, "run_id");
      const requestedModelId = optionalString(data, "model_id");
      if (requestedRunId !== undefined) runIds.add(requestedRunId);
      if (requestedModelId !== undefined) modelIds.add(requestedModelId);
      const runsSource = /^runs:\/([^/]+)(?:\/|$)/.exec(source);
      if (runsSource !== null) {
        try {
          runIds.add(decodeURIComponent(runsSource[1]!));
        } catch {
          throw invalidParameter("Model version source contains an invalid encoded run ID.");
        }
      }
      const modelAliasSource = /^models:\/([^/@]+)@([^/]+)$/.exec(source);
      const modelsSource = /^models:\/([^/]+)(?:\/([^/]+))?$/.exec(source);
      if (modelsSource?.[2] === undefined && /^m-[a-f\d]{32}$/i.test(modelsSource?.[1] ?? "")) {
        modelIds.add(modelsSource![1]!);
      } else if (modelAliasSource !== null || modelsSource?.[2] !== undefined) {
        let sourceModelName: string;
        try {
          sourceModelName = decodeURIComponent(modelAliasSource?.[1] ?? modelsSource![1]!);
        } catch {
          throw invalidParameter("Model version source contains an invalid encoded model name.");
        }
        const selector = modelAliasSource?.[2] ?? modelsSource?.[2];
        if (modelAliasSource !== null || (selector !== undefined && !/^\d+$/.test(selector))) {
          await this.requireNativeAuthPermission(request, principal, "registered_model", sourceModelName, read);
        }
        await this.requireNativeAuthPermission(request, principal, "registered_model_version", "*", read, {
          resourceType: "registered_model",
          resourceId: sourceModelName,
        });
      }
      for (const sourceRunId of runIds) {
        const run = await this.store.getRun(sourceRunId);
        await this.requireNativeAuthPermission(request, principal, "run", "*", read, {
          resourceType: "experiment",
          resourceId: run.info.experiment_id,
        });
      }
      for (const sourceModelId of modelIds) {
        const model = await this.store.getLoggedModel(sourceModelId);
        await this.requireNativeAuthPermission(request, principal, "logged_model", "*", read, {
          resourceType: "experiment",
          resourceId: model.info.experiment_id,
        });
      }
      return true;
    }
    if (path === "/api/2.0/mlflow/registered-models/rename" || path === "/api/2.0/mlflow/registered-models/delete") {
      await this.requireNativeAuthPermission(request, principal, "registered_model", requiredString(data, "name"), manage);
      return true;
    }
    if (path === "/api/2.0/mlflow/model-versions/set-tag"
      || (path === "/api/2.0/mlflow/model-versions/delete-tag" && request.method === "DELETE")) {
      const name = requiredString(data, "name");
      await this.requireNativeAuthPermission(request, principal, "registered_model", name, read);
      await this.requireNativeAuthPermission(request, principal, "registered_model_version", "*", edit, {
        resourceType: "registered_model",
        resourceId: name,
      });
      return true;
    }
    if (path === "/api/2.0/mlflow/model-versions/get" || path === "/api/2.0/mlflow/model-versions/get-download-uri") {
      await this.requireNativeAuthPermission(
        request,
        principal,
        "registered_model_version",
        "*",
        read,
        { resourceType: "registered_model", resourceId: requiredString(data, "name") },
      );
      return true;
    }
    if (path === "/api/2.0/mlflow/model-versions/update" || path === "/api/2.0/mlflow/model-versions/transition-stage") {
      const name = requiredString(data, "name");
      await this.requireNativeAuthPermission(request, principal, "registered_model", name, read);
      await this.requireNativeAuthPermission(request, principal, "registered_model_version", "*", edit, {
        resourceType: "registered_model",
        resourceId: name,
      });
      return true;
    }
    if (path === "/api/2.0/mlflow/model-versions/search") return true;
    if (path === "/api/2.0/mlflow/model-versions/delete") {
      await this.requireNativeAuthPermission(
        request,
        principal,
        "registered_model_version",
        "*",
        manage,
        { resourceType: "registered_model", resourceId: requiredString(data, "name") },
      );
      return true;
    }
    const unscopedResourceType = nativeAuthFallbackResourceType(path);
    if (unscopedResourceType !== undefined) {
      const grants = await this.requireNativeAuthStore().listUserPermissions(principal.username, workspace);
      if (grants.some((grant) => grant.resource_type === unscopedResourceType
        && grant.resource_pattern !== "*"
        && grant.permission === "DENY")) {
        throw new MlflowServiceError(
          "PERMISSION_DENIED",
          403,
          `Resource-specific ${unscopedResourceType} permissions require a resource-scoped endpoint check.`,
        );
      }
      const parentResourceType = nativeAuthParentResourceType(unscopedResourceType);
      if (parentResourceType !== undefined) {
        if (grants.some((grant) => grant.resource_type === parentResourceType
          && grant.resource_pattern !== "*"
          && grant.permission === "DENY")) {
          throw new MlflowServiceError("PERMISSION_DENIED", 403, `Resource-specific ${parentResourceType} permissions require a container-scoped endpoint check.`);
        }
        await this.requireNativeAuthPermission(request, principal, parentResourceType, "*", read);
      }
      await this.requireNativeAuthPermission(request, principal, unscopedResourceType, "*", read);
      return isReadOnlyWorkspaceRequest(request.method, requestPath);
    }
    return false;
  }

  private async authorizeNativeAuthGatewayResourceRequest(
    request: FastifyRequest,
    principal: Extract<MlflowRequestPrincipal, { kind: "native-user" }>,
    path: string,
    data: Record<string, unknown>,
    read: MlflowAuthPermission,
    edit: MlflowAuthPermission,
    manage: MlflowAuthPermission,
  ): Promise<boolean> {
    const root = "/api/3.0/mlflow/gateway";
    if (["supported-providers", "supported-models", "provider-config", "secrets/config"]
      .some((suffix) => path === `${root}/${suffix}`)) return true;
    if (path === `${root}/secrets/create`) {
      await this.requireNativeAuthPermission(request, principal, "workspace", "*", "USE");
      await this.requireNativeAuthPermission(request, principal, "gateway_secret", "*", read);
      return true;
    }
    if (path === `${root}/secrets/get`) {
      const secret = await this.gateway.getSecret(optionalString(data, "secret_id"), optionalString(data, "secret_name"));
      await this.requireNativeAuthPermission(request, principal, "gateway_secret", secret.secret_id, read);
      return true;
    }
    if (path === `${root}/secrets/list`) return true;
    if (path === `${root}/secrets/update` || path === `${root}/secrets/delete`) {
      const secretId = requiredString(data, "secret_id");
      await this.requireNativeAuthPermission(
        request,
        principal,
        "gateway_secret",
        secretId,
        path.endsWith("/delete") ? manage : edit,
      );
      return true;
    }

    if (path === `${root}/model-definitions/create`) {
      await this.requireNativeAuthPermission(request, principal, "workspace", "*", "USE");
      await this.requireNativeAuthPermission(request, principal, "gateway_model_definition", "*", read);
      await this.requireNativeAuthPermission(request, principal, "gateway_secret", requiredString(data, "secret_id"), "USE");
      return true;
    }
    if (path === `${root}/model-definitions/get`) {
      await this.requireNativeAuthGatewayModelDefinitionPermission(
        request,
        principal,
        requiredString(data, "model_definition_id"),
        read,
      );
      return true;
    }
    if (path === `${root}/model-definitions/list`) {
      const secretId = optionalString(data, "secret_id");
      if (secretId !== undefined) await this.requireNativeAuthPermission(request, principal, "gateway_secret", secretId, read);
      return true;
    }
    if (path === `${root}/model-definitions/update`) {
      const modelDefinitionId = requiredString(data, "model_definition_id");
      await this.requireNativeAuthGatewayModelDefinitionPermission(request, principal, modelDefinitionId, edit);
      const secretId = optionalString(data, "secret_id");
      if (secretId !== undefined) await this.requireNativeAuthPermission(request, principal, "gateway_secret", secretId, "USE");
      return true;
    }
    if (path === `${root}/model-definitions/delete`) {
      await this.requireNativeAuthPermission(request, principal, "gateway_model_definition", requiredString(data, "model_definition_id"), manage);
      return true;
    }

    if (path === `${root}/endpoints/create`) {
      await this.requireNativeAuthPermission(request, principal, "workspace", "*", "USE");
      await this.requireNativeAuthPermission(request, principal, "gateway_endpoint", "*", read);
      await this.requireNativeAuthGatewayModelConfigs(request, principal, gatewayModelConfigs(data.model_configs));
      const experimentId = optionalString(data, "experiment_id");
      if (experimentId !== undefined) await this.requireNativeAuthPermission(request, principal, "experiment", experimentId, edit);
      return true;
    }
    if (path === `${root}/endpoints/get`) {
      await this.requireNativeAuthGatewayEndpoint(
        request,
        principal,
        optionalString(data, "endpoint_id"),
        optionalString(data, "name"),
        read,
        true,
      );
      return true;
    }
    if (path === `${root}/endpoints/list`) {
      const secretId = optionalString(data, "secret_id");
      if (secretId !== undefined) await this.requireNativeAuthPermission(request, principal, "gateway_secret", secretId, read);
      return true;
    }
    if (path === `${root}/endpoints/update`) {
      const endpointId = requiredString(data, "endpoint_id");
      await this.requireNativeAuthGatewayEndpoint(request, principal, endpointId, undefined, edit, true);
      if (data.model_configs !== undefined) {
        await this.requireNativeAuthGatewayModelConfigs(request, principal, gatewayModelConfigs(data.model_configs));
      }
      const experimentId = optionalString(data, "experiment_id");
      if (experimentId !== undefined) await this.requireNativeAuthPermission(request, principal, "experiment", experimentId, edit);
      return true;
    }
    if (path === `${root}/endpoints/delete`) {
      await this.requireNativeAuthGatewayEndpoint(request, principal, requiredString(data, "endpoint_id"), undefined, manage);
      return true;
    }

    if (path === `${root}/endpoints/bindings/create`) {
      await this.requireNativeAuthGatewayEndpoint(request, principal, requiredString(data, "endpoint_id"), undefined, edit);
      const resourceType = requiredString(data, "resource_type");
      const resourceId = requiredString(data, "resource_id");
      if (resourceType === "scorer") {
        await this.requireNativeAuthPermission(request, principal, "scorer", resourceId, "USE");
      }
      return true;
    }
    if (path === `${root}/endpoints/bindings/delete`) {
      await this.requireNativeAuthGatewayEndpoint(request, principal, requiredString(data, "endpoint_id"), undefined, edit);
      return true;
    }
    if (path === `${root}/endpoints/bindings/list`) {
      await this.requireNativeAuthGatewayEndpoint(request, principal, requiredString(data, "endpoint_id"), undefined, read);
      return true;
    }
    if (path === `${root}/endpoints/models/attach`) {
      await this.requireNativeAuthGatewayEndpoint(request, principal, requiredString(data, "endpoint_id"), undefined, edit);
      const modelConfig = gatewayModelConfig(data.model_config);
      await this.requireNativeAuthGatewayModelDefinitionPermission(request, principal, modelConfig.model_definition_id, "USE");
      return true;
    }
    if (path === `${root}/endpoints/models/detach`) {
      await this.requireNativeAuthGatewayEndpoint(request, principal, requiredString(data, "endpoint_id"), undefined, edit);
      await this.requireNativeAuthGatewayModelDefinitionPermission(request, principal, requiredString(data, "model_definition_id"), read);
      return true;
    }
    if (path === `${root}/endpoints/set-tag` || path === `${root}/endpoints/delete-tag`) {
      await this.requireNativeAuthGatewayEndpoint(request, principal, requiredString(data, "endpoint_id"), undefined, edit);
      return true;
    }

    if (path === `${root}/budgets/create`) {
      await this.requireNativeAuthPermission(request, principal, "workspace", "*", "USE");
      await this.requireNativeAuthPermission(request, principal, "gateway_budget_policy", "*", read);
      if (requiredString(data, "target_scope") === "ENDPOINT") {
        const endpointId = requiredString(data, "target_value");
        await this.requireNativeAuthGatewayEndpoint(request, principal, endpointId, undefined, edit);
      }
      return true;
    }
    if (path === `${root}/budgets/get`) {
      await this.requireNativeAuthPermission(request, principal, "gateway_budget_policy", requiredString(data, "budget_policy_id"), read);
      return true;
    }
    if (path === `${root}/budgets/list` || path === `${root}/budgets/windows`) return true;
    if (path === `${root}/budgets/update`) {
      const policy = await this.gatewayBudgets.getPolicy(requiredString(data, "budget_policy_id"));
      await this.requireNativeAuthPermission(request, principal, "gateway_budget_policy", policy.budget_policy_id, edit);
      const scope = optionalString(data, "target_scope") ?? policy.target_scope;
      const targetValue = data.target_value === null ? undefined : optionalString(data, "target_value") ?? policy.target_value;
      if (scope === "ENDPOINT" && targetValue !== undefined) {
        await this.requireNativeAuthGatewayEndpoint(request, principal, targetValue, undefined, edit);
      }
      return true;
    }
    if (path === `${root}/budgets/delete`) {
      await this.requireNativeAuthPermission(request, principal, "gateway_budget_policy", requiredString(data, "budget_policy_id"), manage);
      return true;
    }

    if (path === `${root}/guardrails/create`) {
      await this.requireNativeAuthPermission(request, principal, "workspace", "*", "USE");
      await this.requireNativeAuthPermission(request, principal, "gateway_guardrail", "*", read);
      const scorer = await this.requireNativeAuthGatewayScorerVersionPermission(
        request,
        principal,
        requiredString(data, "scorer_id"),
        requiredInteger(data, "scorer_version"),
        "USE",
      );
      const stage = requiredString(data, "stage") as MlflowGatewayGuardrailStage;
      const judge = parseGatewayInstructionJudge(scorer, stage);
      await this.requireNativeAuthGatewayEndpoint(request, principal, undefined, gatewayJudgeEndpointName(judge.model), "USE");
      const actionEndpointId = optionalString(data, "action_endpoint_id");
      if (actionEndpointId !== undefined) await this.requireNativeAuthGatewayEndpointReference(request, principal, actionEndpointId, "USE");
      return true;
    }
    if (path === `${root}/guardrails/get`) {
      await this.requireNativeAuthGatewayGuardrail(request, principal, requiredString(data, "guardrail_id"), read);
      return true;
    }
    if (path === `${root}/guardrails/list`) return true;
    if (path === `${root}/guardrails/delete`) {
      await this.requireNativeAuthPermission(request, principal, "gateway_guardrail", requiredString(data, "guardrail_id"), manage);
      return true;
    }
    if (path === `${root}/guardrails/add-to-endpoint`) {
      await this.requireNativeAuthGatewayEndpoint(request, principal, requiredString(data, "endpoint_id"), undefined, edit);
      await this.requireNativeAuthGatewayGuardrail(request, principal, requiredString(data, "guardrail_id"), "USE");
      return true;
    }
    if (path === `${root}/guardrails/remove-from-endpoint` || path === `${root}/guardrails/update-config`) {
      await this.requireNativeAuthGatewayEndpoint(request, principal, requiredString(data, "endpoint_id"), undefined, edit);
      await this.requireNativeAuthGatewayGuardrail(request, principal, requiredString(data, "guardrail_id"), read);
      return true;
    }
    if (path === `${root}/guardrails/list-for-endpoint`) {
      await this.requireNativeAuthGatewayEndpoint(request, principal, requiredString(data, "endpoint_id"), undefined, read);
      return true;
    }
    return false;
  }

  private async checkTaggedIssuePrincipal(
    runtime: MlflowWorkspaceRuntime, principal: unknown, experimentId: string, schedule: TaggedIssueSchedule,
  ): Promise<void> {
    if (this.auth === undefined && this.nativeAuthStore === undefined) return;
    const denied = () => new MlflowServiceError("PERMISSION_DENIED", 403, "The schedule owner cannot use these resources.");
    if (typeof principal !== "object" || principal === null) throw denied();
    const actor = principal as Record<string, unknown>;
    if (actor.kind === "server" && this.auth !== undefined) return;
    if (actor.kind === "workspace" && typeof actor.tokenId === "string" && actor.workspaceName === runtime.name) {
      const token = (await this.defaultStore.listWorkspaceAccessTokens(runtime.name)).find((item) => item.token_id === actor.tokenId);
      if (token !== undefined && token.role !== "viewer") return;
      throw denied();
    }
    if (actor.kind !== "native-user" || typeof actor.username !== "string" || this.nativeAuthStore === undefined) throw denied();
    const experiment = { resourceType: "experiment", resourceId: experimentId };
    const requirements: Array<[string, string, MlflowAuthPermission, NativeAuthResourceContainer?]> = [
      ["experiment", experimentId, "EDIT"], ["run", "*", "EDIT", experiment],
      ["trace", "*", "READ", experiment],
      ["assessment", "*", "EDIT", { resourceType: "trace", resourceId: "*", container: experiment }],
    ];
    if (schedule.model !== undefined) {
      if ("endpointName" in schedule.model) {
        const endpoint = await runtime.gateway.getEndpoint(undefined, schedule.model.endpointName);
        requirements.push(["gateway_endpoint", endpoint.endpoint_id, "USE"]);
      } else if (schedule.model.secretId !== undefined) {
        const secret = await runtime.gateway.getSecret(schedule.model.secretId);
        requirements.push(["gateway_secret", secret.secret_id, "USE"]);
      }
    }
    for (const [type, id, required, container] of requirements) {
      const permission = await this.resolveNativeAuthPermission(actor.username, runtime.name, type, id, container, this.workspacesEnabled);
      if (!authPermissionSatisfies(permission, required)) throw denied();
    }
  }

  private async authorizeTaggedIssueSchedule(
    runtime: MlflowWorkspaceRuntime, experimentId: string, raw: string, schedule: TaggedIssueSchedule, expectedFingerprint: string,
  ): Promise<string | undefined> {
    if (runtime.closing) throw new MlflowServiceError("INVALID_STATE", 409, "The workspace is being updated.");
    const experiment = await runtime.store.getExperiment(experimentId);
    const fingerprint = issueScheduleFingerprint(raw, experimentTag(experiment, issueScheduleFilterTag),
      experimentTag(experiment, issueSchedulePrioritiesTag));
    if (experiment.lifecycle_stage !== "active" || experimentTag(experiment, issueScheduleTag) !== raw || fingerprint !== expectedFingerprint) {
      throw new MlflowServiceError("INVALID_STATE", 409, "The issue schedule has changed.");
    }
    if (this.auth === undefined && this.nativeAuthStore === undefined) return undefined;
    const stored = await runtime.store.getIssueScheduleAuthorization(experimentId, fingerprint);
    let principal: unknown;
    try { principal = stored === undefined ? undefined : JSON.parse(stored); } catch { principal = undefined; }
    await this.checkTaggedIssuePrincipal(runtime, principal, experimentId, schedule);
    const actor = principal as { kind?: unknown; username?: unknown };
    return actor.kind === "native-user" && typeof actor.username === "string" ? actor.username : undefined;
  }

  private async recordTaggedIssueScheduleAuthorization(
    request: FastifyRequest, experimentId: string, raw: string, schedule: TaggedIssueSchedule,
    change?: { key: string; value?: string },
  ): Promise<void> {
    if (this.auth === undefined && this.nativeAuthStore === undefined) return;
    const runtime = this.workspaceContext.getStore() ?? this.defaultRuntime;
    const principal = this.requestPrincipals.get(request);
    await this.checkTaggedIssuePrincipal(runtime, principal, experimentId, schedule);
    const experiment = await runtime.store.getExperiment(experimentId);
    const filters = change?.key === issueScheduleFilterTag ? change.value : experimentTag(experiment, issueScheduleFilterTag);
    const priorities = change?.key === issueSchedulePrioritiesTag ? change.value : experimentTag(experiment, issueSchedulePrioritiesTag);
    const saved = principal?.kind === "native-user" ? { kind: principal.kind, username: principal.username }
      : principal?.kind === "workspace" ? { kind: principal.kind, tokenId: principal.tokenId, workspaceName: principal.workspaceName }
      : { kind: "server" };
    await runtime.store.setIssueScheduleAuthorization(experimentId, issueScheduleFingerprint(raw, filters, priorities), JSON.stringify(saved));
  }

  private async authorizeIssueScheduleTagChange(
    request: FastifyRequest, experimentId: string, key: string, value?: string,
  ): Promise<void> {
    if (this.auth === undefined && this.nativeAuthStore === undefined) return;
    if (key === issueScheduleStateTag || key === issueCheckpointTag) {
      const principal = this.requestPrincipals.get(request);
      if (principal?.kind === "native-user" && !principal.isAdmin || principal?.kind === "workspace" && principal.role !== "admin") {
        throw new MlflowServiceError("PERMISSION_DENIED", 403, "Schedule state is managed by the server.");
      }
      return;
    }
    if (![issueScheduleTag, issueScheduleFilterTag, issueSchedulePrioritiesTag].includes(key)) return;
    const runtime = this.workspaceContext.getStore() ?? this.defaultRuntime;
    const experiment = await runtime.store.getExperiment(experimentId);
    const raw = key === issueScheduleTag ? value : experimentTag(experiment, issueScheduleTag);
    const schedule = parseTaggedIssueSchedule(raw);
    if (raw !== undefined && schedule !== undefined) {
      await this.recordTaggedIssueScheduleAuthorization(request, experimentId, raw, schedule, { key, ...(value === undefined ? {} : { value }) });
    }
  }

  private async createConfiguredIssueDetector(
    runtime: MlflowWorkspaceRuntime, provider: string, model: string | undefined, secret: string | undefined,
    endpoint: string | undefined, categories: string[], instructions?: string, userId?: string,
    authorize?: () => Promise<string | undefined>,
  ): Promise<MlflowIssueDetector> {
    if (endpoint) await runtime.gateway.resolveEndpointReference(endpoint);
    const direct = endpoint ? undefined : await runtime.gateway.resolveDirectProvider(provider, model!, secret);
    const detector = createMlflowGatewayIssueDetector({
      categories, ...(instructions === undefined ? {} : { instructions }),
      client: {
        invokeGateway: async <T = unknown>(_name: string, payload: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<T> => {
          const currentUserId = authorize === undefined ? userId : await authorize();
          if (endpoint) {
            return await this.workspaceContext.run(runtime, () => this.invokeGatewayGuardrailEndpoint(endpoint, payload,
              currentUserId === undefined ? {} : { "x-mlflow-user": currentUserId }, new Set(), options?.signal)) as T;
          }
          const response = await invokeMlflowGateway(direct!, { kind: "chat", style: "mlflow", payload, headers: {} }, {
            allowPrivateTargets: this.allowPrivateGatewayTargets, allowedSchemes: this.gatewayApiBaseAllowedSchemes,
            ...(options?.signal === undefined ? {} : { signal: options.signal }),
          });
          const bytes = await readGatewayBody(response.body, 32 * 1024 * 1024);
          if (response.statusCode >= 400) throw new MlflowServiceError("INTERNAL_ERROR", 502, "The issue detection provider request failed.");
          return JSON.parse(bytes.toString("utf8")) as T;
        },
      },
    });
    return async (context) => {
      const findings = new Map<string, MlflowIssueFinding>();
      for (let offset = 0; offset < context.traces.length; offset += 100) {
        if (context.signal.aborted) break;
        const batch = await detector({ ...context, traces: context.traces.slice(offset, offset + 100) });
        for (const finding of batch) {
          const key = finding.existingIssueId ?? finding.name;
          const previous = findings.get(key);
          if (previous === undefined) findings.set(key, finding);
          else previous.traceIds = [...new Set([...previous.traceIds, ...finding.traceIds])];
        }
      }
      return [...findings.values()].slice(0, 100);
    };
  }

  private async getIssueInvocationJob(id: string): Promise<{ experimentId: string; runId: string; job: MlflowJob }> {
    const runId = id.slice("issue_".length);
    const detection = await this.issueDetection.get(runId);
    const run = await this.store.getRun(runId);
    const tags = new Map(run.data.tags.map((tag) => [tag.key, tag.value]));
    if (tags.get("mlflow.issueDetection.jobId") !== id) throw missingResource("Job", id);
    const statuses = { running: "RUNNING", succeeded: "SUCCEEDED", failed: "FAILED", canceled: "CANCELED" } as const;
    const count = (key: string): number => Number(tags.get(key) ?? 0) || 0;
    const total = count("total_traces");
    const analyzed = count("total_traces_analyzed");
    return { experimentId: detection.experiment_id, runId, job: {
      status: statuses[detection.status],
      result: detection.status === "succeeded" ? {
        summary: `Detected ${count("issue_count")} issues across ${analyzed} traces.`,
        issues: count("issue_count"), new_issue_count: count("new_issue_count"),
        total_traces_analyzed: analyzed, total_cost_usd: null,
      } : null,
      error_message: detection.error_message ?? null, status_details: null, status_message: null,
      progress: { completed: analyzed, total, unit: "traces" }, progress_updated_at: detection.end_time ?? detection.start_time,
    } };
  }

  private async resolveScorerInvocation(data: Record<string, unknown>): Promise<ResolvedScorerInvocation> {
    const experimentId = requiredString(data, "experiment_id");
    const serialized = requiredString(data, "serialized_scorer");
    if (serialized.length > 1_000_000) throw invalidParameter("The serialized scorer is too large.");
    let payload: Record<string, unknown>;
    try {
      payload = record(JSON.parse(serialized) as unknown, "The serialized scorer must be a JSON object.");
    } catch {
      throw invalidParameter("The serialized scorer must be a JSON object.");
    }
    const name = optionalString(data, "scorer_name");
    const hasVersion = data.scorer_version !== undefined && data.scorer_version !== null;
    if ((name !== undefined) !== hasVersion) throw invalidParameter("scorer_name and scorer_version must be specified together.");
    if (name !== undefined) {
      const version = requiredPositiveInteger(data.scorer_version, "scorer_version");
      const scorer = await this.store.getScorer(experimentId, name, version);
      if (scorer.scorer_name !== name) throw missingResource("Scorer", name);
      return { scorer, configured: this.onlineScoring.getScorer(experimentId, name) };
    }
    const scorerName = requiredString(payload, "name");
    return {
      scorer: { experiment_id: experimentId, scorer_name: scorerName, scorer_version: 0,
        serialized_scorer: serialized, creation_time: 0, scorer_id: "inline" },
      configured: undefined,
    };
  }

  private async resolveEvaluationScorers(data: Record<string, unknown>): Promise<ResolvedScorerInvocation[]> {
    const experimentId = requiredString(data, "experiment_id");
    const serialized = stringArray(data.serialized_scorers, "serialized_scorers");
    if (serialized.length === 0 || serialized.length > 100) {
      throw invalidParameter("serialized_scorers must contain between 1 and 100 scorers.");
    }
    const versions = data.scorer_versions == null ? serialized.map(() => null) : data.scorer_versions;
    if (!Array.isArray(versions) || versions.length !== serialized.length) {
      throw invalidParameter("scorer_versions must have the same length as serialized_scorers.");
    }
    const resolved: ResolvedScorerInvocation[] = [];
    const names = new Set<string>();
    for (const [index, value] of serialized.entries()) {
      const version: unknown = versions[index];
      let name: string | undefined;
      if (version !== null) {
        if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
          throw invalidParameter("Each scorer version must be a positive integer or null.");
        }
        try {
          name = requiredString(record(JSON.parse(value) as unknown, "Invalid serialized scorer."), "name");
        } catch {
          throw invalidParameter("A registered scorer must contain a valid name.");
        }
      }
      const item = await this.resolveScorerInvocation({
        experiment_id: experimentId, serialized_scorer: value,
        ...(name === undefined ? {} : { scorer_name: name, scorer_version: version }),
      });
      if (names.has(item.scorer.scorer_name)) throw invalidParameter("Scorer names must be unique within an evaluation.");
      names.add(item.scorer.scorer_name);
      resolved.push(item);
    }
    return resolved;
  }

  private async requireNativeAuthInvocationDependencies(
    request: FastifyRequest,
    principal: Extract<MlflowRequestPrincipal, { kind: "native-user" }>,
    resolved: ResolvedScorerInvocation,
  ): Promise<void> {
    if (resolved.scorer.scorer_id !== "inline") {
      await this.requireNativeAuthPermission(request, principal, "scorer_version", "*", "READ", {
        resourceType: "scorer", resourceId: resolved.scorer.scorer_id,
      });
    }
    if (resolved.configured === undefined) {
      const judge = parseGatewayInstructionJudge(resolved.scorer, undefined, "evaluation");
      await this.requireNativeAuthGatewayEndpoint(request, principal, undefined, gatewayJudgeEndpointName(judge.model), "USE");
    }
  }

  private async requireNativeAuthPermission(
    _request: FastifyRequest,
    principal: Extract<MlflowRequestPrincipal, { kind: "native-user" }>,
    resourceType: string,
    resourceId: string,
    required: MlflowAuthPermission,
    container?: NativeAuthResourceContainer,
  ): Promise<void> {
    const workspace = this.workspaceContext.getStore()?.name ?? "default";
    const membershipRequired = this.workspacesEnabled;
    const permission = await this.resolveNativeAuthPermission(
      principal.username,
      workspace,
      resourceType,
      resourceId,
      container,
      membershipRequired,
    );
    if (!authPermissionSatisfies(permission, required)) {
      throw new MlflowServiceError("PERMISSION_DENIED", 403, `${required} permission is required for '${resourceType}:${resourceId}'.`);
    }
  }

  private async resolveNativeAuthPermission(
    username: string,
    workspace: string,
    resourceType: string,
    resourceId: string,
    container: NativeAuthResourceContainer | undefined,
    membershipRequired: boolean,
  ): Promise<MlflowAuthPermission | "NO_PERMISSIONS"> {
    const store = this.requireNativeAuthStore();
    let containerPermission: MlflowAuthPermission | "NO_PERMISSIONS" | undefined;
    if (container !== undefined) {
      containerPermission = await this.resolveNativeAuthPermission(
        username,
        workspace,
        container.resourceType,
        container.resourceId,
        container.container,
        membershipRequired,
      );
      if (!authPermissionSatisfies(containerPermission, "READ")) {
        throw new MlflowServiceError(
          "PERMISSION_DENIED",
          403,
          `READ permission is required for '${container.resourceType}:${container.resourceId}'.`,
        );
      }
    }
    const ownPermission = (await store.resolvePermission(
      username,
      workspace,
      resourceType,
      resourceId,
      container === undefined ? "READ" : "NO_PERMISSIONS",
      membershipRequired,
    )).permission;
    if (ownPermission !== "NO_PERMISSIONS" || containerPermission === undefined) return ownPermission;
    return containerPermission;
  }

  private async requireNativeAuthTracePermission(
    request: FastifyRequest,
    principal: Extract<MlflowRequestPrincipal, { kind: "native-user" }>,
    experimentId: string,
    required: MlflowAuthPermission,
    traceId?: string,
  ): Promise<void> {
    const targetExperimentId = traceId === undefined
      ? experimentId
      : (await this.store.getTraceInfoV3(traceId)).trace_location.mlflow_experiment.experiment_id;
    await this.requireNativeAuthPermission(request, principal, "trace", "*", required, {
      resourceType: "experiment",
      resourceId: targetExperimentId,
    });
  }

  private async requireNativeAuthAssessmentPermission(
    request: FastifyRequest,
    principal: Extract<MlflowRequestPrincipal, { kind: "native-user" }>,
    traceId: string,
    required: MlflowAuthPermission,
  ): Promise<void> {
    const traceInfo = await this.store.getTraceInfoV3(traceId);
    await this.requireNativeAuthPermission(request, principal, "assessment", "*", required, {
      resourceType: "trace",
      resourceId: "*",
      container: {
        resourceType: "experiment",
        resourceId: traceInfo.trace_location.mlflow_experiment.experiment_id,
      },
    });
  }

  private async requireNativeAuthSkillPermission(
    request: FastifyRequest,
    principal: Extract<MlflowRequestPrincipal, { kind: "native-user" }>,
    name: string,
    organization: string,
    required: MlflowAuthPermission,
  ): Promise<void> {
    await this.requireNativeAuthPermission(
      request,
      principal,
      "skill",
      nativeAuthSkillResourceId(name, organization),
      required,
    );
  }

  private async requireNativeAuthSkillWrite(
    request: FastifyRequest,
    principal: Extract<MlflowRequestPrincipal, { kind: "native-user" }>,
    name: string,
    organization: string,
  ): Promise<void> {
    try {
      await this.store.getSkill(name, organization);
    } catch (error) {
      if (!(error instanceof MlflowServiceError) || error.errorCode !== "RESOURCE_DOES_NOT_EXIST") throw error;
      await this.requireNativeAuthPermission(request, principal, "workspace", "*", "USE");
      await this.requireNativeAuthSkillPermission(request, principal, name, organization, "READ");
      return;
    }
    await this.requireNativeAuthSkillPermission(request, principal, name, organization, "EDIT");
  }

  private async requireNativeAuthGatewayEndpoint(
    request: FastifyRequest,
    principal: Extract<MlflowRequestPrincipal, { kind: "native-user" }>,
    endpointId: string | undefined,
    endpointName: string | undefined,
    required: MlflowAuthPermission,
    includeModelDefinitions = false,
  ): Promise<MlflowGatewayEndpoint> {
    const endpoint = await this.gateway.getEndpoint(endpointId, endpointName);
    await this.requireNativeAuthPermission(request, principal, "gateway_endpoint", endpoint.endpoint_id, required);
    if (includeModelDefinitions) {
      for (const mapping of endpoint.model_mappings) {
        await this.requireNativeAuthGatewayModelDefinitionPermission(request, principal, mapping.model_definition_id, "READ");
      }
    }
    return endpoint;
  }

  private async requireNativeAuthGatewayEndpointReference(
    request: FastifyRequest,
    principal: Extract<MlflowRequestPrincipal, { kind: "native-user" }>,
    reference: string,
    required: MlflowAuthPermission,
  ): Promise<MlflowGatewayEndpoint> {
    let endpoint: MlflowGatewayEndpoint;
    try {
      endpoint = await this.gateway.getEndpoint(reference);
    } catch (error) {
      if (!(error instanceof MlflowServiceError) || error.errorCode !== "RESOURCE_DOES_NOT_EXIST") throw error;
      endpoint = await this.gateway.getEndpoint(undefined, reference);
    }
    return await this.requireNativeAuthGatewayEndpoint(request, principal, endpoint.endpoint_id, undefined, required);
  }

  private async requireNativeAuthGatewayModelDefinitionPermission(
    request: FastifyRequest,
    principal: Extract<MlflowRequestPrincipal, { kind: "native-user" }>,
    modelDefinitionId: string,
    required: MlflowAuthPermission,
  ): Promise<MlflowGatewayModelDefinition> {
    const definition = await this.gateway.getModelDefinition(modelDefinitionId);
    await this.requireNativeAuthPermission(request, principal, "gateway_model_definition", definition.model_definition_id, required);
    await this.requireNativeAuthPermission(
      request,
      principal,
      "gateway_secret",
      definition.secret_id,
      required === "USE" ? "USE" : "READ",
    );
    return definition;
  }

  private async requireNativeAuthGatewayModelConfigs(
    request: FastifyRequest,
    principal: Extract<MlflowRequestPrincipal, { kind: "native-user" }>,
    modelConfigs: MlflowGatewayModelConfig[],
  ): Promise<void> {
    for (const config of modelConfigs) {
      await this.requireNativeAuthGatewayModelDefinitionPermission(request, principal, config.model_definition_id, "USE");
    }
  }

  private async requireNativeAuthGatewayScorerVersionPermission(
    request: FastifyRequest,
    principal: Extract<MlflowRequestPrincipal, { kind: "native-user" }>,
    scorerId: string,
    scorerVersion: number,
    required: MlflowAuthPermission,
  ) {
    const scorer = (await this.store.listScorers()).find((item) => item.scorer_id === scorerId);
    if (scorer === undefined) throw missingResource("Scorer", scorerId);
    await this.requireNativeAuthPermission(request, principal, "scorer_version", "*", required, {
      resourceType: "scorer",
      resourceId: scorerId,
    });
    return await this.store.getScorer(scorer.experiment_id, scorer.scorer_name, scorerVersion);
  }

  private async requireNativeAuthGatewayGuardrail(
    request: FastifyRequest,
    principal: Extract<MlflowRequestPrincipal, { kind: "native-user" }>,
    guardrailId: string,
    required: MlflowAuthPermission,
  ): Promise<MlflowGatewayGuardrail> {
    const guardrail = await this.gateway.getGuardrail(guardrailId);
    await this.requireNativeAuthPermission(request, principal, "gateway_guardrail", guardrail.guardrail_id, required);
    const dependencyPermission = required === "USE" ? "USE" : "READ";
    const scorer = await this.requireNativeAuthGatewayScorerVersionPermission(
      request,
      principal,
      guardrail.scorer.scorer_id,
      guardrail.scorer.scorer_version,
      dependencyPermission,
    );
    const judge = parseGatewayInstructionJudge(scorer, guardrail.stage);
    await this.requireNativeAuthGatewayEndpoint(
      request,
      principal,
      undefined,
      gatewayJudgeEndpointName(judge.model),
      dependencyPermission,
    );
    if (guardrail.action_endpoint_id !== undefined) {
      await this.requireNativeAuthGatewayEndpoint(
        request,
        principal,
        guardrail.action_endpoint_id,
        undefined,
        dependencyPermission,
      );
    }
    return guardrail;
  }

  private async filterNativeAuthGatewayEndpoints(
    request: FastifyRequest,
    endpoints: MlflowGatewayEndpoint[],
    required: "READ" | "USE",
  ): Promise<MlflowGatewayEndpoint[]> {
    const principal = this.requestPrincipals.get(request);
    if (principal?.kind !== "native-user" || principal.isAdmin) return endpoints;
    const visible: MlflowGatewayEndpoint[] = [];
    for (const endpoint of endpoints) {
      try {
        await this.requireNativeAuthGatewayEndpoint(
          request,
          principal,
          endpoint.endpoint_id,
          undefined,
          required,
          required === "READ",
        );
        visible.push(endpoint);
      } catch (error) {
        if (error instanceof MlflowServiceError
          && (error.errorCode === "PERMISSION_DENIED" || error.errorCode === "RESOURCE_DOES_NOT_EXIST")) continue;
        throw error;
      }
    }
    return visible;
  }

  private async filterNativeAuthGatewayModelDefinitions(
    request: FastifyRequest,
    definitions: MlflowGatewayModelDefinition[],
  ): Promise<MlflowGatewayModelDefinition[]> {
    const visibleDefinitions = await this.filterNativeAuthResources(
      request,
      definitions,
      "gateway_model_definition",
      (definition) => definition.model_definition_id,
    );
    const principal = this.requestPrincipals.get(request);
    if (principal?.kind !== "native-user" || principal.isAdmin) return visibleDefinitions;
    const visible: MlflowGatewayModelDefinition[] = [];
    for (const definition of visibleDefinitions) {
      try {
        await this.requireNativeAuthPermission(request, principal, "gateway_secret", definition.secret_id, "READ");
        visible.push(definition);
      } catch (error) {
        if (error instanceof MlflowServiceError
          && (error.errorCode === "PERMISSION_DENIED" || error.errorCode === "RESOURCE_DOES_NOT_EXIST")) continue;
        throw error;
      }
    }
    return visible;
  }

  private async filterNativeAuthGatewayGuardrails(
    request: FastifyRequest,
    guardrails: MlflowGatewayGuardrail[],
  ): Promise<MlflowGatewayGuardrail[]> {
    const principal = this.requestPrincipals.get(request);
    if (principal?.kind !== "native-user" || principal.isAdmin) return guardrails;
    const visible: MlflowGatewayGuardrail[] = [];
    for (const guardrail of guardrails) {
      try {
        await this.requireNativeAuthGatewayGuardrail(request, principal, guardrail.guardrail_id, "READ");
        visible.push(guardrail);
      } catch (error) {
        if (error instanceof MlflowServiceError
          && (error.errorCode === "PERMISSION_DENIED" || error.errorCode === "RESOURCE_DOES_NOT_EXIST")) continue;
        throw error;
      }
    }
    return visible;
  }

  private async filterNativeAuthGatewayGuardrailConfigs(
    request: FastifyRequest,
    configs: MlflowGatewayGuardrailConfig[],
  ): Promise<MlflowGatewayGuardrailConfig[]> {
    const principal = this.requestPrincipals.get(request);
    if (principal?.kind !== "native-user" || principal.isAdmin) return configs;
    const visible: MlflowGatewayGuardrailConfig[] = [];
    for (const config of configs) {
      try {
        await this.requireNativeAuthGatewayGuardrail(request, principal, config.guardrail_id, "READ");
        visible.push(config);
      } catch (error) {
        if (error instanceof MlflowServiceError
          && (error.errorCode === "PERMISSION_DENIED" || error.errorCode === "RESOURCE_DOES_NOT_EXIST")) continue;
        throw error;
      }
    }
    return visible;
  }

  private async filterNativeAuthTraceExperimentIds(request: FastifyRequest, experimentIds: string[]): Promise<string[]> {
    return await this.filterNativeAuthResources(
      request,
      experimentIds,
      "trace",
      () => "*",
      (experimentId) => ({ resourceType: "experiment", resourceId: experimentId }),
    );
  }

  private async requireNativeAuthDatasetPermission(
    request: FastifyRequest,
    principal: Extract<MlflowRequestPrincipal, { kind: "native-user" }>,
    datasetId: string,
    required: MlflowAuthPermission,
  ): Promise<MlflowEvaluationDataset> {
    const dataset = await this.store.getEvaluationDataset(datasetId);
    await this.requireNativeAuthPermission(request, principal, "dataset", dataset.dataset_id, required);
    for (const experimentId of dataset.experiment_ids) {
      await this.requireNativeAuthPermission(request, principal, "experiment", experimentId, "READ");
    }
    return dataset;
  }

  private async filterNativeAuthEvaluationDatasets(
    request: FastifyRequest,
    datasets: MlflowEvaluationDataset[],
  ): Promise<MlflowEvaluationDataset[]> {
    const visibleDatasets = await this.filterNativeAuthResources(request, datasets, "dataset", (dataset) => dataset.dataset_id);
    const visible: MlflowEvaluationDataset[] = [];
    for (const dataset of visibleDatasets) {
      const experimentIds = [...new Set(dataset.experiment_ids)];
      const visibleExperimentIds = await this.filterNativeAuthResources(request, experimentIds, "experiment", (id) => id);
      if (visibleExperimentIds.length === experimentIds.length) visible.push(dataset);
    }
    return visible;
  }

  private async requireNativeAuthPromptOptimizationJobPermission(
    request: FastifyRequest,
    principal: Extract<MlflowRequestPrincipal, { kind: "native-user" }>,
    job: MlflowPromptOptimizationJob,
    required: MlflowAuthPermission,
  ): Promise<void> {
    await this.requireNativeAuthPermission(request, principal, "experiment", job.experiment_id, required);
    await this.requireNativeAuthPermission(request, principal, "prompt_version", "*", "READ", {
      resourceType: "prompt",
      resourceId: promptNameFromOptimizationUri(job.source_prompt_uri),
    });
    const dataset = await this.requireNativeAuthDatasetPermission(request, principal, job.config.dataset_id, "READ");
    if (!dataset.experiment_ids.includes(job.experiment_id)) {
      throw invalidParameter("The evaluation dataset must be associated with the prompt optimization experiment.");
    }
  }

  private async filterNativeAuthPromptOptimizationJobs(
    request: FastifyRequest,
    jobs: MlflowPromptOptimizationJob[],
  ): Promise<MlflowPromptOptimizationJob[]> {
    const principal = this.requestPrincipals.get(request);
    if (principal?.kind !== "native-user" || principal.isAdmin) return jobs;
    const visibleExperiments = await this.filterNativeAuthResources(request, jobs, "experiment", (job) => job.experiment_id);
    const visible: MlflowPromptOptimizationJob[] = [];
    for (const job of visibleExperiments) {
      try {
        await this.requireNativeAuthPromptOptimizationJobPermission(request, principal, job, "READ");
        visible.push(job);
      } catch (error) {
        if (error instanceof MlflowServiceError
          && (error.errorCode === "PERMISSION_DENIED" || error.errorCode === "RESOURCE_DOES_NOT_EXIST")) continue;
        throw error;
      }
    }
    return await this.filterNativeAuthPromptOptimizationJobRunReferences(request, visible);
  }

  private async filterNativeAuthPromptOptimizationJobRunReferences(
    request: FastifyRequest,
    jobs: MlflowPromptOptimizationJob[],
  ): Promise<MlflowPromptOptimizationJob[]> {
    const runReferences = jobs.flatMap((job) => job.run_id === undefined
      ? []
      : [{ jobId: job.job_id, runId: job.run_id, experimentId: job.experiment_id }]);
    if (runReferences.length === 0) return jobs;

    const visibleRunReferences = await this.filterNativeAuthResources(
      request,
      runReferences,
      "run",
      (reference) => reference.runId,
      (reference) => ({ resourceType: "experiment", resourceId: reference.experimentId }),
    );
    const visibleJobIds = new Set(visibleRunReferences.map((reference) => reference.jobId));
    return jobs.map((job) => {
      if (job.run_id === undefined || visibleJobIds.has(job.job_id)) return job;
      const { run_id: _runId, ...visibleJob } = job;
      return visibleJob;
    });
  }

  private async filterNativeAuthResources<T>(
    request: FastifyRequest,
    items: T[],
    resourceType: string,
    getResourceId: (item: T) => string,
    getContainer?: (item: T) => NativeAuthResourceContainer,
  ): Promise<T[]> {
    const principal = this.requestPrincipals.get(request);
    if (principal?.kind !== "native-user" || principal.isAdmin || items.length === 0) return items;
    const workspace = this.workspaceContext.getStore()?.name ?? "default";
    const grants = await this.requireNativeAuthStore().listUserPermissions(principal.username, workspace);
    const membershipRequired = this.workspacesEnabled;
    const visible: T[] = [];
    for (const item of items) {
      const container = getContainer?.(item);
      const permission = authPermissionFromGrants(
        grants,
        workspace,
        resourceType,
        getResourceId(item),
        container === undefined ? "READ" : "NO_PERMISSIONS",
        membershipRequired,
        container,
      );
      if (authPermissionSatisfies(permission, "READ")) visible.push(item);
    }
    return visible;
  }

  private async filterNativeAuthRunModelReferences(request: FastifyRequest, runs: Run[]): Promise<Run[]> {
    const principal = this.requestPrincipals.get(request);
    if (principal?.kind !== "native-user" || principal.isAdmin || runs.length === 0) return runs;

    const modelIds = new Set<string>();
    for (const run of runs) {
      for (const model of [...(run.inputs?.model_inputs ?? []), ...(run.outputs?.model_outputs ?? [])]) {
        if (typeof model.model_id === "string" && model.model_id.length > 0) modelIds.add(model.model_id);
      }
    }
    if (modelIds.size === 0) return runs;

    const scopesByModelId = await this.store.getModelReferenceScopes([...modelIds]);
    const loggedModelReferences: Array<{ runId: string; modelId: string; experimentId: string }> = [];
    const registeredVersionReferences: Array<{ runId: string; modelId: string; registeredModelName: string }> = [];
    for (const run of runs) {
      const inputModelIds = new Set((run.inputs?.model_inputs ?? []).map((model) => model.model_id));
      const runModelIds = new Set([...inputModelIds, ...(run.outputs?.model_outputs ?? []).map((model) => model.model_id)]);
      for (const modelId of runModelIds) {
        const scope = scopesByModelId.get(modelId);
        if (scope === undefined) continue;
        if (scope.experimentId !== undefined) {
          loggedModelReferences.push({ runId: run.info.run_id, modelId, experimentId: scope.experimentId });
        }
        if (inputModelIds.has(modelId)) {
          for (const registeredModelName of scope.registeredModelNames) {
            registeredVersionReferences.push({ runId: run.info.run_id, modelId, registeredModelName });
          }
        }
      }
    }
    const visibleLoggedModelReferences = await this.filterNativeAuthResources(
      request,
      loggedModelReferences,
      "logged_model",
      (reference) => reference.modelId,
      (reference) => ({ resourceType: "experiment", resourceId: reference.experimentId }),
    );
    const visibleRegisteredVersionReferences = await this.filterNativeAuthResources(
      request,
      registeredVersionReferences,
      "registered_model_version",
      () => "*",
      (reference) => ({ resourceType: "registered_model", resourceId: reference.registeredModelName }),
    );
    const visibleModelIdsByRun = new Map<string, Set<string>>();
    for (const reference of visibleLoggedModelReferences) {
      const visibleModelIds = visibleModelIdsByRun.get(reference.runId) ?? new Set<string>();
      visibleModelIds.add(reference.modelId);
      visibleModelIdsByRun.set(reference.runId, visibleModelIds);
    }
    const visibleRegisteredVersionIdsByRun = new Map<string, Set<string>>();
    for (const reference of visibleRegisteredVersionReferences) {
      const visibleModelIds = visibleRegisteredVersionIdsByRun.get(reference.runId) ?? new Set<string>();
      visibleModelIds.add(reference.modelId);
      visibleRegisteredVersionIdsByRun.set(reference.runId, visibleModelIds);
    }

    return runs.map((run) => {
      const visibleModelIds = visibleModelIdsByRun.get(run.info.run_id) ?? new Set<string>();
      const visibleRegisteredVersionIds = visibleRegisteredVersionIdsByRun.get(run.info.run_id) ?? new Set<string>();
      return {
        ...run,
        ...(run.inputs === undefined
          ? {}
          : {
            inputs: {
              ...run.inputs,
              model_inputs: run.inputs.model_inputs.filter((model) =>
                visibleModelIds.has(model.model_id) || visibleRegisteredVersionIds.has(model.model_id)),
            },
          }),
        ...(run.outputs === undefined
          ? {}
          : { outputs: { ...run.outputs, model_outputs: run.outputs.model_outputs.filter((model) => visibleModelIds.has(model.model_id)) } }),
      };
    });
  }

  private async filterNativeAuthIssueRunReferences(request: FastifyRequest, issues: MlflowIssue[]): Promise<MlflowIssue[]> {
    return await Promise.all(issues.map(async (issue) => {
      if (issue.source_run_id === undefined) return issue;
      const visibleRuns = await this.filterNativeAuthResources(
        request,
        [issue.source_run_id],
        "run",
        () => "*",
        () => ({ resourceType: "experiment", resourceId: issue.experiment_id }),
      );
      if (visibleRuns.length > 0) return issue;
      const { source_run_id: _sourceRunId, ...visibleIssue } = issue;
      return visibleIssue;
    }));
  }

  private async filterNativeAuthLoggedModels(request: FastifyRequest, models: LoggedModel[]): Promise<LoggedModel[]> {
    const visible = await this.filterNativeAuthResources(
      request,
      models,
      "logged_model",
      (model) => model.info.model_id,
      (model) => ({ resourceType: "experiment", resourceId: model.info.experiment_id }),
    );
    const principal = this.requestPrincipals.get(request);
    if (principal?.kind !== "native-user" || principal.isAdmin) return visible;
    return await Promise.all(visible.map(async (model) => {
      let info = model.info;
      if (info.source_run_id !== undefined) {
        const visibleRuns = await this.filterNativeAuthResources(
          request,
          [info.source_run_id],
          "run",
          () => "*",
          () => ({ resourceType: "experiment", resourceId: info.experiment_id }),
        );
        if (visibleRuns.length === 0) {
          const { source_run_id: _sourceRunId, ...visibleInfo } = info;
          info = visibleInfo;
        }
      }
      const registrations = await this.filterNativeAuthResources(
        request,
        info.registrations ?? [],
        "registered_model_version",
        () => "*",
        (registration) => ({ resourceType: "registered_model", resourceId: registration.name }),
      );
      return { ...model, info: { ...info, registrations } };
    }));
  }

  private async filterNativeAuthTraceAssessments(
    request: FastifyRequest,
    traces: TraceInfoV3[],
  ): Promise<TraceInfoV3[]> {
    const experimentIdsByTrace = new Map(traces.map((trace) => [
      trace.trace_id,
      trace.trace_location.mlflow_experiment.experiment_id,
    ]));
    const assessments = traces.flatMap((trace) => trace.assessments);
    const visibleAssessments = await this.filterNativeAuthResources(
      request,
      assessments,
      "assessment",
      () => "*",
      (assessment) => ({
        resourceType: "trace",
        resourceId: "*",
        container: {
          resourceType: "experiment",
          resourceId: experimentIdsByTrace.get(assessment.trace_id) ?? "",
        },
      }),
    );
    const assessmentsByTrace = new Map<string, TraceInfoV3["assessments"]>();
    for (const assessment of visibleAssessments) {
      const traceAssessments = assessmentsByTrace.get(assessment.trace_id) ?? [];
      traceAssessments.push(assessment);
      assessmentsByTrace.set(assessment.trace_id, traceAssessments);
    }
    return traces.map((trace) => ({
      ...trace,
      assessments: assessmentsByTrace.get(trace.trace_id) ?? [],
    }));
  }

  private async filterNativeAuthMcpServers(request: FastifyRequest, servers: MlflowMcpServer[]): Promise<MlflowMcpServer[]> {
    const visible = await this.filterNativeAuthResources(request, servers, "mcp_server", (server) => server.name);
    const principal = this.requestPrincipals.get(request);
    if (principal?.kind !== "native-user" || principal.isAdmin) return visible;
    return await Promise.all(visible.map(async (server) => {
      try {
        await this.requireNativeAuthPermission(request, principal, "mcp_server_version", "*", "READ", {
          resourceType: "mcp_server",
          resourceId: server.name,
        });
        return server;
      } catch (error) {
        if (!(error instanceof MlflowServiceError) || error.errorCode !== "PERMISSION_DENIED") throw error;
        return {
          ...server,
          description: null,
          icons: null,
          status: null,
          access_endpoints: [],
          latest_version: null,
          aliases: [],
        };
      }
    }));
  }

  private async filterNativeAuthRegisteredModels(
    request: FastifyRequest,
    models: RegisteredModel[],
  ): Promise<RegisteredModel[]> {
    const visible = await this.filterNativeAuthResources(request, models, "registered_model", (model) => model.name);
    const principal = this.requestPrincipals.get(request);
    if (principal?.kind !== "native-user" || principal.isAdmin) return visible;
    return await Promise.all(visible.map(async (model) => {
      try {
        await this.requireNativeAuthPermission(request, principal, "registered_model_version", "*", "READ", {
          resourceType: "registered_model",
          resourceId: model.name,
        });
        return model;
      } catch (error) {
        if (!(error instanceof MlflowServiceError) || error.errorCode !== "PERMISSION_DENIED") throw error;
        return { ...model, latest_versions: [], aliases: [] };
      }
    }));
  }

  private async filterNativeAuthPrompts(request: FastifyRequest, prompts: MlflowPrompt[]): Promise<MlflowPrompt[]> {
    const visible = await this.filterNativeAuthResources(request, prompts, "prompt", (prompt) => prompt.name);
    const principal = this.requestPrincipals.get(request);
    if (principal?.kind !== "native-user" || principal.isAdmin) return visible;
    return await Promise.all(visible.map(async (prompt) => {
      try {
        await this.requireNativeAuthPermission(request, principal, "prompt_version", "*", "READ", {
          resourceType: "prompt",
          resourceId: prompt.name,
        });
        return prompt;
      } catch (error) {
        if (!(error instanceof MlflowServiceError) || error.errorCode !== "PERMISSION_DENIED") throw error;
        return { ...prompt, latest_version: null };
      }
    }));
  }

  private async filterNativeAuthScorers(
    request: FastifyRequest,
    scorers: MlflowScorerVersion[],
  ): Promise<MlflowScorerVersion[]> {
    const visible = await this.filterNativeAuthResources(request, scorers, "scorer", (scorer) => scorer.scorer_id);
    const principal = this.requestPrincipals.get(request);
    if (principal?.kind !== "native-user" || principal.isAdmin) return visible;
    const versionVisible: MlflowScorerVersion[] = [];
    for (const scorer of visible) {
      try {
        await this.requireNativeAuthPermission(request, principal, "scorer_version", "*", "READ", {
          resourceType: "scorer",
          resourceId: scorer.scorer_id,
        });
        versionVisible.push(scorer);
      } catch (error) {
        if (!(error instanceof MlflowServiceError) || error.errorCode !== "PERMISSION_DENIED") throw error;
      }
    }
    return versionVisible;
  }

  private async filterNativeAuthMcpAccessEndpoints(
    request: FastifyRequest,
    endpoints: MlflowMcpAccessEndpoint[],
  ): Promise<MlflowMcpAccessEndpoint[]> {
    const visible = await this.filterNativeAuthResources(
      request,
      endpoints,
      "mcp_server",
      (endpoint) => endpoint.server_name,
    );
    const principal = this.requestPrincipals.get(request);
    if (principal?.kind !== "native-user" || principal.isAdmin) return visible;
    const result: MlflowMcpAccessEndpoint[] = [];
    for (const endpoint of visible) {
      try {
        await this.requireNativeAuthPermission(request, principal, "mcp_server_version", "*", "READ", {
          resourceType: "mcp_server",
          resourceId: endpoint.server_name,
        });
        result.push(endpoint);
      } catch (error) {
        if (!(error instanceof MlflowServiceError) || error.errorCode !== "PERMISSION_DENIED") throw error;
      }
    }
    return result;
  }

  private workspaceAuthorizationTarget(request: FastifyRequest): string | undefined {
    const path = request.url.split("?", 1)[0]!;
    const accessTokenPath = /^\/api\/3\.0\/mlflow\/workspaces\/([^/]+)\/access-tokens(?:\/[^/]+)?\/?$/.exec(path);
    if (accessTokenPath !== null) {
      try {
        return decodeURIComponent(accessTokenPath[1]!);
      } catch {
        throw invalidParameter("Workspace path contains invalid URL encoding.");
      }
    }
    if (/^\/api\/3\.0\/mlflow\/workspaces(?:\/[^/]+)?\/?$/.test(path)) return undefined;
    const header = request.headers["x-mlflow-workspace"];
    if (Array.isArray(header)) throw invalidParameter("Provide exactly one X-MLFLOW-WORKSPACE header.");
    return header ?? "default";
  }

  private assertWorkspacePrincipalAccess(request: FastifyRequest, principal: MlflowRequestPrincipal): void {
    if (principal.kind !== "workspace") return;
    const path = request.url.split("?", 1)[0]!;
    const accessTokenPath = /^\/api\/3\.0\/mlflow\/workspaces\/([^/]+)\/access-tokens(?:\/[^/]+)?\/?$/.test(path);
    if (accessTokenPath) {
      if (principal.role !== "admin") {
        throw new MlflowServiceError("PERMISSION_DENIED", 403, "Workspace admin access is required to manage access tokens.");
      }
      return;
    }
    if (/^\/api\/3\.0\/mlflow\/workspaces(?:\/[^/]+)?\/?$/.test(path)) {
      throw new MlflowServiceError("PERMISSION_DENIED", 403, "Workspace access tokens cannot administer the workspace catalog.");
    }
    if (principal.role === "viewer" && !isReadOnlyWorkspaceRequest(request.method, path)) {
      throw new MlflowServiceError("PERMISSION_DENIED", 403, "This workspace token has viewer access.");
    }
  }

  private async assertWorkspaceArtifactNamespaceUnique(name: string, artifactRoot: string | null): Promise<void> {
    const candidate = workspaceArtifactNamespace(name, artifactRoot, this.artifactRoot, this.artifactsDestination);
    const workspaces = await this.defaultStore.listWorkspaces();
    for (const workspace of workspaces) {
      if (workspace.name === name) continue;
      const existing = workspaceArtifactNamespace(
        workspace.name,
        workspace.default_artifact_root,
        this.artifactRoot,
        this.artifactsDestination,
      );
      if (workspaceArtifactNamespacesOverlap(candidate, existing)) {
        throw invalidParameter(`Workspace '${name}' and workspace '${workspace.name}' must use separate artifact roots.`);
      }
    }
  }

  private async gatewayInvocation(
    reply: FastifyReply,
    endpointName: string,
    invocation: MlflowGatewayInvocation,
  ): Promise<FastifyReply> {
    const endpoint = await this.gateway.resolveEndpoint(endpointName);
    const startedAt = Date.now();
    const userId = gatewayUserId(invocation.headers);
    const guardrails = await this.gateway.listEndpointGuardrails(endpoint.endpoint.endpoint_id);
    const guardrailCallStack = new Set([endpoint.endpoint.endpoint_id]);
    let effectiveInvocation = invocation;
    try {
      if (guardrails.some((config) => config.guardrail?.stage === "BEFORE")) {
        const inputs = { ...invocation.payload };
        const sanitized = await runGatewayGuardrails(
          guardrails,
          "BEFORE",
          { inputs },
          async (judgeEndpoint, payload) => await this.invokeGatewayGuardrailEndpoint(judgeEndpoint, payload, invocation.headers, guardrailCallStack),
        );
        effectiveInvocation = { ...invocation, payload: sanitized };
      }
    } catch (error) {
      if (endpoint.endpoint.usage_tracking) {
        void logGatewayInvocationTrace(this.store, endpoint, invocation.payload, endpoint.models[0], null, startedAt, error, gatewayErrorStatusCode(error))
          .catch((traceError: unknown) => this.app.log.warn({ err: traceError }, "Unable to store AI Gateway usage trace."));
      }
      if (error instanceof GatewayGuardrailViolation) {
        if (invocation.payload.stream === true) {
          const event = JSON.stringify({ error: { error_code: error.errorCode, message: error.message } });
          return reply.code(200).type("text/event-stream; charset=utf-8")
            .send(`event: error\ndata: ${event}\n\ndata: [DONE]\n\n`);
        }
        return reply.code(400).send({ detail: { error_code: error.errorCode, message: error.message } });
      }
      throw error;
    }
    let result: MlflowGatewayProviderResponse;
    try {
      result = await invokeMlflowGateway(endpoint, effectiveInvocation, {
        allowPrivateTargets: this.allowPrivateGatewayTargets,
        allowedSchemes: this.gatewayApiBaseAllowedSchemes,
        beforeAttempt: async (model) => this.gatewayBudgets.assertRequestAllowed(
          endpoint.endpoint.endpoint_id,
          userId,
          model.definition,
        ),
      });
    } catch (error) {
      if (endpoint.endpoint.usage_tracking) {
        void logGatewayInvocationTrace(this.store, endpoint, effectiveInvocation.payload, endpoint.models[0], null, startedAt, error, gatewayErrorStatusCode(error))
          .catch((traceError: unknown) => this.app.log.warn({ err: traceError }, "Unable to store AI Gateway usage trace."));
      }
      throw error;
    }
    const captureUsage = await this.gatewayBudgets.hasPolicies();
    let spendRecorded = false;
    const hasAfterGuardrails = guardrails.some((config) => config.guardrail?.stage === "AFTER");
    const streamingRequest = invocation.payload.stream === true;
    const streamingResponse = /(?:text\/event-stream|application\/x-ndjson)/i.test(result.headers["content-type"] ?? "");
    if (hasAfterGuardrails && result.statusCode < 400 && !streamingRequest && !streamingResponse) {
      let providerBody: Buffer;
      try {
        providerBody = await readGatewayBody(result.body, 32 * 1024 * 1024);
      } catch (error) {
        if (captureUsage) await this.gatewayBudgets.recordSpend(endpoint.endpoint.endpoint_id, userId, undefined, startedAt);
        if (endpoint.endpoint.usage_tracking) {
          void logGatewayInvocationTrace(this.store, endpoint, effectiveInvocation.payload, result.model, null, startedAt, error, gatewayErrorStatusCode(error))
            .catch((traceError: unknown) => this.app.log.warn({ err: traceError }, "Unable to store AI Gateway usage trace."));
        }
        throw error;
      }
      if (captureUsage) {
        const usage = gatewayTokenUsage(providerBody.toString("utf8"));
        const cost = usage === undefined ? undefined : estimateGatewayCost(result.model.definition, usage);
        await this.gatewayBudgets.recordSpend(endpoint.endpoint.endpoint_id, userId, cost, startedAt);
        spendRecorded = true;
      }
      let responsePayload: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(providerBody.toString("utf8"));
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("Expected a JSON object.");
        responsePayload = parsed as Record<string, unknown>;
      } catch (error) {
        const failure = new MlflowServiceError("INTERNAL_ERROR", 502, "The Gateway response could not be evaluated by its configured guardrails.");
        if (endpoint.endpoint.usage_tracking) {
          void logGatewayInvocationTrace(this.store, endpoint, effectiveInvocation.payload, result.model, providerBody, startedAt, failure, gatewayErrorStatusCode(failure))
            .catch((traceError: unknown) => this.app.log.warn({ err: traceError }, "Unable to store AI Gateway usage trace."));
        }
        throw failure;
      }
      try {
        const outputs = { ...responsePayload };
        const sanitized = await runGatewayGuardrails(
          guardrails,
          "AFTER",
          { inputs: effectiveInvocation.payload, outputs },
          async (judgeEndpoint, payload) => await this.invokeGatewayGuardrailEndpoint(judgeEndpoint, payload, invocation.headers, guardrailCallStack),
        );
        const body = Buffer.from(JSON.stringify(sanitized), "utf8");
        const headers = { ...result.headers };
        for (const key of Object.keys(headers)) {
          if (["content-length", "content-encoding", "transfer-encoding"].includes(key.toLowerCase())) delete headers[key];
        }
        headers["content-type"] = "application/json; charset=utf-8";
        result = { ...result, headers, body: Readable.from([body]) };
      } catch (error) {
        if (error instanceof GatewayGuardrailViolation) {
          if (endpoint.endpoint.usage_tracking) {
            await logGatewayInvocationTrace(this.store, endpoint, effectiveInvocation.payload, result.model, providerBody, startedAt, error, gatewayErrorStatusCode(error))
              .catch((traceError: unknown) => this.app.log.warn({ err: traceError }, "Unable to store AI Gateway usage trace."));
          }
          return reply.code(400).send({ detail: { error_code: error.errorCode, message: error.message } });
        }
        if (endpoint.endpoint.usage_tracking) {
          void logGatewayInvocationTrace(this.store, endpoint, effectiveInvocation.payload, result.model, providerBody, startedAt, error, gatewayErrorStatusCode(error))
            .catch((traceError: unknown) => this.app.log.warn({ err: traceError }, "Unable to store AI Gateway usage trace."));
        }
        throw error;
      }
    }
    const tracking = endpoint.endpoint.usage_tracking || captureUsage
      ? {
        store: this.store,
        endpoint,
        request: effectiveInvocation.payload,
        model: result.model,
        startedAt,
        statusCode: result.statusCode,
        trace: endpoint.endpoint.usage_tracking,
        onError: (error: unknown) => this.app.log.warn({ err: error }, "Unable to store AI Gateway usage trace."),
        ...(captureUsage && !spendRecorded ? {
          onComplete: async (response: Buffer) => {
            if (result.statusCode >= 400) return;
            const usage = gatewayTokenUsage(response.toString("utf8"));
            const cost = usage === undefined ? undefined : estimateGatewayCost(result.model.definition, usage);
            await this.gatewayBudgets.recordSpend(
              endpoint.endpoint.endpoint_id,
              userId,
              cost,
              startedAt,
            );
          },
        } : {}),
        capture: new GatewayResponseCapture(),
      }
      : undefined;
    return sendGatewayProviderResponse(reply, result, tracking);
  }

  private async invokeGatewayGuardrailEndpoint(
    endpointReference: string,
    payload: Record<string, unknown>,
    headers: MlflowGatewayInvocation["headers"],
    callStack: Set<string> = new Set(),
    signal?: AbortSignal,
  ): Promise<unknown> {
    const endpoint = await this.gateway.resolveEndpointReference(endpointReference);
    if (callStack.has(endpoint.endpoint.endpoint_id)) {
      throw new MlflowServiceError("INTERNAL_ERROR", 502, "A circular Gateway guardrail endpoint dependency was detected.");
    }
    const nestedCallStack = new Set(callStack);
    nestedCallStack.add(endpoint.endpoint.endpoint_id);
    const startedAt = Date.now();
    const userId = gatewayUserId(headers);
    const guardrails = await this.gateway.listEndpointGuardrails(endpoint.endpoint.endpoint_id);
    let invocation: MlflowGatewayInvocation = {
      kind: "chat",
      style: "mlflow",
      payload: { ...payload, stream: false },
      headers,
    };
    try {
      if (guardrails.some((config) => config.guardrail?.stage === "BEFORE")) {
        const inputs = { ...invocation.payload };
        const sanitized = await runGatewayGuardrails(
          guardrails,
          "BEFORE",
          { inputs },
          async (nextEndpoint, nextPayload) => await this.invokeGatewayGuardrailEndpoint(nextEndpoint, nextPayload, headers, nestedCallStack, signal),
        );
        invocation = { ...invocation, payload: sanitized };
      }
    } catch (error) {
      if (endpoint.endpoint.usage_tracking) {
        await logGatewayInvocationTrace(this.store, endpoint, invocation.payload, endpoint.models[0], null, startedAt, error, gatewayErrorStatusCode(error))
          .catch((traceError: unknown) => this.app.log.warn({ err: traceError }, "Unable to store AI Gateway usage trace."));
      }
      throw error;
    }
    let result: MlflowGatewayProviderResponse;
    try {
      result = await invokeMlflowGateway(endpoint, invocation, {
        ...(signal === undefined ? {} : { signal }),
        allowPrivateTargets: this.allowPrivateGatewayTargets,
        allowedSchemes: this.gatewayApiBaseAllowedSchemes,
        beforeAttempt: async (model) => this.gatewayBudgets.assertRequestAllowed(
          endpoint.endpoint.endpoint_id,
          userId,
          model.definition,
        ),
      });
    } catch (error) {
      if (endpoint.endpoint.usage_tracking) {
        void logGatewayInvocationTrace(this.store, endpoint, invocation.payload, endpoint.models[0], null, startedAt, error, gatewayErrorStatusCode(error))
          .catch((traceError: unknown) => this.app.log.warn({ err: traceError }, "Unable to store AI Gateway usage trace."));
      }
      throw error;
    }
    const captureUsage = await this.gatewayBudgets.hasPolicies();
    let response: Buffer;
    try {
      response = await readGatewayBody(result.body, 32 * 1024 * 1024);
    } catch (error) {
      if (result.statusCode < 400 && captureUsage) {
        await this.gatewayBudgets.recordSpend(endpoint.endpoint.endpoint_id, userId, undefined, startedAt);
      }
      if (endpoint.endpoint.usage_tracking) {
        void logGatewayInvocationTrace(this.store, endpoint, invocation.payload, result.model, null, startedAt, error, gatewayErrorStatusCode(error))
          .catch((traceError: unknown) => this.app.log.warn({ err: traceError }, "Unable to store AI Gateway usage trace."));
      }
      throw error;
    }
    if (result.statusCode < 400 && captureUsage) {
      const usage = gatewayTokenUsage(response.toString("utf8"));
      const cost = usage === undefined ? undefined : estimateGatewayCost(result.model.definition, usage);
      await this.gatewayBudgets.recordSpend(endpoint.endpoint.endpoint_id, userId, cost, startedAt);
    }
    if (result.statusCode >= 400) {
      if (endpoint.endpoint.usage_tracking) {
        await logGatewayInvocationTrace(
          this.store,
          endpoint,
          invocation.payload,
          result.model,
          response,
          startedAt,
          new Error("Provider returned HTTP " + result.statusCode),
          result.statusCode,
        ).catch((error: unknown) => this.app.log.warn({ err: error }, "Unable to store AI Gateway usage trace."));
      }
      throw new MlflowServiceError("INTERNAL_ERROR", 502, "The Gateway guardrail endpoint could not complete its request.");
    }
    const streamingResponse = /(?:text\/event-stream|application\/x-ndjson)/i.test(result.headers["content-type"] ?? "");
    if (guardrails.some((config) => config.guardrail?.stage === "AFTER") && !streamingResponse) {
      try {
        const parsed: unknown = JSON.parse(response.toString("utf8"));
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("Expected a JSON object.");
        const outputs = { ...(parsed as Record<string, unknown>) };
        const sanitized = await runGatewayGuardrails(
          guardrails,
          "AFTER",
          { inputs: invocation.payload, outputs },
          async (nextEndpoint, nextPayload) => await this.invokeGatewayGuardrailEndpoint(nextEndpoint, nextPayload, headers, nestedCallStack, signal),
        );
        response = Buffer.from(JSON.stringify(sanitized), "utf8");
      } catch (error) {
        if (endpoint.endpoint.usage_tracking) {
          await logGatewayInvocationTrace(this.store, endpoint, invocation.payload, result.model, response, startedAt, error, gatewayErrorStatusCode(error))
            .catch((traceError: unknown) => this.app.log.warn({ err: traceError }, "Unable to store AI Gateway usage trace."));
        }
        throw error;
      }
    }
    if (endpoint.endpoint.usage_tracking) {
      await logGatewayInvocationTrace(this.store, endpoint, invocation.payload, result.model, response, startedAt, undefined, result.statusCode)
        .catch((error: unknown) => this.app.log.warn({ err: error }, "Unable to store AI Gateway usage trace."));
    }
    try {
      const parsed: unknown = JSON.parse(response.toString("utf8"));
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("Expected a JSON object.");
      return parsed;
    } catch {
      throw new MlflowServiceError("INTERNAL_ERROR", 502, "The Gateway guardrail endpoint returned invalid JSON.");
    }
  }

  private registerRoutes(): void {
    const app = this.app;
    const store = this.workspaceProxy(this.defaultStore, () => this.store);
    const gateway = this.workspaceProxy(this.defaultRuntime.gateway, () => this.gateway);
    app.post("/api/3.0/mlflow/demo/generate", async (request) => handleMlflowDemo(request, app, "generate"));
    app.post("/api/3.0/mlflow/demo/delete", async (request) => handleMlflowDemo(request, app, "delete"));
    app.get("/graphql", async (request) => executeMlflowGraphql(request, app));
    app.post("/graphql", async (request) => executeMlflowGraphql(request, app));
    const onArchiveCleanupFailure = (traceId: string, error: unknown): void => {
      this.app.log.warn({ err: error, traceId }, "Archived trace payload cleanup failed; trace metadata was retained.");
    };

    app.post("/api/2.0/mlflow/users/create", async (request) => {
      this.requireNativeAuthAdministrator(request);
      const body = bodyOf(request);
      return {
        user: await this.requireNativeAuthStore().createUser(
          requiredString(body, "username"),
          requiredString(body, "password"),
        ),
      };
    });
    app.get("/api/2.0/mlflow/users/get", async (request) => {
      const username = requiredString(queryOf(request), "username");
      const principal = this.requestPrincipals.get(request);
      if (principal?.kind === "native-user" && !principal.isAdmin && principal.username !== username) {
        throw new MlflowServiceError("PERMISSION_DENIED", 403, "Users can only view their own account.");
      }
      if (principal?.kind === "workspace") {
        throw new MlflowServiceError("PERMISSION_DENIED", 403, "Workspace access tokens cannot view user accounts.");
      }
      if (principal?.kind !== "native-user") this.requireNativeAuthAdministrator(request);
      return { user: await this.requireNativeAuthStore().getUser(username) };
    });
    app.patch("/api/2.0/mlflow/users/update-password", async (request) => {
      const body = bodyOf(request);
      const username = requiredString(body, "username");
      const principal = this.requestPrincipals.get(request);
      if (principal?.kind === "native-user" && !principal.isAdmin && principal.username !== username) {
        throw new MlflowServiceError("PERMISSION_DENIED", 403, "Users can only update their own password.");
      }
      if (principal?.kind === "workspace") {
        throw new MlflowServiceError("PERMISSION_DENIED", 403, "Workspace access tokens cannot update user passwords.");
      }
      if (principal?.kind !== "native-user") this.requireNativeAuthAdministrator(request);
      await this.requireNativeAuthStore().updatePassword(username, requiredString(body, "password"));
      return {};
    });
    app.patch("/api/2.0/mlflow/users/update-admin", async (request) => {
      this.requireNativeAuthAdministrator(request);
      const body = bodyOf(request);
      if (typeof body.is_admin !== "boolean") throw invalidParameter("'is_admin' must be a boolean.");
      await this.requireNativeAuthStore().updateAdmin(requiredString(body, "username"), body.is_admin);
      return {};
    });
    app.delete("/api/2.0/mlflow/users/delete", async (request) => {
      this.requireNativeAuthAdministrator(request);
      await this.requireNativeAuthStore().deleteUser(requiredString(queryOf(request), "username"));
      return {};
    });
    app.get("/api/2.0/mlflow/users/list", async (request) => {
      this.requireNativeAuthAdministrator(request);
      const store = this.requireNativeAuthStore();
      const users = await store.listUsers();
      return {
        users: await Promise.all(users.map(async (user) => ({
          ...user,
          roles: await store.listUserRoles(user.username),
        }))),
      };
    });
    app.get("/api/2.0/mlflow/users/current", async (request) => {
      this.requireNativeAuthStore();
      const principal = this.requestPrincipals.get(request);
      if (principal?.kind === "native-user") {
        return {
          user: { ...await this.requireNativeAuthStore().getUser(principal.username), is_basic_auth: true },
        };
      }
      if (principal?.kind === "server") {
        const username = this.auth?.mode === "basic" ? this.auth.username : principal.actor;
        return {
          user: {
            id: username,
            username,
            is_admin: true,
            is_basic_auth: this.auth?.mode === "basic",
          } satisfies MlflowAuthUser,
        };
      }
      throw new MlflowServiceError("PERMISSION_DENIED", 403, "Workspace access tokens do not have a user account.");
    });

    app.post("/api/3.0/mlflow/roles/create", async (request) => {
      const body = bodyOf(request);
      const workspace = this.authWorkspace(request, optionalString(body, "workspace"));
      await this.requireNativeAuthWorkspaceManager(request, workspace);
      return {
        role: await this.requireNativeAuthStore().createRole(
          requiredString(body, "name"),
          optionalString(body, "description") ?? "",
          workspace,
        ),
      };
    });
    app.get("/api/3.0/mlflow/roles/get", async (request) => {
      const role = await this.requireNativeAuthStore().getRole(requiredPositiveInteger(queryOf(request), "role_id"));
      await this.requireNativeAuthWorkspaceManager(request, role.workspace);
      return { role };
    });
    app.get("/api/3.0/mlflow/roles/list", async (request) => {
      const query = queryOf(request);
      const requestedWorkspace = optionalString(query, "workspace");
      const principal = this.requestPrincipals.get(request);
      if (requestedWorkspace === undefined && (principal?.kind === "server" || (principal?.kind === "native-user" && principal.isAdmin))) {
        return { roles: await this.requireNativeAuthStore().listRoles() };
      }
      const workspace = this.authWorkspace(request, requestedWorkspace);
      await this.requireNativeAuthWorkspaceManager(request, workspace);
      return { roles: await this.requireNativeAuthStore().listRoles(workspace) };
    });
    app.patch("/api/3.0/mlflow/roles/update", async (request) => {
      const body = bodyOf(request);
      const store = this.requireNativeAuthStore();
      const roleId = requiredPositiveInteger(body, "role_id");
      const role = await store.getRole(roleId);
      await this.requireNativeAuthWorkspaceManager(request, role.workspace);
      return { role: await store.updateRole(roleId, requiredString(body, "description", true)) };
    });
    app.delete("/api/3.0/mlflow/roles/delete", async (request) => {
      const query = deleteBodyOrQuery(request);
      const store = this.requireNativeAuthStore();
      const roleId = requiredPositiveInteger(query, "role_id");
      const role = await store.getRole(roleId);
      await this.requireNativeAuthWorkspaceManager(request, role.workspace);
      await store.deleteRole(roleId);
      return {};
    });
    app.post("/api/3.0/mlflow/roles/assign", async (request) => {
      const body = bodyOf(request);
      const store = this.requireNativeAuthStore();
      const roleId = requiredPositiveInteger(body, "role_id");
      const role = await store.getRole(roleId);
      const workspace = this.authWorkspace(request, optionalString(body, "workspace") ?? role.workspace);
      await this.requireNativeAuthWorkspaceManager(request, workspace);
      const assignment: MlflowAuthRoleAssignment = await store.assignRole(requiredString(body, "username"), roleId, workspace);
      return { assignment };
    });
    app.delete("/api/3.0/mlflow/roles/unassign", async (request) => {
      const query = deleteBodyOrQuery(request);
      const store = this.requireNativeAuthStore();
      const roleId = requiredPositiveInteger(query, "role_id");
      const role = await store.getRole(roleId);
      await this.requireNativeAuthWorkspaceManager(request, role.workspace);
      await store.unassignRole(requiredString(query, "username"), roleId);
      return {};
    });
    app.post("/api/3.0/mlflow/roles/permissions/add", async (request) => {
      const body = bodyOf(request);
      const store = this.requireNativeAuthStore();
      const roleId = requiredPositiveInteger(body, "role_id");
      const role = await store.getRole(roleId);
      await this.requireNativeAuthWorkspaceManager(request, role.workspace);
      return {
        role_permission: await store.addRolePermission(
          roleId,
          requiredString(body, "resource_type"),
          requiredString(body, "resource_pattern"),
          requiredString(body, "permission") as MlflowAuthPermission,
        ),
      };
    });
    app.delete("/api/3.0/mlflow/roles/permissions/remove", async (request) => {
      const query = deleteBodyOrQuery(request);
      const store = this.requireNativeAuthStore();
      const permissionId = requiredPositiveInteger(query, "role_permission_id");
      const permission = await store.getRolePermission(permissionId);
      const role = await store.getRole(permission.role_id);
      await this.requireNativeAuthWorkspaceManager(request, role.workspace);
      await store.removeRolePermission(permissionId);
      return {};
    });
    app.get("/api/3.0/mlflow/roles/permissions/list", async (request) => {
      const store = this.requireNativeAuthStore();
      const role = await store.getRole(requiredPositiveInteger(queryOf(request), "role_id"));
      await this.requireNativeAuthWorkspaceManager(request, role.workspace);
      return { role_permissions: role.permissions };
    });
    app.patch("/api/3.0/mlflow/roles/permissions/update", async (request) => {
      const body = bodyOf(request);
      const store = this.requireNativeAuthStore();
      const permissionId = requiredPositiveInteger(body, "role_permission_id");
      const permission = await store.getRolePermission(permissionId);
      const role = await store.getRole(permission.role_id);
      await this.requireNativeAuthWorkspaceManager(request, role.workspace);
      const updated: MlflowAuthRolePermission = await store.updateRolePermission(
        permissionId,
        requiredString(body, "permission") as MlflowAuthPermission,
      );
      return { role_permission: updated };
    });
    app.get("/api/3.0/mlflow/users/roles/list", async (request) => {
      const query = queryOf(request);
      const username = requiredString(query, "username");
      const workspace = this.authWorkspace(request, optionalString(query, "workspace"));
      if (!this.isNativeAuthSelf(request, username)) await this.requireNativeAuthWorkspaceManager(request, workspace);
      return { roles: await this.requireNativeAuthStore().listUserRoles(username, optionalString(query, "workspace") ?? workspace) };
    });
    app.get("/api/3.0/mlflow/roles/users/list", async (request) => {
      const store = this.requireNativeAuthStore();
      const role = await store.getRole(requiredPositiveInteger(queryOf(request), "role_id"));
      await this.requireNativeAuthWorkspaceManager(request, role.workspace);
      return { assignments: await store.listRoleAssignments(role.id) };
    });
    app.post("/api/3.0/mlflow/users/permissions/grant", async (request) => {
      const body = bodyOf(request);
      const workspace = this.authWorkspace(request, optionalString(body, "workspace"));
      const resourceType = requiredString(body, "resource_type");
      const resourceId = requiredString(body, "resource_id");
      const principal = this.requestPrincipals.get(request);
      if (resourceId === "*" || principal?.kind !== "native-user") {
        await this.requireNativeAuthWorkspaceManager(request, workspace);
      } else {
        await this.requireNativeAuthResourceManager(request, workspace, resourceType, resourceId);
      }
      return {
        permission: await this.requireNativeAuthStore().grantUserPermission(
          requiredString(body, "username"),
          workspace,
          resourceType,
          resourceId,
          requiredString(body, "permission") as MlflowAuthPermission,
        ),
      };
    });
    app.post("/api/3.0/mlflow/users/permissions/revoke", async (request) => {
      const body = bodyOf(request);
      const workspace = this.authWorkspace(request, optionalString(body, "workspace"));
      const resourceType = requiredString(body, "resource_type");
      const resourceId = requiredString(body, "resource_id");
      const principal = this.requestPrincipals.get(request);
      if (resourceId === "*" || principal?.kind !== "native-user") {
        await this.requireNativeAuthWorkspaceManager(request, workspace);
      } else {
        await this.requireNativeAuthResourceManager(request, workspace, resourceType, resourceId);
      }
      await this.requireNativeAuthStore().revokeUserPermission(
        requiredString(body, "username"),
        workspace,
        resourceType,
        resourceId,
      );
      return {};
    });
    app.get("/api/3.0/mlflow/users/permissions/get", async (request) => {
      const query = queryOf(request);
      const username = requiredString(query, "username");
      const workspace = this.authWorkspace(request, optionalString(query, "workspace"));
      const principal = this.requestPrincipals.get(request);
      if (principal?.kind === "workspace") throw new MlflowServiceError("PERMISSION_DENIED", 403, "Workspace access tokens cannot view user permissions.");
      if (!this.isNativeAuthSelf(request, username)) await this.requireNativeAuthWorkspaceManager(request, workspace);
      const resourceType = requiredString(query, "resource_type");
      const resourceId = requiredString(query, "resource_id");
      const permission = await this.requireNativeAuthStore().resolvePermission(
        username,
        workspace,
        resourceType,
        resourceId,
        "READ",
        this.workspacesEnabled,
      );
      return { allowed: permission.allowed, permission: permission.permission };
    });
    app.get("/api/3.0/mlflow/users/permissions/list", async (request) => {
      const query = queryOf(request);
      const username = requiredString(query, "username");
      const workspace = optionalString(query, "workspace");
      if (!this.isNativeAuthSelf(request, username)) {
        await this.requireNativeAuthWorkspaceManager(request, this.authWorkspace(request, workspace));
      }
      return { permissions: await this.requireNativeAuthStore().listUserPermissions(username, workspace) };
    });
    app.get("/api/3.0/mlflow/users/current/permissions", async (request) => {
      const principal = this.requestPrincipals.get(request);
      if (principal?.kind !== "native-user") {
        if (principal?.kind === "server") return { permissions: [] };
        throw new MlflowServiceError("PERMISSION_DENIED", 403, "Workspace access tokens do not have user permissions.");
      }
      const workspace = this.authWorkspace(request, optionalString(queryOf(request), "workspace"));
      return { permissions: await this.requireNativeAuthStore().listUserPermissions(principal.username, workspace) };
    });

    app.post("/api/3.0/mlflow/workspaces", async (request) => {
      this.requireWorkspacesEnabled();
      this.requireNativeAuthAdministrator(request);
      const body = bodyOf(request);
      const options: CreateMlflowWorkspaceOptions = { name: requiredString(body, "name") };
      const description = optionalString(body, "description");
      const artifactRoot = optionalString(body, "default_artifact_root");
      if (description !== undefined) options.description = description;
      if (artifactRoot !== undefined) options.defaultArtifactRoot = artifactRoot;
      if (body.trace_archival_config !== undefined) {
        options.traceArchivalConfig = parseTraceArchivalWorkspaceConfig(body.trace_archival_config);
      }
      await this.assertWorkspaceArtifactNamespaceUnique(options.name, options.defaultArtifactRoot ?? null);
      const workspace = await this.defaultStore.createWorkspace(options);
      await this.nativeAuthStore?.seedWorkspaceRoles(workspace.name);
      const principal = this.requestPrincipals.get(request);
      if (this.nativeAuthStore !== undefined && principal?.kind === "native-user" && principal.isAdmin) {
        const adminRole = (await this.nativeAuthStore.listRoles(workspace.name)).find((role) => role.name === "admin");
        if (adminRole !== undefined) await this.nativeAuthStore.assignRole(principal.username, adminRole.id, workspace.name);
      }
      return { workspace };
    });
    app.get("/api/3.0/mlflow/workspaces", async (request) => {
      this.requireWorkspacesEnabled();
      const workspaces = await this.defaultStore.listWorkspaces();
      const principal = this.requestPrincipals.get(request);
      if (principal?.kind !== "native-user" || principal.isAdmin) return { workspaces };
      const grants = await this.requireNativeAuthStore().listUserPermissions(principal.username);
      return {
        workspaces: workspaces.filter((workspace) => authPermissionSatisfies(
          authPermissionFromGrants(grants, workspace.name, "workspace", "*", "NO_PERMISSIONS", false),
          "USE",
        )),
      };
    });
    app.get("/api/3.0/mlflow/workspaces/:workspace_name", async (request) => {
      this.requireWorkspacesEnabled();
      const params = request.params as Record<string, string>;
      const name = requiredPathParameter(params.workspace_name, "workspace_name");
      const principal = this.requestPrincipals.get(request);
      if (principal?.kind === "native-user" && !principal.isAdmin) {
        await this.requireNativeAuthWorkspaceMembership(principal, name);
      }
      return { workspace: await this.defaultStore.getWorkspace(name) };
    });
    app.patch("/api/3.0/mlflow/workspaces/:workspace_name", async (request) => {
      this.requireWorkspacesEnabled();
      this.requireNativeAuthAdministrator(request);
      const params = request.params as Record<string, string>;
      const name = requiredPathParameter(params.workspace_name, "workspace_name");
      const body = bodyOf(request);
      const current = await this.defaultStore.getWorkspace(name);
      const options: UpdateMlflowWorkspaceOptions = {};
      const description = optionalString(body, "description");
      if (description !== undefined) options.description = description;
      if (body.trace_archival_config !== undefined) {
        options.traceArchivalConfig = parseTraceArchivalWorkspaceConfig(body.trace_archival_config);
      }
      if (body.default_artifact_root !== undefined) {
        options.defaultArtifactRoot = nullableStringField(body, "default_artifact_root");
        if (options.defaultArtifactRoot !== current.default_artifact_root) {
          if (name === "default") {
            throw invalidParameter("Configure the default workspace artifact root when starting the server.");
          }
          const runtime = await this.getWorkspaceRuntime(current);
          await this.pauseWorkspaceRuntime(runtime);
          try {
            if (await runtime.store.workspaceHasResources()) {
              throw new MlflowServiceError("RESOURCE_CONFLICT", 409, "A workspace artifact root can only change while the workspace is empty.");
            }
            await this.assertWorkspaceArtifactNamespaceUnique(name, options.defaultArtifactRoot);
            const updated = await this.defaultStore.updateWorkspace(name, options);
            this.workspaceRuntimes.delete(name);
            try {
              await this.destroyWorkspaceRuntime(runtime);
            } finally {
              this.closingWorkspaceNames.delete(name);
            }
            return { workspace: updated };
          } catch (error) {
            if (this.workspaceRuntimes.get(name) === runtime) this.resumeWorkspaceRuntime(runtime);
            else this.closingWorkspaceNames.delete(name);
            throw error;
          }
        }
      }
      return { workspace: await this.defaultStore.updateWorkspace(name, options) };
    });
    app.delete("/api/3.0/mlflow/workspaces/:workspace_name", async (request) => {
      this.requireWorkspacesEnabled();
      this.requireNativeAuthAdministrator(request);
      const params = request.params as Record<string, string>;
      const name = requiredPathParameter(params.workspace_name, "workspace_name");
      const workspace = await this.defaultStore.getWorkspace(name);
      const runtime = await this.getWorkspaceRuntime(workspace);
      await this.pauseWorkspaceRuntime(runtime);
      try {
        if (await runtime.store.workspaceHasResources()) {
          throw new MlflowServiceError("RESOURCE_CONFLICT", 409, `Workspace '${name}' must be empty before it can be deleted.`);
        }
        this.workspaceRuntimes.delete(name);
        await this.destroyWorkspaceRuntime(runtime);
        await this.defaultStore.deleteWorkspace(name);
      } catch (error) {
        if (this.workspaceRuntimes.get(name) === runtime) this.resumeWorkspaceRuntime(runtime);
        else this.closingWorkspaceNames.delete(name);
        throw error;
      }
      this.closingWorkspaceNames.delete(name);
      return {};
    });
    app.post("/api/3.0/mlflow/workspaces/:workspace_name/access-tokens", async (request) => {
      this.requireWorkspaceTokenAuthentication();
      const params = request.params as Record<string, string>;
      const body = bodyOf(request);
      const workspaceName = requiredPathParameter(params.workspace_name, "workspace_name");
      if (this.requestPrincipals.get(request)?.kind !== "workspace") {
        await this.requireNativeAuthWorkspaceManager(request, workspaceName);
      }
      const options: CreateMlflowWorkspaceAccessTokenOptions = {
        name: requiredString(body, "name"),
        role: workspaceAccessRole(requiredString(body, "role")),
      };
      const principal = this.requestPrincipals.get(request);
      const createdBy = principal?.kind === "workspace" ? principal.actor
        : principal?.kind === "server" || principal?.kind === "native-user" ? principal.actor
          : undefined;
      const accessToken = await this.defaultStore.createWorkspaceAccessToken(
        workspaceName,
        options.name,
        options.role,
        createdBy,
      );
      return { access_token: accessToken };
    });
    app.get("/api/3.0/mlflow/workspaces/:workspace_name/access-tokens", async (request) => {
      this.requireWorkspaceTokenAuthentication();
      const params = request.params as Record<string, string>;
      const workspaceName = requiredPathParameter(params.workspace_name, "workspace_name");
      if (this.requestPrincipals.get(request)?.kind !== "workspace") {
        await this.requireNativeAuthWorkspaceManager(request, workspaceName);
      }
      return {
        access_tokens: await this.defaultStore.listWorkspaceAccessTokens(workspaceName),
      };
    });
    app.delete("/api/3.0/mlflow/workspaces/:workspace_name/access-tokens/:token_id", async (request) => {
      this.requireWorkspaceTokenAuthentication();
      const params = request.params as Record<string, string>;
      const workspaceName = requiredPathParameter(params.workspace_name, "workspace_name");
      if (this.requestPrincipals.get(request)?.kind !== "workspace") {
        await this.requireNativeAuthWorkspaceManager(request, workspaceName);
      }
      await this.defaultStore.deleteWorkspaceAccessToken(
        workspaceName,
        requiredPathParameter(params.token_id, "token_id"),
      );
      return {};
    });

    app.get("/api/3.0/mlflow/gateway/supported-providers", async () => ({ providers: listGatewayProviders() }));
    app.get("/api/3.0/mlflow/gateway/supported-models", async (request) => ({
      models: await listGatewayModels(optionalString(queryOf(request), "provider")),
    }));
    app.get("/api/3.0/mlflow/gateway/provider-config", async (request) =>
      gatewayProviderConfig(optionalString(queryOf(request), "provider")));
    app.get("/api/3.0/mlflow/gateway/secrets/config", async () => ({
      secrets_available: true,
      using_default_passphrase: false,
    }));

    app.post("/api/3.0/mlflow/gateway/secrets/create", async (request) => {
      const body = bodyOf(request);
      const options: CreateMlflowGatewaySecretOptions = {
        secret_name: requiredString(body, "secret_name"),
        secret_value: gatewayValueMap(body.secret_value, "secret_value"),
      };
      const provider = optionalString(body, "provider");
      const createdBy = optionalString(body, "created_by");
      if (provider !== undefined) options.provider = provider;
      if (body.auth_config !== undefined) options.auth_config = gatewayValueMap(body.auth_config, "auth_config");
      if (createdBy !== undefined) options.created_by = createdBy;
      return { secret: await gateway.createSecret(options) };
    });
    app.get("/api/3.0/mlflow/gateway/secrets/get", async (request) => {
      const query = queryOf(request);
      return {
        secret: await gateway.getSecret(
          optionalString(query, "secret_id"),
          optionalString(query, "secret_name"),
        ),
      };
    });
    app.get("/api/3.0/mlflow/gateway/secrets/list", async (request) => {
      const query = queryOf(request);
      const secrets = await gateway.listSecrets(optionalString(query, "provider"));
      return {
        secrets: await this.filterNativeAuthResources(request, secrets, "gateway_secret", (secret) => secret.secret_id),
      };
    });
    app.post("/api/3.0/mlflow/gateway/secrets/update", async (request) => {
      const body = bodyOf(request);
      const options: UpdateMlflowGatewaySecretOptions = {};
      if (body.secret_value !== undefined) options.secret_value = gatewayValueMap(body.secret_value, "secret_value");
      if (body.auth_config !== undefined) options.auth_config = gatewayValueMap(body.auth_config, "auth_config");
      const updatedBy = optionalString(body, "updated_by");
      if (updatedBy !== undefined) options.updated_by = updatedBy;
      return { secret: await gateway.updateSecret(requiredString(body, "secret_id"), options) };
    });
    app.delete("/api/3.0/mlflow/gateway/secrets/delete", async (request) => {
      const body = deleteBodyOrQuery(request);
      await gateway.deleteSecret(requiredString(body, "secret_id"));
      return {};
    });

    app.post("/api/3.0/mlflow/gateway/model-definitions/create", async (request) => {
      const body = bodyOf(request);
      const options: CreateMlflowGatewayModelDefinitionOptions = {
        name: requiredString(body, "name"),
        secret_id: requiredString(body, "secret_id"),
        provider: requiredString(body, "provider"),
        model_name: requiredString(body, "model_name"),
      };
      for (const key of [
        "input_cost_per_token",
        "output_cost_per_token",
        "cache_read_input_token_cost",
        "cache_creation_input_token_cost",
      ] as const) {
        const rate = optionalNumber(body, key);
        if (rate !== undefined) options[key] = rate;
      }
      const createdBy = optionalString(body, "created_by");
      if (createdBy !== undefined) options.created_by = createdBy;
      return { model_definition: await gateway.createModelDefinition(options) };
    });
    app.get("/api/3.0/mlflow/gateway/model-definitions/get", async (request) => {
      const query = queryOf(request);
      return { model_definition: await gateway.getModelDefinition(requiredString(query, "model_definition_id")) };
    });
    app.get("/api/3.0/mlflow/gateway/model-definitions/list", async (request) => {
      const query = queryOf(request);
      const provider = optionalString(query, "provider");
      const secretId = optionalString(query, "secret_id");
      const modelDefinitions = await gateway.listModelDefinitions({
        ...(provider === undefined ? {} : { provider }),
        ...(secretId === undefined ? {} : { secret_id: secretId }),
      });
      return {
        model_definitions: await this.filterNativeAuthGatewayModelDefinitions(request, modelDefinitions),
      };
    });
    app.post("/api/3.0/mlflow/gateway/model-definitions/update", async (request) => {
      const body = bodyOf(request);
      const options: UpdateMlflowGatewayModelDefinitionOptions = {};
      const name = optionalString(body, "name");
      const secretId = optionalString(body, "secret_id");
      const provider = optionalString(body, "provider");
      const modelName = optionalString(body, "model_name");
      const updatedBy = optionalString(body, "updated_by");
      if (name !== undefined) options.name = name;
      if (secretId !== undefined) options.secret_id = secretId;
      if (provider !== undefined) options.provider = provider;
      if (modelName !== undefined) options.model_name = modelName;
      for (const key of [
        "input_cost_per_token",
        "output_cost_per_token",
        "cache_read_input_token_cost",
        "cache_creation_input_token_cost",
      ] as const) {
        const rate = optionalNumber(body, key);
        if (rate !== undefined) options[key] = rate;
      }
      if (updatedBy !== undefined) options.updated_by = updatedBy;
      return {
        model_definition: await gateway.updateModelDefinition(requiredString(body, "model_definition_id"), options),
      };
    });
    app.delete("/api/3.0/mlflow/gateway/model-definitions/delete", async (request) => {
      const body = deleteBodyOrQuery(request);
      await gateway.deleteModelDefinition(requiredString(body, "model_definition_id"));
      return {};
    });

    app.post("/api/3.0/mlflow/gateway/endpoints/create", async (request) => {
      const body = bodyOf(request);
      const options: CreateMlflowGatewayEndpointOptions = {
        model_configs: gatewayModelConfigs(body.model_configs),
      };
      const name = optionalString(body, "name");
      const createdBy = optionalString(body, "created_by");
      const routingStrategy = optionalString(body, "routing_strategy");
      const experimentId = optionalString(body, "experiment_id");
      const usageTracking = optionalBoolean(body, "usage_tracking");
      if (name !== undefined) options.name = name;
      if (createdBy !== undefined) options.created_by = createdBy;
      if (routingStrategy !== undefined) options.routing_strategy = gatewayRoutingStrategy(routingStrategy);
      if (body.fallback_config !== undefined) options.fallback_config = gatewayFallbackConfig(body.fallback_config);
      if (experimentId !== undefined) options.experiment_id = experimentId;
      if (usageTracking !== undefined) options.usage_tracking = usageTracking;
      return { endpoint: await gateway.createEndpoint(options) };
    });
    app.get("/api/3.0/mlflow/gateway/endpoints/get", async (request) => {
      const query = queryOf(request);
      return {
        endpoint: await gateway.getEndpoint(
          optionalString(query, "endpoint_id"),
          optionalString(query, "name"),
        ),
      };
    });
    app.get("/api/3.0/mlflow/gateway/endpoints/list", async (request) => {
      const query = queryOf(request);
      const provider = optionalString(query, "provider");
      const secretId = optionalString(query, "secret_id");
      const endpoints = await gateway.listEndpoints({
        ...(provider === undefined ? {} : { provider }),
        ...(secretId === undefined ? {} : { secret_id: secretId }),
      });
      return {
        endpoints: await this.filterNativeAuthGatewayEndpoints(request, endpoints, "READ"),
      };
    });
    app.post("/api/3.0/mlflow/gateway/endpoints/update", async (request) => {
      const body = bodyOf(request);
      const options: UpdateMlflowGatewayEndpointOptions = { endpoint_id: requiredString(body, "endpoint_id") };
      const name = optionalString(body, "name");
      const updatedBy = optionalString(body, "updated_by");
      const routingStrategy = optionalString(body, "routing_strategy");
      const experimentId = optionalString(body, "experiment_id");
      const usageTracking = optionalBoolean(body, "usage_tracking");
      if (name !== undefined) options.name = name;
      if (updatedBy !== undefined) options.updated_by = updatedBy;
      if (body.model_configs !== undefined) options.model_configs = gatewayModelConfigs(body.model_configs);
      if (routingStrategy !== undefined) options.routing_strategy = gatewayRoutingStrategy(routingStrategy);
      if (body.fallback_config !== undefined) options.fallback_config = gatewayFallbackConfig(body.fallback_config);
      if (experimentId !== undefined) options.experiment_id = experimentId;
      if (usageTracking !== undefined) options.usage_tracking = usageTracking;
      return { endpoint: await gateway.updateEndpoint(options) };
    });
    app.delete("/api/3.0/mlflow/gateway/endpoints/delete", async (request) => {
      const body = deleteBodyOrQuery(request);
      await gateway.deleteEndpoint(requiredString(body, "endpoint_id"));
      return {};
    });
    app.post("/api/3.0/mlflow/gateway/budgets/create", async (request) => {
      const body = bodyOf(request);
      const options: CreateMlflowGatewayBudgetPolicyOptions = {
        budget_amount: requiredNumber(body, "budget_amount"),
        duration: gatewayBudgetDuration(body.duration),
        target_scope: requiredString(body, "target_scope") as MlflowGatewayBudgetTargetScope,
        budget_action: requiredString(body, "budget_action") as MlflowGatewayBudgetAction,
      };
      const unit = optionalString(body, "budget_unit");
      const targetValue = optionalString(body, "target_value");
      const workspace = optionalString(body, "workspace");
      const createdBy = optionalString(body, "created_by");
      if (unit !== undefined) options.budget_unit = unit as "USD";
      if (targetValue !== undefined) options.target_value = targetValue;
      if (workspace !== undefined) options.workspace = workspace;
      if (createdBy !== undefined) options.created_by = createdBy;
      return { budget_policy: await this.gatewayBudgets.createPolicy(options) };
    });
    app.get("/api/3.0/mlflow/gateway/budgets/get", async (request) => {
      const query = queryOf(request);
      return { budget_policy: await this.gatewayBudgets.getPolicy(requiredString(query, "budget_policy_id")) };
    });
    app.post("/api/3.0/mlflow/gateway/budgets/update", async (request) => {
      const body = bodyOf(request);
      const options: UpdateMlflowGatewayBudgetPolicyOptions = {};
      const unit = optionalString(body, "budget_unit");
      const amount = optionalNumber(body, "budget_amount");
      const scope = optionalString(body, "target_scope");
      const action = optionalString(body, "budget_action");
      const targetValue = optionalString(body, "target_value");
      const workspace = optionalString(body, "workspace");
      const updatedBy = optionalString(body, "updated_by");
      if (unit !== undefined) options.budget_unit = unit as "USD";
      if (amount !== undefined) options.budget_amount = amount;
      if (body.duration !== undefined) options.duration = gatewayBudgetDuration(body.duration);
      if (scope !== undefined) options.target_scope = scope as MlflowGatewayBudgetTargetScope;
      if (action !== undefined) options.budget_action = action as MlflowGatewayBudgetAction;
      if (body.target_value === null) options.target_value = null;
      else if (targetValue !== undefined) options.target_value = targetValue;
      if (workspace !== undefined) options.workspace = workspace;
      if (updatedBy !== undefined) options.updated_by = updatedBy;
      return {
        budget_policy: await this.gatewayBudgets.updatePolicy(requiredString(body, "budget_policy_id"), options),
      };
    });
    app.delete("/api/3.0/mlflow/gateway/budgets/delete", async (request) => {
      const body = deleteBodyOrQuery(request);
      await this.gatewayBudgets.deletePolicy(requiredString(body, "budget_policy_id"));
      return {};
    });
    app.get("/api/3.0/mlflow/gateway/budgets/list", async (request) => {
      const query = queryOf(request);
      const options: ListMlflowGatewayBudgetPoliciesOptions = {};
      const maxResults = optionalInteger(query, "max_results");
      const pageToken = optionalString(query, "page_token");
      if (maxResults !== undefined) options.maxResults = maxResults;
      if (pageToken !== undefined) options.pageToken = pageToken;
      const result = await this.gatewayBudgets.listPolicies(options);
      return {
        ...result,
        budget_policies: await this.filterNativeAuthResources(
          request,
          result.budget_policies,
          "gateway_budget_policy",
          (policy) => policy.budget_policy_id,
        ),
      };
    });
    app.get("/api/3.0/mlflow/gateway/budgets/windows", async (request) => {
      const windows = await this.gatewayBudgets.listWindows();
      return {
        windows: await this.filterNativeAuthResources(
          request,
          windows,
          "gateway_budget_policy",
          (window) => window.budget_policy_id,
        ),
      };
    });
    app.post("/api/3.0/mlflow/gateway/guardrails/create", async (request) => {
      const body = bodyOf(request);
      const options: CreateMlflowGatewayGuardrailOptions = {
        name: requiredString(body, "name"),
        scorer_id: requiredString(body, "scorer_id"),
        scorer_version: requiredInteger(body, "scorer_version"),
        stage: requiredString(body, "stage") as MlflowGatewayGuardrailStage,
        action: requiredString(body, "action") as MlflowGatewayGuardrailAction,
      };
      const actionEndpointId = optionalString(body, "action_endpoint_id");
      const createdBy = optionalString(body, "created_by");
      if (actionEndpointId !== undefined) options.action_endpoint_id = actionEndpointId;
      if (createdBy !== undefined) options.created_by = createdBy;
      return { guardrail: await this.gateway.createGuardrail(options) };
    });
    app.get("/api/3.0/mlflow/gateway/guardrails/get", async (request) => {
      const query = queryOf(request);
      return { guardrail: await this.gateway.getGuardrail(requiredString(query, "guardrail_id")) };
    });
    app.delete("/api/3.0/mlflow/gateway/guardrails/delete", async (request) => {
      const body = deleteBodyOrQuery(request);
      await this.gateway.deleteGuardrail(requiredString(body, "guardrail_id"));
      return {};
    });
    app.get("/api/3.0/mlflow/gateway/guardrails/list", async (request) => {
      const query = queryOf(request);
      const options: ListMlflowGatewayGuardrailsOptions = {};
      const maxResults = optionalInteger(query, "max_results");
      const pageToken = optionalString(query, "page_token");
      if (maxResults !== undefined) options.maxResults = maxResults;
      if (pageToken !== undefined) options.pageToken = pageToken;
      const result = await this.gateway.listGuardrails(options);
      return {
        ...result,
        guardrails: await this.filterNativeAuthGatewayGuardrails(request, result.guardrails),
      };
    });
    app.post("/api/3.0/mlflow/gateway/guardrails/add-to-endpoint", async (request) => {
      const body = bodyOf(request);
      return {
        config: await this.gateway.addGuardrailToEndpoint(
          requiredString(body, "endpoint_id"),
          requiredString(body, "guardrail_id"),
          requiredInteger(body, "execution_order"),
          optionalString(body, "created_by"),
        ),
      };
    });
    app.delete("/api/3.0/mlflow/gateway/guardrails/remove-from-endpoint", async (request) => {
      const body = deleteBodyOrQuery(request);
      await this.gateway.removeGuardrailFromEndpoint(
        requiredString(body, "endpoint_id"),
        requiredString(body, "guardrail_id"),
      );
      return {};
    });
    app.get("/api/3.0/mlflow/gateway/guardrails/list-for-endpoint", async (request) => {
      const query = queryOf(request);
      const configs = await this.gateway.listEndpointGuardrails(requiredString(query, "endpoint_id"));
      return { configs: await this.filterNativeAuthGatewayGuardrailConfigs(request, configs) };
    });
    app.patch("/api/3.0/mlflow/gateway/guardrails/update-config", async (request) => {
      const body = bodyOf(request);
      const options: UpdateMlflowGatewayGuardrailConfigOptions = {
        endpoint_id: requiredString(body, "endpoint_id"),
        guardrail_id: requiredString(body, "guardrail_id"),
        execution_order: requiredInteger(body, "execution_order"),
      };
      await this.gateway.updateEndpointGuardrailConfig(options);
      return {};
    });
    app.post("/api/3.0/mlflow/gateway/endpoints/bindings/create", async (request) => {
      const body = bodyOf(request);
      return {
        binding: await gateway.createEndpointBinding(
          requiredString(body, "endpoint_id"),
          requiredString(body, "resource_type"),
          requiredString(body, "resource_id"),
          optionalString(body, "created_by"),
        ),
      };
    });
    app.delete("/api/3.0/mlflow/gateway/endpoints/bindings/delete", async (request) => {
      const body = deleteBodyOrQuery(request);
      await gateway.deleteEndpointBinding(
        requiredString(body, "endpoint_id"),
        requiredString(body, "resource_type"),
        requiredString(body, "resource_id"),
      );
      return {};
    });
    app.get("/api/3.0/mlflow/gateway/endpoints/bindings/list", async (request) => {
      const query = queryOf(request);
      return {
        bindings: await gateway.listEndpointBindings(
          requiredString(query, "endpoint_id"),
          optionalString(query, "resource_type"),
          optionalString(query, "resource_id"),
        ),
      };
    });
    app.post("/api/3.0/mlflow/gateway/endpoints/models/attach", async (request) => {
      const body = bodyOf(request);
      const createdBy = optionalString(body, "created_by");
      return {
        mapping: await gateway.attachModel(
          requiredString(body, "endpoint_id"),
          gatewayModelConfig(body.model_config),
          createdBy,
        ),
      };
    });
    app.post("/api/3.0/mlflow/gateway/endpoints/models/detach", async (request) => {
      const body = bodyOf(request);
      await gateway.detachModel(requiredString(body, "endpoint_id"), requiredString(body, "model_definition_id"));
      return {};
    });
    app.post("/api/3.0/mlflow/gateway/endpoints/set-tag", async (request) => {
      const body = bodyOf(request);
      await gateway.setEndpointTag(
        requiredString(body, "endpoint_id"),
        requiredString(body, "key"),
        requiredString(body, "value", true),
      );
      return {};
    });
    app.delete("/api/3.0/mlflow/gateway/endpoints/delete-tag", async (request) => {
      const body = deleteBodyOrQuery(request);
      await gateway.deleteEndpointTag(requiredString(body, "endpoint_id"), requiredString(body, "key"));
      return {};
    });

    app.post("/api/2.0/mlflow/webhooks", async (request) => {
      const body = bodyOf(request);
      const options: CreateMlflowWebhookOptions = {
        name: requiredString(body, "name"),
        url: requiredString(body, "url"),
        events: webhookEventsFromBody(body.events),
      };
      const description = optionalString(body, "description");
      const secret = optionalString(body, "secret");
      const status = optionalString(body, "status");
      if (description !== undefined) options.description = description;
      if (secret !== undefined) options.secret = secret;
      if (status !== undefined) options.status = parseWebhookStatus(status);
      await validateWebhookUrl(options.url, this.allowPrivateWebhookTargets);
      return { webhook: await store.createWebhook(options) };
    });
    app.get("/api/2.0/mlflow/webhooks", async (request) => {
      const query = queryOf(request);
      const maxResults = optionalInteger(query, "max_results");
      const pageToken = optionalString(query, "page_token");
      return await store.listWebhooks({
        ...(maxResults === undefined ? {} : { maxResults }),
        ...(pageToken === undefined ? {} : { pageToken }),
      });
    });
    app.get("/api/2.0/mlflow/webhooks/:webhook_id", async (request) => {
      const params = request.params as Record<string, string>;
      return { webhook: await store.getWebhook(requiredPathParameter(params.webhook_id, "webhook_id")) };
    });
    app.patch("/api/2.0/mlflow/webhooks/:webhook_id", async (request) => {
      const params = request.params as Record<string, string>;
      const body = bodyOf(request);
      const options: UpdateMlflowWebhookOptions = {};
      const name = optionalString(body, "name");
      const description = optionalString(body, "description");
      const url = optionalString(body, "url");
      const secret = optionalString(body, "secret");
      const status = optionalString(body, "status");
      if (name !== undefined) options.name = name;
      if (description !== undefined) options.description = description;
      if (url !== undefined) {
        await validateWebhookUrl(url, this.allowPrivateWebhookTargets);
        options.url = url;
      }
      if (body.events !== undefined) options.events = webhookEventsFromBody(body.events);
      if (secret !== undefined) options.secret = secret;
      if (status !== undefined) options.status = parseWebhookStatus(status);
      return { webhook: await store.updateWebhook(requiredPathParameter(params.webhook_id, "webhook_id"), options) };
    });
    app.delete("/api/2.0/mlflow/webhooks/:webhook_id", async (request) => {
      const params = request.params as Record<string, string>;
      await store.deleteWebhook(requiredPathParameter(params.webhook_id, "webhook_id"));
      return {};
    });
    app.post("/api/2.0/mlflow/webhooks/:webhook_id/test", async (request) => {
      const params = request.params as Record<string, string>;
      const body = bodyOf(request);
      const webhookId = requiredPathParameter(params.webhook_id, "webhook_id");
      const webhook = await store.getWebhook(webhookId);
      const target = await store.getWebhookDeliveryTarget(webhookId);
      const requestedEvent = body.event === undefined ? undefined : parseWebhookEvent(body.event);
      const event = requestedEvent === undefined
        ? webhook.events.length > 0 ? normalizeWebhookEvent(webhook.events[0]!) : undefined
        : normalizeWebhookEvent(requestedEvent);
      if (event === undefined) throw invalidParameter("A webhook test requires at least one subscribed event.");
      return { result: await testWebhook(target, event, this.allowPrivateWebhookTargets) };
    });

    app.get("/", async (_request, reply) => {
      const reviewUser = this.auth?.mode === "basic" ? this.auth.username : "default";
      return reply.type("text/html; charset=utf-8").send(renderMlflowHome(reviewUser));
    });
    app.get("/health", async (_request, reply) => reply.type("text/plain; charset=utf-8").send("OK"));
    app.get("/version", async (_request, reply) => reply.type("text/plain; charset=utf-8").send(packageVersion));
    const buildServerInfo = () => ({
      store_type: "SqlStore",
      trace_search_regex_supported: true,
      workspaces_enabled: this.workspacesEnabled,
      trace_archival_enabled: this.traceArchivalConfig !== undefined,
      multipart_uploads_enabled: false,
      multipart_downloads_enabled: false,
      artifact_serving_enabled: true,
      presigned_upload_run_id_supported: this.store.supportsPresignedArtifactUploads,
      presigned_upload_model_id_supported: this.store.supportsPresignedArtifactUploads,
      model_artifact_presigned_downloads_supported: this.store.supportsPresignedArtifactDownloads,
      artifacts_presigned_only: false,
      features_enabled: {
        gateway: true,
        gateway_budgets: true,
        gateway_guardrails: true,
        tracking_mcp: true,
        prompt_optimization: this.promptOptimizationEnabled,
        scheduled_issue_detection: true,
      },
    });
    app.get("/api/3.0/mlflow/server-info", async () => buildServerInfo());
    app.get("/ajax-api/3.0/mlflow/server-info", async () => buildServerInfo());

    app.post("/gateway/:endpoint_name/mlflow/invocations", async (request, reply) => {
      const params = request.params as Record<string, string>;
      const endpointName = requiredPathParameter(params.endpoint_name, "endpoint_name");
      const body = bodyOf(request);
      const hasMessages = Array.isArray(body.messages);
      const hasInput = body.input !== undefined;
      if (hasMessages === hasInput) throw invalidParameter("Gateway invocations must contain exactly one of messages or input.");
      return await this.gatewayInvocation(reply, endpointName, {
        kind: hasMessages ? "chat" : "embeddings",
        style: "mlflow",
        payload: body,
        headers: request.headers,
      });
    });
    app.post("/gateway/mlflow/v1/chat/completions", async (request, reply) => {
      const body = bodyOf(request);
      return await this.gatewayInvocation(reply, requiredString(body, "model"), {
        kind: "chat",
        style: "openai",
        payload: body,
        headers: request.headers,
      });
    });
    app.get("/gateway/mlflow/v1/models", async (request) => {
      const endpoints = await gateway.listEndpoints();
      const usableEndpoints = await this.filterNativeAuthGatewayEndpoints(request, endpoints, "USE");
      return {
        object: "list",
        data: usableEndpoints.map((endpoint) => ({
          id: endpoint.name,
          object: "model",
          created: Math.floor(endpoint.created_at / 1000),
          owned_by: "mlflow",
        })),
      };
    });
    app.post("/gateway/openai/v1/chat/completions", async (request, reply) => {
      const body = bodyOf(request);
      return await this.gatewayInvocation(reply, requiredString(body, "model"), {
        kind: "chat",
        style: "openai",
        payload: body,
        headers: request.headers,
      });
    });
    app.post("/gateway/openai/v1/embeddings", async (request, reply) => {
      const body = bodyOf(request);
      return await this.gatewayInvocation(reply, requiredString(body, "model"), {
        kind: "embeddings",
        style: "openai",
        payload: body,
        headers: request.headers,
      });
    });
    app.post("/gateway/openai/v1/responses", async (request, reply) => {
      const body = bodyOf(request);
      return await this.gatewayInvocation(reply, requiredString(body, "model"), {
        kind: "responses",
        style: "openai",
        payload: body,
        headers: request.headers,
      });
    });
    app.post("/gateway/openai/v1/responses/compact", async (request, reply) => {
      const body = bodyOf(request);
      if (body.stream === true) throw invalidParameter("OpenAI Responses compaction does not support streaming.");
      return await this.gatewayInvocation(reply, requiredString(body, "model"), {
        kind: "responses-compact",
        style: "openai",
        payload: body,
        headers: request.headers,
      });
    });
    app.post("/gateway/anthropic/v1/messages", async (request, reply) => {
      const body = bodyOf(request);
      return await this.gatewayInvocation(reply, requiredString(body, "model"), {
        kind: "anthropic-messages",
        style: "anthropic",
        payload: body,
        headers: request.headers,
      });
    });

    app.post("/v1/traces", async (request, reply) => {
      const mediaType = requestMediaType(request);
      if (mediaType !== "application/json" && mediaType !== "application/x-protobuf" && mediaType !== "application/protobuf") {
        throw invalidParameter("OTLP trace requests must use application/json or application/x-protobuf.");
      }

      const experimentId = requiredHeader(request, "x-mlflow-experiment-id");
      const runId = optionalHeader(request, "x-mlflow-run-id");
      const contentEncoding = optionalHeader(request, "content-encoding") ?? "identity";
      let payload: Buffer;
      let spans: ParsedOtlpSpan[];
      if (mediaType === "application/json") {
        const body = bodyOf(request);
        spans = parseOtlpJson(body);
        payload = rawRequestPayloads.get(body) ?? Buffer.from(JSON.stringify(body));
      } else {
        if (!Buffer.isBuffer(request.body)) throw invalidParameter("OTLP protobuf request body must be binary data.");
        payload = request.body;
        spans = parseOtlpProtobuf(decodeContentEncoding(request.body, contentEncoding, this.bodyLimit));
      }

      await store.logTraceExport({
        experimentId,
        ...(runId === undefined ? {} : { runId }),
        contentType: mediaType,
        contentEncoding,
        payload,
        spans,
      });
      return reply.code(200).type(mediaType).send(mediaType === "application/json" ? {} : Buffer.alloc(0));
    });

    app.post("/api/2.0/mlflow/traces", async (request) => {
      const body = bodyOf(request);
      const metadata = traceKeyValueMap(body.request_metadata, "request_metadata");
      const tags = traceKeyValueMap(body.tags, "tags");
      return {
        trace_info: await store.startTraceV2(
          requiredString(body, "experiment_id"),
          optionalInteger(body, "timestamp_ms") ?? Date.now(),
          metadata,
          tags,
        ),
      };
    });
    app.patch("/api/2.0/mlflow/traces/:request_id", async (request) => {
      const params = request.params as Record<string, string>;
      const requestId = requiredPathParameter(params.request_id, "request_id");
      const body = bodyOf(request);
      if (body.request_id !== undefined && body.request_id !== requestId) {
        throw invalidParameter("The request_id does not match the requested trace.");
      }
      return {
        trace_info: await store.endTraceV2(
          requestId,
          optionalInteger(body, "timestamp_ms") ?? Date.now(),
          parseTraceStatus(body.status, "OK"),
          traceKeyValueMap(body.request_metadata, "request_metadata"),
          traceKeyValueMap(body.tags, "tags"),
        ),
      };
    });
    app.get("/api/2.0/mlflow/traces", async (request) => {
      const query = queryOf(request);
      const experimentIds = await this.filterNativeAuthTraceExperimentIds(
        request,
        stringArray(query.experiment_ids, "experiment_ids"),
      );
      const result = await store.searchTraces(traceSearchOptions(query, experimentIds));
      const visibleTraces = await this.filterNativeAuthResources(
        request,
        result.traces,
        "trace",
        () => "*",
        (trace) => ({
          resourceType: "experiment",
          resourceId: trace.trace_location.mlflow_experiment.experiment_id,
        }),
      );
      return {
        traces: await Promise.all(visibleTraces.map((trace) => store.getTraceInfoV2(trace.trace_id))),
        ...(result.next_page_token === undefined ? {} : { next_page_token: result.next_page_token }),
      };
    });
    app.post("/api/3.0/mlflow/traces", async (request) => {
      const body = bodyOf(request);
      const trace = record(body.trace, "'trace' must be an object.");
      const info = record(trace.trace_info, "'trace.trace_info' must be an object.");
      const location = record(info.trace_location, "'trace_info.trace_location' must be an object.");
      const locationType = location.type;
      if (locationType !== "MLFLOW_EXPERIMENT" && locationType !== 1) {
        throw invalidParameter("This tracking server supports trace locations of type MLFLOW_EXPERIMENT.");
      }
      const mlflowExperiment = record(location.mlflow_experiment, "'trace_info.trace_location.mlflow_experiment' must be an object.");
      const clientRequestId = optionalString(info, "client_request_id");
      const requestPreview = optionalString(info, "request_preview") ?? optionalString(info, "request");
      const responsePreview = optionalString(info, "response_preview") ?? optionalString(info, "response");
      const assessments = info.assessments === undefined ? [] : info.assessments;
      if (!Array.isArray(assessments)) throw invalidParameter("'trace_info.assessments' must be an array.");
      const traceInfo = await store.startTraceV3({
        traceId: requiredString(info, "trace_id"),
        experimentId: requiredString(mlflowExperiment, "experiment_id"),
        ...(clientRequestId === undefined ? {} : { clientRequestId }),
        timestampMs: protobufTimestampToMilliseconds(info.request_time, "trace_info.request_time"),
        executionTimeMs: protobufDurationToMilliseconds(info.execution_duration, "trace_info.execution_duration"),
        state: parseTraceState(info.state),
        ...(requestPreview === undefined ? {} : { requestPreview }),
        ...(responsePreview === undefined ? {} : { responsePreview }),
        metadata: info.trace_metadata === undefined ? {} : promptStringMap(info.trace_metadata, "trace_info.trace_metadata"),
        tags: info.tags === undefined ? {} : promptStringMap(info.tags, "trace_info.tags"),
        assessments: assessments.map((assessment) => record(assessment, "Each trace assessment must be an object.")),
      });
      return { trace: { trace_info: traceInfo, spans: [] } };
    });
    app.post("/api/3.0/mlflow/traces/search", async (request) => {
      const body = bodyOf(request);
      const requestedExperimentIds = body.locations === undefined
        ? stringArray(body.experiment_ids, "experiment_ids")
        : traceExperimentIds(body.locations);
      const experimentIds = await this.filterNativeAuthTraceExperimentIds(request, requestedExperimentIds);
      const result = await store.searchTraces(traceSearchOptions(body, experimentIds));
      const visibleTraces = await this.filterNativeAuthResources(
        request,
        result.traces,
        "trace",
        () => "*",
        (trace) => ({
          resourceType: "experiment",
          resourceId: trace.trace_location.mlflow_experiment.experiment_id,
        }),
      );
      return {
        ...result,
        traces: await this.filterNativeAuthTraceAssessments(request, visibleTraces),
      };
    });
    app.post("/api/3.0/mlflow/traces/calculate-filter-correlation", async (request) => {
      const body = bodyOf(request);
      const experimentIds = await this.filterNativeAuthTraceExperimentIds(
        request,
        stringArray(body.experiment_ids, "experiment_ids"),
      );
      return await store.calculateTraceFilterCorrelation(
        experimentIds,
        requiredString(body, "filter_string1"),
        requiredString(body, "filter_string2"),
        optionalString(body, "base_filter"),
      );
    });
    app.post("/api/3.0/mlflow/traces/metrics", async (request) => {
      const options = parseTraceMetricQuery(bodyOf(request));
      const traceVisibleExperimentIds = await this.filterNativeAuthTraceExperimentIds(request, options.experimentIds);
      const experimentIds = options.viewType === "ASSESSMENTS"
        ? await this.filterNativeAuthResources(
          request,
          traceVisibleExperimentIds,
          "assessment",
          () => "*",
          (experimentId) => ({
            resourceType: "trace",
            resourceId: "*",
            container: { resourceType: "experiment", resourceId: experimentId },
          }),
        )
        : traceVisibleExperimentIds;
      if (experimentIds.length === 0) return { data_points: [] };
      return await store.queryTraceMetrics({ ...options, experimentIds });
    });
    app.get("/api/3.0/mlflow/traces/get", async (request) => {
      const query = queryOf(request);
      const trace = await store.getTrace(requiredString(query, "trace_id"), { allowPartial: optionalBoolean(query, "allow_partial") ?? false });
      const [traceInfo] = await this.filterNativeAuthTraceAssessments(request, [trace.trace_info]);
      return { trace: encodeTraceForRest({ ...trace, trace_info: traceInfo! }) };
    });
    app.get("/api/3.0/mlflow/traces/batchGet", async (request) => {
      const query = queryOf(request);
      const traceIds = stringArray(query.trace_ids, "trace_ids");
      const experimentIds = stringArray(query.experiment_ids, "experiment_ids", true);
      const traces = await store.batchGetTraces(traceIds, experimentIds);
      const visibleTraces = await this.filterNativeAuthResources(
        request,
        traces,
        "trace",
        () => "*",
        (trace) => ({
          resourceType: "experiment",
          resourceId: trace.trace_info.trace_location.mlflow_experiment.experiment_id,
        }),
      );
      const visibleTraceInfos = await this.filterNativeAuthTraceAssessments(request, visibleTraces.map((trace) => trace.trace_info));
      return {
        traces: visibleTraces.map((trace, index) => encodeTraceForRest({ ...trace, trace_info: visibleTraceInfos[index]! })),
      };
    });
    app.post("/api/3.0/mlflow/traces/batchGetInfos", async (request) => {
      const body = bodyOf(request);
      const traceIds = stringArray(body.trace_ids, "trace_ids");
      const experimentIds = stringArray(body.experiment_ids, "experiment_ids", true);
      const traceInfos = await store.batchGetTraceInfos(traceIds, experimentIds);
      const visibleTraceInfos = await this.filterNativeAuthResources(
        request,
        traceInfos,
        "trace",
        () => "*",
        (trace) => ({
          resourceType: "experiment",
          resourceId: trace.trace_location.mlflow_experiment.experiment_id,
        }),
      );
      return {
        trace_infos: await this.filterNativeAuthTraceAssessments(request, visibleTraceInfos),
      };
    });
    app.post("/api/2.0/mlflow/traces/link-to-run", async (request) => {
      const body = bodyOf(request);
      await store.linkTracesToRun(stringArray(body.trace_ids, "trace_ids"), requiredString(body, "run_id"));
      return {};
    });
    app.post("/api/2.0/mlflow/traces/link-prompts", async (request) => {
      const body = bodyOf(request);
      if (!Array.isArray(body.prompt_versions)) throw invalidParameter("'prompt_versions' must be an array.");
      const promptVersions = body.prompt_versions.map((value) => {
        const prompt = record(value, "Each prompt version must be an object.");
        const rawVersion = requiredString(prompt, "version");
        const version = Number(rawVersion);
        if (!Number.isSafeInteger(version) || version < 1 || String(version) !== rawVersion) {
          throw invalidParameter("Prompt versions must be positive integer strings.");
        }
        return { name: requiredString(prompt, "name"), version };
      });
      await store.linkPromptsToTrace(requiredString(body, "trace_id"), promptVersions);
      return {};
    });
    app.get("/api/2.0/mlflow/traces/:request_id/info", async (request) => {
      const params = request.params as Record<string, string>;
      return { trace_info: await store.getTraceInfoV2(requiredString(params, "request_id")) };
    });
    app.get("/api/3.0/mlflow/traces/:trace_id", async (request) => {
      const params = request.params as Record<string, string>;
      const traceInfo = await store.getTraceInfoV3(requiredString(params, "trace_id"));
      const [visibleTraceInfo] = await this.filterNativeAuthTraceAssessments(request, [traceInfo]);
      return { trace: { trace_info: visibleTraceInfo!, spans: [] } };
    });
    app.get("/api/3.0/mlflow/traces/:trace_id/assessments/:assessment_id", async (request) => {
      const params = request.params as Record<string, string>;
      return { assessment: await store.getAssessment(requiredString(params, "trace_id"), requiredString(params, "assessment_id")) };
    });
    app.post("/api/3.0/mlflow/traces/:trace_id/assessments", async (request) => {
      const body = bodyOf(request);
      const assessment = record(body.assessment, "'assessment' must be an object.");
      const params = request.params as Record<string, string>;
      const traceId = requiredString(params, "trace_id");
      if (assessment.trace_id !== undefined && assessment.trace_id !== traceId) {
        throw invalidParameter("The assessment trace_id does not match the requested trace.");
      }
      return { assessment: await store.createAssessment({ ...assessment, trace_id: traceId }) };
    });
    app.patch("/api/3.0/mlflow/traces/:trace_id/assessments/:assessment_id", async (request) => {
      const body = bodyOf(request);
      const assessment = record(body.assessment, "'assessment' must be an object.");
      const params = request.params as Record<string, string>;
      return {
        assessment: await store.updateAssessment(
          requiredString(params, "trace_id"),
          requiredString(params, "assessment_id"),
          assessment,
          parseFieldMask(body.update_mask),
        ),
      };
    });
    app.delete("/api/3.0/mlflow/traces/:trace_id/assessments/:assessment_id", async (request) => {
      const params = request.params as Record<string, string>;
      const traceId = requiredString(params, "trace_id");
      const assessmentId = requiredString(params, "assessment_id");
      if (request.body !== undefined) {
        const body = bodyOf(request);
        if (body.trace_id !== undefined && body.trace_id !== traceId) throw invalidParameter("The assessment trace_id does not match the requested trace.");
        if (body.assessment_id !== undefined && body.assessment_id !== assessmentId) throw invalidParameter("The assessment_id does not match the requested assessment.");
      }
      await store.deleteAssessment(traceId, assessmentId);
      return {};
    });
    app.patch("/api/2.0/mlflow/traces/:request_id/tags", async (request) => {
      const params = request.params as Record<string, string>;
      const body = bodyOf(request);
      const requestId = requiredString(params, "request_id");
      if (body.request_id !== undefined && body.request_id !== requestId) throw invalidParameter("The request_id does not match the requested trace.");
      await store.setTraceTag(requestId, requiredString(body, "key"), requiredString(body, "value", true));
      return {};
    });
    app.patch("/api/3.0/mlflow/traces/:trace_id/tags", async (request) => {
      const params = request.params as Record<string, string>;
      const body = bodyOf(request);
      const traceId = requiredString(params, "trace_id");
      if (body.trace_id !== undefined && body.trace_id !== traceId) throw invalidParameter("The trace_id does not match the requested trace.");
      await store.setTraceTag(traceId, requiredString(body, "key"), requiredString(body, "value", true));
      return {};
    });
    app.delete("/api/2.0/mlflow/traces/:request_id/tags", async (request) => {
      const params = request.params as Record<string, string>;
      const requestId = requiredString(params, "request_id");
      const body = deleteBodyOrQuery(request);
      if (body.request_id !== undefined && body.request_id !== requestId) throw invalidParameter("The request_id does not match the requested trace.");
      await store.deleteTraceTag(requestId, requiredString(body, "key"));
      return {};
    });
    app.delete("/api/3.0/mlflow/traces/:trace_id/tags", async (request) => {
      const params = request.params as Record<string, string>;
      const traceId = requiredString(params, "trace_id");
      const body = deleteBodyOrQuery(request);
      if (body.trace_id !== undefined && body.trace_id !== traceId) throw invalidParameter("The trace_id does not match the requested trace.");
      await store.deleteTraceTag(traceId, requiredString(body, "key"));
      return {};
    });
    app.post("/api/2.0/mlflow/traces/delete-traces", async (request) =>
      deleteTracesRequest(store, bodyOf(request), onArchiveCleanupFailure));
    app.post("/api/3.0/mlflow/traces/delete-traces", async (request) =>
      deleteTracesRequest(store, bodyOf(request), onArchiveCleanupFailure));

    app.post("/api/3.0/mlflow/issues", async (request) => {
      const body = bodyOf(request);
      const options: CreateMlflowIssueOptions = {
        experimentId: requiredString(body, "experiment_id"),
        name: requiredString(body, "name"),
        description: requiredString(body, "description"),
      };
      const status = optionalString(body, "status");
      const severity = optionalString(body, "severity");
      const sourceRunId = optionalString(body, "source_run_id");
      const createdBy = optionalString(body, "created_by");
      const issueId = optionalString(body, "issue_id");
      const lastSeen = optionalInteger(body, "last_seen_timestamp");
      if (status !== undefined) options.status = status as MlflowIssueStatus;
      if (severity !== undefined) options.severity = severity as MlflowIssueSeverity;
      if (body.root_causes !== undefined && body.root_causes !== null) options.rootCauses = stringArray(body.root_causes, "root_causes");
      if (sourceRunId !== undefined) options.sourceRunId = sourceRunId;
      if (body.categories !== undefined && body.categories !== null) options.categories = stringArray(body.categories, "categories");
      if (createdBy !== undefined) options.createdBy = createdBy;
      if (issueId !== undefined) options.issueId = issueId;
      if (lastSeen !== undefined) options.lastSeenTimestamp = lastSeen;
      const metadata = optionalJsonStringMap(body.metadata, "metadata");
      if (metadata !== undefined) options.metadata = metadata;
      const issue = await store.createIssue(options);
      return { issue: (await this.filterNativeAuthIssueRunReferences(request, [issue]))[0]! };
    });
    app.patch("/api/3.0/mlflow/issues/:issue_id", async (request) => {
      const params = request.params as Record<string, string>;
      const body = bodyOf(request);
      const issueId = requiredString(params, "issue_id");
      if (requiredString(body, "issue_id") !== issueId) throw invalidParameter("The issue_id does not match the requested issue.");
      const options: UpdateMlflowIssueOptions = {};
      const name = optionalString(body, "name");
      const description = optionalString(body, "description");
      const status = optionalString(body, "status");
      const severity = optionalString(body, "severity");
      const lastSeen = optionalInteger(body, "last_seen_timestamp");
      const lastUpdatedBy = optionalString(body, "last_updated_by");
      if (name !== undefined) options.name = name;
      if (description !== undefined) options.description = description;
      if (status !== undefined) options.status = status as MlflowIssueStatus;
      if (severity !== undefined) options.severity = severity as MlflowIssueSeverity;
      if (body.categories !== undefined && body.categories !== null) options.categories = stringArray(body.categories, "categories");
      if (lastSeen !== undefined) options.lastSeenTimestamp = lastSeen;
      if (lastUpdatedBy !== undefined) options.lastUpdatedBy = lastUpdatedBy;
      const metadata = optionalJsonStringMap(body.metadata, "metadata");
      const deleteMetadataKeys = body.delete_metadata_keys === undefined || body.delete_metadata_keys === null
        ? undefined
        : stringArray(body.delete_metadata_keys, "delete_metadata_keys");
      if (metadata !== undefined) options.metadata = metadata;
      if (deleteMetadataKeys !== undefined) options.deleteMetadataKeys = deleteMetadataKeys;
      const issue = await store.updateIssue(issueId, options);
      return { issue: (await this.filterNativeAuthIssueRunReferences(request, [issue]))[0]! };
    });
    app.get("/api/3.0/mlflow/issues/:issue_id", async (request) => {
      const params = request.params as Record<string, string>;
      const issue = await store.getIssue(requiredString(params, "issue_id"));
      return { issue: (await this.filterNativeAuthIssueRunReferences(request, [issue]))[0]! };
    });
    app.post("/api/3.0/mlflow/issues/search", async (request) => {
      const body = bodyOf(request);
      const options: SearchMlflowIssuesOptions = {};
      const experimentId = optionalString(body, "experiment_id");
      const filterString = optionalString(body, "filter_string");
      const maxResults = optionalInteger(body, "max_results");
      const pageToken = optionalString(body, "page_token");
      const name = optionalString(body, "name");
      const view = optionalString(body, "view");
      if (experimentId !== undefined) options.experimentId = experimentId;
      if (filterString !== undefined) options.filterString = filterString;
      if (maxResults !== undefined) options.maxResults = maxResults;
      if (pageToken !== undefined) options.pageToken = pageToken;
      if (name !== undefined) options.name = name;
      if (view !== undefined) options.view = view as "basic" | "full";
      if (body.include_trace_count !== undefined && body.include_trace_count !== null) options.includeTraceCount = requiredBoolean(body, "include_trace_count");
      if (body.include_total_count !== undefined && body.include_total_count !== null) options.includeTotalCount = requiredBoolean(body, "include_total_count");
      if (body.statuses !== undefined && body.statuses !== null) options.statuses = stringArray(body.statuses, "statuses") as MlflowIssueStatus[];
      if (body.severities !== undefined && body.severities !== null) options.severities = stringArray(body.severities, "severities") as MlflowIssueSeverity[];
      if (body.categories !== undefined && body.categories !== null) options.categories = stringArray(body.categories, "categories");
      if (body.order_by !== undefined && body.order_by !== null) options.orderBy = stringArray(body.order_by, "order_by");
      const result = await store.searchIssues(options);
      const visibleIssues = await this.filterNativeAuthResources(
        request,
        result.issues,
        "experiment",
        (issue) => issue.experiment_id,
      );
      return {
        ...result,
        issues: await this.filterNativeAuthIssueRunReferences(request, visibleIssues),
      };
    });
    app.post("/api/3.0/mlflow/issues/schedule/state", async (request) => {
      const experimentId = requiredString(bodyOf(request), "experiment_id");
      const runtime = this.workspaceContext.getStore() ?? this.defaultRuntime;
      const experiment = await runtime.store.getExperiment(experimentId);
      const raw = experimentTag(experiment, issueScheduleTag);
      const schedule = parseTaggedIssueSchedule(raw, experimentTag(experiment, issueScheduleFilterTag));
      if (raw !== undefined && schedule !== undefined) {
        await this.recordTaggedIssueScheduleAuthorization(request, experimentId, raw, schedule);
      }
      return { next_fire_time_ms: await runtime.taggedIssueScheduler.sync(experimentId) };
    });
    app.post("/api/3.0/mlflow/issues/invoke", async (request) => {
      const body = bodyOf(request);
      const experimentId = requiredString(body, "experiment_id");
      const traceIds = [...new Set(stringArray(body.trace_ids, "trace_ids"))];
      if (traceIds.length === 0 || traceIds.length > 500 || traceIds.some((id) => id.trim().length === 0)) {
        throw invalidParameter("trace_ids must contain between 1 and 500 nonempty strings.");
      }
      const categories = stringArray(body.categories, "categories");
      if (categories.length > 100 || categories.join(",").length > 8000 || categories.some((item) => item.trim().length === 0 || item.length > 100)) {
        throw invalidParameter("categories must contain at most 100 nonempty strings of up to 100 characters.");
      }
      const instructions = optionalString(body, "instructions");
      if (instructions !== undefined && instructions.length > 10_000) throw invalidParameter("instructions must contain at most 10000 characters.");
      const provider = requiredString(body, "provider").toLowerCase();
      const endpoint = optionalString(body, "endpoint_name");
      const model = optionalString(body, "model");
      const secret = optionalString(body, "secret_id");
      if (!endpoint && !model) throw invalidParameter("Provide endpoint_name or both provider and model.");
      const principal = this.requestPrincipals.get(request);
      const userId = principal?.kind === "native-user" ? principal.username : gatewayUserId(request.headers);
      const runtime = this.workspaceContext.getStore() ?? this.defaultRuntime;
      const batchedDetector = await this.createConfiguredIssueDetector(runtime, provider, model, secret, endpoint,
        categories, instructions, userId);
      const run = await this.issueDetection.start({
        experimentId, traceIds, model: endpoint ? "gateway:/" + endpoint : provider + ":/" + model,
      }, batchedDetector, categories);
      return { job_id: "issue_" + run.run_id, run_id: run.run_id };
    });
    app.post("/api/3.0/mlflow/issues/detect", async (request) => {
      const body = bodyOf(request);
      const options: DetectMlflowIssuesOptions = {
        experimentId: requiredString(body, "experiment_id"),
        model: requiredString(body, "model"),
      };
      const filterString = optionalString(body, "filter_string");
      const traceIds = body.trace_ids === undefined || body.trace_ids === null ? undefined : stringArray(body.trace_ids, "trace_ids");
      const idempotencyToken = optionalString(body, "idempotency_token");
      if (filterString !== undefined) options.filterString = filterString;
      if (traceIds !== undefined) options.traceIds = traceIds;
      if (idempotencyToken !== undefined) options.idempotencyToken = idempotencyToken;
      if (body.secret_id !== undefined && body.secret_id !== null) {
        throw new MlflowServiceError("NOT_IMPLEMENTED", 501, "Stored provider secrets are not configured on this server.");
      }
      return { issue_detection_run: await this.issueDetection.start(options) };
    });
    app.get("/api/3.0/mlflow/issues/detection-runs/:run_id", async (request) => {
      const params = request.params as Record<string, string>;
      return { issue_detection_run: await this.issueDetection.get(requiredString(params, "run_id")) };
    });
    app.post("/api/3.0/mlflow/issues/detection-runs/:run_id/cancel", async (request) => {
      const params = request.params as Record<string, string>;
      return { issue_detection_run: await this.issueDetection.cancel(requiredString(params, "run_id")) };
    });
    app.post("/api/3.0/mlflow/issues/detection-schedules", async (request) => {
      const body = bodyOf(request);
      const options: CreateMlflowIssueDetectionScheduleOptions = {
        experimentId: requiredString(body, "experiment_id"),
        model: requiredString(body, "model"),
        intervalSeconds: requiredInteger(body, "interval_seconds"),
      };
      const filterString = optionalString(body, "filter_string");
      if (filterString !== undefined) options.filterString = filterString;
      return { schedule: await this.issueDetection.createSchedule(options) };
    });
    app.get("/api/3.0/mlflow/issues/detection-schedules", async (request) => {
      const query = queryOf(request);
      return {
        schedules: await this.issueDetection.listSchedules(requiredString(query, "experiment_id")),
      };
    });
    app.get("/api/3.0/mlflow/issues/detection-schedules/:schedule_id", async (request) => {
      const params = request.params as Record<string, string>;
      return { schedule: await this.issueDetection.getSchedule(requiredString(params, "schedule_id")) };
    });
    app.patch("/api/3.0/mlflow/issues/detection-schedules/:schedule_id", async (request) => {
      const params = request.params as Record<string, string>;
      const body = bodyOf(request);
      const options: UpdateMlflowIssueDetectionScheduleOptions = {};
      if (Object.hasOwn(body, "model")) options.model = requiredString(body, "model");
      if (Object.hasOwn(body, "interval_seconds")) options.intervalSeconds = requiredInteger(body, "interval_seconds");
      if (Object.hasOwn(body, "filter_string")) options.filterString = nullableStringField(body, "filter_string");
      if (Object.hasOwn(body, "enabled")) options.enabled = requiredBoolean(body, "enabled");
      return {
        schedule: await this.issueDetection.updateSchedule(requiredString(params, "schedule_id"), options),
      };
    });
    app.delete("/api/3.0/mlflow/issues/detection-schedules/:schedule_id", async (request) => {
      const params = request.params as Record<string, string>;
      await this.issueDetection.deleteSchedule(requiredString(params, "schedule_id"));
      return {};
    });

    app.post("/api/3.0/mlflow/label-schemas/create", async (request) => {
      const body = bodyOf(request);
      const options: CreateLabelSchemaOptions = {
        experimentId: requiredString(body, "experiment_id"),
        name: requiredString(body, "name"),
        type: requiredString(body, "type") as MlflowLabelSchemaType,
        input: parseLabelSchemaInput(body.input),
      };
      const instruction = optionalString(body, "instruction");
      const enableComment = body.enable_comment === undefined || body.enable_comment === null
        ? undefined
        : requiredBoolean(body, "enable_comment");
      if (instruction !== undefined) options.instruction = instruction;
      if (enableComment !== undefined) options.enableComment = enableComment;
      return { label_schema: await store.createLabelSchema(options) };
    });
    app.get("/api/3.0/mlflow/label-schemas/get", async (request) => {
      return { label_schema: await store.getLabelSchema(requiredString(queryOf(request), "schema_id")) };
    });
    app.get("/api/3.0/mlflow/label-schemas/get-by-name", async (request) => {
      const query = queryOf(request);
      return { label_schema: await store.getLabelSchemaByName(requiredString(query, "experiment_id"), requiredString(query, "name")) };
    });
    app.get("/api/3.0/mlflow/label-schemas/list", async (request) => {
      const query = queryOf(request);
      const options: ListLabelSchemasOptions = {};
      const maxResults = optionalInteger(query, "max_results");
      const pageToken = optionalString(query, "page_token");
      if (maxResults !== undefined) options.maxResults = maxResults;
      if (pageToken !== undefined) options.pageToken = pageToken;
      return await store.listLabelSchemas(requiredString(query, "experiment_id"), options);
    });
    app.patch("/api/3.0/mlflow/label-schemas/update", async (request) => {
      const body = bodyOf(request);
      const options: UpdateLabelSchemaOptions = {};
      const name = optionalString(body, "name");
      const instruction = optionalString(body, "instruction");
      const enableComment = body.enable_comment === undefined || body.enable_comment === null
        ? undefined
        : requiredBoolean(body, "enable_comment");
      if (name !== undefined) options.name = name;
      if (instruction !== undefined) options.instruction = instruction;
      if (enableComment !== undefined) options.enableComment = enableComment;
      if (body.input !== undefined && body.input !== null) options.input = parseLabelSchemaInput(body.input);
      return { label_schema: await store.updateLabelSchema(requiredString(body, "schema_id"), options) };
    });
    app.delete("/api/3.0/mlflow/label-schemas/delete", async (request) => {
      const query = deleteBodyOrQuery(request);
      await store.deleteLabelSchema(requiredString(query, "schema_id"));
      return {};
    });

    app.post("/api/3.0/mlflow/review-queues/create", async (request) => {
      const body = bodyOf(request);
      const options: CreateMlflowReviewQueueOptions = {
        experimentId: requiredString(body, "experiment_id"),
        name: requiredString(body, "name"),
        queueType: requiredString(body, "queue_type") as MlflowReviewQueueType,
      };
      if (body.users !== undefined && body.users !== null) options.users = stringArray(body.users, "users");
      if (body.schema_ids !== undefined && body.schema_ids !== null) options.schemaIds = stringArray(body.schema_ids, "schema_ids");
      const createdBy = this.auth === undefined ? undefined : this.auth.mode === "basic" ? this.auth.username : "default";
      return { review_queue: await store.createReviewQueue(options, createdBy) };
    });
    app.post("/api/3.0/mlflow/review-queues/get-or-create-user", async (request) => {
      const body = bodyOf(request);
      return {
        review_queue: await store.getOrCreateUserReviewQueue(
          requiredString(body, "experiment_id"),
          requiredString(body, "user"),
        ),
      };
    });
    app.post("/api/3.0/mlflow/review-queues/get", async (request) => {
      const body = bodyOf(request);
      return { review_queue: await store.getReviewQueue(requiredString(body, "queue_id")) };
    });
    app.get("/api/3.0/mlflow/review-queues/get", async (request) => {
      const query = queryOf(request);
      return { review_queue: await store.getReviewQueue(requiredString(query, "queue_id")) };
    });
    app.post("/api/3.0/mlflow/review-queues/get-by-name", async (request) => {
      const body = bodyOf(request);
      return {
        review_queue: await store.getReviewQueueByName(
          requiredString(body, "experiment_id"),
          requiredString(body, "name"),
        ),
      };
    });
    app.get("/api/3.0/mlflow/review-queues/get-by-name", async (request) => {
      const query = queryOf(request);
      return {
        review_queue: await store.getReviewQueueByName(
          requiredString(query, "experiment_id"),
          requiredString(query, "name"),
        ),
      };
    });
    app.post("/api/3.0/mlflow/review-queues/list", async (request) => {
      const body = bodyOf(request);
      const options: ListMlflowReviewQueuesOptions = { experimentId: requiredString(body, "experiment_id") };
      const user = optionalString(body, "user");
      const itemId = optionalString(body, "item_id");
      const maxResults = optionalInteger(body, "max_results");
      const pageToken = optionalString(body, "page_token");
      if (user !== undefined) options.user = user;
      if (itemId !== undefined) options.itemId = itemId;
      if (maxResults !== undefined) options.maxResults = maxResults;
      if (pageToken !== undefined) options.pageToken = pageToken;
      const result = await store.listReviewQueues(options);
      return {
        ...result,
        review_queues: await this.filterNativeAuthResources(
          request,
          result.review_queues,
          "review_queue",
          () => "*",
          (queue) => ({ resourceType: "experiment", resourceId: queue.experiment_id }),
        ),
      };
    });
    app.get("/api/3.0/mlflow/review-queues/list", async (request) => {
      const query = queryOf(request);
      const options: ListMlflowReviewQueuesOptions = { experimentId: requiredString(query, "experiment_id") };
      const user = optionalString(query, "user");
      const itemId = optionalString(query, "item_id");
      const maxResults = optionalInteger(query, "max_results");
      const pageToken = optionalString(query, "page_token");
      if (user !== undefined) options.user = user;
      if (itemId !== undefined) options.itemId = itemId;
      if (maxResults !== undefined) options.maxResults = maxResults;
      if (pageToken !== undefined) options.pageToken = pageToken;
      const result = await store.listReviewQueues(options);
      return {
        ...result,
        review_queues: await this.filterNativeAuthResources(
          request,
          result.review_queues,
          "review_queue",
          () => "*",
          (queue) => ({ resourceType: "experiment", resourceId: queue.experiment_id }),
        ),
      };
    });
    app.post("/api/3.0/mlflow/review-queues/update", async (request) => {
      const body = bodyOf(request);
      const options: UpdateMlflowReviewQueueOptions = {};
      const name = optionalString(body, "name");
      const newOwner = optionalString(body, "new_owner");
      if (name !== undefined) options.name = name;
      if (newOwner !== undefined) options.newOwner = newOwner;
      if (body.update_users !== undefined && body.update_users !== null && requiredBoolean(body, "update_users")) {
        options.users = body.users === undefined || body.users === null ? [] : stringArray(body.users, "users");
      }
      if (body.update_schema_ids !== undefined && body.update_schema_ids !== null && requiredBoolean(body, "update_schema_ids")) {
        options.schemaIds = body.schema_ids === undefined || body.schema_ids === null ? [] : stringArray(body.schema_ids, "schema_ids");
      }
      return { review_queue: await store.updateReviewQueue(requiredString(body, "queue_id"), options) };
    });
    app.post("/api/3.0/mlflow/review-queues/delete", async (request) => {
      await store.deleteReviewQueue(requiredString(bodyOf(request), "queue_id"));
      return {};
    });
    app.post("/api/3.0/mlflow/review-queues/items/add", async (request) => {
      const body = bodyOf(request);
      const options: AddMlflowReviewQueueItemsOptions = {
        itemIds: stringArray(body.item_ids, "item_ids"),
      };
      const itemType = optionalString(body, "item_type");
      if (itemType !== undefined && itemType !== "REVIEW_ITEM_TYPE_UNSPECIFIED") options.itemType = itemType as MlflowReviewItemType;
      return { items: await store.addItemsToReviewQueue(requiredString(body, "queue_id"), options) };
    });
    app.post("/api/3.0/mlflow/review-queues/items/remove", async (request) => {
      const body = bodyOf(request);
      await store.removeItemsFromReviewQueue(requiredString(body, "queue_id"), body.item_ids);
      return {};
    });
    app.post("/api/3.0/mlflow/review-queues/items/list", async (request) => {
      const body = bodyOf(request);
      const queue = await store.getReviewQueue(requiredString(body, "queue_id"));
      const options: ListMlflowReviewQueueItemsOptions = {};
      const status = optionalString(body, "status");
      const maxResults = optionalInteger(body, "max_results");
      const pageToken = optionalString(body, "page_token");
      if (status !== undefined && status !== "REVIEW_STATUS_UNSPECIFIED") options.status = status as MlflowReviewQueueStatus;
      if (maxResults !== undefined) options.maxResults = maxResults;
      if (pageToken !== undefined) options.pageToken = pageToken;
      const result = await store.listReviewQueueItems(queue.queue_id, options);
      return {
        ...result,
        items: await this.filterNativeAuthResources(
          request,
          result.items,
          "trace",
          (item) => item.item_id,
          () => ({ resourceType: "experiment", resourceId: queue.experiment_id }),
        ),
      };
    });
    app.get("/api/3.0/mlflow/review-queues/items/list", async (request) => {
      const query = queryOf(request);
      const queue = await store.getReviewQueue(requiredString(query, "queue_id"));
      const options: ListMlflowReviewQueueItemsOptions = {};
      const status = optionalString(query, "status");
      const maxResults = optionalInteger(query, "max_results");
      const pageToken = optionalString(query, "page_token");
      if (status !== undefined && status !== "REVIEW_STATUS_UNSPECIFIED") options.status = status as MlflowReviewQueueStatus;
      if (maxResults !== undefined) options.maxResults = maxResults;
      if (pageToken !== undefined) options.pageToken = pageToken;
      const result = await store.listReviewQueueItems(queue.queue_id, options);
      return {
        ...result,
        items: await this.filterNativeAuthResources(
          request,
          result.items,
          "trace",
          (item) => item.item_id,
          () => ({ resourceType: "experiment", resourceId: queue.experiment_id }),
        ),
      };
    });
    app.post("/api/3.0/mlflow/review-queues/items/set-status", async (request) => {
      const body = bodyOf(request);
      const status = requiredString(body, "status");
      const authenticatedActor = this.auth === undefined ? undefined : this.auth.mode === "basic" ? this.auth.username : "default";
      const completedBy = authenticatedActor === undefined
        ? optionalString(body, "completed_by")
        : status.toUpperCase() === "PENDING" ? undefined : authenticatedActor;
      return {
        item: await store.setReviewQueueItemStatus(
          requiredString(body, "queue_id"),
          requiredString(body, "item_id"),
          status,
          completedBy,
        ),
      };
    });

    app.post("/api/2.0/mlflow/experiments/create", async (request, reply) => {
      const body = bodyOf(request);
      const artifactLocation = optionalString(body, "artifact_location");
      if (this.workspacesEnabled && artifactLocation !== undefined) {
        throw invalidParameter("Client-supplied experiment artifact locations are unavailable when workspace isolation is enabled.");
      }
      const experimentId = await store.createExperiment(
        requiredString(body, "name"),
        artifactLocation,
        parseTags<ExperimentTag>(body.tags),
      );
      reply.send({ experiment_id: experimentId });
    });
    app.post("/api/2.0/mlflow/experiments/search", async (request) => {
      const body = bodyOf(request);
      const result = await store.searchExperiments(searchOptions(body));
      return {
        ...result,
        experiments: await Promise.all((await this.filterNativeAuthResources(
          request,
          result.experiments,
          "experiment",
          (experiment) => experiment.experiment_id,
        )).map((experiment) => this.withEffectiveTraceArchivalRetention(experiment))),
      };
    });
    app.get("/api/2.0/mlflow/experiments/search", async (request) => {
      const result = await store.searchExperiments(searchOptions(queryOf(request)));
      return {
        ...result,
        experiments: await Promise.all((await this.filterNativeAuthResources(
          request,
          result.experiments,
          "experiment",
          (experiment) => experiment.experiment_id,
        )).map((experiment) => this.withEffectiveTraceArchivalRetention(experiment))),
      };
    });
    app.post("/api/2.0/mlflow/experiments/search-datasets", async (request) => {
      const body = bodyOf(request);
      const experimentIds = stringArray(body.experiment_ids, "experiment_ids");
      const visibleExperimentIds = await this.filterNativeAuthResources(request, experimentIds, "experiment", (id) => id);
      return { dataset_summaries: await store.searchDatasets(visibleExperimentIds) };
    });
    app.get("/api/2.0/mlflow/experiments/get", async (request) => {
      const experiment = await store.getExperiment(requiredString(queryOf(request), "experiment_id"));
      return { experiment: await this.withEffectiveTraceArchivalRetention(experiment) };
    });
    app.get("/api/2.0/mlflow/experiments/get-by-name", async (request) => {
      const experiment = await store.getExperimentByName(requiredString(queryOf(request), "experiment_name"));
      return { experiment: await this.withEffectiveTraceArchivalRetention(experiment) };
    });
    app.post("/api/2.0/mlflow/experiments/update", async (request) => {
      const body = bodyOf(request);
      await store.updateExperiment(requiredString(body, "experiment_id"), optionalString(body, "new_name"));
      return {};
    });
    app.post("/api/2.0/mlflow/experiments/delete", async (request) => {
      await store.deleteExperiment(requiredString(bodyOf(request), "experiment_id"));
      return {};
    });
    app.post("/api/2.0/mlflow/experiments/restore", async (request) => {
      await store.restoreExperiment(requiredString(bodyOf(request), "experiment_id"));
      return {};
    });
    app.post("/api/2.0/mlflow/experiments/set-experiment-tag", async (request) => {
      const body = bodyOf(request);
      const experimentId = requiredString(body, "experiment_id");
      const key = requiredString(body, "key");
      const value = requiredString(body, "value", true);
      await this.authorizeIssueScheduleTagChange(request, experimentId, key, value);
      await store.setExperimentTag(experimentId, key, value);
      return {};
    });
    app.post("/api/2.0/mlflow/experiments/delete-experiment-tag", async (request) => {
      const body = bodyOf(request);
      const experimentId = requiredString(body, "experiment_id");
      const key = requiredString(body, "key");
      await this.authorizeIssueScheduleTagChange(request, experimentId, key);
      await store.deleteExperimentTag(experimentId, key);
      return {};
    });

    app.post("/api/2.0/mlflow/runs/create", async (request) => {
      const body = bodyOf(request);
      const options: { runName?: string; userId?: string; startTime?: number; tags?: RunTag[] } = {};
      const runName = optionalString(body, "run_name");
      const userId = optionalString(body, "user_id");
      const startTime = optionalInteger(body, "start_time");
      if (runName !== undefined) options.runName = runName;
      if (userId !== undefined) options.userId = userId;
      if (startTime !== undefined) options.startTime = startTime;
      if (body.tags !== undefined) options.tags = parseTags<RunTag>(body.tags);
      return { run: await store.createRun(requiredString(body, "experiment_id"), options) };
    });
    app.post("/api/2.0/mlflow/runs/update", async (request) => {
      const body = bodyOf(request);
      const options: { status?: string; endTime?: number; runName?: string } = {};
      const status = optionalString(body, "status");
      if (status !== undefined) options.status = parseRunStatus(status);
      const endTime = optionalInteger(body, "end_time");
      const runName = optionalString(body, "run_name");
      if (endTime !== undefined) options.endTime = endTime;
      if (runName !== undefined) options.runName = runName;
      return { run_info: await store.updateRun(requiredRunIdentifier(body), options) };
    });
    app.get("/api/2.0/mlflow/runs/get", async (request) => {
      const run = await store.getRun(requiredRunIdentifier(queryOf(request)));
      const visibleRuns = await this.filterNativeAuthRunModelReferences(request, [run]);
      return { run: visibleRuns[0] ?? run };
    });
    app.post("/api/2.0/mlflow/runs/search", async (request) => {
      const body = bodyOf(request);
      const options = searchOptions(body);
      const requestedExperimentIds = stringArray(body.experiment_ids, "experiment_ids");
      const experimentIds = await this.filterNativeAuthResources(request, requestedExperimentIds, "experiment", (id) => id);
      if (experimentIds.length === 0) return { runs: [] };
      const result = await store.searchRuns({ ...options, experimentIds });
      const visibleRuns = await this.filterNativeAuthResources(
        request,
        result.runs,
        "run",
        () => "*",
        (run) => ({ resourceType: "experiment", resourceId: run.info.experiment_id }),
      );
      return {
        ...result,
        runs: await this.filterNativeAuthRunModelReferences(request, visibleRuns),
      };
    });
    app.post("/api/2.0/mlflow/runs/delete", async (request) => {
      await store.deleteRun(requiredString(bodyOf(request), "run_id"));
      return {};
    });
    app.post("/api/2.0/mlflow/runs/restore", async (request) => {
      await store.restoreRun(requiredString(bodyOf(request), "run_id"));
      return {};
    });
    app.post("/api/2.0/mlflow/runs/log-metric", async (request) => {
      const body = bodyOf(request);
      await store.logMetric(requiredRunIdentifier(body), parseMetric(body));
      return {};
    });
    app.post("/api/2.0/mlflow/runs/log-parameter", async (request) => {
      const body = bodyOf(request);
      await store.logParam(requiredRunIdentifier(body), requiredString(body, "key"), requiredString(body, "value", true));
      return {};
    });
    app.post("/api/2.0/mlflow/runs/log-batch", async (request) => {
      const body = bodyOf(request);
      const bodySize = rawJsonPayloads.get(body)?.byteLength ?? Buffer.byteLength(JSON.stringify(body));
      if (bodySize > 1_000_000) throw invalidParameter("An MLflow log batch must be smaller than 1 MB.");
      await store.logBatch(
        requiredString(body, "run_id"),
        parseMetricArray(body.metrics),
        parseParamArray(body.params),
        parseTags<RunTag>(body.tags),
      );
      return {};
    });
    app.post("/api/2.0/mlflow/runs/log-model", async (request) => {
      const body = bodyOf(request);
      const modelJson = requiredString(body, "model_json");
      let model: unknown;
      try {
        model = JSON.parse(modelJson);
      } catch {
        throw invalidParameter("'model_json' must contain valid JSON.");
      }
      const metadata = record(model, "'model_json' must contain a JSON object.");
      const requiredFields = ["artifact_path", "flavors", "utc_time_created", "run_id"] as const;
      const missingFields = requiredFields.filter((key) => metadata[key] === undefined);
      if (missingFields.length > 0) throw invalidParameter(`Model metadata is missing required fields: ${missingFields.join(", ")}.`);
      if (typeof metadata.artifact_path !== "string" || typeof metadata.utc_time_created !== "string" || typeof metadata.run_id !== "string") {
        throw invalidParameter("Model metadata requires string artifact_path, utc_time_created, and run_id fields.");
      }
      record(metadata.flavors, "Model metadata 'flavors' must be an object.");
      await store.recordLoggedModel(requiredString(body, "run_id"), metadata);
      return {};
    });
    app.post("/api/2.0/mlflow/runs/set-tag", async (request) => {
      const body = bodyOf(request);
      await store.setRunTag(requiredRunIdentifier(body), requiredString(body, "key"), requiredString(body, "value", true));
      return {};
    });
    app.post("/api/2.0/mlflow/runs/delete-tag", async (request) => {
      const body = bodyOf(request);
      await store.deleteRunTag(requiredString(body, "run_id"), requiredString(body, "key"));
      return {};
    });
    app.get("/api/2.0/mlflow/metrics/get-history", async (request) => {
      const query = queryOf(request);
      const options: { maxResults?: number; pageToken?: string } = {};
      const maxResults = optionalInteger(query, "max_results");
      const pageToken = optionalString(query, "page_token");
      if (maxResults !== undefined) options.maxResults = maxResults;
      if (pageToken !== undefined) options.pageToken = pageToken;
      return await store.getMetricHistory(requiredRunIdentifier(query), requiredString(query, "metric_key"), options);
    });
    app.get("/ajax-api/2.0/mlflow/metrics/get-history-bulk", async (request) => {
      const query = queryOf(request);
      const runIds = stringArray(query.run_id ?? query.run_ids, "run_id");
      const maxResults = optionalInteger(query, "max_results") ?? 25_000;
      return {
        metrics: await store.getMetricHistoryBulk(
          runIds,
          requiredString(query, "metric_key"),
          maxResults,
        ),
      };
    });
    const getBulkMetricHistory = async (request: FastifyRequest): Promise<{ metrics: Metric[] }> => {
      const query = queryOf(request);
      const maxResults = optionalInteger(query, "max_results") ?? 2500;
      const options: { maxResults: number; startStep?: number; endStep?: number } = { maxResults };
      const startStep = optionalInteger(query, "start_step");
      const endStep = optionalInteger(query, "end_step");
      if (startStep !== undefined) options.startStep = startStep;
      if (endStep !== undefined) options.endStep = endStep;
      return {
        metrics: await store.getMetricHistoryBulkInterval(
          stringArray(query.run_ids, "run_ids"),
          requiredString(query, "metric_key"),
          options,
        ),
      };
    };
    app.get("/ajax-api/2.0/mlflow/metrics/get-history-bulk-interval", getBulkMetricHistory);
    app.get("/api/2.0/mlflow/metrics/get-history-bulk-interval", getBulkMetricHistory);
    app.get("/api/2.11/mlflow/metrics/get-history-bulk-interval", getBulkMetricHistory);
    app.get("/api/2.0/mlflow/artifacts/list", async (request) => {
      const query = queryOf(request);
      return await store.listArtifacts(
        requiredRunIdentifier(query),
        optionalString(query, "path"),
        optionalString(query, "page_token"),
      );
    });
    app.get("/get-artifact", async (request, reply) => {
      const query = queryOf(request);
      const runId = requiredRunIdentifier(query);
      const path = requiredString(query, "path");
      const stream = await this.store.openArtifactStream(runId, path);
      setArtifactDownloadHeaders(reply, path);
      return reply.type("application/octet-stream").send(stream);
    });
    app.get("/model-versions/get-artifact", async (request, reply) => {
      const query = queryOf(request);
      const path = requiredString(query, "path");
      const name = requiredString(query, "name");
      const version = requiredString(query, "version");
      if (optionalString(query, "presigned") === "true") {
        const signed = await this.store.createPresignedModelVersionArtifactDownloadUrl(name, version, path);
        return {
          url: signed.url,
          headers: signed.headers,
          ...(signed.fileSize === undefined ? {} : { file_size: signed.fileSize }),
        };
      }
      const stream = await this.store.openModelVersionArtifactStream(name, version, path);
      setArtifactDownloadHeaders(reply, path);
      return reply.type("application/octet-stream").send(stream);
    });
    app.get("/api/2.0/mlflow/get-trace-artifact", async (request, reply) => {
      const query = queryOf(request);
      const traceId = optionalString(query, "request_id") ?? requiredString(query, "trace_id");
      const path = optionalString(query, "path");
      if (path !== undefined && path.length > 0) {
        const bytes = await this.store.readTraceAttachment(traceId, path);
        setArtifactDownloadHeaders(reply, path);
        return reply.type("application/octet-stream").send(Buffer.from(bytes));
      }
      const trace = await this.store.getTrace(traceId, { allowPartial: true });
      setArtifactDownloadHeaders(reply, "traces.json");
      return reply.type("application/octet-stream").send(Buffer.from(JSON.stringify({ spans: trace.spans }), "utf8"));
    });
    app.get("/api/3.0/mlflow/get-trace-artifact", async (request, reply) => {
      const query = queryOf(request);
      const traceId = optionalString(query, "request_id") ?? requiredString(query, "trace_id");
      const path = optionalString(query, "path");
      if (path !== undefined && path.length > 0) {
        const bytes = await this.store.readTraceAttachment(traceId, path);
        setArtifactDownloadHeaders(reply, path);
        return reply.type("application/octet-stream").send(Buffer.from(bytes));
      }
      const trace = await this.store.getTrace(traceId, { allowPartial: true });
      setArtifactDownloadHeaders(reply, "traces.json");
      return reply.type("application/octet-stream").send(Buffer.from(JSON.stringify({ spans: trace.spans }), "utf8"));
    });
    app.post("/api/2.0/mlflow/upload-artifact", { bodyLimit: 10 * 1024 * 1024 }, async (request) => {
      const query = queryOf(request);
      const runId = requiredRunIdentifier(query);
      const path = requiredString(query, "path");
      const bytes = bodyToBytes(request.body);
      if (bytes.byteLength === 0) throw invalidParameter("Request must specify data.");
      if (bytes.byteLength > 10 * 1024 * 1024) throw invalidParameter("Artifact size is too large. Max size is 10MB.");
      await this.store.writeArtifact(runId, path, bytes);
      return {};
    });

    app.post("/api/2.0/mlflow/artifacts/presigned-upload-url", async (request) => {
      const body = bodyOf(request);
      const runId = optionalString(body, "run_id");
      const modelId = optionalString(body, "model_id");
      if ((runId === undefined) === (modelId === undefined)) {
        throw invalidParameter("Exactly one of 'run_id' and 'model_id' must be provided.");
      }
      const artifactPath = requiredString(body, "path");
      const expiration = optionalInteger(body, "expiration") ?? 900;
      const contentType = optionalString(body, "content_type");
      let signed;
      if (runId !== undefined) {
        signed = await store.createPresignedArtifactUploadUrl(runId, artifactPath, expiration, contentType);
      } else if (modelId !== undefined) {
        signed = await store.createPresignedLoggedModelArtifactUploadUrl(modelId, artifactPath, expiration, contentType);
      } else {
        throw invalidParameter("Exactly one of 'run_id' and 'model_id' must be provided.");
      }
      return { presigned_url: signed.url, headers: signed.headers };
    });
    app.post("/api/2.0/mlflow/artifacts/presigned-download-url", async (request) => {
      const body = bodyOf(request);
      const signed = await store.createPresignedArtifactDownloadUrl(
        requiredString(body, "run_id"),
        requiredString(body, "path"),
        optionalInteger(body, "expiration") ?? 300,
      );
      return {
        presigned_url: signed.url,
        headers: signed.headers,
        ...(signed.fileSize === undefined ? {} : { file_size: signed.fileSize }),
      };
    });
    app.get("/api/2.0/mlflow-artifacts/presigned/*", async (request) => {
      const wildcard = (request.params as Record<string, string>)["*"] ?? "";
      const resolved = await this.resolveArtifactPath(wildcard);
      const signed = resolved.kind === "run"
        ? await store.createPresignedArtifactDownloadUrl(resolved.runId, resolved.artifactPath)
        : resolved.kind === "logged-model"
          ? await store.createPresignedLoggedModelArtifactDownloadUrl(resolved.modelId, resolved.artifactPath)
          : await store.createPresignedUploadedSkillArtifactDownloadUrl(resolved.artifactPath);
      return {
        url: signed.url,
        headers: signed.headers,
        ...(signed.fileSize === undefined ? {} : { file_size: signed.fileSize }),
      };
    });

    app.get("/api/2.0/mlflow-artifacts/artifacts", async (request) => {
      const query = queryOf(request);
      const path = requiredString(query, "path");
      const artifactPath = path.startsWith("mlflow-artifacts:/")
        ? path.slice("mlflow-artifacts:/".length)
        : path;
      const traceArtifact = await store.findProxiedTraceArtifact(artifactPath, true);
      if (traceArtifact !== undefined) {
        const files = await store.listProxiedTraceArtifacts(traceArtifact);
        return { files: files.map((file) => ({ ...file, path: file.path.slice(file.path.lastIndexOf("/") + 1) })) };
      }
      const artifact = await this.resolveArtifactPath(artifactPath, true);
      const pageToken = optionalString(query, "page_token");
      const page = artifact.kind === "skill"
        ? await store.listUploadedSkillArtifacts(path, pageToken)
        : artifact.kind === "run"
          ? await store.listArtifacts(artifact.runId, artifact.artifactPath, pageToken)
          : await store.listLoggedModelArtifacts(artifact.modelId, artifact.artifactPath, pageToken);
      return {
        files: page.files.map((file) => ({ ...file, path: file.path.slice(file.path.lastIndexOf("/") + 1) })),
        ...(page.next_page_token === undefined ? {} : { next_page_token: page.next_page_token }),
      };
    });
    app.register(async (artifactApp) => {
      artifactApp.removeAllContentTypeParsers();
      artifactApp.addContentTypeParser("*", (_request, payload, done) => done(null, payload));
      artifactApp.route({
        method: ["GET", "PUT", "DELETE"],
        url: "/api/2.0/mlflow-artifacts/artifacts/*",
        handler: async (request, reply) => this.handleArtifactRequest(request, reply),
      });
      artifactApp.put("/api/2.0/mlflow-artifacts/mpu/upload/:upload_id/:part_number", async (request, reply) =>
        this.uploadMultipartPart(request, reply));
    });
    app.post("/api/2.0/mlflow-artifacts/mpu/create/*", async (request, reply) => this.createMultipartUpload(request, reply));
    app.post("/api/2.0/mlflow-artifacts/mpu/complete/*", async (request, reply) => this.completeMultipartUpload(request, reply));
    app.post("/api/2.0/mlflow-artifacts/mpu/abort/*", async (request, reply) => this.abortMultipartUpload(request, reply));

    app.post("/api/3.0/mlflow/genai/evaluate/invoke", async (request) => {
      const body = bodyOf(request);
      const experimentId = requiredString(body, "experiment_id");
      const traceIds = [...new Set(stringArray(body.trace_ids, "trace_ids"))];
      if (traceIds.length === 0 || traceIds.length > 500 || traceIds.some((id) => id.trim().length === 0)) {
        throw invalidParameter("trace_ids must contain between 1 and 500 nonempty strings.");
      }
      const resolved = await this.resolveEvaluationScorers(body);
      const principal = this.requestPrincipals.get(request);
      const userId = principal?.kind === "native-user" ? principal.username : gatewayUserId(request.headers);
      const plans = resolved.map((item) => createInvocationPlan(item.scorer, item.configured, async (endpoint, payload, signal) =>
        await this.invokeGatewayGuardrailEndpoint(endpoint, payload, userId === undefined ? {} : { "x-mlflow-user": userId }, new Set(), signal)));
      const result = await this.scorerInvocation.submitEvaluation(experimentId, traceIds, plans, userId);
      return { job_id: result.jobId, run_id: result.runId };
    });
    app.post("/api/3.0/mlflow/scorer/invoke", async (request) => {
      const body = bodyOf(request);
      const experimentId = requiredString(body, "experiment_id");
      const traceIds = [...new Set(stringArray(body.trace_ids, "trace_ids"))];
      if (traceIds.length === 0 || traceIds.length > 500 || traceIds.some((id) => id.trim().length === 0)) {
        throw invalidParameter("trace_ids must contain between 1 and 500 nonempty strings.");
      }
      const resolved = await this.resolveScorerInvocation(body);
      const principal = this.requestPrincipals.get(request);
      const userId = principal?.kind === "native-user" ? principal.username : gatewayUserId(request.headers);
      const plan = createInvocationPlan(resolved.scorer, resolved.configured, async (endpoint, payload, signal) =>
        await this.invokeGatewayGuardrailEndpoint(endpoint, payload, userId === undefined ? {} : { "x-mlflow-user": userId }, new Set(), signal));
      const ids = await this.scorerInvocation.submit(experimentId, traceIds, plan, optionalBoolean(body, "log_assessments") ?? false);
      return { jobs: ids.map((job_id, index) => ({ job_id, trace_ids: traceIds.slice(index * 100, (index + 1) * 100) })) };
    });
    app.put("/api/3.0/mlflow/scorers/online-config", async (request) => {
      const body = bodyOf(request);
      const experimentId = requiredString(body, "experiment_id");
      const name = requiredString(body, "name");
      return { config: await store.upsertOnlineScoringConfig(
        experimentId, name, requiredNumber(body, "sample_rate"), optionalString(body, "filter_string"),
        this.onlineScoring.hasScorer(experimentId, name),
      ) };
    });
    app.get("/api/3.0/mlflow/scorers/online-configs", async (request) => {
      const query = queryOf(request);
      const configs = await store.getOnlineScoringConfigs(stringArray(query.scorer_ids, "scorer_ids", true));
      const visible = await this.filterNativeAuthResources(request, configs, "scorer", (config) => config.scorer_id);
      return { configs: await this.filterNativeAuthResources(
        request, visible, "scorer_version", () => "*",
        (config) => ({ resourceType: "scorer", resourceId: config.scorer_id }),
      ) };
    });

    app.post("/api/3.0/mlflow/scorers/register", async (request) => {
      const body = bodyOf(request);
      const scorer = await store.registerScorer(
        requiredString(body, "experiment_id"),
        requiredString(body, "name"),
        requiredString(body, "serialized_scorer"),
      );
      return {
        version: scorer.scorer_version,
        scorer_id: scorer.scorer_id,
        experiment_id: scorer.experiment_id,
        name: scorer.scorer_name,
        serialized_scorer: scorer.serialized_scorer,
        creation_time: scorer.creation_time,
      };
    });
    app.get("/api/3.0/mlflow/scorers/list", async (request) => {
      const query = queryOf(request);
      const experimentId = optionalString(query, "experiment_id");
      if (experimentId !== undefined && query.experiment_ids !== undefined) {
        throw invalidParameter("Provide either 'experiment_id' or 'experiment_ids', not both.");
      }
      const experimentIds = query.experiment_ids === undefined
        ? experimentId === undefined ? undefined : [experimentId]
        : stringArray(query.experiment_ids, "experiment_ids");
      const scorers = await store.listScorers(experimentIds);
      return {
        scorers: await this.filterNativeAuthScorers(request, scorers),
      };
    });
    app.get("/api/3.0/mlflow/scorers/versions", async (request) => {
      const query = queryOf(request);
      const scorers = await store.listScorerVersions(requiredString(query, "experiment_id"), requiredString(query, "name"));
      const scorerId = scorers[0]?.scorer_id;
      return {
        scorers: scorerId === undefined ? [] : await this.filterNativeAuthResources(
          request,
          scorers,
          "scorer_version",
          () => "*",
          () => ({ resourceType: "scorer", resourceId: scorerId }),
        ),
      };
    });
    app.get("/api/3.0/mlflow/scorers/get", async (request) => {
      const query = queryOf(request);
      const version = optionalInteger(query, "version");
      if (version !== undefined && version < 1) throw invalidParameter("'version' must be a positive integer.");
      return { scorer: await store.getScorer(requiredString(query, "experiment_id"), requiredString(query, "name"), version) };
    });
    app.delete("/api/3.0/mlflow/scorers/delete", async (request) => {
      const query = queryOf(request);
      const version = optionalInteger(query, "version");
      if (version !== undefined && version < 1) throw invalidParameter("'version' must be a positive integer.");
      await store.deleteScorer(requiredString(query, "experiment_id"), requiredString(query, "name"), version);
      return {};
    });

    app.post("/api/3.0/mlflow/datasets/create", async (request) => {
      const body = bodyOf(request);
      const options: CreateEvaluationDatasetOptions = {
        name: requiredString(body, "name"),
        tags: optionalJsonStringMap(body.tags, "tags") ?? {},
      };
      if (body.experiment_ids !== undefined) {
        const experimentIds = stringArray(body.experiment_ids, "experiment_ids");
        if (experimentIds.length > 0) options.experimentIds = experimentIds;
      }
      const schema = optionalString(body, "schema");
      const profile = optionalString(body, "profile");
      const sourceType = optionalString(body, "source_type");
      const source = optionalString(body, "source");
      const createdBy = optionalString(body, "created_by");
      if (schema !== undefined) options.schema = schema;
      if (profile !== undefined) options.profile = profile;
      if (sourceType !== undefined) options.sourceType = sourceType;
      if (source !== undefined) options.source = source;
      if (createdBy !== undefined) options.createdBy = createdBy;
      return { dataset: evaluationDatasetToRest(await store.createEvaluationDataset(options)) };
    });
    app.post("/api/3.0/mlflow/datasets/search", async (request) => {
      const body = bodyOf(request);
      const result = await store.searchEvaluationDatasets(evaluationDatasetSearchOptions(body));
      return {
        datasets: (await this.filterNativeAuthEvaluationDatasets(request, result.datasets)).map(evaluationDatasetToRest),
        ...(result.next_page_token === undefined ? {} : { next_page_token: result.next_page_token }),
      };
    });
    app.get("/api/3.0/mlflow/datasets/search", async (request) => {
      const query = queryOf(request);
      const result = await store.searchEvaluationDatasets(evaluationDatasetSearchOptions(query));
      return {
        datasets: (await this.filterNativeAuthEvaluationDatasets(request, result.datasets)).map(evaluationDatasetToRest),
        ...(result.next_page_token === undefined ? {} : { next_page_token: result.next_page_token }),
      };
    });
    app.get("/api/3.0/mlflow/datasets/:dataset_id", async (request) => {
      const params = request.params as Record<string, string>;
      return { dataset: evaluationDatasetToRest(await store.getEvaluationDataset(requiredPathParameter(params.dataset_id, "dataset_id"))) };
    });
    app.delete("/api/3.0/mlflow/datasets/:dataset_id", async (request) => {
      const params = request.params as Record<string, string>;
      await store.deleteEvaluationDataset(requiredPathParameter(params.dataset_id, "dataset_id"));
      return {};
    });
    app.patch("/api/3.0/mlflow/datasets/:dataset_id/tags", async (request) => {
      const body = bodyOf(request);
      const params = request.params as Record<string, string>;
      const tags = optionalJsonStringMap(body.tags, "tags") ?? {};
      await store.setEvaluationDatasetTags(requiredPathParameter(params.dataset_id, "dataset_id"), tags);
      return {};
    });
    app.delete("/api/3.0/mlflow/datasets/:dataset_id/tags/:key", async (request) => {
      const params = request.params as Record<string, string>;
      await store.deleteEvaluationDatasetTag(
        requiredPathParameter(params.dataset_id, "dataset_id"),
        requiredPathParameter(params.key, "key"),
      );
      return {};
    });
    app.post("/api/3.0/mlflow/datasets/:dataset_id/records", async (request) => {
      const body = bodyOf(request);
      const params = request.params as Record<string, string>;
      const records = parseEvaluationDatasetRecords(body.records);
      return await store.upsertEvaluationDatasetRecords(requiredPathParameter(params.dataset_id, "dataset_id"), records, optionalString(body, "updated_by"));
    });
    app.get("/api/3.0/mlflow/datasets/:dataset_id/records", async (request) => {
      const params = request.params as Record<string, string>;
      const query = queryOf(request);
      const options: { maxResults?: number; pageToken?: string } = {};
      const maxResults = optionalInteger(query, "max_results");
      const pageToken = optionalString(query, "page_token");
      if (maxResults !== undefined) options.maxResults = maxResults;
      if (pageToken !== undefined) options.pageToken = pageToken;
      const result = await store.listEvaluationDatasetRecords(requiredPathParameter(params.dataset_id, "dataset_id"), {
        ...options,
      });
      return {
        records: JSON.stringify(result.records.map(evaluationDatasetRecordToRest)),
        ...(result.next_page_token === undefined ? {} : { next_page_token: result.next_page_token }),
      };
    });
    app.delete("/api/3.0/mlflow/datasets/:dataset_id/records", async (request) => {
      const params = request.params as Record<string, string>;
      const body = deleteBodyOrQuery(request);
      const deletedCount = await store.deleteEvaluationDatasetRecords(
        requiredPathParameter(params.dataset_id, "dataset_id"),
        stringArray(body.dataset_record_ids, "dataset_record_ids", true),
        optionalString(body, "updated_by"),
      );
      return { deleted_count: deletedCount };
    });
    app.get("/api/3.0/mlflow/datasets/:dataset_id/experiment-ids", async (request) => {
      const params = request.params as Record<string, string>;
      return { experiment_ids: await store.getEvaluationDatasetExperimentIds(requiredPathParameter(params.dataset_id, "dataset_id")) };
    });
    app.post("/api/3.0/mlflow/datasets/:dataset_id/add-experiments", async (request) => {
      const params = request.params as Record<string, string>;
      const body = bodyOf(request);
      const dataset = await store.addEvaluationDatasetToExperiments(
        requiredPathParameter(params.dataset_id, "dataset_id"),
        stringArray(body.experiment_ids, "experiment_ids", true),
      );
      return { dataset: evaluationDatasetToRest(dataset) };
    });
    app.post("/api/3.0/mlflow/datasets/:dataset_id/remove-experiments", async (request) => {
      const params = request.params as Record<string, string>;
      const body = bodyOf(request);
      const dataset = await store.removeEvaluationDatasetFromExperiments(
        requiredPathParameter(params.dataset_id, "dataset_id"),
        stringArray(body.experiment_ids, "experiment_ids", true),
      );
      return { dataset: evaluationDatasetToRest(dataset) };
    });

    app.post("/api/3.0/mlflow/prompt-optimization/jobs", async (request) => {
      const body = bodyOf(request);
      const config = record(body.config, "'config' must be an object.");
      const options: CreateMlflowPromptOptimizationJobOptions = {
        experimentId: requiredString(body, "experiment_id"),
        sourcePromptUri: requiredString(body, "source_prompt_uri"),
        config: {
          optimizer_type: requiredString(config, "optimizer_type") as "OPTIMIZER_TYPE_GEPA" | "OPTIMIZER_TYPE_METAPROMPT",
          dataset_id: requiredString(config, "dataset_id"),
          scorers: stringArray(config.scorers, "scorers"),
          optimizer_config_json: optionalString(config, "optimizer_config_json") ?? "{}",
        },
        ...(body.tags === undefined ? {} : { tags: parseTags<MlflowPromptOptimizationTag>(body.tags) }),
      };
      const job = await this.promptOptimization.create(options);
      return { job: (await this.filterNativeAuthPromptOptimizationJobRunReferences(request, [job]))[0]! };
    });
    app.get("/api/3.0/mlflow/jobs/:job_id", async (request) => {
      const params = request.params as Record<string, string>;
      const id = requiredPathParameter(params.job_id, "job_id");
      if (id.startsWith("issue_")) return (await this.getIssueInvocationJob(id)).job;
      if (id.startsWith("score_")) return (await this.scorerInvocation.get(id)).job;
      const job = await this.promptOptimization.get(id);
      const visible = (await this.filterNativeAuthPromptOptimizationJobRunReferences(request, [job]))[0]!;
      return promptOptimizationJobStatus(visible);
    });
    app.patch("/api/3.0/mlflow/jobs/cancel/:job_id", async (request) => {
      const params = request.params as Record<string, string>;
      const id = requiredPathParameter(params.job_id, "job_id");
      if (id.startsWith("issue_")) {
        const job = await this.getIssueInvocationJob(id);
        await this.issueDetection.cancel(job.runId);
        return (await this.getIssueInvocationJob(id)).job;
      }
      if (id.startsWith("score_")) return await this.scorerInvocation.cancel(id);
      const job = await this.promptOptimization.cancel(id);
      const visible = (await this.filterNativeAuthPromptOptimizationJobRunReferences(request, [job]))[0]!;
      return promptOptimizationJobStatus(visible);
    });
    app.get("/api/3.0/mlflow/prompt-optimization/jobs/:job_id", async (request) => {
      const params = request.params as Record<string, string>;
      const job = await this.promptOptimization.get(requiredPathParameter(params.job_id, "job_id"));
      return { job: (await this.filterNativeAuthPromptOptimizationJobRunReferences(request, [job]))[0]! };
    });
    app.post("/api/3.0/mlflow/prompt-optimization/jobs/search", async (request) => {
      const jobs = await this.promptOptimization.search(optionalString(bodyOf(request), "experiment_id"));
      return { jobs: await this.filterNativeAuthPromptOptimizationJobs(request, jobs) };
    });
    app.get("/api/3.0/mlflow/prompt-optimization/jobs/search", async (request) => {
      const jobs = await this.promptOptimization.search(optionalString(queryOf(request), "experiment_id"));
      return { jobs: await this.filterNativeAuthPromptOptimizationJobs(request, jobs) };
    });
    app.post("/api/3.0/mlflow/prompt-optimization/jobs/:job_id/cancel", async (request) => {
      const params = request.params as Record<string, string>;
      const job = await this.promptOptimization.cancel(requiredPathParameter(params.job_id, "job_id"));
      return { job: (await this.filterNativeAuthPromptOptimizationJobRunReferences(request, [job]))[0]! };
    });
    app.delete("/api/3.0/mlflow/prompt-optimization/jobs/:job_id", async (request) => {
      const params = request.params as Record<string, string>;
      await this.promptOptimization.delete(requiredPathParameter(params.job_id, "job_id"));
      return {};
    });

    app.post("/api/3.0/mlflow/prompts/register", async (request) => {
      const body = bodyOf(request);
      const name = requiredString(body, "name");
      const existed = await store.promptExists(name);
      const promptVersion = await store.registerPrompt(
        name,
        body.template as MlflowPromptTemplate,
        promptOptionsFromBody(body),
      );
      if (!existed) {
        this.webhookDelivery.dispatch("prompt.created", {
          name,
          tags: promptVersion.tags,
          description: promptVersion.description || null,
        });
      }
      this.webhookDelivery.dispatch("prompt_version.created", {
        name,
        version: String(promptVersion.version),
        template: promptVersion.template,
        tags: promptVersion.tags,
        description: promptVersion.description || null,
      });
      return { prompt_version: promptVersion };
    });
    app.get("/api/3.0/mlflow/prompts/get", async (request) => {
      const query = queryOf(request);
      const version = optionalString(query, "version");
      return { prompt_version: await store.getPromptVersion(requiredString(query, "name"), version) };
    });
    app.get("/api/3.0/mlflow/prompts/get-info", async (request) => {
      const query = queryOf(request);
      const prompt = await store.getPrompt(requiredString(query, "name"));
      return { prompt: (await this.filterNativeAuthPrompts(request, [prompt]))[0]! };
    });
    app.get("/api/3.0/mlflow/prompts/search", async (request) => {
      const query = queryOf(request);
      const options: SearchPromptsOptions = {};
      const maxResults = optionalInteger(query, "max_results");
      const pageToken = optionalString(query, "page_token");
      if (maxResults !== undefined) options.maxResults = maxResults;
      if (pageToken !== undefined) options.pageToken = pageToken;
      const result = await store.searchPrompts(options);
      return {
        ...result,
        prompts: await this.filterNativeAuthPrompts(request, result.prompts),
      };
    });
    app.get("/api/3.0/mlflow/prompts/versions/search", async (request) => {
      const query = queryOf(request);
      const name = requiredString(query, "name");
      const options: SearchPromptVersionsOptions = {};
      const maxResults = optionalInteger(query, "max_results");
      const pageToken = optionalString(query, "page_token");
      if (maxResults !== undefined) options.maxResults = maxResults;
      if (pageToken !== undefined) options.pageToken = pageToken;
      const result = await store.searchPromptVersions(name, options);
      return {
        ...result,
        prompt_versions: await this.filterNativeAuthResources(
          request,
          result.prompt_versions,
          "prompt_version",
          () => "*",
          () => ({ resourceType: "prompt", resourceId: name }),
        ),
      };
    });
    app.delete("/api/3.0/mlflow/prompts/delete", async (request) => {
      const query = queryOf(request);
      await store.deletePrompt(requiredString(query, "name"));
      return {};
    });
    app.delete("/api/3.0/mlflow/prompts/versions/delete", async (request) => {
      const query = queryOf(request);
      const version = optionalInteger(query, "version");
      if (version === undefined) throw invalidParameter("'version' is required.");
      await store.deletePromptVersion(requiredString(query, "name"), version);
      return {};
    });
    app.post("/api/3.0/mlflow/prompts/aliases/set", async (request) => {
      const body = bodyOf(request);
      const version = optionalInteger(body, "version");
      if (version === undefined) throw invalidParameter("'version' is required.");
      const name = requiredString(body, "name");
      const alias = requiredString(body, "alias");
      await store.setPromptAlias(name, alias, version);
      this.webhookDelivery.dispatch("prompt_alias.created", { name, alias, version: String(version) });
      return {};
    });
    app.delete("/api/3.0/mlflow/prompts/aliases/delete", async (request) => {
      const query = queryOf(request);
      const name = requiredString(query, "name");
      const alias = requiredString(query, "alias");
      await store.deletePromptAlias(name, alias);
      this.webhookDelivery.dispatch("prompt_alias.deleted", { name, alias });
      return {};
    });
    app.put("/api/3.0/mlflow/prompts/tags/set", async (request) => {
      const body = bodyOf(request);
      const name = requiredString(body, "name");
      const key = requiredString(body, "key");
      const value = requiredString(body, "value", true);
      await store.setPromptTag(name, key, value);
      this.webhookDelivery.dispatch("prompt_tag.set", { name, key, value });
      return {};
    });
    app.delete("/api/3.0/mlflow/prompts/tags/delete", async (request) => {
      const query = queryOf(request);
      const name = requiredString(query, "name");
      const key = requiredString(query, "key");
      await store.deletePromptTag(name, key);
      this.webhookDelivery.dispatch("prompt_tag.deleted", { name, key });
      return {};
    });
    app.put("/api/3.0/mlflow/prompts/versions/tags/set", async (request) => {
      const body = bodyOf(request);
      const version = optionalInteger(body, "version");
      if (version === undefined) throw invalidParameter("'version' is required.");
      const name = requiredString(body, "name");
      const key = requiredString(body, "key");
      const value = requiredString(body, "value", true);
      await store.setPromptVersionTag(name, version, key, value);
      this.webhookDelivery.dispatch("prompt_version_tag.set", { name, version: String(version), key, value });
      return {};
    });
    app.delete("/api/3.0/mlflow/prompts/versions/tags/delete", async (request) => {
      const query = queryOf(request);
      const version = optionalInteger(query, "version");
      if (version === undefined) throw invalidParameter("'version' is required.");
      const name = requiredString(query, "name");
      const key = requiredString(query, "key");
      await store.deletePromptVersionTag(name, version, key);
      this.webhookDelivery.dispatch("prompt_version_tag.deleted", { name, version: String(version), key });
      return {};
    });
    app.put("/api/3.0/mlflow/prompts/model-config/set", async (request) => {
      const body = bodyOf(request);
      const version = optionalInteger(body, "version");
      if (version === undefined) throw invalidParameter("'version' is required.");
      const modelConfig = optionalPromptObject(body.model_config, "model_config");
      if (modelConfig === undefined) throw invalidParameter("'model_config' is required.");
      return { prompt_version: await store.setPromptModelConfig(requiredString(body, "name"), version, modelConfig) };
    });
    app.delete("/api/3.0/mlflow/prompts/model-config/delete", async (request) => {
      const query = queryOf(request);
      const version = optionalInteger(query, "version");
      if (version === undefined) throw invalidParameter("'version' is required.");
      return { prompt_version: await store.deletePromptModelConfig(requiredString(query, "name"), version) };
    });

    app.post("/api/2.0/mlflow/logged-models", async (request) => {
      const body = bodyOf(request);
      const options: CreateLoggedModelOptions = {};
      const name = optionalString(body, "name");
      const modelType = optionalString(body, "model_type");
      const sourceRunId = optionalString(body, "source_run_id");
      if (name !== undefined) options.name = name;
      if (modelType !== undefined) options.modelType = modelType;
      if (sourceRunId !== undefined) options.sourceRunId = sourceRunId;
      if (body.params !== undefined) options.params = parseParamArray(body.params) as LoggedModelParameter[];
      if (body.tags !== undefined) options.tags = parseTags<LoggedModelTag>(body.tags);
      const model = await store.createLoggedModel(requiredString(body, "experiment_id"), options);
      return { model: (await this.filterNativeAuthLoggedModels(request, [model]))[0]! };
    });
    app.post("/api/2.0/mlflow/logged-models/search", async (request) => {
      const result = await store.searchLoggedModels(parseLoggedModelSearchOptions(bodyOf(request)));
      return {
        ...result,
        models: await this.filterNativeAuthLoggedModels(request, result.models),
      };
    });
    app.get("/api/2.0/mlflow/logged-models/:model_id", async (request) => {
      const params = request.params as Record<string, string>;
      const query = queryOf(request);
      const allowDeleted = query.allow_deleted === true || query.allow_deleted === "true";
      const model = await store.getLoggedModel(requiredString(params, "model_id"), allowDeleted);
      return { model: (await this.filterNativeAuthLoggedModels(request, [model]))[0]! };
    });
    app.patch("/api/2.0/mlflow/logged-models/:model_id", async (request) => {
      const params = request.params as Record<string, string>;
      const body = bodyOf(request);
      const modelId = requiredString(params, "model_id");
      if (body.model_id !== undefined && body.model_id !== modelId) throw invalidParameter("The model_id does not match the requested logged model.");
      const model = await store.finalizeLoggedModel(modelId, parseLoggedModelStatus(body.status), optionalString(body, "status_message"));
      return { model: (await this.filterNativeAuthLoggedModels(request, [model]))[0]! };
    });
    app.delete("/api/2.0/mlflow/logged-models/:model_id", async (request) => {
      const params = request.params as Record<string, string>;
      const modelId = requiredString(params, "model_id");
      if (request.body !== undefined) {
        const body = bodyOf(request);
        if (body.model_id !== undefined && body.model_id !== modelId) throw invalidParameter("The model_id does not match the requested logged model.");
      }
      await store.deleteLoggedModel(modelId);
      return {};
    });
    app.patch("/api/2.0/mlflow/logged-models/:model_id/tags", async (request) => {
      const params = request.params as Record<string, string>;
      const body = bodyOf(request);
      const modelId = requiredString(params, "model_id");
      await store.setLoggedModelTags(modelId, parseTags<LoggedModelTag>(body.tags));
      const model = await store.getLoggedModel(modelId);
      return { model: (await this.filterNativeAuthLoggedModels(request, [model]))[0]! };
    });
    app.delete("/api/2.0/mlflow/logged-models/:model_id/tags/:tag_key", async (request) => {
      const params = request.params as Record<string, string>;
      await store.deleteLoggedModelTag(requiredString(params, "model_id"), requiredString(params, "tag_key"));
      return {};
    });
    app.post("/api/2.0/mlflow/logged-models/:model_id/params", async (request) => {
      const params = request.params as Record<string, string>;
      const body = bodyOf(request);
      const modelId = requiredString(params, "model_id");
      if (body.model_id !== undefined && body.model_id !== modelId) throw invalidParameter("The model_id does not match the requested logged model.");
      await store.logLoggedModelParams(modelId, parseParamArray(body.params) as LoggedModelParameter[]);
      return {};
    });
    app.get("/api/2.0/mlflow/logged-models/:model_id/artifacts/directories", async (request) => {
      const params = request.params as Record<string, string>;
      const query = queryOf(request);
      return await store.listLoggedModelArtifacts(
        requiredString(params, "model_id"),
        optionalString(query, "artifact_directory_path"),
        optionalString(query, "page_token"),
      );
    });
    app.post("/api/2.0/mlflow/runs/log-inputs", async (request) => {
      const body = bodyOf(request);
      await store.logInputs(requiredString(body, "run_id"), parseDatasetInputs(body.datasets), parseModelInputs(body.models));
      return {};
    });
    app.post("/api/2.0/mlflow/runs/outputs", async (request) => {
      const body = bodyOf(request);
      await store.logOutputs(requiredString(body, "run_id"), parseModelOutputs(body.models));
      return {};
    });

    for (const skillApiRoot of ["/api/3.0/mlflow/skills", "/ajax-api/3.0/mlflow/skills"]) {
      app.post(skillApiRoot, async (request) => {
        const body = bodyOf(request);
        const options: { description?: string | null; icons?: MlflowSkillIcon[] | null } = {};
        if (Object.hasOwn(body, "description")) options.description = nullableStringField(body, "description");
        if (Object.hasOwn(body, "icons")) options.icons = body.icons as MlflowSkillIcon[] | null;
        const organization = Object.hasOwn(body, "organization") ? requiredString(body, "organization", true) : "";
        return await store.createSkill(requiredString(body, "name"), organization, options);
      });
      app.get(skillApiRoot, async (request) => {
        const result = await store.searchSkills(skillSearchOptions(queryOf(request)));
        return {
          ...result,
          skills: await this.filterNativeAuthResources(
            request,
            result.skills,
            "skill",
            (skill) => nativeAuthSkillResourceId(skill.name, skill.organization),
          ),
        };
      });
      app.post(`${skillApiRoot}/bulk-register`, async (request) => {
        const body = bodyOf(request);
        if (!Array.isArray(body.skills)) throw invalidParameter("'skills' must be an array.");
        const organization = Object.hasOwn(body, "organization") ? requiredString(body, "organization", true) : "";
        const registrations: CreateMlflowSkillBulkRegistration[] = body.skills.map((item) => {
          const skill = record(item, "Each bulk Skill registration must be an object.");
          const sourceType = optionalString(skill, "source_type");
          const ref = optionalString(skill, "ref");
          const subpath = optionalString(skill, "subpath");
          const status = Object.hasOwn(skill, "status") ? requiredString(skill, "status") as MlflowSkillInitialStatus : undefined;
          return {
            name: requiredString(skill, "name"),
            source: requiredString(skill, "source"),
            digest: requiredString(skill, "digest"),
            ...(sourceType === undefined ? {} : { sourceType: sourceType as MlflowSkillRemoteSourceType }),
            ...(ref === undefined ? {} : { ref }),
            ...(subpath === undefined ? {} : { subpath }),
            ...(status === undefined ? {} : { status }),
          };
        });
        return { skill_versions: await store.bulkRegisterSkills(organization, registrations) };
      });
      for (const basePath of [
        `${skillApiRoot}/:name`,
        `${skillApiRoot}/@:organization/:name`,
      ]) {
        app.get(basePath, async (request) => {
          const identity = skillRouteIdentity(request);
          return await store.getSkill(identity.name, identity.organization);
        });
        app.patch(basePath, async (request) => {
          const identity = skillRouteIdentity(request);
          const body = bodyOf(request);
          const options: { description?: string | null; icons?: MlflowSkillIcon[] | null } = {};
          if (Object.hasOwn(body, "description")) options.description = nullableStringField(body, "description");
          if (Object.hasOwn(body, "icons")) options.icons = body.icons as MlflowSkillIcon[] | null;
          return await store.updateSkill(identity.name, identity.organization, options);
        });
        app.delete(basePath, async (request) => {
          const identity = skillRouteIdentity(request);
          await store.deleteSkill(identity.name, identity.organization);
          return {};
        });
        app.post(`${basePath}/versions`, async (request) => {
          const identity = skillRouteIdentity(request);
          if (request.isMultipart()) return await this.createUploadedSkillVersion(request, identity);
          const body = bodyOf(request);
          if (body.name !== undefined && body.name !== identity.name) throw invalidParameter("'name' must match the Skill name in the path.");
          const sourceType = optionalString(body, "source_type");
          const ref = optionalString(body, "ref");
          const subpath = optionalString(body, "subpath");
          const digest = optionalString(body, "digest");
          const status = optionalString(body, "status");
          const organization = Object.hasOwn(body, "organization") ? requiredString(body, "organization", true) : undefined;
          if (organization !== undefined && organization !== identity.organization) {
            throw invalidParameter("'organization' must match the Skill organization in the path.");
          }
          return await store.createSkillVersion(identity.name, {
            organization: identity.organization,
            source: requiredString(body, "source"),
            ...(sourceType === undefined ? {} : { sourceType: sourceType as MlflowSkillRemoteSourceType }),
            ...(ref === undefined ? {} : { ref }),
            ...(subpath === undefined ? {} : { subpath }),
            ...(digest === undefined ? {} : { digest }),
            ...(status === undefined ? {} : { status: status as MlflowSkillInitialStatus }),
          });
        });
        app.get(`${basePath}/versions`, async (request) => {
          const identity = skillRouteIdentity(request);
          return await store.searchSkillVersions(identity.name, skillSearchOptions(queryOf(request)), identity.organization);
        });
        app.get(`${basePath}/versions/:version`, async (request) => {
          const identity = skillRouteIdentity(request);
          const params = request.params as Record<string, string>;
          return await store.getSkillVersion(identity.name, requiredPositiveInteger(params.version, "version"), identity.organization);
        });
        app.patch(`${basePath}/versions/:version`, async (request) => {
          const identity = skillRouteIdentity(request);
          const params = request.params as Record<string, string>;
          const body = bodyOf(request);
          const status = Object.hasOwn(body, "status")
            ? requiredString(body, "status") as MlflowSkillStatus
            : undefined;
          return await store.updateSkillVersion(
            identity.name,
            requiredPositiveInteger(params.version, "version"),
            status,
            identity.organization,
          );
        });
        app.delete(`${basePath}/versions/:version`, async (request) => {
          const identity = skillRouteIdentity(request);
          const params = request.params as Record<string, string>;
          await store.deleteSkillVersion(identity.name, requiredPositiveInteger(params.version, "version"), identity.organization);
          return {};
        });
        app.post(`${basePath}/aliases`, async (request) => {
          const identity = skillRouteIdentity(request);
          const body = bodyOf(request);
          await store.setSkillAlias(identity.name, requiredString(body, "alias"), requiredPositiveInteger(body.version, "version"), identity.organization);
          return {};
        });
        app.get(`${basePath}/aliases/:alias`, async (request) => {
          const identity = skillRouteIdentity(request);
          const params = request.params as Record<string, string>;
          return await store.getSkillVersionByAlias(identity.name, requiredPathParameter(params.alias, "alias"), identity.organization);
        });
        app.delete(`${basePath}/aliases/:alias`, async (request) => {
          const identity = skillRouteIdentity(request);
          const params = request.params as Record<string, string>;
          await store.deleteSkillAlias(identity.name, requiredPathParameter(params.alias, "alias"), identity.organization);
          return {};
        });
        app.post(`${basePath}/tags`, async (request) => {
          const identity = skillRouteIdentity(request);
          const body = bodyOf(request);
          await store.setSkillTag(identity.name, requiredString(body, "key"), requiredString(body, "value", true), identity.organization);
          return {};
        });
        app.delete(`${basePath}/tags/:key`, async (request) => {
          const identity = skillRouteIdentity(request);
          const params = request.params as Record<string, string>;
          await store.deleteSkillTag(identity.name, requiredPathParameter(params.key, "key"), identity.organization);
          return {};
        });
        app.post(`${basePath}/versions/:version/tags`, async (request) => {
          const identity = skillRouteIdentity(request);
          const params = request.params as Record<string, string>;
          const body = bodyOf(request);
          await store.setSkillVersionTag(identity.name, requiredPositiveInteger(params.version, "version"), requiredString(body, "key"), requiredString(body, "value", true), identity.organization);
          return {};
        });
        app.delete(`${basePath}/versions/:version/tags/:key`, async (request) => {
          const identity = skillRouteIdentity(request);
          const params = request.params as Record<string, string>;
          await store.deleteSkillVersionTag(identity.name, requiredPositiveInteger(params.version, "version"), requiredPathParameter(params.key, "key"), identity.organization);
          return {};
        });
      }
    }

    app.post("/api/3.0/mlflow/mcp-servers", async (request) => {
      const body = bodyOf(request);
      const options: CreateMlflowMcpServerOptions = {};
      if (Object.hasOwn(body, "description")) options.description = nullableStringField(body, "description");
      if (Object.hasOwn(body, "icons")) options.icons = body.icons as MlflowMcpIcon[] | null;
      return await store.createMcpServer(requiredString(body, "name"), options);
    });
    app.get("/api/3.0/mlflow/mcp-servers", async (request) => {
      const result = await store.searchMcpServers(mcpRegistrySearchOptions(queryOf(request)));
      return { ...result, mcp_servers: await this.filterNativeAuthMcpServers(request, result.mcp_servers) };
    });
    app.get("/api/3.0/mlflow/mcp-servers/endpoints", async (request) => {
      const result = await store.searchMcpAccessEndpoints(mcpAccessEndpointSearchOptions(queryOf(request)));
      return {
        ...result,
        mcp_access_endpoints: await this.filterNativeAuthMcpAccessEndpoints(request, result.mcp_access_endpoints),
      };
    });
    app.get("/api/3.0/mlflow/mcp-servers/:name", async (request) => {
      const params = request.params as Record<string, string>;
      const server = await store.getMcpServer(requiredPathParameter(params.name, "name"));
      return (await this.filterNativeAuthMcpServers(request, [server]))[0]!;
    });
    app.patch("/api/3.0/mlflow/mcp-servers/:name", async (request) => {
      const params = request.params as Record<string, string>;
      const body = bodyOf(request);
      const options: UpdateMlflowMcpServerOptions = {};
      if (Object.hasOwn(body, "display_name")) options.displayName = nullableStringField(body, "display_name");
      if (Object.hasOwn(body, "description")) options.description = nullableStringField(body, "description");
      if (Object.hasOwn(body, "icons")) options.icons = body.icons as MlflowMcpIcon[] | null;
      return await store.updateMcpServer(requiredPathParameter(params.name, "name"), options);
    });
    app.delete("/api/3.0/mlflow/mcp-servers/:name", async (request) => {
      const params = request.params as Record<string, string>;
      await store.deleteMcpServer(requiredPathParameter(params.name, "name"));
      return {};
    });
    app.post("/api/3.0/mlflow/mcp-servers/:name/versions", async (request) => {
      const params = request.params as Record<string, string>;
      const body = bodyOf(request);
      const name = requiredPathParameter(params.name, "name");
      const serverJson = requiredJsonObjectField(body, "server_json");
      if (serverJson.name !== name) throw invalidParameter("'server_json.name' must match the MCP server name in the path.");
      const options: CreateMlflowMcpServerVersionOptions = {};
      if (Object.hasOwn(body, "status")) options.status = requiredString(body, "status") as MlflowMcpStatus;
      if (Object.hasOwn(body, "source")) options.source = nullableStringField(body, "source");
      if (Object.hasOwn(body, "tools")) options.tools = body.tools as MlflowMcpTool[] | null;
      if (Object.hasOwn(body, "connect_options")) options.connectOptions = body.connect_options as Record<string, { hidden?: boolean }> | null;
      return await store.createMcpServerVersion(serverJson, options);
    });
    app.get("/api/3.0/mlflow/mcp-servers/:name/versions", async (request) => {
      const params = request.params as Record<string, string>;
      return await store.searchMcpServerVersions(
        requiredPathParameter(params.name, "name"),
        mcpRegistrySearchOptions(queryOf(request)),
      );
    });
    app.get("/api/3.0/mlflow/mcp-servers/:name/versions/:version", async (request) => {
      const params = request.params as Record<string, string>;
      return await store.getMcpServerVersion(
        requiredPathParameter(params.name, "name"),
        requiredPathParameter(params.version, "version"),
      );
    });
    app.patch("/api/3.0/mlflow/mcp-servers/:name/versions/:version", async (request) => {
      const params = request.params as Record<string, string>;
      const body = bodyOf(request);
      const options: UpdateMlflowMcpServerVersionOptions = {};
      if (Object.hasOwn(body, "status")) options.status = requiredString(body, "status") as MlflowMcpStatus;
      if (Object.hasOwn(body, "tools")) options.tools = body.tools as MlflowMcpTool[] | null;
      if (Object.hasOwn(body, "connect_options")) options.connectOptions = body.connect_options as Record<string, { hidden?: boolean }> | null;
      return await store.updateMcpServerVersion(
        requiredPathParameter(params.name, "name"),
        requiredPathParameter(params.version, "version"),
        options,
      );
    });
    app.delete("/api/3.0/mlflow/mcp-servers/:name/versions/:version", async (request) => {
      const params = request.params as Record<string, string>;
      await store.deleteMcpServerVersion(
        requiredPathParameter(params.name, "name"),
        requiredPathParameter(params.version, "version"),
      );
      return {};
    });
    app.post("/api/3.0/mlflow/mcp-servers/:name/versions/:version/tags", async (request) => {
      const params = request.params as Record<string, string>;
      const body = bodyOf(request);
      await store.setMcpServerVersionTag(
        requiredPathParameter(params.name, "name"),
        requiredPathParameter(params.version, "version"),
        requiredString(body, "key"),
        requiredString(body, "value", true),
      );
      return {};
    });
    app.delete("/api/3.0/mlflow/mcp-servers/:name/versions/:version/tags/:key", async (request) => {
      const params = request.params as Record<string, string>;
      await store.deleteMcpServerVersionTag(
        requiredPathParameter(params.name, "name"),
        requiredPathParameter(params.version, "version"),
        requiredPathParameter(params.key, "key"),
      );
      return {};
    });
    app.post("/api/3.0/mlflow/mcp-servers/:name/tags", async (request) => {
      const params = request.params as Record<string, string>;
      const body = bodyOf(request);
      await store.setMcpServerTag(
        requiredPathParameter(params.name, "name"),
        requiredString(body, "key"),
        requiredString(body, "value", true),
      );
      return {};
    });
    app.delete("/api/3.0/mlflow/mcp-servers/:name/tags/:key", async (request) => {
      const params = request.params as Record<string, string>;
      await store.deleteMcpServerTag(
        requiredPathParameter(params.name, "name"),
        requiredPathParameter(params.key, "key"),
      );
      return {};
    });
    app.post("/api/3.0/mlflow/mcp-servers/:name/aliases", async (request) => {
      const params = request.params as Record<string, string>;
      const body = bodyOf(request);
      await store.setMcpServerAlias(
        requiredPathParameter(params.name, "name"),
        requiredString(body, "alias"),
        requiredString(body, "version"),
      );
      return {};
    });
    app.get("/api/3.0/mlflow/mcp-servers/:name/aliases/:alias", async (request) => {
      const params = request.params as Record<string, string>;
      return await store.getMcpServerVersionByAlias(
        requiredPathParameter(params.name, "name"),
        requiredPathParameter(params.alias, "alias"),
      );
    });
    app.delete("/api/3.0/mlflow/mcp-servers/:name/aliases/:alias", async (request) => {
      const params = request.params as Record<string, string>;
      await store.deleteMcpServerAlias(
        requiredPathParameter(params.name, "name"),
        requiredPathParameter(params.alias, "alias"),
      );
      return {};
    });
    app.post("/api/3.0/mlflow/mcp-servers/:name/endpoints", async (request) => {
      const params = request.params as Record<string, string>;
      const body = bodyOf(request);
      const options: CreateMlflowMcpAccessEndpointOptions = {
        url: requiredString(body, "url"),
      };
      const serverVersion = optionalString(body, "server_version");
      const serverAlias = optionalString(body, "server_alias");
      const transportType = optionalString(body, "transport_type");
      if (serverVersion !== undefined) options.serverVersion = serverVersion;
      if (serverAlias !== undefined) options.serverAlias = serverAlias;
      if (transportType !== undefined) options.transportType = transportType as MlflowMcpTransportType;
      return await store.createMcpAccessEndpoint(requiredPathParameter(params.name, "name"), options);
    });
    app.get("/api/3.0/mlflow/mcp-servers/:name/endpoints", async (request) => {
      const params = request.params as Record<string, string>;
      const result = await store.searchMcpAccessEndpoints(
        mcpAccessEndpointSearchOptions(queryOf(request), requiredPathParameter(params.name, "name")),
      );
      return {
        ...result,
        mcp_access_endpoints: await this.filterNativeAuthMcpAccessEndpoints(request, result.mcp_access_endpoints),
      };
    });
    app.get("/api/3.0/mlflow/mcp-servers/:name/endpoints/:endpoint_id", async (request) => {
      const params = request.params as Record<string, string>;
      return await store.getMcpAccessEndpoint(
        requiredPathParameter(params.name, "name"),
        requiredPathParameter(params.endpoint_id, "endpoint_id"),
      );
    });
    app.patch("/api/3.0/mlflow/mcp-servers/:name/endpoints/:endpoint_id", async (request) => {
      const params = request.params as Record<string, string>;
      const body = bodyOf(request);
      if (Object.hasOwn(body, "url") && body.url === null) throw invalidParameter("MCP access endpoint url cannot be null.");
      const options: UpdateMlflowMcpAccessEndpointOptions = {};
      const serverVersion = nullableStringField(body, "server_version");
      const serverAlias = nullableStringField(body, "server_alias");
      const url = optionalString(body, "url");
      const transportType = optionalString(body, "transport_type");
      if (Object.hasOwn(body, "server_version")) options.serverVersion = serverVersion;
      if (Object.hasOwn(body, "server_alias")) options.serverAlias = serverAlias;
      if (url !== undefined) options.url = url;
      if (transportType !== undefined) options.transportType = transportType as MlflowMcpTransportType;
      return await store.updateMcpAccessEndpoint(
        requiredPathParameter(params.name, "name"),
        requiredPathParameter(params.endpoint_id, "endpoint_id"),
        options,
      );
    });
    app.delete("/api/3.0/mlflow/mcp-servers/:name/endpoints/:endpoint_id", async (request) => {
      const params = request.params as Record<string, string>;
      await store.deleteMcpAccessEndpoint(
        requiredPathParameter(params.name, "name"),
        requiredPathParameter(params.endpoint_id, "endpoint_id"),
      );
      return {};
    });

    app.post("/api/2.0/mlflow/registered-models/create", async (request) => {
      const body = bodyOf(request);
      const name = requiredString(body, "name");
      const description = optionalString(body, "description") ?? "";
      const deploymentJobId = optionalString(body, "deployment_job_id");
      const tags = parseTags<ModelVersionTag>(body.tags);
      const registeredModel = await store.createRegisteredModel(name, description, tags, deploymentJobId);
      this.webhookDelivery.dispatch("registered_model.created", {
        name,
        description: description || null,
        tags: Object.fromEntries(tags.map((tag) => [tag.key, tag.value])),
      });
      return { registered_model: registeredModel };
    });
    app.get("/api/2.0/mlflow/registered-models/get", async (request) => {
      const model = await store.getRegisteredModel(requiredString(queryOf(request), "name"));
      return { registered_model: (await this.filterNativeAuthRegisteredModels(request, [model]))[0]! };
    });
    app.get("/api/2.0/mlflow/registered-models/search", async (request) => {
      const result = await store.searchRegisteredModels(searchOptions(queryOf(request)));
      return {
        ...result,
        registered_models: await this.filterNativeAuthRegisteredModels(request, result.registered_models),
      };
    });
    app.patch("/api/2.0/mlflow/registered-models/update", async (request) => {
      const body = bodyOf(request);
      const model = await store.updateRegisteredModel(
        requiredString(body, "name"),
        optionalString(body, "description"),
        optionalString(body, "deployment_job_id"),
      );
      return {
        registered_model: (await this.filterNativeAuthRegisteredModels(request, [model]))[0]!,
      };
    });
    app.post("/api/2.0/mlflow/registered-models/rename", async (request) => {
      const body = bodyOf(request);
      const model = await store.renameRegisteredModel(requiredString(body, "name"), optionalString(body, "new_name"));
      return { registered_model: (await this.filterNativeAuthRegisteredModels(request, [model]))[0]! };
    });
    app.delete("/api/2.0/mlflow/registered-models/delete", async (request) => {
      await store.deleteRegisteredModel(requiredString(deleteParameters(request), "name"));
      return {};
    });
    app.post("/api/2.0/mlflow/registered-models/set-tag", async (request) => {
      const body = bodyOf(request);
      await store.setRegisteredModelTag(requiredString(body, "name"), requiredString(body, "key"), requiredString(body, "value", true));
      return {};
    });
    app.delete("/api/2.0/mlflow/registered-models/delete-tag", async (request) => {
      const query = deleteParameters(request);
      await store.deleteRegisteredModelTag(requiredString(query, "name"), requiredString(query, "key"));
      return {};
    });
    app.post("/api/2.0/mlflow/registered-models/alias", async (request) => {
      const body = bodyOf(request);
      const name = requiredString(body, "name");
      const alias = requiredString(body, "alias");
      const version = requiredString(body, "version");
      await store.setRegisteredModelAlias(name, alias, version);
      this.webhookDelivery.dispatch("model_version_alias.created", { name, alias, version });
      return {};
    });
    app.get("/api/2.0/mlflow/registered-models/alias", async (request) => {
      const query = queryOf(request);
      const modelVersion = await store.getModelVersionByAlias(requiredString(query, "name"), requiredString(query, "alias"));
      const visible = await this.filterNativeAuthResources(
        request,
        [modelVersion],
        "registered_model_version",
        () => "*",
        (version) => ({ resourceType: "registered_model", resourceId: version.name }),
      );
      if (visible.length === 0) throw new MlflowServiceError("PERMISSION_DENIED", 403, "READ permission is required for this model version.");
      return { model_version: modelVersion };
    });
    app.delete("/api/2.0/mlflow/registered-models/alias", async (request) => {
      const query = deleteParameters(request);
      const name = requiredString(query, "name");
      const alias = requiredString(query, "alias");
      await store.deleteRegisteredModelAlias(name, alias);
      this.webhookDelivery.dispatch("model_version_alias.deleted", { name, alias });
      return {};
    });
    app.post("/api/2.0/mlflow/registered-models/get-latest-versions", async (request) => {
      const body = bodyOf(request);
      const versions = await store.getLatestModelVersions(requiredString(body, "name"), stringArray(body.stages, "stages", true));
      return {
        model_versions: await this.filterNativeAuthResources(
          request,
          versions,
          "registered_model_version",
          () => "*",
          (version) => ({ resourceType: "registered_model", resourceId: version.name }),
        ),
      };
    });
    app.get("/api/2.0/mlflow/registered-models/get-latest-versions", async (request) => {
      const query = queryOf(request);
      const versions = await store.getLatestModelVersions(requiredString(query, "name"), stringArray(query.stages, "stages", true));
      return {
        model_versions: await this.filterNativeAuthResources(
          request,
          versions,
          "registered_model_version",
          () => "*",
          (version) => ({ resourceType: "registered_model", resourceId: version.name }),
        ),
      };
    });

    app.post("/api/2.0/mlflow/model-versions/create", async (request) => {
      const body = bodyOf(request);
      const options: { description?: string; runId?: string; runLink?: string; modelId?: string; tags?: ModelVersionTag[] } = {};
      const description = optionalString(body, "description");
      const runId = optionalString(body, "run_id");
      const runLink = optionalString(body, "run_link");
      const modelId = optionalString(body, "model_id");
      if (description !== undefined) options.description = description;
      if (runId !== undefined) options.runId = runId;
      if (runLink !== undefined) options.runLink = runLink;
      if (modelId !== undefined) options.modelId = modelId;
      if (body.tags !== undefined) options.tags = parseTags<ModelVersionTag>(body.tags);
      const name = requiredString(body, "name");
      const source = requiredString(body, "source");
      const modelVersion = await store.createModelVersion(name, source, options);
      this.webhookDelivery.dispatch("model_version.created", {
        name,
        version: modelVersion.version,
        source: modelVersion.source,
        run_id: modelVersion.run_id ?? null,
        tags: Object.fromEntries((modelVersion.tags ?? []).map((tag) => [tag.key, tag.value])),
        description: modelVersion.description || null,
      });
      return { model_version: modelVersion };
    });
    app.get("/api/2.0/mlflow/model-versions/get", async (request) => {
      const query = queryOf(request);
      return { model_version: await store.getModelVersion(requiredString(query, "name"), requiredString(query, "version")) };
    });
    app.get("/api/2.0/mlflow/model-versions/search", async (request) => {
      const result = await store.searchModelVersions(searchOptions(queryOf(request)));
      return {
        ...result,
        model_versions: await this.filterNativeAuthResources(
          request,
          result.model_versions,
          "registered_model_version",
          () => "*",
          (version) => ({ resourceType: "registered_model", resourceId: version.name }),
        ),
      };
    });
    app.get("/api/2.0/mlflow/model-versions/get-download-uri", async (request) => {
      const query = queryOf(request);
      return { artifact_uri: await store.getModelVersionDownloadUri(requiredString(query, "name"), requiredString(query, "version")) };
    });
    app.patch("/api/2.0/mlflow/model-versions/update", async (request) => {
      const body = bodyOf(request);
      return { model_version: await store.updateModelVersion(
        requiredString(body, "name"), requiredString(body, "version"), optionalString(body, "description"),
      ) };
    });
    app.post("/api/2.0/mlflow/model-versions/transition-stage", async (request) => {
      const body = bodyOf(request);
      return { model_version: await store.transitionModelVersionStage(
        requiredString(body, "name"), requiredString(body, "version"), requiredString(body, "stage"), optionalBoolean(body, "archive_existing_versions") ?? false,
      ) };
    });
    app.delete("/api/2.0/mlflow/model-versions/delete", async (request) => {
      const query = deleteParameters(request);
      await store.deleteModelVersion(requiredString(query, "name"), requiredString(query, "version"));
      return {};
    });
    app.post("/api/2.0/mlflow/model-versions/set-tag", async (request) => {
      const body = bodyOf(request);
      const name = requiredString(body, "name");
      const version = requiredString(body, "version");
      const key = requiredString(body, "key");
      const value = requiredString(body, "value", true);
      await store.setModelVersionTag(name, version, key, value);
      this.webhookDelivery.dispatch("model_version_tag.set", { name, version, key, value });
      return {};
    });
    app.delete("/api/2.0/mlflow/model-versions/delete-tag", async (request) => {
      const query = deleteParameters(request);
      const name = requiredString(query, "name");
      const version = requiredString(query, "version");
      const key = requiredString(query, "key");
      await store.deleteModelVersionTag(name, version, key);
      this.webhookDelivery.dispatch("model_version_tag.deleted", { name, version, key });
      return {};
    });
  }

  private async createUploadedSkillVersion(
    request: FastifyRequest,
    identity: { name: string; organization: string },
  ): Promise<unknown> {
    const temporaryDirectory = await mkdtemp(join(this.multipartTempRoot, "skill-"));
    const archivePath = join(temporaryDirectory, "content.tar.gz");
    try {
      let metadataText: string | undefined;
      let contentReceived = false;
      let invalidPart: MlflowServiceError | undefined;
      for await (const part of request.parts()) {
        if (part.type === "field") {
          if (part.fieldname !== "metadata" || typeof part.value !== "string" || part.valueTruncated) {
            invalidPart ??= invalidParameter("A Skills Registry upload must include one JSON 'metadata' field.");
          } else {
            metadataText = part.value;
          }
          continue;
        }
        if (part.fieldname !== "content" || contentReceived) {
          part.file.resume();
          invalidPart ??= invalidParameter("A Skills Registry upload must include one 'content' archive file.");
          continue;
        }
        await pipeline(part.file, createWriteStream(archivePath, { flags: "wx" }));
        if (part.file.truncated) {
          throw invalidParameter(`Skill archive exceeds the ${this.bodyLimit + skillArchiveUploadSlack}-byte upload limit.`);
        }
        contentReceived = true;
      }
      if (invalidPart !== undefined) throw invalidPart;
      if (metadataText === undefined) throw invalidParameter("A Skills Registry upload must include one JSON 'metadata' field.");
      if (!contentReceived) throw invalidParameter("A Skills Registry upload must include one 'content' archive file.");

      let parsedMetadata: unknown;
      try {
        parsedMetadata = JSON.parse(metadataText) as unknown;
      } catch {
        throw invalidParameter("The Skills Registry upload metadata must contain valid JSON.");
      }
      const metadata = record(parsedMetadata, "The Skills Registry upload metadata must be a JSON object.");
      for (const field of ["source", "source_type", "ref", "subpath"] as const) {
        if (metadata[field] !== undefined && metadata[field] !== null) {
          throw invalidParameter(`Uploaded Skill metadata must not include '${field}'.`);
        }
      }
      const metadataName = requiredString(metadata, "name");
      if (metadataName !== identity.name) {
        throw invalidParameter("'name' must match the Skill name in the path.");
      }
      if (Object.hasOwn(metadata, "organization")) {
        const organization = requiredString(metadata, "organization", true);
        if (organization !== identity.organization) throw invalidParameter("'organization' must match the Skill organization in the path.");
      }
      const status = optionalString(metadata, "status");
      const digest = optionalString(metadata, "digest");
      if (digest !== undefined && !/^[0-9a-f]{64}$/.test(digest)) {
        throw invalidParameter("Skill version digest must be a 64-character lowercase hexadecimal string.");
      }

      const contentDirectory = join(temporaryDirectory, "content");
      await mkdir(contentDirectory, { recursive: false });
      const contents = await extractSkillArchive(archivePath, contentDirectory, this.bodyLimit);
      if (digest !== undefined && digest !== contents.digest) {
        throw invalidParameter("The uploaded Skill content does not match the provided digest.");
      }
      const artifactRoot = `${identity.organization ? `@${identity.organization}/` : ""}${identity.name}/${randomUUID().replaceAll("-", "")}`;
      try {
        await this.store.writeUploadedSkillContent(artifactRoot, contents.files);
        return await this.store.createUploadedSkillVersion(identity.name, {
          organization: identity.organization,
          artifactRoot,
          digest: contents.digest,
          ...(status === undefined ? {} : { status: status as MlflowSkillInitialStatus }),
        });
      } catch (error) {
        await this.store.deleteUploadedSkillContent(artifactRoot).catch((cleanupError: unknown) => {
          this.app.log.warn({ err: cleanupError }, "Unable to remove unregistered Skill content.");
        });
        throw error;
      }
    } finally {
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  }

  private async handleArtifactRequest(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    const readOnly = request.method === "GET" || request.method === "HEAD";
    if (!readOnly && request.method !== "PUT" && request.method !== "DELETE") {
      return reply.code(405).header("Allow", "GET, HEAD, PUT, DELETE").send();
    }
    const sendArtifact = (stream: Readable) => {
      reply.type("application/octet-stream");
      // Fastify drains HEAD streams by default. Close the artifact before that hook runs.
      if (request.method === "HEAD") stream.destroy();
      return reply.send(stream);
    };
    const wildcard = (request.params as Record<string, string>)["*"] ?? "";
    const traceArtifact = await this.store.findProxiedTraceArtifact(wildcard);
    if (traceArtifact !== undefined) {
      if (readOnly) {
        return sendArtifact(await this.store.openProxiedTraceArtifact(traceArtifact));
      }
      if (request.method === "PUT") {
        await this.store.writeProxiedTraceArtifactStream(traceArtifact, artifactUploadStream(request, this.bodyLimit));
      } else if (request.method === "DELETE") {
        await this.store.deleteProxiedTraceArtifact(traceArtifact);
      }
      return reply.send({});
    }
    const artifact = await this.resolveArtifactPath(wildcard);
    const { artifactPath } = artifact;
    if (readOnly) {
      const stream = artifact.kind === "run"
        ? await this.store.openArtifactStream(artifact.runId, artifactPath)
        : artifact.kind === "logged-model"
          ? await this.store.openLoggedModelArtifactStream(artifact.modelId, artifactPath)
          : await this.store.openUploadedSkillArtifactStream(artifactPath);
      return sendArtifact(stream);
    }
    if (request.method === "PUT") {
      if (artifact.kind === "skill") throw new MlflowServiceError("PERMISSION_DENIED", 403, "Uploaded Skill content is immutable.");
      const stream = artifactUploadStream(request, this.bodyLimit);
      if (artifact.kind === "run") await this.store.writeArtifactStream(artifact.runId, artifactPath, stream);
      else await this.store.writeLoggedModelArtifactStream(artifact.modelId, artifactPath, stream);
      return reply.send({});
    }
    if (artifact.kind === "skill") throw new MlflowServiceError("PERMISSION_DENIED", 403, "Uploaded Skill content is immutable.");
    if (artifact.kind === "run") await this.store.deleteArtifact(artifact.runId, artifactPath);
    else await this.store.deleteLoggedModelArtifact(artifact.modelId, artifactPath);
    return reply.send({});
  }

  private async resolveArtifactPath(wildcard: string, allowRoot = false): Promise<ResolvedArtifactPath> {
    const skillLocation = await this.store.resolveUploadedSkillArtifactPath(wildcard, allowRoot);
    if (skillLocation !== undefined) {
      return {
        kind: "skill",
        artifactRoot: skillLocation.artifactRoot,
        artifactPath: skillLocation.artifactPath,
        matchedUriLength: 0,
      };
    }
    const segments = wildcard.split("/").filter(Boolean);
    if (segments.length < (allowRoot ? 1 : 2)) {
      throw invalidParameter(`Artifact route must include an artifact URI and ${allowRoot ? "directory path" : "file path"}.`);
    }
    let artifact: ResolvedArtifactPath | undefined;
    const uriSegmentLimit = allowRoot ? segments.length : segments.length - 1;
    for (let index = 0; index < uriSegmentLimit; index += 1) {
      if (segments[index] !== "artifacts") continue;
      const artifactUri = `mlflow-artifacts:/${segments.slice(0, index + 1).join("/")}`;
      const runId = await this.store.findRunIdByArtifactUri(artifactUri);
      if (runId !== undefined && (artifact === undefined || index > artifact.matchedUriLength)) {
        artifact = {
          kind: "run",
          runId,
          artifactPath: segments.slice(index + 1).join("/"),
          matchedUriLength: index,
        };
      }
      const modelId = await this.store.findLoggedModelIdByArtifactUri(artifactUri);
      if (modelId !== undefined && (artifact === undefined || index > artifact.matchedUriLength)) {
        artifact = {
          kind: "logged-model",
          modelId,
          artifactPath: segments.slice(index + 1).join("/"),
          matchedUriLength: index,
        };
      }
    }
    if (artifact === undefined) throw missingResource("Artifact location", wildcard);
    return artifact;
  }

  private async createMultipartUpload(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    await this.cleanupExpiredMultipartUploads();
    const wildcard = (request.params as Record<string, string>)["*"] ?? "";
    const context = await this.multipartArtifactContext(wildcard);
    const body = bodyOf(request);
    const fileName = localArtifactFileName(requiredString(body, "path"));
    const partCount = requiredInteger(body, "num_parts");
    if (partCount < 1 || partCount > 10_000) throw invalidParameter("'num_parts' must be between 1 and 10000.");
    if (request.host.length === 0) throw invalidParameter("A host header is required for multipart artifact uploads.");

    const uploadId = randomUUID();
    const partUrls = Array.from({ length: partCount }, (_, index) => this.multipartPartUrl(request, uploadId, index + 1));
    const directory = join(this.multipartTempRoot, uploadId);
    await mkdir(directory, { recursive: false });
    const artifactPath = [...context.directoryPath, fileName].join("/");
    const session: MultipartUploadSession = {
      uploadId,
      artifact: context.artifact,
      artifactPath,
      partCount,
      directory,
      partUrls,
      parts: new Map(),
      expiresAt: Date.now() + multipartUploadLifetimeMs,
    };
    this.multipartUploads.set(uploadId, session);
    const headers: Record<string, string> = { "content-type": "application/octet-stream" };
    if (typeof request.headers.authorization === "string") headers.authorization = request.headers.authorization;
    if (typeof request.headers["x-mlflow-workspace"] === "string") {
      headers["x-mlflow-workspace"] = request.headers["x-mlflow-workspace"];
    }
    const credentials = Array.from({ length: partCount }, (_, index) => ({
      url: partUrls[index]!,
      part_number: index + 1,
      headers,
    }));
    return reply.send({ upload_id: uploadId, credentials });
  }

  private async uploadMultipartPart(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    await this.cleanupExpiredMultipartUploads();
    const params = request.params as Record<string, string>;
    const uploadId = requiredPathParameter(params.upload_id, "upload_id");
    const partNumber = Number(requiredPathParameter(params.part_number, "part_number"));
    if (!Number.isSafeInteger(partNumber) || partNumber < 1) throw invalidParameter("'part_number' must be a positive integer.");
    const session = this.getMultipartSession(uploadId);
    if (partNumber > session.partCount) throw invalidParameter("'part_number' exceeds the multipart upload part count.");
    const source = artifactUploadStream(request, this.bodyLimit);
    const hash = createHash("md5");
    const checksum = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        hash.update(chunk);
        callback(null, chunk);
      },
    });
    const partPath = join(session.directory, `${partNumber}.part`);
    const temporaryPartPath = `${partPath}.${randomUUID()}.tmp`;
    try {
      await pipeline(source, checksum, createWriteStream(temporaryPartPath, { flags: "wx" }));
      await rename(temporaryPartPath, partPath);
    } catch (error) {
      await rm(temporaryPartPath, { force: true }).catch(() => undefined);
      throw error;
    }
    const etag = `"${hash.digest("hex")}"`;
    session.parts.set(partNumber, { path: partPath, etag, url: session.partUrls[partNumber - 1]! });
    session.expiresAt = Date.now() + multipartUploadLifetimeMs;
    return reply.header("etag", etag).send({});
  }

  private async completeMultipartUpload(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    await this.cleanupExpiredMultipartUploads();
    const wildcard = (request.params as Record<string, string>)["*"] ?? "";
    const context = await this.multipartArtifactContext(wildcard);
    const body = bodyOf(request);
    const uploadId = requiredString(body, "upload_id");
    const fileName = localArtifactFileName(requiredString(body, "path"));
    const artifactPath = [...context.directoryPath, fileName].join("/");
    const session = this.getMultipartSession(uploadId, context.artifact, artifactPath);
    if (!Array.isArray(body.parts) || body.parts.length !== session.partCount) {
      throw invalidParameter("'parts' must contain one entry for each uploaded part.");
    }

    const orderedParts: MultipartUploadPartInput[] = [];
    const seen = new Set<number>();
    for (const item of body.parts) {
      const part = record(item, "Each multipart part must be an object.");
      const partNumber = requiredInteger(part, "part_number");
      const etag = requiredString(part, "etag");
      const url = requiredString(part, "url");
      if (partNumber < 1 || partNumber > session.partCount || seen.has(partNumber)) {
        throw invalidParameter("'parts' must contain each part number exactly once.");
      }
      const uploaded = session.parts.get(partNumber);
      if (uploaded === undefined || uploaded.etag !== etag || uploaded.url !== url) {
        throw invalidParameter(`Multipart part ${partNumber} does not match the uploaded part.`);
      }
      seen.add(partNumber);
      orderedParts.push({ partNumber, path: uploaded.path });
    }
    orderedParts.sort((left, right) => left.partNumber - right.partNumber);
    if (orderedParts.some((part, index) => part.partNumber !== index + 1)) {
      throw invalidParameter("'parts' must include every part number in order.");
    }

    const partPaths = orderedParts.map((part) => part.path);
    if (context.artifact.kind === "run") {
      await this.store.writeArtifactMultipart(context.artifact.runId, artifactPath, partPaths);
    } else if (context.artifact.kind === "logged-model") {
      await this.store.writeLoggedModelArtifactMultipart(context.artifact.modelId, artifactPath, partPaths);
    } else {
      await this.store.writeProxiedTraceArtifactMultipart({ ...context.artifact.trace, artifactPath }, partPaths);
    }
    await this.releaseMultipartSession(session);
    return reply.send({});
  }

  private async abortMultipartUpload(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    await this.cleanupExpiredMultipartUploads();
    const wildcard = (request.params as Record<string, string>)["*"] ?? "";
    const context = await this.multipartArtifactContext(wildcard);
    const body = bodyOf(request);
    const uploadId = requiredString(body, "upload_id");
    const fileName = localArtifactFileName(requiredString(body, "path"));
    const artifactPath = [...context.directoryPath, fileName].join("/");
    const session = this.getMultipartSession(uploadId, context.artifact, artifactPath);
    await this.releaseMultipartSession(session);
    return reply.send({});
  }

  private async multipartArtifactContext(wildcard: string): Promise<MultipartArtifactContext> {
    const trace = await this.store.findProxiedTraceArtifact(wildcard, true);
    if (trace !== undefined) {
      return {
        artifact: { kind: "trace", trace: { ...trace, artifactPath: "" } },
        directoryPath: trace.artifactPath.split("/").filter(Boolean),
      };
    }
    const segments = wildcard.split("/").filter(Boolean);
    let result: (MultipartArtifactContext & { matchedIndex: number }) | undefined;
    for (let index = 0; index < segments.length; index += 1) {
      if (segments[index] !== "artifacts") continue;
      const artifactUri = `mlflow-artifacts:/${segments.slice(0, index + 1).join("/")}`;
      const runId = await this.store.findRunIdByArtifactUri(artifactUri);
      const modelId = await this.store.findLoggedModelIdByArtifactUri(artifactUri);
      if (runId !== undefined && (result === undefined || index > result.matchedIndex)) {
        result = { artifact: { kind: "run", runId }, directoryPath: segments.slice(index + 1), matchedIndex: index };
      }
      if (modelId !== undefined && (result === undefined || index > result.matchedIndex)) {
        result = { artifact: { kind: "logged-model", modelId }, directoryPath: segments.slice(index + 1), matchedIndex: index };
      }
    }
    if (result === undefined) throw missingResource("Artifact location", wildcard);
    validateArtifactSegments(result.directoryPath);
    return { artifact: result.artifact, directoryPath: result.directoryPath };
  }

  private getMultipartSession(
    uploadId: string,
    artifact?: MultipartArtifact,
    artifactPath?: string,
  ): MultipartUploadSession {
    const session = this.multipartUploads.get(uploadId);
    if (session === undefined) throw missingResource("Multipart upload", uploadId);
    if (session.expiresAt <= Date.now()) {
      void this.releaseMultipartSession(session).catch(() => undefined);
      throw missingResource("Multipart upload", uploadId);
    }
    if (artifact !== undefined && artifactKey(session.artifact) !== artifactKey(artifact)) {
      throw invalidParameter("The multipart upload belongs to a different artifact location.");
    }
    if (artifactPath !== undefined && session.artifactPath !== artifactPath) {
      throw invalidParameter("The multipart upload belongs to a different artifact path.");
    }
    return session;
  }

  private async cleanupExpiredMultipartUploads(): Promise<void> {
    const now = Date.now();
    const expired = [...this.multipartUploads.values()].filter((session) => session.expiresAt <= now);
    await Promise.all(expired.map((session) => this.releaseMultipartSession(session)));
  }

  private async releaseMultipartSession(session: MultipartUploadSession): Promise<void> {
    this.multipartUploads.delete(session.uploadId);
    await rm(session.directory, { recursive: true, force: true });
  }

  private multipartPartUrl(request: FastifyRequest, uploadId: string, partNumber: number): string {
    if (request.host.length === 0) throw invalidParameter("A host header is required for multipart artifact uploads.");
    return new URL(
      `/api/2.0/mlflow-artifacts/mpu/upload/${encodeURIComponent(uploadId)}/${partNumber}`,
      `${request.protocol}://${request.host}`,
    ).toString();
  }
}

interface MultipartUploadPartInput {
  partNumber: number;
  path: string;
}

export function createMlflowServer(options: MlflowServerOptions = {}): MlflowTrackingServer {
  return new MlflowTrackingServer(options);
}

function normalizeServerAuthentication(
  options: MlflowServerAuthenticationOptions | undefined,
): NormalizedServerAuthentication | undefined {
  if (options === undefined) return undefined;
  const hasToken = options.token !== undefined;
  const hasBasicCredentials = options.username !== undefined || options.password !== undefined;
  if (hasToken && hasBasicCredentials) {
    throw new TypeError("Configure either bearer-token or Basic authentication, not both.");
  }
  if (hasToken) {
    if (options.token!.trim().length === 0 || options.token !== options.token!.trim()) {
      throw new TypeError("The server authentication token must be non-empty and contain no leading or trailing whitespace.");
    }
    return { mode: "bearer", token: options.token! };
  }
  if (!hasBasicCredentials || options.username === undefined || options.password === undefined) {
    throw new TypeError("Basic authentication requires both a username and password.");
  }
  if (options.username.length === 0 || options.username.includes(":") || options.password.length === 0) {
    throw new TypeError("Basic authentication requires a non-empty username without ':' and a non-empty password.");
  }
  return { mode: "basic", username: options.username, password: options.password };
}

function workspaceAccessRole(value: string): MlflowWorkspaceAccessRole {
  if (value === "viewer" || value === "editor" || value === "admin") return value;
  throw invalidParameter("Workspace access token role must be viewer, editor, or admin.");
}

function parseTraceArchivalWorkspaceConfig(value: unknown): MlflowTraceArchivalWorkspaceConfig {
  return normalizeTraceArchivalWorkspaceConfig(
    record(value, "'trace_archival_config' must be an object."),
  );
}

function traceArchivalConfigSignature(config: NormalizedTraceArchivalServerConfig | undefined): string {
  if (config === undefined) return "disabled";
  return JSON.stringify({
    location: config.location,
    retention: config.retention,
    intervalSeconds: config.intervalSeconds,
    maxTracesPerPass: config.maxTracesPerPass ?? null,
    longRetentionAllowlist: [...config.longRetentionAllowlist].sort(),
  });
}

function resolveEffectiveTraceArchivalRetention(
  config: NormalizedTraceArchivalServerConfig,
  broaderRetention: string,
  experimentId: string,
  experimentRetention: string | undefined,
): string {
  if (experimentRetention === undefined) return broaderRetention;
  const experimentRetentionMs = traceRetentionMilliseconds(experimentRetention);
  const broaderRetentionMs = traceRetentionMilliseconds(broaderRetention);
  if (experimentRetentionMs <= broaderRetentionMs || config.longRetentionAllowlist.has(experimentId)) {
    return experimentRetention;
  }
  return broaderRetention;
}

function isReadOnlyWorkspaceRequest(method: string, path: string): boolean {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return true;
  if (method !== "POST") return false;
  return readOnlyWorkspacePostPaths.has(path.toLowerCase());
}

function authPermissionSatisfies(
  actual: MlflowAuthPermission | "NO_PERMISSIONS",
  required: MlflowAuthPermission,
): boolean {
  if (actual === "DENY" || actual === "NO_PERMISSIONS") return false;
  if (required === "MANAGE") return actual === "MANAGE";
  const rank: Record<MlflowAuthPermission, number> = {
    READ: 1,
    USE: 2,
    EDIT: 3,
    MANAGE: 4,
    DENY: 0,
  };
  return rank[actual] >= rank[required];
}

function nativeAuthFallbackResourceType(path: string): string | undefined {
  if (hasResourcePathPrefix(path, "/api/3.0/mlflow/prompts") && path.includes("/versions")) return "prompt_version";
  if (hasResourcePathPrefix(path, "/api/3.0/mlflow/prompts")) return "prompt";
  if (hasResourcePathPrefix(path, "/api/3.0/mlflow/scorers") && path.includes("/versions")) return "scorer_version";
  if (hasResourcePathPrefix(path, "/api/3.0/mlflow/scorers")) return "scorer";
  if (hasResourcePathPrefix(path, "/api/3.0/mlflow/skills")) return "skill";
  if (hasResourcePathPrefix(path, "/api/3.0/mlflow/mcp-servers") && path.includes("/versions")) return "mcp_server_version";
  if (hasResourcePathPrefix(path, "/api/3.0/mlflow/mcp-servers")) return "mcp_server";
  if (hasResourcePathPrefix(path, "/api/3.0/mlflow/gateway/secrets")) return "gateway_secret";
  if (hasResourcePathPrefix(path, "/api/3.0/mlflow/gateway/endpoints")) return "gateway_endpoint";
  if (hasResourcePathPrefix(path, "/api/3.0/mlflow/gateway/model-definitions")) return "gateway_model_definition";
  if (hasResourcePathPrefix(path, "/api/3.0/mlflow/gateway/budgets")) return "gateway_budget_policy";
  if (hasResourcePathPrefix(path, "/api/3.0/mlflow/gateway/guardrails")) return "gateway_guardrail";
  if (hasResourcePathPrefix(path, "/api/3.0/mlflow/review-queues")) return "review_queue";
  if (hasResourcePathPrefix(path, "/api/3.0/mlflow/datasets")) return "dataset";
  if (hasResourcePathPrefix(path, "/api/3.0/mlflow/prompt-optimization")) return "prompt";
  if (hasResourcePathPrefix(path, "/api/3.0/mlflow/label-schemas")) return "experiment";
  if (hasResourcePathPrefix(path, "/api/2.0/mlflow/traces") || hasResourcePathPrefix(path, "/api/3.0/mlflow/traces")) return "trace";
  if (hasResourcePathPrefix(path, "/api/2.0/mlflow/logged-models") || hasResourcePathPrefix(path, "/api/3.0/mlflow/logged-models")) return "logged_model";
  if (hasResourcePathPrefix(path, "/api/2.0/mlflow/assessments") || hasResourcePathPrefix(path, "/api/3.0/mlflow/assessments")) return "assessment";
  if (hasResourcePathPrefix(path, "/api/3.0/mlflow/issues")) return "experiment";
  return undefined;
}

function hasResourcePathPrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

function nativeAuthParentResourceType(resourceType: string): string | undefined {
  if (["logged_model", "review_queue", "run", "trace"].includes(resourceType)) return "experiment";
  if (resourceType === "assessment") return "trace";
  if (resourceType === "registered_model_version") return "registered_model";
  if (resourceType === "prompt_version") return "prompt";
  if (resourceType === "scorer_version") return "scorer";
  if (resourceType === "mcp_server_version") return "mcp_server";
  return undefined;
}

function authPermissionFromGrants(
  grants: MlflowAuthDirectPermission[],
  workspace: string,
  resourceType: string,
  resourceId: string,
  defaultPermission: MlflowAuthPermission | "NO_PERMISSIONS",
  membershipRequired: boolean,
  container?: NativeAuthResourceContainer,
): MlflowAuthPermission | "NO_PERMISSIONS" {
  const workspacePermission = resolveAuthGrantSet(grants
    .filter((grant) => grant.workspace === workspace && grant.resource_type === "workspace" && grant.resource_pattern === "*")
    .map((grant) => grant.permission));
  if (resourceType !== "workspace" && workspacePermission === "MANAGE") return "MANAGE";
  if (resourceType !== "workspace" && membershipRequired && workspacePermission !== "USE" && workspacePermission !== "MANAGE") {
    return "NO_PERMISSIONS";
  }
  const containerPermission = container === undefined
    ? undefined
    : authPermissionFromGrants(
        grants,
        workspace,
        container.resourceType,
        container.resourceId,
        "READ",
        membershipRequired,
        container.container,
      );
  if (containerPermission !== undefined && !authPermissionSatisfies(containerPermission, "READ")) {
    return "NO_PERMISSIONS";
  }
  const matchingPermissions = grants
    .filter((grant) => grant.workspace === workspace
      && grant.resource_type === resourceType
      && (grant.resource_pattern === "*" || grant.resource_pattern === resourceId))
    .map((grant) => grant.permission);
  return resolveAuthGrantSet(matchingPermissions) ?? containerPermission ?? defaultPermission;
}

function resolveAuthGrantSet(permissions: MlflowAuthPermission[]): MlflowAuthPermission | undefined {
  if (permissions.includes("DENY")) return "DENY";
  const rank: Record<Exclude<MlflowAuthPermission, "DENY">, number> = {
    READ: 1,
    USE: 2,
    EDIT: 3,
    MANAGE: 4,
  };
  return permissions.reduce<MlflowAuthPermission | undefined>((current, permission) => {
    if (permission === "DENY") return "DENY";
    if (current === undefined || (current !== "DENY" && rank[permission] > rank[current])) return permission;
    return current;
  }, undefined);
}

function isAuthenticated(
  authorization: string | undefined,
  authentication: NormalizedServerAuthentication,
): boolean {
  if (authorization === undefined) return false;
  if (authentication.mode === "bearer") {
    const match = /^Bearer\s+(.+)$/i.exec(authorization);
    return match !== null && constantTimeStringEqual(match[1]!, authentication.token);
  }

  const credentials = basicCredentials(authorization);
  if (credentials === undefined) return false;
  const usernameMatches = constantTimeStringEqual(credentials.username, authentication.username);
  const passwordMatches = constantTimeStringEqual(credentials.password, authentication.password);
  return usernameMatches && passwordMatches;
}

function basicCredentials(authorization: string | undefined): { username: string; password: string } | undefined {
  if (authorization === undefined) return undefined;
  const match = /^Basic\s+([A-Za-z0-9+/]+={0,2})$/i.exec(authorization);
  if (match === null) return undefined;
  const encoded = match[1]!;
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.toString("base64").replace(/=+$/, "") !== encoded.replace(/=+$/, "")) return undefined;
  const credentials = bytes.toString("utf8");
  const separator = credentials.indexOf(":");
  if (separator < 0) return undefined;
  return { username: credentials.slice(0, separator), password: credentials.slice(separator + 1) };
}

function constantTimeStringEqual(left: string, right: string): boolean {
  const leftDigest = createHash("sha256").update(left, "utf8").digest();
  const rightDigest = createHash("sha256").update(right, "utf8").digest();
  return timingSafeEqual(leftDigest, rightDigest);
}

function requiredHeader(request: FastifyRequest, name: string): string {
  const value = optionalHeader(request, name);
  if (value === undefined || value.length === 0) throw invalidParameter(`Header '${name}' is required.`);
  return value;
}

function optionalHeader(request: FastifyRequest, name: string): string | undefined {
  const value = request.headers[name];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw invalidParameter(`Header '${name}' must be provided once.`);
  return value;
}

function requestMediaType(request: FastifyRequest): string {
  return requiredHeader(request, "content-type").split(";", 1)[0]!.trim().toLowerCase();
}

function decodeContentEncoding(payload: Buffer, header: string | string[] | undefined, maxSize: number): Buffer {
  if (Array.isArray(header)) throw invalidParameter("Content-Encoding must be provided once.");
  const encoding = header?.trim().toLowerCase() ?? "identity";
  let decoded: Buffer;
  try {
    if (encoding === "identity" || encoding.length === 0) decoded = payload;
    else if (encoding === "gzip") decoded = gunzipSync(payload, { maxOutputLength: maxSize });
    else if (encoding === "deflate") decoded = inflateSync(payload, { maxOutputLength: maxSize });
    else throw invalidParameter("Trace payload compression must be gzip or deflate.");
  } catch (error) {
    if (error instanceof MlflowServiceError) throw error;
    throw invalidParameter("Request body has invalid or oversized compressed data.");
  }
  if (decoded.byteLength > maxSize) throw new MlflowServiceError("INVALID_PARAMETER_VALUE", 413, "Request body exceeds the configured size limit.");
  return decoded;
}

function sendOtlpError(request: FastifyRequest, reply: FastifyReply, error: unknown): void {
  const statusCode = error instanceof MlflowServiceError
    ? error.statusCode
    : error instanceof Error && "statusCode" in error && typeof error.statusCode === "number"
      ? error.statusCode
      : 500;
  const message = error instanceof MlflowServiceError
    ? error.message
    : statusCode < 500 && error instanceof Error
      ? error.message
      : "The trace export could not be accepted.";
  const grpcCode = grpcStatusCode(statusCode);
  const contentType = request.headers["content-type"];
  const mediaType = typeof contentType === "string" ? contentType.split(";", 1)[0]!.trim().toLowerCase() : "";

  if (mediaType === "application/x-protobuf" || mediaType === "application/protobuf") {
    reply.status(statusCode).type(mediaType).send(encodeRpcStatus(grpcCode, message));
    return;
  }
  reply.status(statusCode).type("application/json").send({ code: grpcCode, message });
}

function grpcStatusCode(statusCode: number): number {
  switch (statusCode) {
    case 400: return 3;
    case 401: return 16;
    case 403: return 7;
    case 404: return 5;
    case 409: return 6;
    case 413:
    case 429: return 8;
    case 503: return 14;
    case 504: return 4;
    default: return 13;
  }
}

function encodeRpcStatus(code: number, message: string): Buffer {
  const messageBytes = Buffer.from(message, "utf8");
  return Buffer.concat([
    Buffer.from([0x08]),
    encodeVarint(code),
    Buffer.from([0x12]),
    encodeVarint(messageBytes.byteLength),
    messageBytes,
  ]);
}

function encodeVarint(value: number): Buffer {
  const bytes: number[] = [];
  let remaining = BigInt(value);
  while (remaining >= 0x80n) {
    bytes.push(Number(remaining & 0x7fn) | 0x80);
    remaining >>= 7n;
  }
  bytes.push(Number(remaining));
  return Buffer.from(bytes);
}

async function readGatewayBody(source: Readable, maximumBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const value of source) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
    size += chunk.byteLength;
    if (size > maximumBytes) {
      source.destroy();
      throw new MlflowServiceError("INTERNAL_ERROR", 502, "The Gateway response is too large for configured guardrails.");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

function sendError(reply: FastifyReply, error: unknown): void {
  if (error instanceof MlflowServiceError) {
    reply.status(error.statusCode).send({
      error_code: error.errorCode,
      message: error.message,
      ...(error.errorCode === "BUDGET_EXCEEDED" ? { detail: error.message } : {}),
    });
    return;
  }
  const statusCode = error instanceof Error && "statusCode" in error && error.statusCode === 400 ? 400 : 500;
  const errorCode = statusCode === 400 ? "INVALID_PARAMETER_VALUE" : "INTERNAL_ERROR";
  const message = error instanceof Error ? error.message : String(error);
  reply.status(statusCode).send({ error_code: errorCode, message: statusCode === 400 ? message : "The tracking server could not complete the request." });
}

function gatewayErrorStatusCode(error: unknown): number {
  if (error instanceof Error && "statusCode" in error && typeof error.statusCode === "number") {
    return error.statusCode;
  }
  return 500;
}

function sendGatewayProviderResponse(
  reply: FastifyReply,
  response: MlflowGatewayProviderResponse,
  tracking?: GatewayInvocationTracking,
): FastifyReply {
  reply.code(response.statusCode);
  for (const [name, value] of Object.entries(response.headers)) reply.header(name, value);
  if (tracking === undefined) return reply.send(response.body);
  let logged = false;
  const logTrace = (error?: unknown): Promise<void> => {
    if (logged) return Promise.resolve();
    logged = true;
    if (tracking.trace) {
      void logGatewayInvocationTrace(
        tracking.store,
        tracking.endpoint,
        tracking.request,
        tracking.model,
        tracking.capture.finish(),
        tracking.startedAt,
        error,
        tracking.statusCode,
      ).catch(tracking.onError);
    }
    if (tracking.onComplete !== undefined && tracking.statusCode < 400 && error === undefined) {
      return tracking.onComplete(tracking.capture.usageTail()).catch((completeError: unknown) => {
        tracking.onError(completeError);
      });
    }
    return Promise.resolve();
  };
  const stream = new Transform({
    transform(chunk: Buffer | string, _encoding, callback) {
      tracking.capture.add(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      callback(null, chunk);
    },
    flush(callback) {
      void logTrace(tracking.statusCode >= 400 ? new Error("Provider returned HTTP " + tracking.statusCode) : undefined)
        .then(() => callback(), (error: unknown) => {
          tracking.onError(error);
          callback();
        });
    },
  });
  response.body.once("error", (error: Error) => {
    logTrace(error);
    stream.destroy(error);
  });
  response.body.pipe(stream);
  return reply.send(stream);
}

async function logGatewayInvocationTrace(
  store: MlflowStore,
  endpoint: MlflowGatewayRuntimeEndpoint,
  request: Record<string, unknown>,
  model: MlflowGatewayRuntimeModel | undefined,
  response: Buffer | null,
  startedAt: number,
  error?: unknown,
  statusCode?: number,
): Promise<void> {
  if (!endpoint.endpoint.usage_tracking || endpoint.endpoint.experiment_id === undefined) return;
  const endedAt = Date.now();
  const startNanos = (BigInt(startedAt) * 1_000_000n).toString();
  const endNanos = (BigInt(Math.max(startedAt, endedAt)) * 1_000_000n).toString();
  const provider = model?.definition.provider ?? "unknown";
  const modelName = model?.definition.model_name ?? "unknown";
  const attributes: OtlpSpan["attributes"] = [
    { key: "mlflow.spanType", value: { stringValue: "LLM" } },
    { key: "mlflow.traceName", value: { stringValue: "gateway." + endpoint.endpoint.name } },
    { key: "mlflow.gateway.endpoint", value: { stringValue: endpoint.endpoint.name } },
    { key: "mlflow.spanInputs", value: { stringValue: tracePreview(JSON.stringify(request)) } },
    { key: "mlflow.llm.provider", value: { stringValue: provider } },
    { key: "mlflow.llm.model", value: { stringValue: modelName } },
    { key: "gen_ai.system", value: { stringValue: provider } },
    { key: "gen_ai.request.model", value: { stringValue: modelName } },
  ];
  const responseText = response?.toString("utf8");
  if (responseText !== undefined) attributes.push({ key: "mlflow.spanOutputs", value: { stringValue: tracePreview(responseText) } });
  if (statusCode !== undefined) attributes.push({ key: "http.response.status_code", value: { intValue: String(statusCode) } });
  const usage = responseText === undefined ? undefined : gatewayTokenUsage(responseText);
  if (usage?.inputTokens !== undefined) attributes.push({ key: "gen_ai.usage.input_tokens", value: { intValue: String(usage.inputTokens) } });
  if (usage?.outputTokens !== undefined) attributes.push({ key: "gen_ai.usage.output_tokens", value: { intValue: String(usage.outputTokens) } });
  if (usage?.totalTokens !== undefined) attributes.push({ key: "gen_ai.usage.total_tokens", value: { intValue: String(usage.totalTokens) } });
  if (usage !== undefined) {
    const disjoint = /anthropic|claude/i.test(provider);
    const input = usage.inputTokens === undefined ? undefined : usage.inputTokens
      + (disjoint ? (usage.cacheReadInputTokens ?? 0) + (usage.cacheCreationInputTokens ?? 0) : 0);
    const tokenUsage = {
      ...(input === undefined ? {} : { input_tokens: input }),
      ...(usage.outputTokens === undefined ? {} : { output_tokens: usage.outputTokens }),
      ...(input === undefined || usage.outputTokens === undefined ? {} : { total_tokens: input + usage.outputTokens }),
      ...(usage.cacheReadInputTokens === undefined ? {} : { cache_read_input_tokens: usage.cacheReadInputTokens }),
      ...(usage.cacheCreationInputTokens === undefined ? {} : { cache_creation_input_tokens: usage.cacheCreationInputTokens }),
    };
    attributes.push({ key: "mlflow.chat.tokenUsage", value: { stringValue: JSON.stringify(tokenUsage) } });
    const cost = model === undefined ? undefined : gatewayCostBreakdown(model.definition, usage);
    if (cost !== undefined) attributes.push({ key: "mlflow.llm.cost", value: { stringValue: JSON.stringify(cost) } });
  }
  if (error !== undefined) {
    attributes.push({ key: "error.type", value: { stringValue: error instanceof Error ? error.name : "GatewayProviderError" } });
    attributes.push({ key: "exception.message", value: { stringValue: tracePreview(error instanceof Error ? error.message : String(error)) } });
  }
  const span: OtlpSpan = {
    traceId: randomUUID().replaceAll("-", ""),
    spanId: randomUUID().replaceAll("-", "").slice(0, 16),
    name: "gateway." + provider + "." + modelName,
    kind: 3,
    startTimeUnixNano: startNanos,
    endTimeUnixNano: endNanos,
    attributes,
    status: { code: error === undefined ? 1 : 2 },
  };
  const exportPayload = {
    resourceSpans: [{
      resource: { attributes: [{ key: "service.name", value: { stringValue: "mlflow-gateway" } }] },
      scopeSpans: [{ scope: { name: "mlflow.gateway" }, spans: [span] }],
    }],
  };
  const payload = Buffer.from(JSON.stringify(exportPayload), "utf8");
  await store.logTraceExport({
    experimentId: endpoint.endpoint.experiment_id,
    contentType: "application/json",
    contentEncoding: "identity",
    payload,
    spans: parseOtlpJson(exportPayload),
  });
}

function tracePreview(value: string): string {
  const limit = 32 * 1024;
  return value.length <= limit ? value : value.slice(0, limit) + "…";
}

function gatewayTokenUsage(text: string): MlflowGatewayUsage | undefined {
  const usageValues: Array<Record<string, unknown>> = [];
  const trimmed = text.trim();
  if (trimmed.startsWith("data:")) {
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (payload === "[DONE]" || payload.length === 0) continue;
      try {
        const event = JSON.parse(payload) as Record<string, unknown>;
        if (typeof event.usage === "object" && event.usage !== null) usageValues.push(event.usage as Record<string, unknown>);
        if (typeof event.message === "object" && event.message !== null) {
          const message = event.message as Record<string, unknown>;
          if (typeof message.usage === "object" && message.usage !== null) usageValues.push(message.usage as Record<string, unknown>);
        }
        if (typeof event.response === "object" && event.response !== null) {
          const response = event.response as Record<string, unknown>;
          if (typeof response.usage === "object" && response.usage !== null) usageValues.push(response.usage as Record<string, unknown>);
        }
      } catch {
        continue;
      }
    }
  } else {
    try {
      const value = JSON.parse(text) as Record<string, unknown>;
      if (typeof value.usage === "object" && value.usage !== null) usageValues.push(value.usage as Record<string, unknown>);
      if (typeof value.response === "object" && value.response !== null) {
        const response = value.response as Record<string, unknown>;
        if (typeof response.usage === "object" && response.usage !== null) usageValues.push(response.usage as Record<string, unknown>);
      }
    } catch {
      const usage = lastJsonUsageObject(text);
      if (usage !== undefined) usageValues.push(usage);
    }
  }
  const usage = usageValues[usageValues.length - 1];
  if (usage === undefined) return undefined;
  const inputTokens = numberFromFields(usage, ["prompt_tokens", "input_tokens"]);
  const reportedOutputTokens = numberFromFields(usage, ["completion_tokens", "output_tokens"]);
  const outputTokens = reportedOutputTokens ?? (inputTokens === undefined ? undefined : 0);
  const totalTokens = numberFromFields(usage, ["total_tokens"]);
  const promptDetails = typeof usage.prompt_tokens_details === "object" && usage.prompt_tokens_details !== null
    ? usage.prompt_tokens_details as Record<string, unknown>
    : {};
  const inputDetails = typeof usage.input_tokens_details === "object" && usage.input_tokens_details !== null
    ? usage.input_tokens_details as Record<string, unknown>
    : {};
  const cacheReadInputTokens = numberFromFields(usage, ["cache_read_input_tokens", "cached_tokens"])
    ?? numberFromFields(promptDetails, ["cached_tokens", "cache_read_input_tokens"])
    ?? numberFromFields(inputDetails, ["cached_tokens", "cache_read_input_tokens"]);
  const cacheCreationInputTokens = numberFromFields(usage, ["cache_creation_input_tokens", "cache_creation_tokens"])
    ?? numberFromFields(promptDetails, ["cache_creation_input_tokens", "cache_creation_tokens"])
    ?? numberFromFields(inputDetails, ["cache_creation_input_tokens", "cache_creation_tokens"]);
  return {
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...(totalTokens === undefined && inputTokens !== undefined && outputTokens !== undefined
      ? { totalTokens: inputTokens + outputTokens }
      : totalTokens === undefined ? {} : { totalTokens }),
    ...(cacheReadInputTokens === undefined ? {} : { cacheReadInputTokens }),
    ...(cacheCreationInputTokens === undefined ? {} : { cacheCreationInputTokens }),
  };
}

function lastJsonUsageObject(text: string): Record<string, unknown> | undefined {
  const pattern = /"usage"\s*:\s*\{/g;
  let match: RegExpExecArray | null;
  let last: Record<string, unknown> | undefined;
  while ((match = pattern.exec(text)) !== null) {
    const keyStart = match.index;
    let precedingSlashes = 0;
    for (let index = keyStart - 1; index >= 0 && text[index] === "\\"; index -= 1) precedingSlashes += 1;
    if (precedingSlashes % 2 === 1) continue;
    const objectStart = text.indexOf("{", keyStart);
    if (objectStart < 0) continue;
    const objectEnd = jsonObjectEnd(text, objectStart);
    if (objectEnd === undefined) continue;
    try {
      const parsed = JSON.parse(text.slice(objectStart, objectEnd)) as unknown;
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) last = parsed as Record<string, unknown>;
    } catch {
      continue;
    }
  }
  return last;
}

function jsonObjectEnd(text: string, start: number): number | undefined {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') inString = true;
    else if (character === "{") depth += 1;
    else if (character === "}") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return undefined;
}

function numberFromFields(recordValue: Record<string, unknown>, names: string[]): number | undefined {
  for (const name of names) {
    const value = recordValue[name];
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return undefined;
}

function gatewayUserId(headers: NodeJS.Dict<string | string[]>): string | undefined {
  const header = headers["x-mlflow-user"];
  const supplied = Array.isArray(header) ? header[0] : header;
  if (typeof supplied === "string" && supplied.trim().length > 0) return supplied.trim().slice(0, 255);
  const authorization = headers.authorization;
  const value = Array.isArray(authorization) ? authorization[0] : authorization;
  if (typeof value !== "string" || !value.startsWith("Basic ")) return undefined;
  const username = Buffer.from(value.slice("Basic ".length), "base64").toString("utf8").split(":", 1)[0]?.trim();
  return username === undefined || username.length === 0 ? undefined : username.slice(0, 255);
}

function bodyOf(request: FastifyRequest): Record<string, unknown> {
  return record(request.body, "Request body must be a JSON object.");
}

function queryOf(request: FastifyRequest): Record<string, unknown> {
  return record(request.query, "Query parameters must be an object.");
}

function deleteParameters(request: FastifyRequest): Record<string, unknown> {
  return { ...queryOf(request), ...(request.body === undefined ? {} : bodyOf(request)) };
}

function skillRouteIdentity(request: FastifyRequest): { name: string; organization: string } {
  const params = request.params as Record<string, string>;
  const organization = params.organization ?? "";
  return {
    name: requiredPathParameter(params.name, "name"),
    organization: organization.startsWith("@") ? organization.slice(1) : organization,
  };
}

function nativeAuthSkillResourceId(name: string, organization: string): string {
  return organization.length === 0 ? name : `@${organization}/${name}`;
}

function nativeAuthSkillResourceIdFromArtifactRoot(artifactRoot: string): string {
  const segments = artifactRoot.split("/");
  const first = segments[0] ?? "";
  if (first.startsWith("@")) return `${first}/${segments[1] ?? ""}`;
  return first;
}

function deleteBodyOrQuery(request: FastifyRequest): Record<string, unknown> {
  return request.body === undefined ? queryOf(request) : bodyOf(request);
}

function record(value: unknown, message: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value) || Buffer.isBuffer(value)) throw invalidParameter(message);
  return value as Record<string, unknown>;
}

function requiredString(value: Record<string, unknown>, key: string, allowEmpty = false): string {
  const item = value[key];
  if (typeof item !== "string" || (!allowEmpty && item.length === 0)) {
    throw invalidParameter(allowEmpty ? `'${key}' must be a string.` : `'${key}' must be a non-empty string.`);
  }
  return item;
}

function parseLabelSchemaInput(value: unknown): MlflowLabelSchemaInput {
  const input = record(value, "'input' must contain one supported label input type.");
  const variants = Object.keys(input);
  if (variants.length !== 1 || !["pass_fail", "categorical", "numeric", "text"].includes(variants[0] ?? "")) {
    throw invalidParameter("'input' must contain exactly one of pass_fail, categorical, numeric, or text.");
  }
  const variant = variants[0]!;
  const config = record(input[variant], `Label schema input '${variant}' must be an object.`);
  return { [variant]: config } as unknown as MlflowLabelSchemaInput;
}

function gatewayValueMap(value: unknown, name: string): Record<string, string> {
  if (Array.isArray(value)) {
    const result = Object.create(null) as Record<string, string>;
    for (const entry of value) {
      const pair = record(entry, name + " entries must be key/value objects.");
      const key = requiredString(pair, "key");
      const entryValue = requiredString(pair, "value", true);
      if (Object.hasOwn(result, key)) throw invalidParameter(name + " cannot contain duplicate keys.");
      result[key] = entryValue;
    }
    return result;
  }
  const source = record(value, name + " must be a string map.");
  const result = Object.create(null) as Record<string, string>;
  for (const [key, item] of Object.entries(source)) {
    if (key.length === 0 || typeof item !== "string") throw invalidParameter(name + " must contain non-empty keys and string values.");
    result[key] = item;
  }
  return result;
}

function gatewayRoutingStrategy(value: string): "REQUEST_BASED_TRAFFIC_SPLIT" | "FALLBACK" {
  if (value !== "REQUEST_BASED_TRAFFIC_SPLIT" && value !== "FALLBACK") {
    throw invalidParameter("routing_strategy must be REQUEST_BASED_TRAFFIC_SPLIT or FALLBACK.");
  }
  return value;
}

function gatewayFallbackConfig(value: unknown): { strategy?: "SEQUENTIAL"; max_attempts?: number } {
  const config = record(value, "fallback_config must be an object.");
  const strategy = optionalString(config, "strategy");
  const maxAttempts = optionalInteger(config, "max_attempts");
  if (strategy !== undefined && strategy !== "SEQUENTIAL") {
    throw invalidParameter("fallback_config.strategy must be SEQUENTIAL.");
  }
  return {
    ...(strategy === undefined ? {} : { strategy }),
    ...(maxAttempts === undefined ? {} : { max_attempts: maxAttempts }),
  };
}

function gatewayBudgetDuration(value: unknown): MlflowGatewayBudgetDuration {
  const duration = record(value, "duration must be an object with a unit and value.");
  const rawValue = requiredNumber(duration, "value");
  if (!Number.isSafeInteger(rawValue)) throw invalidParameter("duration.value must be a safe integer.");
  return {
    unit: requiredString(duration, "unit") as MlflowGatewayBudgetDuration["unit"],
    value: rawValue,
  };
}

function gatewayModelConfig(value: unknown): MlflowGatewayModelConfig {
  const config = record(value, "model_config must be an object.");
  const linkageType = requiredString(config, "linkage_type");
  if (linkageType !== "PRIMARY" && linkageType !== "FALLBACK") {
    throw invalidParameter("linkage_type must be PRIMARY or FALLBACK.");
  }
  const weight = config.weight;
  const fallbackOrder = optionalInteger(config, "fallback_order");
  if (weight !== undefined && (typeof weight !== "number" || !Number.isFinite(weight))) {
    throw invalidParameter("weight must be a finite number.");
  }
  return {
    model_definition_id: requiredString(config, "model_definition_id"),
    linkage_type: linkageType,
    ...(weight === undefined ? {} : { weight }),
    ...(fallbackOrder === undefined ? {} : { fallback_order: fallbackOrder }),
  };
}

function gatewayModelConfigs(value: unknown): MlflowGatewayModelConfig[] {
  if (!Array.isArray(value)) throw invalidParameter("model_configs must be an array.");
  return value.map(gatewayModelConfig);
}

function requiredInteger(value: Record<string, unknown>, key: string): number {
  const item = value[key];
  if (typeof item !== "number" || !Number.isSafeInteger(item)) {
    throw invalidParameter(`'${key}' must be a safe integer.`);
  }
  return item;
}

function requiredPositiveInteger(value: unknown, key: string): number {
  const parsed = typeof value === "number"
    ? value
    : typeof value === "string" && /^\d+$/.test(value)
      ? Number(value)
      : Number.NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 2_147_483_647) {
    throw invalidParameter(`'${key}' must be a positive integer no greater than 2147483647.`);
  }
  return parsed;
}

function requiredPathParameter(value: string | undefined, key: string): string {
  if (value === undefined || value.length === 0) throw invalidParameter(`'${key}' is required.`);
  return value;
}

function localArtifactFileName(value: string): string {
  if (value.length === 0 || value === "." || value === ".." || /[\\/\0]/.test(value)) {
    throw invalidParameter("Multipart artifact 'path' must be a single file name.");
  }
  return value;
}

function validateArtifactSegments(segments: string[]): void {
  if (segments.some((segment) => segment === "." || segment === ".." || segment.includes("\\") || segment.includes("\0"))) {
    throw invalidParameter("Artifact paths must be relative paths without dot segments.");
  }
}

function artifactKey(artifact: MultipartArtifact): string {
  if (artifact.kind === "run") return `run:${artifact.runId}`;
  if (artifact.kind === "trace") return `trace:${artifact.trace.traceId}`;
  return `logged-model:${artifact.modelId}`;
}

function requiredRunIdentifier(value: Record<string, unknown>): string {
  const runId = value.run_id === undefined ? undefined : requiredString(value, "run_id");
  const runUuid = value.run_uuid === undefined ? undefined : requiredString(value, "run_uuid");
  if (runId !== undefined && runUuid !== undefined && runId !== runUuid) {
    throw invalidParameter("'run_id' and 'run_uuid' must identify the same run.");
  }
  const identifier = runId ?? runUuid;
  if (identifier === undefined) throw invalidParameter("'run_id' or deprecated 'run_uuid' is required.");
  return identifier;
}

function optionalString(value: Record<string, unknown>, key: string): string | undefined {
  const item = value[key];
  if (item === undefined || item === null) return undefined;
  if (typeof item !== "string") throw invalidParameter(`'${key}' must be a string.`);
  return item;
}

function nullableStringField(value: Record<string, unknown>, key: string): string | null {
  const item = value[key];
  if (item === null) return null;
  if (typeof item !== "string") throw invalidParameter(`'${key}' must be a string or null.`);
  return item;
}

function mcpRegistrySearchOptions(query: Record<string, unknown>): SearchMlflowMcpRegistryOptions {
  const filterString = optionalString(query, "filter_string");
  const maxResults = optionalInteger(query, "max_results");
  const orderBy = stringArray(query.order_by, "order_by", true);
  const pageToken = optionalString(query, "page_token");
  return {
    ...(filterString === undefined ? {} : { filterString }),
    ...(maxResults === undefined ? {} : { maxResults }),
    ...(orderBy.length === 0 ? {} : { orderBy }),
    ...(pageToken === undefined ? {} : { pageToken }),
  };
}

function mcpAccessEndpointSearchOptions(
  query: Record<string, unknown>,
  serverName?: string,
): SearchMlflowMcpAccessEndpointsOptions {
  const options: SearchMlflowMcpAccessEndpointsOptions = mcpRegistrySearchOptions(query);
  const serverVersion = optionalString(query, "server_version");
  const serverAlias = optionalString(query, "server_alias");
  if (serverName !== undefined) options.serverName = serverName;
  if (serverVersion !== undefined) options.serverVersion = serverVersion;
  if (serverAlias !== undefined) options.serverAlias = serverAlias;
  return options;
}

function webhookEventsFromBody(value: unknown): MlflowWebhookEventInput[] {
  if (!Array.isArray(value)) throw invalidParameter("'events' must be an array.");
  return value.map(parseWebhookEvent);
}

function parseWebhookEvent(value: unknown): MlflowWebhookEventInput {
  if (typeof value === "string") return value as MlflowWebhookEventInput;
  const event = record(value, "Each webhook event must be an event name or an entity/action object.");
  return { entity: requiredString(event, "entity"), action: requiredString(event, "action") };
}

function parseWebhookStatus(value: string): "ACTIVE" | "DISABLED" {
  if (value !== "ACTIVE" && value !== "DISABLED") throw invalidParameter("Webhook status must be ACTIVE or DISABLED.");
  return value;
}

function optionalInteger(value: Record<string, unknown>, key: string): number | undefined {
  const item = value[key];
  if (item === undefined || item === null) return undefined;
  const parsed = typeof item === "string" && /^-?\d+$/.test(item) ? Number(item) : item;
  if (typeof parsed !== "number" || !Number.isSafeInteger(parsed)) throw invalidParameter(`'${key}' must be a safe integer.`);
  return parsed;
}

function optionalNumber(value: Record<string, unknown>, key: string): number | undefined {
  const item = value[key];
  if (item === undefined || item === null) return undefined;
  if (typeof item !== "number" || !Number.isFinite(item)) throw invalidParameter(`'${key}' must be a finite number.`);
  return item;
}

function optionalBoolean(value: Record<string, unknown>, key: string): boolean | undefined {
  const item = value[key];
  if (item === undefined || item === null) return undefined;
  const normalized = typeof item === "string" ? item.toLowerCase() : item;
  if (normalized === true || normalized === "true" || normalized === "1") return true;
  if (normalized === false || normalized === "false" || normalized === "0") return false;
  throw invalidParameter(`'${key}' must be a boolean.`);
}

function requiredNumber(value: Record<string, unknown>, key: string): number {
  const item = value[key];
  if (typeof item !== "number" || !Number.isFinite(item)) throw invalidParameter(`'${key}' must be a finite number.`);
  return item;
}

function requiredBoolean(value: Record<string, unknown>, key: string): boolean {
  const item = value[key];
  if (typeof item !== "boolean") throw invalidParameter(`'${key}' must be a boolean.`);
  return item;
}

function stringArray(value: unknown, key: string, optional = false): string[] {
  if (value === undefined && optional) return [];
  if (typeof value === "string") return [value];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) throw invalidParameter(`'${key}' must be an array of strings.`);
  return value as string[];
}

function parseFieldMask(value: unknown): string[] {
  const paths = typeof value === "string"
    ? value.split(",")
    : typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>).paths
      : undefined;
  if (typeof paths === "string") {
    return paths.split(",").map((path) => normalizeFieldMaskPath(path)).filter((path) => path.length > 0);
  }
  if (!Array.isArray(paths) || paths.some((path) => typeof path !== "string")) {
    throw invalidParameter("'update_mask' must be a field mask.");
  }
  return paths.map((path) => normalizeFieldMaskPath(path as string)).filter((path) => path.length > 0);
}

function normalizeFieldMaskPath(path: string): string {
  return path.trim().replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`).replace(/^_/, "");
}

async function deleteTracesRequest(
  store: MlflowStore,
  body: Record<string, unknown>,
  onArchiveCleanupFailure?: (traceId: string, error: unknown) => void,
): Promise<{ traces_deleted: number }> {
  const maxTimestampMillis = optionalInteger(body, "max_timestamp_millis");
  const maxTraces = optionalInteger(body, "max_traces");
  const requestIds = stringArray(body.request_ids, "request_ids", true);
  return {
    traces_deleted: await store.deleteTraces(requiredString(body, "experiment_id"), {
      requestIds,
      ...(maxTimestampMillis === undefined ? {} : { maxTimestampMillis }),
      ...(maxTraces === undefined ? {} : { maxTraces }),
      ...(onArchiveCleanupFailure === undefined ? {} : { onArchiveCleanupFailure }),
    }),
  };
}

function parseTags<T extends { key: string; value: string }>(value: unknown): T[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidParameter("'tags' must be an array.");
  return value.map((item) => {
    const tag = record(item, "Each tag must be an object.");
    return { key: requiredString(tag, "key"), value: requiredString(tag, "value", true) } as T;
  });
}

function promptOptionsFromBody(body: Record<string, unknown>): RegisterPromptOptions {
  const options: RegisterPromptOptions = {};
  const description = optionalString(body, "description");
  const commitMessage = optionalString(body, "commit_message");
  if (description !== undefined) options.description = description;
  if (commitMessage !== undefined) options.commitMessage = commitMessage;
  if (body.tags !== undefined) options.tags = promptStringMap(body.tags, "tags");
  const modelConfig = optionalPromptObject(body.model_config, "model_config");
  const responseFormat = optionalPromptObject(body.response_format, "response_format");
  if (modelConfig !== undefined) options.modelConfig = modelConfig;
  if (responseFormat !== undefined) options.responseFormat = responseFormat;
  return options;
}

function promptNameFromOptimizationUri(value: string): string {
  if (!value.startsWith("prompts:/")) {
    throw invalidParameter("'source_prompt_uri' must use the prompts:/name/version or prompts:/name@alias format.");
  }
  const resource = value.slice("prompts:/".length);
  const match = /^([^/@]+)(?:\/([^/]+)|@([^/@]+))$/.exec(resource);
  if (match === null) {
    throw invalidParameter("'source_prompt_uri' must use the prompts:/name/version or prompts:/name@alias format.");
  }
  return match[1]!;
}

function evaluationDatasetSearchOptions(value: Record<string, unknown>): SearchEvaluationDatasetsOptions {
  const options: SearchEvaluationDatasetsOptions = {};
  if (value.experiment_ids !== undefined) options.experimentIds = stringArray(value.experiment_ids, "experiment_ids");
  const filter = optionalString(value, "filter_string");
  const orderBy = value.order_by === undefined ? undefined : stringArray(value.order_by, "order_by");
  const maxResults = optionalInteger(value, "max_results");
  const pageToken = optionalString(value, "page_token");
  if (filter !== undefined) options.filter = filter;
  if (orderBy !== undefined) options.orderBy = orderBy;
  if (maxResults !== undefined) options.maxResults = maxResults;
  if (pageToken !== undefined) options.pageToken = pageToken;
  return options;
}

function evaluationDatasetToRest(dataset: MlflowEvaluationDataset): Record<string, unknown> {
  return { ...dataset, tags: JSON.stringify(dataset.tags) };
}

function evaluationDatasetRecordToRest(recordValue: MlflowEvaluationDatasetRecord): Record<string, unknown> {
  return { ...recordValue };
}

function parseEvaluationDatasetRecords(value: unknown): MlflowEvaluationDatasetRecordInput[] {
  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value) as unknown;
    } catch {
      throw invalidParameter("'records' must contain a JSON array of record objects.");
    }
  }
  if (!Array.isArray(parsed)) throw invalidParameter("'records' must contain a JSON array of record objects.");
  return parsed.map((item) => {
    const recordValue = record(item, "Each dataset record must be an object.");
    const inputs = requiredJsonObjectField(recordValue, "inputs");
    const expectations = optionalJsonObjectField(recordValue, "expectations");
    const tags = optionalJsonObjectField(recordValue, "tags");
    const source = optionalJsonValueField(recordValue, "source");
    const outputs = optionalJsonValueField(recordValue, "outputs");
    const sourceId = optionalString(recordValue, "source_id");
    const sourceType = optionalString(recordValue, "source_type");
    return {
      inputs,
      ...(expectations === undefined ? {} : { expectations }),
      ...(tags === undefined ? {} : { tags }),
      ...(source === undefined ? {} : { source }),
      ...(sourceId === undefined ? {} : { source_id: sourceId }),
      ...(sourceType === undefined ? {} : { source_type: sourceType }),
      ...(outputs === undefined ? {} : { outputs }),
    };
  });
}

function requiredJsonObjectField(value: Record<string, unknown>, key: string): Record<string, unknown> {
  const item = value[key];
  if (item === undefined || item === null) throw invalidParameter(`'${key}' is required and must contain a JSON object.`);
  const parsed = parseJsonField(item, key);
  return record(parsed, `'${key}' must contain a JSON object.`);
}

function optionalJsonObjectField(value: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
  const item = value[key];
  if (item === undefined || item === null) return undefined;
  return record(parseJsonField(item, key), `'${key}' must contain a JSON object.`);
}

function optionalJsonValueField(value: Record<string, unknown>, key: string): unknown {
  const item = value[key];
  return item === undefined ? undefined : parseJsonField(item, key);
}

function parseJsonField(value: unknown, key: string): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw invalidParameter(`'${key}' must contain valid JSON.`);
  }
}

function optionalJsonStringMap(value: unknown, field: string): Record<string, string> | undefined {
  if (value === undefined || value === null) return undefined;
  const parsed = parseJsonField(value, field);
  const entries = record(parsed, `'${field}' must contain a JSON object.`);
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(entries)) {
    if (typeof entry !== "string") throw invalidParameter(`'${field}.${key}' must be a string.`);
    Object.defineProperty(result, key, { value: entry, enumerable: true, configurable: true, writable: true });
  }
  return result;
}

function optionalPromptObject(value: unknown, field: string): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  return record(value, `'${field}' must be an object.`);
}

function promptStringMap(value: unknown, field: string): Record<string, string> {
  const entries = record(value, `'${field}' must be an object.`);
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(entries)) {
    if (typeof entry !== "string") throw invalidParameter(`'${field}.${key}' must be a string.`);
    Object.defineProperty(result, key, { value: entry, enumerable: true, configurable: true, writable: true });
  }
  return result;
}

function parseMetric(value: Record<string, unknown>): Metric {
  const timestamp = optionalInteger(value, "timestamp");
  if (timestamp === undefined) throw invalidParameter("'timestamp' is required for a metric.");
  const step = optionalInteger(value, "step");
  const metric: Metric = {
    key: requiredString(value, "key"),
    value: requiredMetricValue(value.value),
    timestamp,
    ...(step === undefined ? {} : { step }),
  };
  for (const [input, output] of [["model_id", "model_id"], ["dataset_name", "dataset_name"], ["dataset_digest", "dataset_digest"]] as const) {
    const item = optionalString(value, input);
    if (item !== undefined) metric[output] = item;
  }
  return metric;
}

function parseMetricArray(value: unknown): Metric[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidParameter("'metrics' must be an array.");
  return value.map((item) => parseMetric(record(item, "Each metric must be an object.")));
}

function requiredMetricValue(value: unknown): number {
  if (typeof value === "number") return value;
  if (value === "NaN") return Number.NaN;
  if (value === "Infinity") return Number.POSITIVE_INFINITY;
  if (value === "-Infinity") return Number.NEGATIVE_INFINITY;
  throw invalidParameter("'value' must be a number.");
}

function parseParamArray(value: unknown): { key: string; value: string }[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidParameter("'params' must be an array.");
  return value.map((item) => {
    const param = record(item, "Each param must be an object.");
    return { key: requiredString(param, "key"), value: requiredString(param, "value", true) };
  });
}

function parseLoggedModelSearchOptions(value: Record<string, unknown>): LoggedModelSearchOptions {
  const options: LoggedModelSearchOptions = {
    experimentIds: stringArray(value.experiment_ids, "experiment_ids", true),
  };
  const filter = optionalString(value, "filter");
  const maxResults = optionalInteger(value, "max_results");
  const pageToken = optionalString(value, "page_token");
  if (filter !== undefined) options.filter = filter;
  if (maxResults !== undefined) options.maxResults = maxResults;
  if (pageToken !== undefined) options.pageToken = pageToken;

  if (value.datasets !== undefined) {
    if (!Array.isArray(value.datasets)) throw invalidParameter("'datasets' must be an array.");
    options.datasets = value.datasets.map((item) => {
      const dataset = record(item, "Each dataset filter must be an object.");
      const parsed: LoggedModelDatasetFilter = { datasetName: requiredString(dataset, "dataset_name") };
      const digest = optionalString(dataset, "dataset_digest");
      if (digest !== undefined) parsed.datasetDigest = digest;
      return parsed;
    });
  }

  if (value.order_by !== undefined) {
    if (!Array.isArray(value.order_by)) throw invalidParameter("'order_by' must be an array.");
    options.orderBy = value.order_by.map((item) => {
      const entry = record(item, "Each logged model order_by entry must be an object.");
      const parsed: LoggedModelOrderBy = { fieldName: requiredString(entry, "field_name") };
      if (entry.ascending !== undefined && entry.ascending !== null) {
        if (typeof entry.ascending !== "boolean") throw invalidParameter("'ascending' must be a boolean.");
        parsed.ascending = entry.ascending;
      }
      const datasetName = optionalString(entry, "dataset_name");
      const datasetDigest = optionalString(entry, "dataset_digest");
      if (datasetName !== undefined) parsed.datasetName = datasetName;
      if (datasetDigest !== undefined) parsed.datasetDigest = datasetDigest;
      return parsed;
    });
  }
  return options;
}

function parseLoggedModelStatus(value: unknown): LoggedModelStatus {
  const status = typeof value === "number"
    ? ({ 1: "LOGGED_MODEL_PENDING", 2: "LOGGED_MODEL_READY", 3: "LOGGED_MODEL_UPLOAD_FAILED" } as Record<number, LoggedModelStatus>)[value]
    : value;
  if (status !== "LOGGED_MODEL_PENDING" && status !== "LOGGED_MODEL_READY" && status !== "LOGGED_MODEL_UPLOAD_FAILED") {
    throw invalidParameter("'status' must be LOGGED_MODEL_READY or LOGGED_MODEL_UPLOAD_FAILED.");
  }
  return status;
}

function parseDatasetInputs(value: unknown): DatasetInput[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidParameter("'datasets' must be an array.");
  return value.map((item) => {
    const input = record(item, "Each dataset input must be an object.");
    const dataset = record(input.dataset, "Each dataset input must include a dataset object.");
    const parsed: DatasetInput = {
      dataset: {
        name: requiredString(dataset, "name"),
        digest: requiredString(dataset, "digest"),
        source_type: requiredString(dataset, "source_type"),
        source: requiredString(dataset, "source"),
      },
    };
    const schema = optionalString(dataset, "schema");
    const profile = optionalString(dataset, "profile");
    if (schema !== undefined) parsed.dataset.schema = schema;
    if (profile !== undefined) parsed.dataset.profile = profile;
    if (input.tags !== undefined) parsed.tags = parseTags(input.tags);
    return parsed;
  });
}

function parseModelInputs(value: unknown): ModelInput[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidParameter("'models' must be an array.");
  return value.map((item) => ({
    model_id: requiredString(record(item, "Each model input must be an object."), "model_id"),
  }));
}

function parseModelOutputs(value: unknown): ModelOutput[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidParameter("'models' must be an array.");
  return value.map((item) => {
    const model = record(item, "Each model output must be an object.");
    const step = optionalInteger(model, "step");
    if (step === undefined) throw invalidParameter("'step' is required for a model output.");
    return { model_id: requiredString(model, "model_id"), step };
  });
}

function searchOptions(value: Record<string, unknown>): {
  filter?: string;
  maxResults?: number;
  orderBy?: string[];
  pageToken?: string;
  viewType?: "ACTIVE_ONLY" | "DELETED_ONLY" | "ALL";
} {
  const options: ReturnType<typeof searchOptions> = {};
  const filter = optionalString(value, "filter");
  const maxResults = optionalInteger(value, "max_results");
  const pageToken = optionalString(value, "page_token");
  const orderBy = value.order_by === undefined ? undefined : stringArray(value.order_by, "order_by");
  const viewType = optionalString(value, "view_type") ?? optionalString(value, "run_view_type");
  if (filter !== undefined) options.filter = filter;
  if (maxResults !== undefined) options.maxResults = maxResults;
  if (pageToken !== undefined) options.pageToken = pageToken;
  if (orderBy !== undefined) options.orderBy = orderBy;
  if (viewType !== undefined) {
    if (viewType !== "ACTIVE_ONLY" && viewType !== "DELETED_ONLY" && viewType !== "ALL") throw invalidParameter("'view_type' has an unsupported value.");
    options.viewType = viewType;
  }
  return options;
}

function skillSearchOptions(value: Record<string, unknown>): SearchMlflowSkillsOptions {
  const options: SearchMlflowSkillsOptions = {};
  const filterString = optionalString(value, "filter_string");
  const maxResults = optionalInteger(value, "max_results");
  const orderBy = value.order_by === undefined ? undefined : stringArray(value.order_by, "order_by");
  const pageToken = optionalString(value, "page_token");
  if (filterString !== undefined) options.filterString = filterString;
  if (maxResults !== undefined) options.maxResults = maxResults;
  if (orderBy !== undefined) options.orderBy = orderBy;
  if (pageToken !== undefined) options.pageToken = pageToken;
  return options;
}

function traceSearchOptions(value: Record<string, unknown>, experimentIds: string[]): TraceSearchOptions {
  const parsed = searchOptions(value);
  const options: TraceSearchOptions = { experimentIds };
  if (parsed.filter !== undefined) options.filter = parsed.filter;
  const modelId = optionalString(value, "model_id");
  if (modelId !== undefined) options.modelId = modelId;
  if (parsed.maxResults !== undefined) options.maxResults = parsed.maxResults;
  if (parsed.orderBy !== undefined) options.orderBy = parsed.orderBy;
  if (parsed.pageToken !== undefined) options.pageToken = parsed.pageToken;
  return options;
}

function parseTraceMetricQuery(body: Record<string, unknown>): QueryTraceMetricsOptions {
  if (!Array.isArray(body.aggregations)) throw invalidParameter("'aggregations' must be an array.");
  const aggregations: TraceMetricAggregation[] = body.aggregations.map((item) => {
    const aggregation = record(item, "Each metric aggregation must be an object.");
    const result: TraceMetricAggregation = {
      aggregation_type: requiredString(aggregation, "aggregation_type") as TraceMetricAggregation["aggregation_type"],
    };
    const percentile = optionalNumber(aggregation, "percentile_value");
    if (percentile !== undefined) result.percentile_value = percentile;
    return result;
  });
  const result: QueryTraceMetricsOptions = {
    experimentIds: stringArray(body.experiment_ids, "experiment_ids"),
    viewType: requiredString(body, "view_type") as TraceMetricViewType,
    metricName: requiredString(body, "metric_name"),
    aggregations,
  };
  if (body.dimensions !== undefined) result.dimensions = stringArray(body.dimensions, "dimensions");
  if (body.filters !== undefined) result.filters = stringArray(body.filters, "filters");
  const timeInterval = optionalInteger(body, "time_interval_seconds");
  const startTime = optionalInteger(body, "start_time_ms");
  const endTime = optionalInteger(body, "end_time_ms");
  const maxResults = optionalInteger(body, "max_results");
  const pageToken = optionalString(body, "page_token");
  if (timeInterval !== undefined) result.timeIntervalSeconds = timeInterval;
  if (startTime !== undefined) result.startTimeMs = startTime;
  if (endTime !== undefined) result.endTimeMs = endTime;
  if (maxResults !== undefined) result.maxResults = maxResults;
  if (pageToken !== undefined) result.pageToken = pageToken;
  return result;
}

function traceExperimentIds(value: unknown): string[] {
  if (!Array.isArray(value)) throw invalidParameter("'locations' must be an array.");
  return value.map((item) => {
    const location = record(item, "Each trace location must be an object.");
    if (requiredString(location, "type") !== "MLFLOW_EXPERIMENT") {
      throw invalidParameter("This tracking server supports trace locations of type MLFLOW_EXPERIMENT.");
    }
    const experiment = record(location.mlflow_experiment, "Each MLFLOW_EXPERIMENT location must include mlflow_experiment.");
    return requiredString(experiment, "experiment_id");
  });
}

function parseRunStatus(value: string): RunStatus {
  if (value !== "RUNNING" && value !== "SCHEDULED" && value !== "FINISHED" && value !== "FAILED" && value !== "KILLED") {
    throw invalidParameter(`Run status '${value}' is not supported.`);
  }
  return value;
}

function traceKeyValueMap(value: unknown, field: string): Record<string, string> {
  if (value === undefined || value === null) return {};
  if (!Array.isArray(value)) throw invalidParameter(`'${field}' must be an array.`);
  const entries = value.map((item) => {
    const entry = record(item, `Each '${field}' entry must be an object.`);
    return [requiredString(entry, "key"), requiredString(entry, "value", true)] as const;
  });
  return Object.fromEntries(entries);
}

function parseTraceStatus(value: unknown, fallback: "OK" | "ERROR" | "IN_PROGRESS"): TraceStatus {
  if (value === undefined || value === null) return fallback;
  const status: unknown = typeof value === "number"
    ? ({ 0: "TRACE_STATUS_UNSPECIFIED", 1: "OK", 2: "ERROR", 3: "IN_PROGRESS" } as Record<number, TraceStatus>)[value]
    : value;
  if (status !== "TRACE_STATUS_UNSPECIFIED" && status !== "OK" && status !== "ERROR" && status !== "IN_PROGRESS") {
    throw invalidParameter("'status' must be a supported trace status.");
  }
  return status;
}

function parseTraceState(value: unknown): TraceState {
  if (value === undefined || value === null) return "IN_PROGRESS";
  const state: unknown = typeof value === "number"
    ? ({ 0: "STATE_UNSPECIFIED", 1: "OK", 2: "ERROR", 3: "IN_PROGRESS" } as Record<number, TraceState>)[value]
    : value;
  if (state !== "STATE_UNSPECIFIED" && state !== "OK" && state !== "ERROR" && state !== "IN_PROGRESS") {
    throw invalidParameter("'state' must be a supported trace state.");
  }
  return state;
}

function protobufTimestampToMilliseconds(value: unknown, field: string): number {
  if (value === undefined || value === null) return Date.now();
  let milliseconds: number;
  if (typeof value === "string") {
    milliseconds = Date.parse(value);
  } else {
    const timestamp = record(value, `'${field}' must be a protobuf timestamp.`);
    const seconds = protobufInteger(timestamp.seconds, `${field}.seconds`);
    const nanos = timestamp.nanos === undefined ? 0 : protobufInteger(timestamp.nanos, `${field}.nanos`);
    if (nanos < 0 || nanos >= 1_000_000_000) throw invalidParameter(`'${field}.nanos' must be from 0 to 999999999.`);
    milliseconds = seconds * 1000 + nanos / 1_000_000;
  }
  if (!Number.isFinite(milliseconds) || !Number.isSafeInteger(Math.trunc(milliseconds))) {
    throw invalidParameter(`'${field}' must be a valid protobuf timestamp.`);
  }
  return Math.trunc(milliseconds);
}

function protobufDurationToMilliseconds(value: unknown, field: string): number {
  if (value === undefined || value === null) return 0;
  let milliseconds: number;
  if (typeof value === "string") {
    const match = /^(-?)(\d+)(?:\.(\d{1,9}))?s$/.exec(value);
    if (match === null) throw invalidParameter(`'${field}' must be a protobuf duration.`);
    const seconds = Number(match[2]);
    const fractionalMilliseconds = Number(`0.${match[3] ?? "0"}`) * 1000;
    milliseconds = (match[1] === "-" ? -1 : 1) * (seconds * 1000 + fractionalMilliseconds);
  } else {
    const duration = record(value, `'${field}' must be a protobuf duration.`);
    const seconds = protobufInteger(duration.seconds, `${field}.seconds`);
    const nanos = duration.nanos === undefined ? 0 : protobufInteger(duration.nanos, `${field}.nanos`);
    if (nanos < 0 || nanos >= 1_000_000_000) throw invalidParameter(`'${field}.nanos' must be from 0 to 999999999.`);
    milliseconds = seconds * 1000 + nanos / 1_000_000;
  }
  if (!Number.isFinite(milliseconds) || milliseconds < 0 || !Number.isSafeInteger(Math.trunc(milliseconds))) {
    throw invalidParameter(`'${field}' must be a non-negative protobuf duration.`);
  }
  return Math.trunc(milliseconds);
}

function protobufInteger(value: unknown, field: string): number {
  const parsed = typeof value === "string" && /^-?\d+$/.test(value) ? Number(value) : value;
  if (typeof parsed !== "number" || !Number.isSafeInteger(parsed)) throw invalidParameter(`'${field}' must be a safe integer.`);
  return parsed;
}

function artifactUploadStream(request: FastifyRequest, limit: number): Readable {
  const body = request.body;
  if (!(body instanceof Readable)) throw invalidParameter("Artifact upload body is required.");
  const source: Readable = body;
  const tooLarge = (): MlflowServiceError => new MlflowServiceError(
    "INVALID_PARAMETER_VALUE", 413, `Artifact upload exceeds the ${limit}-byte limit.`,
  );
  const length = request.headers["content-length"];
  if (length !== undefined && Number(length) > limit) {
    source.resume();
    throw tooLarge();
  }
  async function* limited(): AsyncGenerator<Buffer> {
    let size = 0;
    let complete = false;
    try {
      for await (const chunk of source.iterator({ destroyOnReturn: false })) {
        const bytes = Buffer.from(chunk);
        size += bytes.length;
        if (size > limit) throw tooLarge();
        yield bytes;
      }
      complete = true;
    } finally {
      if (!complete && !source.destroyed) source.resume();
    }
  }
  return Readable.from(limited(), { objectMode: false });
}

function bodyToBytes(body: unknown): Uint8Array {
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return body;
  if (typeof body === "string") return Buffer.from(body);
  if (body === undefined) throw invalidParameter("Artifact upload body is required.");
  return Buffer.from(JSON.stringify(body));
}

function setArtifactDownloadHeaders(reply: FastifyReply, path: string): void {
  const fileName = basename(path.replaceAll("\\", "/")) || "artifact";
  const fallbackName = fileName.replace(/[\r\n"\\]/g, "_").replace(/[^\x20-\x7e]/g, "_");
  const encodedName = encodeURIComponent(fileName).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  reply.header("content-disposition", `attachment; filename="${fallbackName}"; filename*=UTF-8''${encodedName}`);
}
