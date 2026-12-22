import { randomUUID } from "node:crypto";
import type {
  CreateMlflowGatewayBudgetPolicyOptions,
  ListMlflowGatewayBudgetPoliciesOptions,
  MlflowGatewayBudgetAction,
  MlflowGatewayBudgetDuration,
  MlflowGatewayBudgetPolicy,
  MlflowGatewayBudgetTargetScope,
  MlflowGatewayBudgetWindow,
  MlflowGatewayModelDefinition,
  UpdateMlflowGatewayBudgetPolicyOptions,
} from "../types.js";
import type { MlflowDatabase } from "./database.js";
import type { TraceCost } from "./model-pricing.js";
import { invalidParameter, missingResource, MlflowServiceError } from "./service-error.js";

interface BudgetPolicyRow {
  budget_policy_id: string;
  budget_unit: string;
  budget_amount: number | string;
  duration_unit: string;
  duration_value: number | string;
  target_scope: string;
  budget_action: string;
  workspace: string;
  target_value: string | null;
  created_at: number | string;
  last_updated_at: number | string;
  created_by: string | null;
  last_updated_by: string | null;
}

interface BudgetWindowRow {
  current_spend: number | string;
  usage_unavailable?: number | string | boolean;
}

export interface MlflowGatewayUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
}

export interface MlflowGatewayBudgetEvent extends Record<string, unknown> {
  budget_policy_id: string;
  budget_unit: "USD";
  budget_amount: number;
  current_spend: number;
  duration_unit: string;
  duration_value: number;
  target_scope: string;
  target_value?: string;
  workspace: string;
  window_start: number;
}

export class MlflowGatewayBudgets {
  readonly ready: Promise<void>;

  constructor(
    private readonly db: MlflowDatabase,
    private readonly onExceeded: (event: MlflowGatewayBudgetEvent) => void,
    private readonly workspaceName = "default",
  ) {
    this.ready = this.initialize();
  }

  async createPolicy(options: CreateMlflowGatewayBudgetPolicyOptions): Promise<MlflowGatewayBudgetPolicy> {
    await this.ready;
    const normalized = normalizePolicyInput(options, this.workspaceName);
    const policyId = randomUUID();
    const now = Date.now();
    await this.db.prepare(`
      INSERT INTO gateway_budget_policies (
        budget_policy_id, budget_unit, budget_amount, duration_unit, duration_value,
        target_scope, budget_action, workspace, target_value, created_at, last_updated_at,
        created_by, last_updated_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      policyId,
      normalized.budget_unit,
      normalized.budget_amount,
      normalized.duration.unit,
      normalized.duration.value,
      normalized.target_scope,
      normalized.budget_action,
      normalized.workspace,
      normalized.target_value ?? null,
      now,
      now,
      optionalActor(options.created_by) ?? null,
      optionalActor(options.created_by) ?? null,
    );
    return await this.getPolicy(policyId);
  }

  async getPolicy(policyId: string): Promise<MlflowGatewayBudgetPolicy> {
    await this.ready;
    return policyInfo(await this.getPolicyRow(policyId));
  }

  async listPolicies(options: ListMlflowGatewayBudgetPoliciesOptions = {}): Promise<{
    budget_policies: MlflowGatewayBudgetPolicy[];
    next_page_token?: string;
  }> {
    await this.ready;
    const maxResults = options.maxResults ?? 100;
    if (!Number.isSafeInteger(maxResults) || maxResults < 1 || maxResults > 1000) {
      throw invalidParameter("max_results must be an integer from 1 to 1000.");
    }
    const cursor = options.pageToken === undefined ? undefined : decodeCursor(options.pageToken);
    const rows = cursor === undefined
      ? await this.db.prepare(`
          SELECT * FROM gateway_budget_policies
          ORDER BY created_at, budget_policy_id LIMIT ?
        `).all(maxResults + 1) as BudgetPolicyRow[]
      : await this.db.prepare(`
          SELECT * FROM gateway_budget_policies
          WHERE created_at > ? OR (created_at = ? AND budget_policy_id > ?)
          ORDER BY created_at, budget_policy_id LIMIT ?
        `).all(cursor.created_at, cursor.created_at, cursor.budget_policy_id, maxResults + 1) as BudgetPolicyRow[];
    const hasMore = rows.length > maxResults;
    const pageRows = hasMore ? rows.slice(0, maxResults) : rows;
    const last = pageRows[pageRows.length - 1];
    return {
      budget_policies: pageRows.map(policyInfo),
      ...(hasMore && last !== undefined
        ? { next_page_token: encodeCursor({ created_at: Number(last.created_at), budget_policy_id: last.budget_policy_id }) }
        : {}),
    };
  }

  async updatePolicy(policyId: string, options: UpdateMlflowGatewayBudgetPolicyOptions): Promise<MlflowGatewayBudgetPolicy> {
    await this.ready;
    const current = await this.getPolicyRow(policyId);
    const targetValue = options.target_value === undefined
      ? (options.target_scope === "GLOBAL" || options.target_scope === "WORKSPACE" ? undefined : current.target_value ?? undefined)
      : options.target_value ?? undefined;
    const normalized = normalizePolicyInput({
      budget_unit: options.budget_unit ?? current.budget_unit as "USD",
      budget_amount: options.budget_amount ?? Number(current.budget_amount),
      duration: options.duration ?? { unit: current.duration_unit as MlflowGatewayBudgetDuration["unit"], value: Number(current.duration_value) },
      target_scope: options.target_scope ?? current.target_scope as MlflowGatewayBudgetTargetScope,
      budget_action: options.budget_action ?? current.budget_action as MlflowGatewayBudgetAction,
      workspace: options.workspace ?? current.workspace,
      ...(targetValue === undefined ? {} : { target_value: targetValue }),
    }, this.workspaceName);
    await this.db.prepare(`
      UPDATE gateway_budget_policies
      SET budget_unit = ?, budget_amount = ?, duration_unit = ?, duration_value = ?,
          target_scope = ?, budget_action = ?, workspace = ?, target_value = ?,
          last_updated_at = ?, last_updated_by = ?
      WHERE budget_policy_id = ?
    `).run(
      normalized.budget_unit,
      normalized.budget_amount,
      normalized.duration.unit,
      normalized.duration.value,
      normalized.target_scope,
      normalized.budget_action,
      normalized.workspace,
      normalized.target_value ?? null,
      Date.now(),
      optionalActor(options.updated_by) ?? current.last_updated_by,
      policyId,
    );
    return await this.getPolicy(policyId);
  }

  async deletePolicy(policyId: string): Promise<void> {
    await this.ready;
    await this.getPolicyRow(policyId);
    await this.db.transaction(async () => {
      await this.db.prepare("DELETE FROM gateway_budget_windows WHERE budget_policy_id = ?").run(policyId);
      await this.db.prepare("DELETE FROM gateway_budget_policies WHERE budget_policy_id = ?").run(policyId);
    }).immediate();
  }

  async listWindows(now = Date.now()): Promise<MlflowGatewayBudgetWindow[]> {
    await this.ready;
    const policies = await this.db.prepare(`
      SELECT * FROM gateway_budget_policies ORDER BY created_at, budget_policy_id
    `).all() as BudgetPolicyRow[];
    const windows: MlflowGatewayBudgetWindow[] = [];
    for (const row of policies) {
      const policy = policyInfo(row);
      const bounds = budgetWindowBounds(policy.duration, now);
      const spent = await this.db.prepare(`
        SELECT current_spend FROM gateway_budget_windows
        WHERE budget_policy_id = ? AND window_start_ms = ?
      `).get(policy.budget_policy_id, bounds.start) as BudgetWindowRow | undefined;
      windows.push({
        budget_policy_id: policy.budget_policy_id,
        window_start_ms: bounds.start,
        window_end_ms: bounds.end,
        current_spend: spent === undefined ? 0 : Number(spent.current_spend),
      });
    }
    return windows;
  }

  async hasPolicies(): Promise<boolean> {
    await this.ready;
    return (await this.db.prepare("SELECT 1 FROM gateway_budget_policies LIMIT 1").get()) !== undefined;
  }

  async assertRequestAllowed(
    endpointId: string,
    userId: string | undefined,
    model: MlflowGatewayModelDefinition,
    now = Date.now(),
  ): Promise<void> {
    await this.ready;
    const policies = await this.applicablePolicies(endpointId, userId, this.workspaceName);
    if (policies.length === 0) return;
    for (const policy of policies) {
      if (policy.budget_action === "REJECT" && !hasCompleteTokenPricing(model)) {
        throw new MlflowServiceError(
          "BUDGET_PRICING_REQUIRED",
          503,
          `Gateway endpoint requests are paused by budget policy '${policy.budget_policy_id}' until input and output token prices are configured for model '${model.model_name}'.`,
        );
      }
      const bounds = budgetWindowBounds(policy.duration, now);
      const row = await this.db.prepare(`
        SELECT current_spend, usage_unavailable FROM gateway_budget_windows
        WHERE budget_policy_id = ? AND window_start_ms = ?
      `).get(policy.budget_policy_id, bounds.start) as BudgetWindowRow | undefined;
      if (row?.usage_unavailable === true || row?.usage_unavailable === 1 || row?.usage_unavailable === "1") {
        throw new MlflowServiceError(
          "BUDGET_USAGE_UNAVAILABLE",
          503,
          `Gateway endpoint requests are paused by budget policy '${policy.budget_policy_id}' because a completed request in this window did not include token usage.`,
        );
      }
      const currentSpend = row === undefined ? 0 : Number(row.current_spend);
      await this.notifyExceededIfNeeded(policy, bounds, currentSpend);
      if (currentSpend > policy.budget_amount) {
        if (policy.budget_action !== "REJECT") continue;
        throw new MlflowServiceError(
          "BUDGET_EXCEEDED",
          429,
          `Budget limit exceeded for policy '${policy.budget_policy_id}'. Limit: $${policy.budget_amount.toFixed(2)} USD per ${policy.duration.value} ${policy.duration.unit.toLowerCase()}. Request rejected.`,
        );
      }
    }
  }

  async recordSpend(
    endpointId: string,
    userId: string | undefined,
    cost: number | undefined,
    requestStartedAt: number,
    workspace = this.workspaceName,
  ): Promise<void> {
    await this.ready;
    const policies = await this.applicablePolicies(endpointId, userId, workspace);
    if (cost === undefined || !Number.isFinite(cost) || cost < 0) {
      for (const policy of policies) {
        if (policy.budget_action !== "REJECT") continue;
        const bounds = budgetWindowBounds(policy.duration, requestStartedAt);
        await this.db.prepare(`
          INSERT INTO gateway_budget_windows (
            budget_policy_id, window_start_ms, window_end_ms, current_spend,
            exceeded_notified_at, usage_unavailable
          ) VALUES (?, ?, ?, 0, NULL, 1)
          ON CONFLICT(budget_policy_id, window_start_ms) DO UPDATE SET usage_unavailable = 1
        `).run(policy.budget_policy_id, bounds.start, bounds.end);
      }
      return;
    }
    for (const policy of policies) {
      const bounds = budgetWindowBounds(policy.duration, requestStartedAt);
      const upsert = `
        INSERT INTO gateway_budget_windows (
          budget_policy_id, window_start_ms, window_end_ms, current_spend, exceeded_notified_at, usage_unavailable
        ) VALUES (?, ?, ?, ?, NULL, 0)
        ON CONFLICT(budget_policy_id, window_start_ms) DO UPDATE SET
          current_spend = gateway_budget_windows.current_spend + excluded.current_spend,
          window_end_ms = excluded.window_end_ms
      `;
      const row = this.db.dialect === "mysql"
        ? await this.upsertBudgetSpend(upsert, policy.budget_policy_id, bounds.start, bounds.end, cost)
        : await this.db.prepare(`${upsert.trim()} RETURNING current_spend`)
          .get(policy.budget_policy_id, bounds.start, bounds.end, cost) as BudgetWindowRow | undefined;
      const currentSpend = row === undefined ? cost : Number(row.current_spend);
      await this.notifyExceededIfNeeded(policy, bounds, currentSpend);
    }
  }

  private async notifyExceededIfNeeded(
    policy: MlflowGatewayBudgetPolicy,
    bounds: { start: number; end: number },
    currentSpend: number,
  ): Promise<void> {
    if (currentSpend <= policy.budget_amount) return;
    const marked = await this.db.prepare(`
      UPDATE gateway_budget_windows SET exceeded_notified_at = ?
      WHERE budget_policy_id = ? AND window_start_ms = ? AND exceeded_notified_at IS NULL
    `).run(Date.now(), policy.budget_policy_id, bounds.start);
    if (marked.changes === 0) return;
    this.onExceeded({
      budget_policy_id: policy.budget_policy_id,
      budget_unit: "USD",
      budget_amount: policy.budget_amount,
      current_spend: currentSpend,
      duration_unit: policy.duration.unit,
      duration_value: policy.duration.value,
      target_scope: policy.target_scope,
      ...(policy.target_value === undefined ? {} : { target_value: policy.target_value }),
      workspace: policy.workspace ?? this.workspaceName,
      window_start: bounds.start,
    });
  }

  private async applicablePolicies(endpointId: string, userId: string | undefined, workspace: string): Promise<MlflowGatewayBudgetPolicy[]> {
    const rows = await this.db.prepare(`
      SELECT * FROM gateway_budget_policies ORDER BY created_at, budget_policy_id
    `).all() as BudgetPolicyRow[];
    const policies = rows.map(policyInfo).filter((policy) => {
      if (policy.workspace !== undefined && policy.workspace !== workspace) return false;
      if (policy.target_scope === "GLOBAL" || policy.target_scope === "WORKSPACE") return true;
      if (policy.target_scope === "ENDPOINT") return policy.target_value === endpointId;
      return userId !== undefined && policy.target_value === userId;
    });
    const hasUserPolicies = rows.some((row) => row.target_scope === "USER"
      && row.budget_action === "REJECT"
      && row.workspace === workspace);
    if (hasUserPolicies && userId === undefined) {
      throw new MlflowServiceError("PERMISSION_DENIED", 401, "Gateway user budgets require an authenticated user identity or the X-MLFLOW-USER header.");
    }
    return policies;
  }

  private async getPolicyRow(policyId: string): Promise<BudgetPolicyRow> {
    const row = await this.db.prepare("SELECT * FROM gateway_budget_policies WHERE budget_policy_id = ?").get(policyId) as BudgetPolicyRow | undefined;
    if (row === undefined) throw missingResource("Gateway budget policy", policyId);
    return row;
  }

  private async upsertBudgetSpend(
    sql: string,
    policyId: string,
    windowStart: number,
    windowEnd: number,
    cost: number,
  ): Promise<BudgetWindowRow | undefined> {
    await this.db.prepare(sql).run(policyId, windowStart, windowEnd, cost);
    return await this.db.prepare(`
      SELECT current_spend FROM gateway_budget_windows
      WHERE budget_policy_id = ? AND window_start_ms = ?
    `).get(policyId, windowStart) as BudgetWindowRow | undefined;
  }

  private async initialize(): Promise<void> {
    await this.db.exec([
      "CREATE TABLE IF NOT EXISTS gateway_budget_policies (",
      "  budget_policy_id TEXT PRIMARY KEY,",
      "  budget_unit TEXT NOT NULL,",
      "  budget_amount DOUBLE PRECISION NOT NULL,",
      "  duration_unit TEXT NOT NULL,",
      "  duration_value BIGINT NOT NULL,",
      "  target_scope TEXT NOT NULL,",
      "  budget_action TEXT NOT NULL,",
      "  workspace TEXT NOT NULL DEFAULT 'default',",
      "  target_value TEXT,",
      "  created_at BIGINT NOT NULL,",
      "  last_updated_at BIGINT NOT NULL,",
      "  created_by TEXT,",
      "  last_updated_by TEXT",
      ");",
      "CREATE INDEX IF NOT EXISTS gateway_budget_policies_scope_idx ON gateway_budget_policies(target_scope, workspace, target_value);",
      "CREATE TABLE IF NOT EXISTS gateway_budget_windows (",
      "  budget_policy_id TEXT NOT NULL REFERENCES gateway_budget_policies(budget_policy_id) ON DELETE CASCADE,",
      "  window_start_ms BIGINT NOT NULL,",
      "  window_end_ms BIGINT NOT NULL,",
      "  current_spend DOUBLE PRECISION NOT NULL DEFAULT 0,",
      "  exceeded_notified_at BIGINT,",
      "  usage_unavailable BIGINT NOT NULL DEFAULT 0,",
      "  PRIMARY KEY (budget_policy_id, window_start_ms)",
      ");",
    ].join("\n"));
  }
}

export function hasCompleteTokenPricing(model: MlflowGatewayModelDefinition): boolean {
  return model.input_cost_per_token !== undefined && model.output_cost_per_token !== undefined;
}

export function estimateGatewayCost(model: MlflowGatewayModelDefinition, usage: MlflowGatewayUsage): number | undefined {
  return gatewayCostBreakdown(model, usage)?.total_cost;
}

export function gatewayCostBreakdown(model: MlflowGatewayModelDefinition, usage: MlflowGatewayUsage): TraceCost | undefined {
  if (!hasCompleteTokenPricing(model) || usage.inputTokens === undefined || usage.outputTokens === undefined) return undefined;
  if ([usage.inputTokens, usage.outputTokens, usage.cacheReadInputTokens ?? 0, usage.cacheCreationInputTokens ?? 0]
    .some((tokens) => !Number.isFinite(tokens) || tokens < 0)) return undefined;
  const cacheRead = usage.cacheReadInputTokens ?? 0;
  const cacheCreation = usage.cacheCreationInputTokens ?? 0;
  const provider = model.provider.toLowerCase();
  const inputIsNonCached = provider.includes("anthropic") || provider.includes("claude");
  const uncachedInput = Math.max(0, usage.inputTokens - (inputIsNonCached ? 0 : cacheRead + cacheCreation));
  const cacheReadRate = model.cache_read_input_token_cost ?? model.input_cost_per_token!;
  const cacheCreationRate = model.cache_creation_input_token_cost ?? model.input_cost_per_token!;
  const inputCost = uncachedInput * model.input_cost_per_token!
    + cacheRead * cacheReadRate
    + cacheCreation * cacheCreationRate;
  const outputCost = usage.outputTokens * model.output_cost_per_token!;
  const totalCost = inputCost + outputCost;
  return Number.isFinite(totalCost) ? { input_cost: inputCost, output_cost: outputCost, total_cost: totalCost } : undefined;
}

export function budgetWindowBounds(duration: MlflowGatewayBudgetDuration, timestamp: number): { start: number; end: number } {
  const { unit, value } = normalizeDuration(duration);
  if (unit === "MINUTES" || unit === "HOURS") {
    const width = (unit === "MINUTES" ? 60_000 : 3_600_000) * value;
    const start = Math.floor(timestamp / width) * width;
    return { start, end: start + width };
  }
  const date = new Date(timestamp);
  if (unit === "DAYS") {
    const dayNumber = Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / 86_400_000);
    const startDay = Math.floor(dayNumber / value) * value;
    const start = startDay * 86_400_000;
    return { start, end: start + value * 86_400_000 };
  }
  if (unit === "WEEKS") {
    const dayNumber = Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / 86_400_000);
    const sundayNumber = dayNumber - date.getUTCDay();
    const epochSunday = 3;
    const weeksFromEpoch = Math.floor((sundayNumber - epochSunday) / 7);
    const startSunday = epochSunday + Math.floor(weeksFromEpoch / value) * value * 7;
    const start = startSunday * 86_400_000;
    return { start, end: start + value * 7 * 86_400_000 };
  }
  const monthNumber = date.getUTCFullYear() * 12 + date.getUTCMonth();
  const startMonth = Math.floor(monthNumber / value) * value;
  const start = Date.UTC(Math.floor(startMonth / 12), startMonth % 12, 1);
  const endMonth = startMonth + value;
  return { start, end: Date.UTC(Math.floor(endMonth / 12), endMonth % 12, 1) };
}

function normalizePolicyInput(options: CreateMlflowGatewayBudgetPolicyOptions, activeWorkspace = "default"): {
  budget_unit: "USD";
  budget_amount: number;
  duration: MlflowGatewayBudgetDuration;
  target_scope: MlflowGatewayBudgetTargetScope;
  budget_action: MlflowGatewayBudgetAction;
  workspace: string;
  target_value?: string;
} {
  const unit = options.budget_unit ?? "USD";
  if (unit !== "USD") throw invalidParameter("budget_unit must be USD.");
  if (typeof options.budget_amount !== "number" || !Number.isFinite(options.budget_amount) || options.budget_amount <= 0) {
    throw invalidParameter("budget_amount must be a positive finite number.");
  }
  const duration = normalizeDuration(options.duration);
  const scope = options.target_scope;
  if (scope !== "GLOBAL" && scope !== "WORKSPACE" && scope !== "ENDPOINT" && scope !== "USER") {
    throw invalidParameter("target_scope must be GLOBAL, WORKSPACE, ENDPOINT, or USER.");
  }
  const action = options.budget_action;
  if (action !== "ALERT" && action !== "REJECT") throw invalidParameter("budget_action must be ALERT or REJECT.");
  const workspace = requiredText(options.workspace ?? activeWorkspace, "workspace", 63);
  if (workspace !== activeWorkspace) throw invalidParameter(`Gateway budget policies must belong to workspace '${activeWorkspace}'.`);
  const targetValue = optionalText(options.target_value, "target_value", 255);
  if ((scope === "ENDPOINT" || scope === "USER") && targetValue === undefined) {
    throw invalidParameter(`target_value is required for ${scope} budget policies.`);
  }
  if ((scope === "GLOBAL" || scope === "WORKSPACE") && targetValue !== undefined) {
    throw invalidParameter(`target_value must be omitted for ${scope} budget policies.`);
  }
  return {
    budget_unit: unit,
    budget_amount: options.budget_amount,
    duration,
    target_scope: scope,
    budget_action: action,
    workspace,
    ...(targetValue === undefined ? {} : { target_value: targetValue }),
  };
}

function normalizeDuration(value: MlflowGatewayBudgetDuration): MlflowGatewayBudgetDuration {
  if (typeof value !== "object" || value === null) throw invalidParameter("duration must include a unit and value.");
  const unit = value.unit;
  if (!["MINUTES", "HOURS", "DAYS", "WEEKS", "MONTHS"].includes(unit)) {
    throw invalidParameter("duration.unit must be MINUTES, HOURS, DAYS, WEEKS, or MONTHS.");
  }
  if (!Number.isSafeInteger(value.value) || value.value < 1 || value.value > 1000) {
    throw invalidParameter("duration.value must be an integer from 1 to 1000.");
  }
  return { unit, value: value.value };
}

function policyInfo(row: BudgetPolicyRow): MlflowGatewayBudgetPolicy {
  return {
    budget_policy_id: row.budget_policy_id,
    budget_unit: "USD",
    budget_amount: Number(row.budget_amount),
    duration: { unit: row.duration_unit as MlflowGatewayBudgetDuration["unit"], value: Number(row.duration_value) },
    target_scope: row.target_scope as MlflowGatewayBudgetTargetScope,
    budget_action: row.budget_action as MlflowGatewayBudgetAction,
    created_at: Number(row.created_at),
    last_updated_at: Number(row.last_updated_at),
    workspace: row.workspace,
    ...(row.target_value === null ? {} : { target_value: row.target_value }),
    ...(row.created_by === null ? {} : { created_by: row.created_by }),
    ...(row.last_updated_by === null ? {} : { last_updated_by: row.last_updated_by }),
  };
}

function optionalActor(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.length > 256) throw invalidParameter("Actor identifiers must be strings of at most 256 characters.");
  return value;
}

function requiredText(value: unknown, name: string, maxLength: number): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maxLength) {
    throw invalidParameter(`${name} must contain between 1 and ${maxLength} characters.`);
  }
  return value.trim();
}

function optionalText(value: unknown, name: string, maxLength: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  return requiredText(value, name, maxLength);
}

function encodeCursor(cursor: { created_at: number; budget_policy_id: string }): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeCursor(token: string): { created_at: number; budget_policy_id: string } {
  try {
    const value = JSON.parse(Buffer.from(token, "base64url").toString("utf8")) as Record<string, unknown>;
    if (!Number.isSafeInteger(value.created_at) || typeof value.budget_policy_id !== "string") throw new Error("Invalid cursor");
    return { created_at: value.created_at as number, budget_policy_id: value.budget_policy_id };
  } catch {
    throw invalidParameter("page_token is invalid.");
  }
}

