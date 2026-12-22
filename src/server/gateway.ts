import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { assertGatewayProviderAllowed } from "./gateway-catalog.js";
import type {
  CreateMlflowGatewayEndpointOptions,
  CreateMlflowGatewayGuardrailOptions,
  CreateMlflowGatewayModelDefinitionOptions,
  CreateMlflowGatewaySecretOptions,
  ListMlflowGatewayGuardrailsOptions,
  ListMlflowGatewayResourcesOptions,
  MlflowGatewayEndpoint,
  MlflowGatewayEndpointBinding,
  MlflowGatewayEndpointTag,
  MlflowGatewayFallbackConfig,
  MlflowGatewayGuardrail,
  MlflowGatewayGuardrailAction,
  MlflowGatewayGuardrailConfig,
  MlflowGatewayGuardrailStage,
  MlflowGatewayModelConfig,
  MlflowGatewayModelDefinition,
  MlflowGatewayModelLinkageType,
  MlflowGatewayModelMapping,
  MlflowGatewayRoutingStrategy,
  MlflowGatewaySecret,
  MlflowGatewayValueMap,
  UpdateMlflowGatewayEndpointOptions,
  UpdateMlflowGatewayGuardrailConfigOptions,
  UpdateMlflowGatewayModelDefinitionOptions,
  UpdateMlflowGatewaySecretOptions,
  MlflowScorerVersion,
} from "../types.js";
import type { MlflowDatabase } from "./database.js";
import { invalidParameter, missingResource, MlflowServiceError } from "./service-error.js";
import { cleanHostname, resolvePublicAddresses, type WebhookSecretVault } from "./webhooks.js";

export interface MlflowGatewayNetworkOptions {
  allowPrivateTargets?: boolean;
  allowedSchemes?: string[];
}

interface GatewaySecretRow {
  secret_id: string;
  secret_name: string;
  secret_values_encrypted: string;
  provider: string | null;
  auth_config_json: string;
  created_at: number | string;
  last_updated_at: number | string;
  created_by: string | null;
  last_updated_by: string | null;
}

interface GatewayModelDefinitionRow {
  model_definition_id: string;
  name: string;
  secret_id: string;
  secret_name?: string;
  provider: string;
  model_name: string;
  input_cost_per_token: number | string | null;
  output_cost_per_token: number | string | null;
  cache_read_input_token_cost: number | string | null;
  cache_creation_input_token_cost: number | string | null;
  created_at: number | string;
  last_updated_at: number | string;
  created_by: string | null;
  last_updated_by: string | null;
}

interface GatewayEndpointRow {
  endpoint_id: string;
  name: string;
  created_at: number | string;
  last_updated_at: number | string;
  created_by: string | null;
  last_updated_by: string | null;
  routing_strategy: MlflowGatewayRoutingStrategy;
  fallback_config_json: string | null;
  experiment_id: string | null;
  usage_tracking: string;
}

interface GatewayEndpointBindingRow {
  endpoint_id: string;
  resource_type: string;
  resource_id: string;
  created_at: number | string;
  last_updated_at: number | string;
  created_by: string | null;
  last_updated_by: string | null;
  display_name: string | null;
}

interface GatewayMappingRow extends GatewayModelDefinitionRow {
  mapping_id: string;
  endpoint_id: string;
  weight: number | string;
  mapping_created_at: number | string;
  mapping_created_by: string | null;
  linkage_type: MlflowGatewayModelLinkageType;
  fallback_order: number | string | null;
}

interface GatewayGuardrailRow {
  guardrail_id: string;
  name: string;
  scorer_id: string;
  scorer_version: number | string;
  stage: MlflowGatewayGuardrailStage;
  action: MlflowGatewayGuardrailAction;
  action_endpoint_id: string | null;
  created_at: number | string;
  last_updated_at: number | string;
  created_by: string | null;
  last_updated_by: string | null;
}

interface GatewayGuardrailConfigRow {
  endpoint_id: string;
  guardrail_id: string;
  execution_order: number | string;
  created_at: number | string;
  created_by: string | null;
}

interface GatewayScorerVersionRow {
  experiment_id: number | string;
  scorer_name: string;
  scorer_version: number | string;
  serialized_scorer: string;
  creation_time: number | string;
  scorer_id: string;
}

interface NormalizedModelConfig {
  model_definition_id: string;
  linkage_type: MlflowGatewayModelLinkageType;
  weight: number;
  fallback_order: number | null;
}

export interface MlflowGatewayRuntimeModel {
  mapping: MlflowGatewayModelMapping;
  definition: MlflowGatewayModelDefinition;
  secret_values: MlflowGatewayValueMap;
  auth_config: MlflowGatewayValueMap;
}

export interface MlflowGatewayRuntimeEndpoint {
  endpoint: MlflowGatewayEndpoint;
  models: MlflowGatewayRuntimeModel[];
}

export class MlflowGateway {
  readonly ready: Promise<void>;

  constructor(
    private readonly db: MlflowDatabase,
    private readonly secretVault: WebhookSecretVault,
    private readonly networkOptions: MlflowGatewayNetworkOptions = {},
    private readonly trackingStoreReady: Promise<void> = Promise.resolve(),
  ) {
    validateAllowedSchemes(networkOptions.allowedSchemes ?? ["https"]);
    this.ready = this.initialize();
  }

  async createSecret(options: CreateMlflowGatewaySecretOptions): Promise<MlflowGatewaySecret> {
    await this.ready;
    const name = requiredText(options.secret_name, "secret_name", 256);
    const values = normalizeValueMap(options.secret_value, "secret_value");
    if (Object.keys(values).length === 0) throw invalidParameter("secret_value must contain at least one value.");
    const provider = optionalText(options.provider, "provider", 128);
    const authConfig = normalizeValueMap(options.auth_config ?? {}, "auth_config");
    await this.validateAuthConfig(authConfig);
    const secretId = randomUUID();
    const now = Date.now();
    try {
      await this.db.prepare(`
        INSERT INTO gateway_secrets (
          secret_id, secret_name, secret_values_encrypted, provider, auth_config_json,
          created_at, last_updated_at, created_by, last_updated_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        secretId,
        name,
        this.secretVault.encrypt(JSON.stringify(values)) ?? "",
        provider ?? null,
        JSON.stringify(authConfig),
        now,
        now,
        optionalActor(options.created_by) ?? null,
        optionalActor(options.created_by) ?? null,
      );
    } catch (error) {
      if (isUniqueConstraint(error)) throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, "A gateway secret with this name already exists.");
      throw error;
    }
    return await this.getSecret(secretId);
  }

  async getSecret(secretId?: string, secretName?: string): Promise<MlflowGatewaySecret> {
    await this.ready;
    if (secretId === undefined && secretName === undefined) throw invalidParameter("secret_id or secret_name is required.");
    const row = secretId !== undefined
      ? await this.db.prepare("SELECT * FROM gateway_secrets WHERE secret_id = ?").get(secretId) as GatewaySecretRow | undefined
      : await this.db.prepare("SELECT * FROM gateway_secrets WHERE secret_name = ?").get(secretName) as GatewaySecretRow | undefined;
    if (row === undefined) throw missingResource("Gateway secret", secretId ?? secretName ?? "");
    return this.secretInfo(row);
  }

  async listSecrets(provider?: string): Promise<MlflowGatewaySecret[]> {
    await this.ready;
    const rows = provider === undefined
      ? await this.db.prepare("SELECT * FROM gateway_secrets ORDER BY created_at, secret_id").all() as GatewaySecretRow[]
      : await this.db.prepare("SELECT * FROM gateway_secrets WHERE provider = ? ORDER BY created_at, secret_id").all(provider) as GatewaySecretRow[];
    return rows.map((row) => this.secretInfo(row));
  }

  async updateSecret(secretId: string, options: UpdateMlflowGatewaySecretOptions): Promise<MlflowGatewaySecret> {
    await this.ready;
    const row = await this.getSecretRow(secretId);
    const assignments: string[] = [];
    const values: Array<string | null | number> = [];
    if (options.secret_value !== undefined) {
      const secretValues = normalizeValueMap(options.secret_value, "secret_value");
      if (Object.keys(secretValues).length > 0) {
        assignments.push("secret_values_encrypted = ?");
        values.push(this.secretVault.encrypt(JSON.stringify(secretValues)) ?? "");
      }
    }
    if (options.auth_config !== undefined) {
      const authConfig = normalizeValueMap(options.auth_config, "auth_config");
      await this.validateAuthConfig(authConfig);
      assignments.push("auth_config_json = ?");
      values.push(JSON.stringify(authConfig));
    }
    if (options.updated_by !== undefined) {
      assignments.push("last_updated_by = ?");
      values.push(optionalActor(options.updated_by) ?? null);
    }
    if (assignments.length === 0) return this.secretInfo(row);
    assignments.push("last_updated_at = ?");
    values.push(Date.now());
    values.push(secretId);
    await this.db.prepare("UPDATE gateway_secrets SET " + assignments.join(", ") + " WHERE secret_id = ?").run(...values);
    return await this.getSecret(secretId);
  }

  async deleteSecret(secretId: string): Promise<void> {
    await this.ready;
    await this.getSecretRow(secretId);
    const reference = await this.db.prepare("SELECT 1 FROM gateway_model_definitions WHERE secret_id = ? LIMIT 1").get(secretId);
    if (reference !== undefined) {
      throw new MlflowServiceError("INVALID_PARAMETER_VALUE", 400, "The gateway secret is referenced by a model definition.");
    }
    await this.db.prepare("DELETE FROM gateway_secrets WHERE secret_id = ?").run(secretId);
  }

  async createModelDefinition(options: CreateMlflowGatewayModelDefinitionOptions): Promise<MlflowGatewayModelDefinition> {
    await this.ready;
    const name = requiredText(options.name, "name", 256);
    const secretId = requiredText(options.secret_id, "secret_id", 256);
    const provider = requiredText(options.provider, "provider", 128);
    const modelName = requiredText(options.model_name, "model_name", 512);
    await this.getSecretRow(secretId);
    const modelDefinitionId = randomUUID();
    const now = Date.now();
    try {
      await this.db.prepare(`
        INSERT INTO gateway_model_definitions (
          model_definition_id, name, secret_id, provider, model_name,
          input_cost_per_token, output_cost_per_token, cache_read_input_token_cost, cache_creation_input_token_cost,
          created_at, last_updated_at, created_by, last_updated_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        modelDefinitionId,
        name,
        secretId,
        provider,
        modelName,
        normalizeTokenRate(options.input_cost_per_token, "input_cost_per_token") ?? null,
        normalizeTokenRate(options.output_cost_per_token, "output_cost_per_token") ?? null,
        normalizeTokenRate(options.cache_read_input_token_cost, "cache_read_input_token_cost") ?? null,
        normalizeTokenRate(options.cache_creation_input_token_cost, "cache_creation_input_token_cost") ?? null,
        now,
        now,
        optionalActor(options.created_by) ?? null,
        optionalActor(options.created_by) ?? null,
      );
    } catch (error) {
      if (isUniqueConstraint(error)) throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, "A gateway model definition with this name already exists.");
      throw error;
    }
    return await this.getModelDefinition(modelDefinitionId);
  }

  async getModelDefinition(modelDefinitionId: string): Promise<MlflowGatewayModelDefinition> {
    await this.ready;
    return this.modelDefinitionInfo(await this.getModelDefinitionRow(modelDefinitionId));
  }

  async listModelDefinitions(options: ListMlflowGatewayResourcesOptions = {}): Promise<MlflowGatewayModelDefinition[]> {
    await this.ready;
    const clauses: string[] = [];
    const values: string[] = [];
    if (options.provider !== undefined) {
      clauses.push("md.provider = ?");
      values.push(options.provider);
    }
    if (options.secret_id !== undefined) {
      clauses.push("md.secret_id = ?");
      values.push(options.secret_id);
    }
    const where = clauses.length === 0 ? "" : " WHERE " + clauses.join(" AND ");
    const rows = await this.db.prepare(`
      SELECT md.*, s.secret_name AS secret_name
      FROM gateway_model_definitions md
      JOIN gateway_secrets s ON s.secret_id = md.secret_id
    ` + where + " ORDER BY md.created_at, md.model_definition_id").all(...values) as GatewayModelDefinitionRow[];
    return rows.map((row) => this.modelDefinitionInfo(row));
  }

  async updateModelDefinition(modelDefinitionId: string, options: UpdateMlflowGatewayModelDefinitionOptions): Promise<MlflowGatewayModelDefinition> {
    await this.ready;
    await this.getModelDefinitionRow(modelDefinitionId);
    const assignments: string[] = [];
    const values: Array<string | number | null> = [];
    const name = options.name === undefined ? undefined : requiredText(options.name, "name", 256);
    const secretId = options.secret_id === undefined ? undefined : requiredText(options.secret_id, "secret_id", 256);
    const provider = options.provider === undefined ? undefined : requiredText(options.provider, "provider", 128);
    const modelName = options.model_name === undefined ? undefined : requiredText(options.model_name, "model_name", 512);
    if (secretId !== undefined) {
      await this.getSecretRow(secretId);
      assignments.push("secret_id = ?");
      values.push(secretId);
    }
    if (name !== undefined) {
      assignments.push("name = ?");
      values.push(name);
    }
    if (provider !== undefined) {
      assignments.push("provider = ?");
      values.push(provider);
    }
    if (modelName !== undefined) {
      assignments.push("model_name = ?");
      values.push(modelName);
    }
    for (const key of [
      "input_cost_per_token",
      "output_cost_per_token",
      "cache_read_input_token_cost",
      "cache_creation_input_token_cost",
    ] as const) {
      const rate = options[key];
      if (rate !== undefined) {
        assignments.push(key + " = ?");
        values.push(normalizeTokenRate(rate, key) ?? null);
      }
    }
    if (options.updated_by !== undefined) {
      assignments.push("last_updated_by = ?");
      values.push(optionalActor(options.updated_by) ?? null);
    }
    if (assignments.length > 0) {
      assignments.push("last_updated_at = ?");
      values.push(Date.now());
      values.push(modelDefinitionId);
      try {
        await this.db.prepare("UPDATE gateway_model_definitions SET " + assignments.join(", ") + " WHERE model_definition_id = ?").run(...values);
      } catch (error) {
        if (isUniqueConstraint(error)) throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, "A gateway model definition with this name already exists.");
        throw error;
      }
    }
    return await this.getModelDefinition(modelDefinitionId);
  }

  async deleteModelDefinition(modelDefinitionId: string): Promise<void> {
    await this.ready;
    await this.getModelDefinitionRow(modelDefinitionId);
    const reference = await this.db.prepare("SELECT 1 FROM gateway_endpoint_models WHERE model_definition_id = ? LIMIT 1").get(modelDefinitionId);
    if (reference !== undefined) {
      throw new MlflowServiceError("INVALID_PARAMETER_VALUE", 400, "The gateway model definition is attached to an endpoint.");
    }
    await this.db.prepare("DELETE FROM gateway_model_definitions WHERE model_definition_id = ?").run(modelDefinitionId);
  }

  async createEndpoint(options: CreateMlflowGatewayEndpointOptions): Promise<MlflowGatewayEndpoint> {
    await this.ready;
    const endpointId = randomUUID();
    const name = options.name === undefined ? endpointId : endpointName(options.name);
    const modelConfigs = normalizeModelConfigs(options.model_configs);
    const routingStrategy = normalizeRoutingStrategy(options.routing_strategy
      ?? (modelConfigs.some((item) => item.linkage_type === "FALLBACK") ? "FALLBACK" : "REQUEST_BASED_TRAFFIC_SPLIT"));
    validateModelConfigsForStrategy(modelConfigs, routingStrategy);
    const fallbackConfig = normalizeFallbackConfig(options.fallback_config, routingStrategy);
    const usageTracking = options.usage_tracking ?? false;
    const now = Date.now();
    let experimentId: string | null = null;
    try {
      await this.db.transaction(async () => {
        experimentId = usageTracking
          ? options.experiment_id ?? await this.createGatewayExperiment(name)
          : null;
        if (experimentId !== null) await this.ensureExperimentExists(experimentId);
        await this.db.prepare(`
          INSERT INTO gateway_endpoints (
            endpoint_id, name, created_at, last_updated_at, created_by, last_updated_by,
            routing_strategy, fallback_config_json, experiment_id, usage_tracking
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          endpointId,
          name,
          now,
          now,
          optionalActor(options.created_by) ?? null,
          optionalActor(options.created_by) ?? null,
          routingStrategy,
          fallbackConfig === undefined ? null : JSON.stringify(fallbackConfig),
          experimentId,
          usageTracking ? "true" : "false",
        );
        await this.replaceEndpointModels(endpointId, modelConfigs, options.created_by);
      }).immediate();
    } catch (error) {
      if (isUniqueConstraint(error)) throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, "A gateway endpoint with this name already exists.");
      throw error;
    }
    return await this.getEndpoint(endpointId);
  }

  async getEndpoint(endpointId?: string, name?: string): Promise<MlflowGatewayEndpoint> {
    await this.ready;
    if (endpointId === undefined && name === undefined) throw invalidParameter("endpoint_id or name is required.");
    const row = endpointId !== undefined
      ? await this.db.prepare("SELECT * FROM gateway_endpoints WHERE endpoint_id = ?").get(endpointId) as GatewayEndpointRow | undefined
      : await this.db.prepare("SELECT * FROM gateway_endpoints WHERE name = ?").get(name) as GatewayEndpointRow | undefined;
    if (row === undefined) throw missingResource("Gateway endpoint", endpointId ?? name ?? "");
    return await this.endpointInfo(row);
  }

  async listEndpoints(options: ListMlflowGatewayResourcesOptions = {}): Promise<MlflowGatewayEndpoint[]> {
    await this.ready;
    const clauses: string[] = [];
    const values: string[] = [];
    if (options.provider !== undefined) {
      clauses.push("EXISTS (SELECT 1 FROM gateway_endpoint_models em JOIN gateway_model_definitions md ON md.model_definition_id = em.model_definition_id WHERE em.endpoint_id = e.endpoint_id AND md.provider = ?)");
      values.push(options.provider);
    }
    if (options.secret_id !== undefined) {
      clauses.push("EXISTS (SELECT 1 FROM gateway_endpoint_models em JOIN gateway_model_definitions md ON md.model_definition_id = em.model_definition_id WHERE em.endpoint_id = e.endpoint_id AND md.secret_id = ?)");
      values.push(options.secret_id);
    }
    const where = clauses.length === 0 ? "" : " WHERE " + clauses.join(" AND ");
    const rows = await this.db.prepare("SELECT e.* FROM gateway_endpoints e" + where + " ORDER BY e.created_at, e.endpoint_id").all(...values) as GatewayEndpointRow[];
    const result: MlflowGatewayEndpoint[] = [];
    for (const row of rows) result.push(await this.endpointInfo(row));
    return result;
  }

  async resolveEndpoint(name: string): Promise<MlflowGatewayRuntimeEndpoint> {
    await this.ready;
    const endpoint = await this.getEndpoint(undefined, name);
    const models: MlflowGatewayRuntimeModel[] = [];
    for (const mapping of endpoint.model_mappings) {
      const secretRow = await this.getSecretRow(mapping.model_definition.secret_id);
      const authConfig = parseValueMap(secretRow.auth_config_json, "stored auth_config");
      await this.validateAuthConfig(authConfig);
      models.push({
        mapping,
        definition: mapping.model_definition,
        secret_values: this.decryptSecretValues(secretRow.secret_values_encrypted),
        auth_config: authConfig,
      });
    }
    return { endpoint, models };
  }

  async resolveEndpointReference(reference: string): Promise<MlflowGatewayRuntimeEndpoint> {
    await this.ready;
    const value = requiredText(reference, "endpoint_id", 256);
    const byId = await this.db.prepare("SELECT endpoint_id, name FROM gateway_endpoints WHERE endpoint_id = ?")
      .get(value) as { endpoint_id: string; name: string } | undefined;
    const row = byId ?? await this.db.prepare("SELECT endpoint_id, name FROM gateway_endpoints WHERE name = ?")
      .get(value) as { endpoint_id: string; name: string } | undefined;
    if (row === undefined) throw missingResource("Gateway endpoint", value);
    return await this.resolveEndpoint(row.name);
  }

  async resolveDirectProvider(providerInput: string, modelInput: string, secretId?: string): Promise<MlflowGatewayRuntimeEndpoint> {
    await this.ready;
    const provider = requiredText(providerInput, "provider", 128).toLowerCase();
    if (!/^[a-z0-9][a-z0-9_.-]*$/.test(provider)) throw invalidParameter("The provider name is invalid.");
    const model = requiredText(modelInput, "model", 256);
    assertGatewayProviderAllowed(provider);
    let secretValues: MlflowGatewayValueMap;
    let authConfig: MlflowGatewayValueMap;
    if (secretId !== undefined) {
      const row = await this.getSecretRow(secretId);
      if (row.provider !== null && row.provider.toLowerCase() !== provider) {
        throw invalidParameter("The selected secret belongs to a different provider.");
      }
      secretValues = this.decryptSecretValues(row.secret_values_encrypted);
      authConfig = parseValueMap(row.auth_config_json, "stored auth_config");
      await this.validateAuthConfig(authConfig);
    } else {
      const variables: Record<string, string[]> = {
        openai: ["OPENAI_API_KEY"], anthropic: ["ANTHROPIC_API_KEY"], gemini: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
      };
      const keys = Object.hasOwn(variables, provider) ? variables[provider]! : [];
      const apiKey = keys.map((key) => process.env[key]).find(Boolean);
      if (!apiKey) throw invalidParameter("A saved provider secret or supported environment credential is required.");
      secretValues = { api_key: apiKey };
      authConfig = {};
    }
    if (!["openai", "anthropic", "gemini"].includes(provider) && !authConfig.api_base) {
      throw invalidParameter("This provider requires a saved OpenAI-compatible API base or a Gateway endpoint.");
    }
    if (!["api_key", "token", "access_token", "openai_api_key", "anthropic_api_key", "gemini_api_key"]
      .some((key) => Boolean(secretValues[key]))) {
      throw invalidParameter("The selected provider secret must contain an API key or token.");
    }
    const now = Date.now();
    const definition: MlflowGatewayModelDefinition = {
      model_definition_id: "direct", name: "direct", secret_id: secretId ?? "environment",
      secret_name: "direct", provider, model_name: model, created_at: now, last_updated_at: now,
    };
    const mapping: MlflowGatewayModelMapping = {
      mapping_id: "direct", endpoint_id: "direct", model_definition_id: "direct", model_definition: definition,
      weight: 1, linkage_type: "PRIMARY", created_at: now,
    };
    return {
      endpoint: { endpoint_id: "direct", name: "direct", created_at: now, last_updated_at: now,
        model_mappings: [mapping], tags: [], routing_strategy: "REQUEST_BASED_TRAFFIC_SPLIT", usage_tracking: false },
      models: [{ mapping, definition, secret_values: secretValues, auth_config: authConfig }],
    };
  }

  async updateEndpoint(options: UpdateMlflowGatewayEndpointOptions): Promise<MlflowGatewayEndpoint> {
    await this.ready;
    const endpointId = requiredText(options.endpoint_id, "endpoint_id", 256);
    const current = await this.getEndpointRow(endpointId);
    const strategy = options.routing_strategy === undefined
      ? current.routing_strategy
      : normalizeRoutingStrategy(options.routing_strategy);
    const nextModelConfigs = options.model_configs === undefined
      ? await this.getEndpointModelConfigs(endpointId)
      : normalizeModelConfigs(options.model_configs);
    validateModelConfigsForStrategy(nextModelConfigs, strategy);
    const assignments: string[] = [];
    const values: Array<string | number | null> = [];
    if (options.name !== undefined) {
      assignments.push("name = ?");
      values.push(endpointName(options.name));
    }
    if (options.routing_strategy !== undefined) {
      assignments.push("routing_strategy = ?");
      values.push(strategy);
    }
    if (options.fallback_config !== undefined || options.routing_strategy !== undefined) {
      const currentConfig = current.fallback_config_json === null
        ? undefined
        : parseFallbackConfig(current.fallback_config_json);
      const configInput = options.fallback_config ?? (strategy === current.routing_strategy ? currentConfig : undefined);
      const config = normalizeFallbackConfig(configInput, strategy);
      assignments.push("fallback_config_json = ?");
      values.push(config === undefined ? null : JSON.stringify(config));
    }
    let experimentId = current.experiment_id;
    let usageTracking = current.usage_tracking === "true" || current.usage_tracking === "1";
    if (options.usage_tracking !== undefined) usageTracking = options.usage_tracking;
    if (options.experiment_id !== undefined) experimentId = options.experiment_id;
    if (!usageTracking) {
      experimentId = null;
    } else if (experimentId === null) {
      experimentId = null;
    }
    if (options.usage_tracking !== undefined || options.experiment_id !== undefined) {
      assignments.push("usage_tracking = ?");
      values.push(usageTracking ? "true" : "false");
      assignments.push("experiment_id = ?");
      values.push(experimentId);
    }
    if (options.updated_by !== undefined) {
      assignments.push("last_updated_by = ?");
      values.push(optionalActor(options.updated_by) ?? null);
    }
    try {
      await this.db.transaction(async () => {
        if (usageTracking && experimentId === null) {
          experimentId = await this.createGatewayExperiment(options.name ?? current.name);
          const experimentPosition = assignments.indexOf("experiment_id = ?");
          if (experimentPosition >= 0) values[experimentPosition] = experimentId;
        }
        if (usageTracking && experimentId !== null) await this.ensureExperimentExists(experimentId);
        if (options.model_configs !== undefined) {
          await this.replaceEndpointModels(endpointId, nextModelConfigs, options.updated_by);
        }
        if (assignments.length > 0) {
          assignments.push("last_updated_at = ?");
          values.push(Date.now());
          values.push(endpointId);
          await this.db.prepare("UPDATE gateway_endpoints SET " + assignments.join(", ") + " WHERE endpoint_id = ?").run(...values);
        } else if (options.model_configs !== undefined) {
          await this.db.prepare("UPDATE gateway_endpoints SET last_updated_at = ? WHERE endpoint_id = ?").run(Date.now(), endpointId);
        }
      }).immediate();
    } catch (error) {
      if (isUniqueConstraint(error)) throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, "A gateway endpoint with this name already exists.");
      throw error;
    }
    return await this.getEndpoint(endpointId);
  }

  async deleteEndpoint(endpointId: string): Promise<void> {
    await this.ready;
    await this.getEndpointRow(endpointId);
    await this.db.prepare("DELETE FROM gateway_endpoints WHERE endpoint_id = ?").run(endpointId);
  }

  async createEndpointBinding(
    endpointId: string,
    resourceType: string,
    resourceId: string,
    createdBy?: string,
  ): Promise<MlflowGatewayEndpointBinding> {
    await this.ready;
    const normalizedEndpointId = requiredText(endpointId, "endpoint_id", 256);
    await this.getEndpointRow(normalizedEndpointId);
    const type = requiredText(resourceType, "resource_type", 128);
    const id = requiredText(resourceId, "resource_id", 256);
    const actor = optionalActor(createdBy) ?? null;
    const now = Date.now();
    let displayName: string | null = null;
    if (type === "scorer") {
      const scorer = await this.db.prepare("SELECT scorer_name FROM scorers WHERE scorer_id = ?").get(id) as { scorer_name: string } | undefined;
      if (scorer === undefined) throw missingResource("Scorer", id);
      displayName = scorer.scorer_name;
    }
    try {
      await this.db.transaction(async () => {
        await this.db.prepare(`
          INSERT INTO gateway_endpoint_bindings (
            endpoint_id, resource_type, resource_id, created_at, last_updated_at,
            created_by, last_updated_by, display_name
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(normalizedEndpointId, type, id, now, now, actor, actor, displayName);
        await this.db.prepare("UPDATE gateway_endpoints SET last_updated_at = ? WHERE endpoint_id = ?")
          .run(now, normalizedEndpointId);
      }).immediate();
    } catch (error) {
      if (isUniqueConstraint(error)) throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, "This resource is already bound to the gateway endpoint.");
      throw error;
    }
    return {
      endpoint_id: normalizedEndpointId,
      resource_type: type,
      resource_id: id,
      created_at: now,
      last_updated_at: now,
      ...(actor === null ? {} : { created_by: actor, last_updated_by: actor }),
      ...(displayName === null ? {} : { display_name: displayName }),
    };
  }

  async deleteEndpointBinding(endpointId: string, resourceType: string, resourceId: string): Promise<void> {
    await this.ready;
    const normalizedEndpointId = requiredText(endpointId, "endpoint_id", 256);
    const type = requiredText(resourceType, "resource_type", 128);
    const id = requiredText(resourceId, "resource_id", 256);
    await this.getEndpointRow(normalizedEndpointId);
    const result = await this.db.transaction(async () => {
      const deleted = await this.db.prepare(`
        DELETE FROM gateway_endpoint_bindings
        WHERE endpoint_id = ? AND resource_type = ? AND resource_id = ?
      `).run(normalizedEndpointId, type, id);
      if (deleted.changes > 0) {
        await this.db.prepare("UPDATE gateway_endpoints SET last_updated_at = ? WHERE endpoint_id = ?")
          .run(Date.now(), normalizedEndpointId);
      }
      return deleted;
    }).immediate();
    if (result.changes === 0) throw missingResource("Gateway endpoint binding", resourceType + ":" + resourceId);
  }

  async listEndpointBindings(
    endpointId: string,
    resourceType?: string,
    resourceId?: string,
  ): Promise<MlflowGatewayEndpointBinding[]> {
    await this.ready;
    const normalizedEndpointId = requiredText(endpointId, "endpoint_id", 256);
    await this.getEndpointRow(normalizedEndpointId);
    const clauses = ["endpoint_id = ?"];
    const values: string[] = [normalizedEndpointId];
    if (resourceType !== undefined) {
      clauses.push("resource_type = ?");
      values.push(requiredText(resourceType, "resource_type", 128));
    }
    if (resourceId !== undefined) {
      clauses.push("resource_id = ?");
      values.push(requiredText(resourceId, "resource_id", 256));
    }
    const rows = await this.db.prepare(`
      SELECT * FROM gateway_endpoint_bindings WHERE ${clauses.join(" AND ")}
      ORDER BY created_at, resource_type, resource_id
    `).all(...values) as GatewayEndpointBindingRow[];
    return rows.map((row) => ({
      endpoint_id: row.endpoint_id,
      resource_type: row.resource_type,
      resource_id: row.resource_id,
      created_at: Number(row.created_at),
      last_updated_at: Number(row.last_updated_at),
      ...(row.created_by === null ? {} : { created_by: row.created_by }),
      ...(row.last_updated_by === null ? {} : { last_updated_by: row.last_updated_by }),
      ...(row.display_name === null ? {} : { display_name: row.display_name }),
    }));
  }

  async attachModel(endpointId: string, modelConfig: MlflowGatewayModelConfig, createdBy?: string): Promise<MlflowGatewayModelMapping> {
    await this.ready;
    const endpointRow = await this.getEndpointRow(endpointId);
    const existing = await this.getEndpointModelConfigs(endpointId);
    const nextFallbackOrder = existing
      .filter((item) => item.linkage_type === "FALLBACK")
      .reduce((order, item) => Math.max(order, (item.fallback_order ?? -1) + 1), 0);
    const normalized = normalizeModelConfig(
      modelConfig.linkage_type === "FALLBACK" && modelConfig.fallback_order === undefined
        ? { ...modelConfig, fallback_order: nextFallbackOrder }
        : modelConfig,
      existing.length,
    );
    validateModelConfigsForStrategy([...existing, normalized], endpointRow.routing_strategy);
    if (existing.some((item) => item.model_definition_id === normalized.model_definition_id)) {
      throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, "This model definition is already attached to the endpoint.");
    }
    await this.getModelDefinitionRow(normalized.model_definition_id);
    const mappingId = randomUUID();
    try {
      await this.db.prepare(`
        INSERT INTO gateway_endpoint_models (
          mapping_id, endpoint_id, model_definition_id, linkage_type, weight,
          fallback_order, created_at, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        mappingId,
        endpointId,
        normalized.model_definition_id,
        normalized.linkage_type,
        normalized.weight,
        normalized.fallback_order,
        Date.now(),
        optionalActor(createdBy) ?? null,
      );
    } catch (error) {
      if (isUniqueConstraint(error)) throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, "This model definition is already attached to the endpoint.");
      throw error;
    }
    const endpointInfo = await this.getEndpoint(endpointId);
    const mapping = endpointInfo.model_mappings.find((item) => item.mapping_id === mappingId);
    if (mapping === undefined) throw new Error("The gateway model mapping was created but could not be read.");
    return mapping;
  }

  async detachModel(endpointId: string, modelDefinitionId: string): Promise<void> {
    await this.ready;
    const endpoint = await this.getEndpointRow(endpointId);
    const remaining = (await this.getEndpointModelConfigs(endpointId))
      .filter((item) => item.model_definition_id !== modelDefinitionId);
    validateModelConfigsForStrategy(remaining, endpoint.routing_strategy);
    const result = await this.db.prepare("DELETE FROM gateway_endpoint_models WHERE endpoint_id = ? AND model_definition_id = ?").run(endpointId, modelDefinitionId);
    if (result.changes === 0) throw missingResource("Gateway endpoint model mapping", modelDefinitionId);
  }

  async setEndpointTag(endpointId: string, key: string, value: string): Promise<void> {
    await this.ready;
    await this.getEndpointRow(endpointId);
    const tagKey = requiredText(key, "key", 250);
    if (typeof value !== "string" || value.length > 20000) throw invalidParameter("value must be a string of at most 20000 characters.");
    await this.db.prepare(`
      INSERT INTO gateway_endpoint_tags (endpoint_id, key, value)
      VALUES (?, ?, ?)
      ON CONFLICT(endpoint_id, key) DO UPDATE SET value = excluded.value
    `).run(endpointId, tagKey, value);
    await this.db.prepare("UPDATE gateway_endpoints SET last_updated_at = ? WHERE endpoint_id = ?").run(Date.now(), endpointId);
  }

  async deleteEndpointTag(endpointId: string, key: string): Promise<void> {
    await this.ready;
    await this.getEndpointRow(endpointId);
    await this.db.prepare("DELETE FROM gateway_endpoint_tags WHERE endpoint_id = ? AND key = ?").run(endpointId, key);
    await this.db.prepare("UPDATE gateway_endpoints SET last_updated_at = ? WHERE endpoint_id = ?").run(Date.now(), endpointId);
  }

  async createGuardrail(options: CreateMlflowGatewayGuardrailOptions): Promise<MlflowGatewayGuardrail> {
    await this.ready;
    const name = requiredText(options.name, "name", 256);
    const stage = guardrailStage(options.stage);
    const action = guardrailAction(options.action);
    const scorerId = requiredText(options.scorer_id, "scorer_id", 256);
    const scorerVersion = positiveInteger(options.scorer_version, "scorer_version");
    const scorer = await this.getScorerVersion(scorerId, scorerVersion);
    const judge = parseGatewayInstructionJudge(scorer, stage);
    const judgeEndpoint = gatewayJudgeEndpointName(judge.model);
    await this.resolveEndpoint(judgeEndpoint);
    const actionEndpointId = options.action_endpoint_id === undefined
      ? undefined
      : await this.canonicalEndpointId(options.action_endpoint_id);
    if (action === "SANITIZATION" && actionEndpointId === undefined) {
      throw invalidParameter("action_endpoint_id is required for SANITIZATION guardrails.");
    }
    const guardrailId = randomUUID();
    const now = Date.now();
    await this.db.prepare(`
      INSERT INTO gateway_guardrails (
        guardrail_id, name, scorer_id, scorer_version, stage, action, action_endpoint_id,
        created_at, last_updated_at, created_by, last_updated_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      guardrailId,
      name,
      scorerId,
      scorerVersion,
      stage,
      action,
      actionEndpointId ?? null,
      now,
      now,
      optionalActor(options.created_by) ?? null,
      optionalActor(options.created_by) ?? null,
    );
    return await this.getGuardrail(guardrailId);
  }

  async getGuardrail(guardrailId: string): Promise<MlflowGatewayGuardrail> {
    await this.ready;
    return await this.guardrailInfo(await this.getGuardrailRow(guardrailId));
  }

  async listGuardrails(options: ListMlflowGatewayGuardrailsOptions = {}): Promise<{
    guardrails: MlflowGatewayGuardrail[];
    next_page_token?: string;
  }> {
    await this.ready;
    const maxResults = options.maxResults ?? 100;
    if (!Number.isSafeInteger(maxResults) || maxResults < 1 || maxResults > 1000) {
      throw invalidParameter("max_results must be an integer from 1 to 1000.");
    }
    const cursor = options.pageToken === undefined ? undefined : decodeGuardrailCursor(options.pageToken);
    const rows = cursor === undefined
      ? await this.db.prepare(`
          SELECT * FROM gateway_guardrails ORDER BY created_at, guardrail_id LIMIT ?
        `).all(maxResults + 1) as GatewayGuardrailRow[]
      : await this.db.prepare(`
          SELECT * FROM gateway_guardrails
          WHERE created_at > ? OR (created_at = ? AND guardrail_id > ?)
          ORDER BY created_at, guardrail_id LIMIT ?
        `).all(cursor.created_at, cursor.created_at, cursor.guardrail_id, maxResults + 1) as GatewayGuardrailRow[];
    const hasMore = rows.length > maxResults;
    const pageRows = hasMore ? rows.slice(0, maxResults) : rows;
    const last = pageRows[pageRows.length - 1];
    return {
      guardrails: await Promise.all(pageRows.map((row) => this.guardrailInfo(row))),
      ...(hasMore && last !== undefined
        ? { next_page_token: encodeGuardrailCursor({ created_at: Number(last.created_at), guardrail_id: last.guardrail_id }) }
        : {}),
    };
  }

  async deleteGuardrail(guardrailId: string): Promise<void> {
    await this.ready;
    await this.getGuardrailRow(guardrailId);
    await this.db.prepare("DELETE FROM gateway_guardrails WHERE guardrail_id = ?").run(guardrailId);
  }

  async addGuardrailToEndpoint(
    endpointId: string,
    guardrailId: string,
    executionOrder: number,
    createdBy?: string,
  ): Promise<MlflowGatewayGuardrailConfig> {
    await this.ready;
    const endpoint = await this.getEndpointRow(requiredText(endpointId, "endpoint_id", 256));
    const guardrail = await this.getGuardrail(guardrailId);
    if (!Number.isSafeInteger(executionOrder) || executionOrder < 0) {
      throw invalidParameter("execution_order must be a non-negative integer.");
    }
    const judgeEndpoint = gatewayJudgeEndpointName(parseGatewayInstructionJudge(guardrail.scorer, guardrail.stage).model);
    const judge = await this.getEndpoint(undefined, judgeEndpoint);
    if (judge.endpoint_id === endpoint.endpoint_id || guardrail.action_endpoint_id === endpoint.endpoint_id) {
      throw invalidParameter("A guardrail judge or sanitizer cannot call the endpoint it protects.");
    }
    const now = Date.now();
    try {
      await this.db.transaction(async () => {
        await this.db.prepare(`
          INSERT INTO gateway_endpoint_guardrails (
            endpoint_id, guardrail_id, execution_order, created_at, created_by
          ) VALUES (?, ?, ?, ?, ?)
        `).run(endpoint.endpoint_id, guardrailId, executionOrder, now, optionalActor(createdBy) ?? null);
        await this.db.prepare("UPDATE gateway_endpoints SET last_updated_at = ? WHERE endpoint_id = ?")
          .run(now, endpoint.endpoint_id);
      }).immediate();
    } catch (error) {
      if (isUniqueConstraint(error)) {
        throw new MlflowServiceError("RESOURCE_ALREADY_EXISTS", 409, "This guardrail is already attached to the endpoint.");
      }
      throw error;
    }
    return {
      endpoint_id: endpoint.endpoint_id,
      guardrail_id: guardrailId,
      execution_order: executionOrder,
      created_at: now,
      ...(optionalActor(createdBy) === undefined ? {} : { created_by: optionalActor(createdBy)! }),
    };
  }

  async removeGuardrailFromEndpoint(endpointId: string, guardrailId: string): Promise<void> {
    await this.ready;
    const endpoint = await this.getEndpointRow(requiredText(endpointId, "endpoint_id", 256));
    const result = await this.db.prepare(`
      DELETE FROM gateway_endpoint_guardrails WHERE endpoint_id = ? AND guardrail_id = ?
    `).run(endpoint.endpoint_id, requiredText(guardrailId, "guardrail_id", 256));
    if (result.changes === 0) throw missingResource("Gateway endpoint guardrail", guardrailId);
    await this.db.prepare("UPDATE gateway_endpoints SET last_updated_at = ? WHERE endpoint_id = ?")
      .run(Date.now(), endpoint.endpoint_id);
  }

  async listEndpointGuardrails(endpointId: string): Promise<MlflowGatewayGuardrailConfig[]> {
    await this.ready;
    const normalizedEndpointId = requiredText(endpointId, "endpoint_id", 256);
    await this.getEndpointRow(normalizedEndpointId);
    const rows = await this.db.prepare(`
      SELECT * FROM gateway_endpoint_guardrails
      WHERE endpoint_id = ? ORDER BY execution_order, created_at, guardrail_id
    `).all(normalizedEndpointId) as GatewayGuardrailConfigRow[];
    return await Promise.all(rows.map(async (row) => ({
      endpoint_id: row.endpoint_id,
      guardrail_id: row.guardrail_id,
      execution_order: Number(row.execution_order),
      created_at: Number(row.created_at),
      ...(row.created_by === null ? {} : { created_by: row.created_by }),
      guardrail: await this.getGuardrail(row.guardrail_id),
    })));
  }

  async updateEndpointGuardrailConfig(options: UpdateMlflowGatewayGuardrailConfigOptions): Promise<void> {
    await this.ready;
    const endpoint = await this.getEndpointRow(requiredText(options.endpoint_id, "endpoint_id", 256));
    if (!Number.isSafeInteger(options.execution_order) || options.execution_order < 0) {
      throw invalidParameter("execution_order must be a non-negative integer.");
    }
    const result = await this.db.prepare(`
      UPDATE gateway_endpoint_guardrails SET execution_order = ?
      WHERE endpoint_id = ? AND guardrail_id = ?
    `).run(options.execution_order, endpoint.endpoint_id, requiredText(options.guardrail_id, "guardrail_id", 256));
    if (result.changes === 0) throw missingResource("Gateway endpoint guardrail", options.guardrail_id);
    await this.db.prepare("UPDATE gateway_endpoints SET last_updated_at = ? WHERE endpoint_id = ?")
      .run(Date.now(), endpoint.endpoint_id);
  }

  private async getGuardrailRow(guardrailId: string): Promise<GatewayGuardrailRow> {
    const row = await this.db.prepare("SELECT * FROM gateway_guardrails WHERE guardrail_id = ?")
      .get(requiredText(guardrailId, "guardrail_id", 256)) as GatewayGuardrailRow | undefined;
    if (row === undefined) throw missingResource("Gateway guardrail", guardrailId);
    return row;
  }

  private async getScorerVersion(scorerId: string, scorerVersion: number): Promise<MlflowScorerVersion> {
    const row = await this.db.prepare(`
      SELECT s.experiment_id, s.scorer_name, v.scorer_version, v.serialized_scorer,
        v.creation_time, s.scorer_id
      FROM scorers s
      JOIN scorer_versions v ON v.scorer_id = s.scorer_id
      WHERE s.scorer_id = ? AND v.scorer_version = ?
    `).get(scorerId, scorerVersion) as GatewayScorerVersionRow | undefined;
    if (row === undefined) throw missingResource("Scorer version", `${scorerId}:${scorerVersion}`);
    return {
      experiment_id: String(row.experiment_id),
      scorer_name: row.scorer_name,
      scorer_version: Number(row.scorer_version),
      serialized_scorer: row.serialized_scorer,
      creation_time: Number(row.creation_time),
      scorer_id: row.scorer_id,
    };
  }

  private async guardrailInfo(row: GatewayGuardrailRow): Promise<MlflowGatewayGuardrail> {
    return {
      guardrail_id: row.guardrail_id,
      name: row.name,
      scorer: await this.getScorerVersion(row.scorer_id, Number(row.scorer_version)),
      stage: row.stage,
      action: row.action,
      ...(row.action_endpoint_id === null ? {} : { action_endpoint_id: row.action_endpoint_id }),
      created_at: Number(row.created_at),
      last_updated_at: Number(row.last_updated_at),
      ...(row.created_by === null ? {} : { created_by: row.created_by }),
      ...(row.last_updated_by === null ? {} : { last_updated_by: row.last_updated_by }),
    };
  }

  private async canonicalEndpointId(reference: string): Promise<string> {
    const value = requiredText(reference, "action_endpoint_id", 256);
    const byId = await this.db.prepare("SELECT endpoint_id FROM gateway_endpoints WHERE endpoint_id = ?")
      .get(value) as { endpoint_id: string } | undefined;
    const row = byId ?? await this.db.prepare("SELECT endpoint_id FROM gateway_endpoints WHERE name = ?")
      .get(value) as { endpoint_id: string } | undefined;
    if (row === undefined) throw missingResource("Gateway endpoint", value);
    return row.endpoint_id;
  }

  private async initialize(): Promise<void> {
    await this.trackingStoreReady;
    await this.db.exec([
      "CREATE TABLE IF NOT EXISTS gateway_secrets (",
      "  secret_id TEXT PRIMARY KEY,",
      "  secret_name TEXT NOT NULL UNIQUE,",
      "  secret_values_encrypted TEXT NOT NULL,",
      "  provider TEXT,",
      "  auth_config_json TEXT NOT NULL,",
      "  created_at BIGINT NOT NULL,",
      "  last_updated_at BIGINT NOT NULL,",
      "  created_by TEXT,",
      "  last_updated_by TEXT",
      ");",
      "CREATE TABLE IF NOT EXISTS gateway_model_definitions (",
      "  model_definition_id TEXT PRIMARY KEY,",
      "  name TEXT NOT NULL UNIQUE,",
      "  secret_id TEXT NOT NULL REFERENCES gateway_secrets(secret_id) ON DELETE RESTRICT,",
      "  provider TEXT NOT NULL,",
      "  model_name TEXT NOT NULL,",
      "  input_cost_per_token DOUBLE PRECISION,",
      "  output_cost_per_token DOUBLE PRECISION,",
      "  cache_read_input_token_cost DOUBLE PRECISION,",
      "  cache_creation_input_token_cost DOUBLE PRECISION,",
      "  created_at BIGINT NOT NULL,",
      "  last_updated_at BIGINT NOT NULL,",
      "  created_by TEXT,",
      "  last_updated_by TEXT",
      ");",
      "CREATE INDEX IF NOT EXISTS gateway_model_definitions_provider_idx ON gateway_model_definitions(provider, secret_id);",
      "CREATE TABLE IF NOT EXISTS gateway_endpoints (",
      "  endpoint_id TEXT PRIMARY KEY,",
      "  name TEXT NOT NULL UNIQUE,",
      "  created_at BIGINT NOT NULL,",
      "  last_updated_at BIGINT NOT NULL,",
      "  created_by TEXT,",
      "  last_updated_by TEXT,",
      "  routing_strategy TEXT NOT NULL DEFAULT 'REQUEST_BASED_TRAFFIC_SPLIT',",
      "  fallback_config_json TEXT,",
      "  experiment_id TEXT,",
      "  usage_tracking TEXT NOT NULL DEFAULT 'false'",
      ");",
      "CREATE TABLE IF NOT EXISTS gateway_endpoint_models (",
      "  mapping_id TEXT PRIMARY KEY,",
      "  endpoint_id TEXT NOT NULL REFERENCES gateway_endpoints(endpoint_id) ON DELETE CASCADE,",
      "  model_definition_id TEXT NOT NULL REFERENCES gateway_model_definitions(model_definition_id) ON DELETE RESTRICT,",
      "  linkage_type TEXT NOT NULL,",
      "  weight DOUBLE PRECISION NOT NULL DEFAULT 1,",
      "  fallback_order BIGINT,",
      "  created_at BIGINT NOT NULL,",
      "  created_by TEXT,",
      "  UNIQUE(endpoint_id, model_definition_id)",
      ");",
      "CREATE INDEX IF NOT EXISTS gateway_endpoint_models_endpoint_idx ON gateway_endpoint_models(endpoint_id, linkage_type, fallback_order);",
      "CREATE TABLE IF NOT EXISTS gateway_endpoint_bindings (",
      "  endpoint_id TEXT NOT NULL REFERENCES gateway_endpoints(endpoint_id) ON DELETE CASCADE,",
      "  resource_type TEXT NOT NULL,",
      "  resource_id TEXT NOT NULL,",
      "  created_at BIGINT NOT NULL,",
      "  last_updated_at BIGINT NOT NULL,",
      "  created_by TEXT,",
      "  last_updated_by TEXT,",
      "  display_name TEXT,",
      "  PRIMARY KEY(endpoint_id, resource_type, resource_id)",
      ");",
      "CREATE INDEX IF NOT EXISTS gateway_endpoint_bindings_resource_idx ON gateway_endpoint_bindings(resource_type, resource_id);",
      "CREATE TABLE IF NOT EXISTS gateway_endpoint_tags (",
      "  endpoint_id TEXT NOT NULL REFERENCES gateway_endpoints(endpoint_id) ON DELETE CASCADE,",
      "  key TEXT NOT NULL,",
      "  value TEXT NOT NULL,",
      "  PRIMARY KEY(endpoint_id, key)",
      ");",
      "CREATE TABLE IF NOT EXISTS gateway_guardrails (",
      "  guardrail_id TEXT PRIMARY KEY,",
      "  name TEXT NOT NULL,",
      "  scorer_id TEXT NOT NULL,",
      "  scorer_version BIGINT NOT NULL,",
      "  stage TEXT NOT NULL,",
      "  action TEXT NOT NULL,",
      "  action_endpoint_id TEXT REFERENCES gateway_endpoints(endpoint_id) ON DELETE RESTRICT,",
      "  created_at BIGINT NOT NULL,",
      "  last_updated_at BIGINT NOT NULL,",
      "  created_by TEXT,",
      "  last_updated_by TEXT,",
      "  FOREIGN KEY(scorer_id, scorer_version) REFERENCES scorer_versions(scorer_id, scorer_version) ON DELETE RESTRICT",
      ");",
      "CREATE INDEX IF NOT EXISTS gateway_guardrails_scorer_idx ON gateway_guardrails(scorer_id, scorer_version);",
      "CREATE TABLE IF NOT EXISTS gateway_endpoint_guardrails (",
      "  endpoint_id TEXT NOT NULL REFERENCES gateway_endpoints(endpoint_id) ON DELETE CASCADE,",
      "  guardrail_id TEXT NOT NULL REFERENCES gateway_guardrails(guardrail_id) ON DELETE CASCADE,",
      "  execution_order BIGINT NOT NULL,",
      "  created_at BIGINT NOT NULL,",
      "  created_by TEXT,",
      "  PRIMARY KEY(endpoint_id, guardrail_id)",
      ");",
      "CREATE INDEX IF NOT EXISTS gateway_endpoint_guardrails_order_idx ON gateway_endpoint_guardrails(endpoint_id, execution_order, created_at);",
    ].join("\n"));
    await ensureGatewayPricingColumns(this.db);
  }

  private async replaceEndpointModels(endpointId: string, configs: NormalizedModelConfig[], actor?: string): Promise<void> {
    const modelDefinitions = new Set<string>();
    for (const config of configs) {
      if (modelDefinitions.has(config.model_definition_id)) {
        throw invalidParameter("A model definition can be attached to an endpoint only once.");
      }
      modelDefinitions.add(config.model_definition_id);
      await this.getModelDefinitionRow(config.model_definition_id);
    }
    await this.db.prepare("DELETE FROM gateway_endpoint_models WHERE endpoint_id = ?").run(endpointId);
    for (const config of configs) {
      await this.db.prepare(`
        INSERT INTO gateway_endpoint_models (
          mapping_id, endpoint_id, model_definition_id, linkage_type, weight,
          fallback_order, created_at, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        randomUUID(),
        endpointId,
        config.model_definition_id,
        config.linkage_type,
        config.weight,
        config.fallback_order,
        Date.now(),
        optionalActor(actor) ?? null,
      );
    }
  }

  private async endpointInfo(row: GatewayEndpointRow): Promise<MlflowGatewayEndpoint> {
    const mappingRows = await this.db.prepare(`
      SELECT
        em.mapping_id, em.endpoint_id, em.model_definition_id, em.weight,
        em.created_at AS mapping_created_at, em.created_by AS mapping_created_by,
        em.linkage_type, em.fallback_order,
        md.name, md.secret_id, s.secret_name, md.provider, md.model_name,
        md.input_cost_per_token, md.output_cost_per_token,
        md.cache_read_input_token_cost, md.cache_creation_input_token_cost,
        md.created_at, md.last_updated_at, md.created_by, md.last_updated_by
      FROM gateway_endpoint_models em
      JOIN gateway_model_definitions md ON md.model_definition_id = em.model_definition_id
      JOIN gateway_secrets s ON s.secret_id = md.secret_id
      WHERE em.endpoint_id = ?
      ORDER BY CASE em.linkage_type WHEN 'PRIMARY' THEN 0 ELSE 1 END,
        em.fallback_order, em.created_at, em.mapping_id
    `).all(row.endpoint_id) as GatewayMappingRow[];
    const tagRows = await this.db.prepare("SELECT key, value FROM gateway_endpoint_tags WHERE endpoint_id = ? ORDER BY key")
      .all(row.endpoint_id) as MlflowGatewayEndpointTag[];
    const fallbackConfig = row.fallback_config_json === null
      ? undefined
      : parseFallbackConfig(row.fallback_config_json);
    return {
      endpoint_id: row.endpoint_id,
      name: row.name,
      created_at: Number(row.created_at),
      last_updated_at: Number(row.last_updated_at),
      model_mappings: mappingRows.map((mapping) => ({
        mapping_id: mapping.mapping_id,
        endpoint_id: mapping.endpoint_id,
        model_definition_id: mapping.model_definition_id,
        model_definition: this.modelDefinitionInfo(mapping),
        weight: Number(mapping.weight),
        created_at: Number(mapping.mapping_created_at),
        ...(mapping.mapping_created_by === null ? {} : { created_by: mapping.mapping_created_by }),
        linkage_type: mapping.linkage_type,
        ...(mapping.fallback_order === null ? {} : { fallback_order: Number(mapping.fallback_order) }),
      })),
      tags: tagRows,
      ...(row.created_by === null ? {} : { created_by: row.created_by }),
      ...(row.last_updated_by === null ? {} : { last_updated_by: row.last_updated_by }),
      routing_strategy: row.routing_strategy,
      ...(fallbackConfig === undefined ? {} : { fallback_config: fallbackConfig }),
      ...(row.experiment_id === null ? {} : { experiment_id: row.experiment_id }),
      usage_tracking: row.usage_tracking === "true" || row.usage_tracking === "1",
    };
  }

  private secretInfo(row: GatewaySecretRow): MlflowGatewaySecret {
    return {
      secret_id: row.secret_id,
      secret_name: row.secret_name,
      masked_values: maskValues(this.decryptSecretValues(row.secret_values_encrypted)),
      created_at: Number(row.created_at),
      last_updated_at: Number(row.last_updated_at),
      ...(row.provider === null ? {} : { provider: row.provider }),
      ...(row.created_by === null ? {} : { created_by: row.created_by }),
      ...(row.last_updated_by === null ? {} : { last_updated_by: row.last_updated_by }),
      auth_config: parseValueMap(row.auth_config_json, "stored auth_config"),
    };
  }

  private modelDefinitionInfo(row: GatewayModelDefinitionRow): MlflowGatewayModelDefinition {
    return {
      model_definition_id: row.model_definition_id,
      name: row.name,
      secret_id: row.secret_id,
      secret_name: row.secret_name ?? "",
      provider: row.provider,
      model_name: row.model_name,
      ...(row.input_cost_per_token === null ? {} : { input_cost_per_token: Number(row.input_cost_per_token) }),
      ...(row.output_cost_per_token === null ? {} : { output_cost_per_token: Number(row.output_cost_per_token) }),
      ...(row.cache_read_input_token_cost === null ? {} : { cache_read_input_token_cost: Number(row.cache_read_input_token_cost) }),
      ...(row.cache_creation_input_token_cost === null ? {} : { cache_creation_input_token_cost: Number(row.cache_creation_input_token_cost) }),
      created_at: Number(row.created_at),
      last_updated_at: Number(row.last_updated_at),
      ...(row.created_by === null ? {} : { created_by: row.created_by }),
      ...(row.last_updated_by === null ? {} : { last_updated_by: row.last_updated_by }),
    };
  }

  private async getSecretRow(secretId: string): Promise<GatewaySecretRow> {
    const row = await this.db.prepare("SELECT * FROM gateway_secrets WHERE secret_id = ?").get(secretId) as GatewaySecretRow | undefined;
    if (row === undefined) throw missingResource("Gateway secret", secretId);
    return row;
  }

  private async getModelDefinitionRow(modelDefinitionId: string): Promise<GatewayModelDefinitionRow> {
    const row = await this.db.prepare(`
      SELECT md.*, s.secret_name AS secret_name
      FROM gateway_model_definitions md
      JOIN gateway_secrets s ON s.secret_id = md.secret_id
      WHERE md.model_definition_id = ?
    `).get(modelDefinitionId) as GatewayModelDefinitionRow | undefined;
    if (row === undefined) throw missingResource("Gateway model definition", modelDefinitionId);
    return row;
  }

  private async getEndpointRow(endpointId: string): Promise<GatewayEndpointRow> {
    const row = await this.db.prepare("SELECT * FROM gateway_endpoints WHERE endpoint_id = ?").get(endpointId) as GatewayEndpointRow | undefined;
    if (row === undefined) throw missingResource("Gateway endpoint", endpointId);
    return row;
  }

  private async getEndpointModelConfigs(endpointId: string): Promise<NormalizedModelConfig[]> {
    const rows = await this.db.prepare(`
      SELECT model_definition_id, linkage_type, weight, fallback_order
      FROM gateway_endpoint_models
      WHERE endpoint_id = ?
      ORDER BY CASE linkage_type WHEN 'PRIMARY' THEN 0 ELSE 1 END, fallback_order, created_at
    `).all(endpointId) as Array<{
      model_definition_id: string;
      linkage_type: MlflowGatewayModelLinkageType;
      weight: number | string;
      fallback_order: number | string | null;
    }>;
    return rows.map((row) => ({
      model_definition_id: row.model_definition_id,
      linkage_type: row.linkage_type,
      weight: Number(row.weight),
      fallback_order: row.fallback_order === null ? null : Number(row.fallback_order),
    }));
  }

  private decryptSecretValues(encrypted: string): MlflowGatewayValueMap {
    const plaintext = this.secretVault.decrypt(encrypted);
    if (plaintext === null) throw new Error("The stored gateway secret is empty.");
    return parseValueMap(plaintext, "stored secret_value");
  }

  private async createGatewayExperiment(endpointName: string): Promise<string> {
    const now = Date.now();
    const inserted = await this.db.prepare(`
      INSERT INTO experiments (name, artifact_location, lifecycle_stage, creation_time, last_update_time)
      VALUES (?, '', 'active', ?, ?)
    `).run("Gateway - " + endpointName + " - " + randomUUID().slice(0, 8), now, now);
    const experimentId = String(inserted.lastInsertRowid);
    await this.db.prepare("UPDATE experiments SET artifact_location = ? WHERE experiment_id = ?")
      .run("mlflow-artifacts:/" + experimentId, experimentId);
    return experimentId;
  }

  private async ensureExperimentExists(experimentId: string): Promise<void> {
    const row = await this.db.prepare("SELECT 1 FROM experiments WHERE experiment_id = ? AND lifecycle_stage = 'active'").get(experimentId);
    if (row === undefined) throw missingResource("Experiment", experimentId);
  }

  private async validateAuthConfig(authConfig: MlflowGatewayValueMap): Promise<void> {
    const baseUrl = authConfig.api_base;
    if (baseUrl === undefined || baseUrl.length === 0) return;
    let url: URL;
    try {
      url = new URL(baseUrl);
    } catch {
      throw invalidParameter("auth_config.api_base must be an absolute URL.");
    }
    const allowedSchemes = this.networkOptions.allowedSchemes ?? ["https"];
    if (!allowedSchemes.includes(url.protocol.slice(0, -1))) {
      throw invalidParameter("auth_config.api_base uses a scheme that is not enabled for the Gateway.");
    }
    if (url.username.length > 0 || url.password.length > 0 || url.hash.length > 0 || url.hostname.length === 0) {
      throw invalidParameter("auth_config.api_base cannot contain credentials or a fragment.");
    }
    try {
      await resolvePublicAddresses(cleanHostname(url.hostname), this.networkOptions.allowPrivateTargets ?? false);
    } catch {
      throw invalidParameter("auth_config.api_base must resolve only to addresses allowed by the Gateway network policy.");
    }
    if (url.search.length > 0) throw invalidParameter("auth_config.api_base cannot contain a query string.");
  }
}

function normalizeModelConfigs(value: unknown): NormalizedModelConfig[] {
  if (!Array.isArray(value) || value.length === 0) throw invalidParameter("model_configs must be a non-empty array.");
  let nextFallbackOrder = 0;
  const configs = value.map((entry, index) => {
    if (typeof entry === "object" && entry !== null && !Array.isArray(entry)) {
      const config = entry as Record<string, unknown>;
      if (config.linkage_type === "FALLBACK" && config.fallback_order === undefined) {
        const normalized = normalizeModelConfig({ ...config, fallback_order: nextFallbackOrder }, index);
        nextFallbackOrder = (normalized.fallback_order ?? nextFallbackOrder) + 1;
        return normalized;
      }
    }
    const normalized = normalizeModelConfig(entry, index);
    if (normalized.linkage_type === "FALLBACK") {
      nextFallbackOrder = Math.max(nextFallbackOrder, (normalized.fallback_order ?? -1) + 1);
    }
    return normalized;
  });
  validateModelConfigs(configs);
  return configs;
}

function normalizeModelConfig(entry: unknown, index: number): NormalizedModelConfig {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    throw invalidParameter("model_configs[" + index + "] must be an object.");
  }
  const config = entry as Record<string, unknown>;
  const modelDefinitionId = requiredText(config.model_definition_id, "model_definition_id", 256);
  const linkageType = config.linkage_type;
  if (linkageType !== "PRIMARY" && linkageType !== "FALLBACK") {
    throw invalidParameter("linkage_type must be PRIMARY or FALLBACK.");
  }
  const weight = config.weight === undefined ? 1 : config.weight;
  if (typeof weight !== "number" || !Number.isFinite(weight) || weight <= 0) {
    throw invalidParameter("weight must be a finite number greater than zero.");
  }
  let fallbackOrder: number | null = null;
  if (linkageType === "FALLBACK") {
    const order = config.fallback_order ?? 0;
    if (typeof order !== "number" || !Number.isSafeInteger(order) || order < 0) {
      throw invalidParameter("fallback_order must be a non-negative integer for FALLBACK models.");
    }
    fallbackOrder = order;
  } else if (config.fallback_order !== undefined && config.fallback_order !== null) {
    throw invalidParameter("fallback_order is only supported for FALLBACK models.");
  }
  return { model_definition_id: modelDefinitionId, linkage_type: linkageType, weight, fallback_order: fallbackOrder };
}

function validateModelConfigs(configs: NormalizedModelConfig[]): void {
  if (!configs.some((item) => item.linkage_type === "PRIMARY")) {
    throw invalidParameter("An endpoint must contain at least one PRIMARY model.");
  }
  const fallbackOrders = configs.filter((item) => item.linkage_type === "FALLBACK").map((item) => item.fallback_order);
  if (new Set(fallbackOrders).size !== fallbackOrders.length) throw invalidParameter("Fallback model orders must be unique.");
}

function validateModelConfigsForStrategy(
  configs: NormalizedModelConfig[],
  strategy: MlflowGatewayRoutingStrategy,
): void {
  validateModelConfigs(configs);
  const primaryModels = configs.filter((item) => item.linkage_type === "PRIMARY");
  const fallbackModels = configs.filter((item) => item.linkage_type === "FALLBACK");
  if (strategy === "REQUEST_BASED_TRAFFIC_SPLIT" && fallbackModels.length > 0) {
    throw invalidParameter("FALLBACK models require the FALLBACK routing strategy.");
  }
  if (strategy === "FALLBACK" && primaryModels.length !== 1) {
    throw invalidParameter("FALLBACK routing requires exactly one PRIMARY model.");
  }
}

function normalizeFallbackConfig(
  value: MlflowGatewayFallbackConfig | undefined,
  routingStrategy: MlflowGatewayRoutingStrategy,
): MlflowGatewayFallbackConfig | undefined {
  if (routingStrategy !== "FALLBACK") {
    if (value !== undefined) throw invalidParameter("fallback_config requires the FALLBACK routing strategy.");
    return undefined;
  }
  const config = value ?? {};
  const strategy = config.strategy ?? "SEQUENTIAL";
  if (strategy !== "SEQUENTIAL") throw invalidParameter("fallback_config.strategy must be SEQUENTIAL.");
  const maxAttempts = config.max_attempts;
  if (maxAttempts !== undefined && (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1)) {
    throw invalidParameter("fallback_config.max_attempts must be a positive integer.");
  }
  return { strategy, ...(maxAttempts === undefined ? {} : { max_attempts: maxAttempts }) };
}

function normalizeRoutingStrategy(value: string): MlflowGatewayRoutingStrategy {
  if (value !== "REQUEST_BASED_TRAFFIC_SPLIT" && value !== "FALLBACK") {
    throw invalidParameter("routing_strategy must be REQUEST_BASED_TRAFFIC_SPLIT or FALLBACK.");
  }
  return value;
}

export interface MlflowGatewayInstructionJudge {
  instructions: string;
  model: string;
  inference_params?: Record<string, unknown>;
}

export function parseGatewayInstructionJudge(
  scorer: MlflowScorerVersion,
  stage?: MlflowGatewayGuardrailStage,
  purpose: "guardrail" | "evaluation" = "guardrail",
): MlflowGatewayInstructionJudge {
  let serialized: unknown;
  try {
    serialized = JSON.parse(scorer.serialized_scorer) as unknown;
  } catch {
    throw invalidParameter("Gateway guardrails require a valid serialized instruction judge.");
  }
  if (typeof serialized !== "object" || serialized === null || Array.isArray(serialized)) {
    throw invalidParameter("Gateway guardrails require an instruction judge scorer.");
  }
  const payload = (serialized as Record<string, unknown>).instructions_judge_pydantic_data;
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw invalidParameter("Gateway guardrails support instruction judge scorers only.");
  }
  const judge = payload as Record<string, unknown>;
  if (typeof judge.instructions !== "string" || judge.instructions.trim().length === 0) {
    throw invalidParameter("The instruction judge must define non-empty instructions.");
  }
  if (typeof judge.model !== "string" || judge.model.trim().length === 0) {
    throw invalidParameter("The instruction judge must use a Gateway model URI such as 'gateway:/judge-endpoint'.");
  }
  const pattern = purpose === "evaluation"
    ? /\{\{\s*(inputs|outputs|trace|expectations)\s*\}\}/g
    : /\{\{\s*(inputs|outputs)\s*\}\}/g;
  const variables = new Set([...judge.instructions.matchAll(pattern)].map((match) => match[1]));
  if (variables.size === 0) {
    throw invalidParameter(purpose === "guardrail"
      ? "Guardrail instructions must include {{ inputs }} or {{ outputs }}."
      : "Instruction judges must include a supported template variable.");
  }
  if (stage === "BEFORE" && !variables.has("inputs")) {
    throw invalidParameter("BEFORE guardrail instructions must include {{ inputs }}.");
  }
  if (stage === "AFTER" && !variables.has("inputs") && !variables.has("outputs")) {
    throw invalidParameter("AFTER guardrail instructions must include {{ inputs }} or {{ outputs }}.");
  }
  if (judge.model_api !== undefined
    && judge.model_api !== "default"
    && judge.model_api !== "chat_completions") {
    throw invalidParameter("Gateway guardrails require a chat-completions instruction judge.");
  }
  const inferenceParams = judge.inference_params;
  if (inferenceParams !== undefined && (typeof inferenceParams !== "object" || inferenceParams === null || Array.isArray(inferenceParams))) {
    throw invalidParameter("Instruction judge inference_params must be a JSON object.");
  }
  return {
    instructions: judge.instructions,
    model: judge.model,
    ...(inferenceParams === undefined ? {} : { inference_params: inferenceParams as Record<string, unknown> }),
  };
}

export function gatewayJudgeEndpointName(model: string): string {
  const match = /^gateway:\/([^/?#]+)\/?$/.exec(model.trim());
  if (match === null) {
    throw invalidParameter("Gateway guardrail judges must use a model URI such as 'gateway:/judge-endpoint'.");
  }
  return requiredText(match[1], "judge endpoint", 256);
}

function guardrailStage(value: unknown): MlflowGatewayGuardrailStage {
  if (value !== "BEFORE" && value !== "AFTER") throw invalidParameter("stage must be BEFORE or AFTER.");
  return value;
}

function guardrailAction(value: unknown): MlflowGatewayGuardrailAction {
  if (value !== "VALIDATION" && value !== "SANITIZATION") {
    throw invalidParameter("action must be VALIDATION or SANITIZATION.");
  }
  return value;
}

function positiveInteger(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw invalidParameter(name + " must be a positive integer.");
  }
  return value;
}

function decodeGuardrailCursor(token: string): { created_at: number; guardrail_id: string } {
  try {
    const decoded = JSON.parse(Buffer.from(token, "base64url").toString("utf8")) as Record<string, unknown>;
    if (typeof decoded.created_at !== "number" || !Number.isSafeInteger(decoded.created_at)
      || typeof decoded.guardrail_id !== "string" || decoded.guardrail_id.length === 0) {
      throw new Error("invalid cursor");
    }
    return { created_at: decoded.created_at, guardrail_id: decoded.guardrail_id };
  } catch {
    throw invalidParameter("page_token is invalid.");
  }
}

function encodeGuardrailCursor(value: { created_at: number; guardrail_id: string }): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function requiredText(value: unknown, name: string, maximumLength: number): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maximumLength) {
    throw invalidParameter(name + " must contain between 1 and " + maximumLength + " characters.");
  }
  return value.trim();
}

function endpointName(value: unknown): string {
  const name = requiredText(value, "name", 256);
  if (/[\\/?#\0]/.test(name)) throw invalidParameter("Endpoint names cannot contain URL path separators, queries, or fragments.");
  return name;
}

function optionalText(value: unknown, name: string, maximumLength: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  return requiredText(value, name, maximumLength);
}

function optionalActor(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.length > 256) throw invalidParameter("Actor identifiers must be strings of at most 256 characters.");
  return value;
}

function normalizeValueMap(value: unknown, name: string): MlflowGatewayValueMap {
  if (value === undefined || value === null) return {};
  if (Array.isArray(value)) {
    const result = Object.create(null) as MlflowGatewayValueMap;
    for (const entry of value) {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) throw invalidParameter(name + " entries must be key/value objects.");
      const pair = entry as Record<string, unknown>;
      const key = requiredText(pair.key, name + " key", 256);
      if (typeof pair.value !== "string") throw invalidParameter(name + " values must be strings.");
      if (Object.hasOwn(result, key)) throw invalidParameter(name + " cannot contain duplicate keys.");
      result[key] = pair.value;
    }
    return result;
  }
  if (typeof value !== "object") throw invalidParameter(name + " must be a string map.");
  const result = Object.create(null) as MlflowGatewayValueMap;
  for (const [key, item] of Object.entries(value)) {
    if (key.length === 0 || key.length > 256 || typeof item !== "string") {
      throw invalidParameter(name + " must contain non-empty keys and string values.");
    }
    result[key] = item;
  }
  return result;
}

function parseValueMap(json: string, label: string): MlflowGatewayValueMap {
  let value: unknown;
  try {
    value = JSON.parse(json) as unknown;
  } catch {
    throw new Error("The stored " + label + " could not be decoded.");
  }
  return normalizeValueMap(value, label);
}

function maskValues(values: MlflowGatewayValueMap): MlflowGatewayValueMap {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => {
    if (value.length <= 8) return [key, "***"];
    return [key, value.slice(0, 3) + "..." + value.slice(-3)];
  }));
}

function parseFallbackConfig(json: string): MlflowGatewayFallbackConfig {
  const parsed = JSON.parse(json) as Record<string, unknown>;
  return {
    ...(parsed.strategy === "SEQUENTIAL" ? { strategy: "SEQUENTIAL" as const } : {}),
    ...(typeof parsed.max_attempts === "number" ? { max_attempts: parsed.max_attempts } : {}),
  };
}

function isUniqueConstraint(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const value = error as { code?: unknown; errno?: unknown; number?: unknown };
  return value.code === "23505" || value.code === "ER_DUP_ENTRY"
    || value.code === "SQLITE_CONSTRAINT_UNIQUE" || value.code === "SQLITE_CONSTRAINT_PRIMARYKEY"
    || value.errno === 1062 || value.number === 2601 || value.number === 2627;
}

function validateAllowedSchemes(value: string[]): void {
  if (value.length === 0 || value.some((scheme) => scheme !== "https" && scheme !== "http")) {
    throw invalidParameter("Gateway URL schemes must contain http and/or https.");
  }
}

function normalizeTokenRate(value: unknown, name: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1000) {
    throw invalidParameter(name + " must be a finite number from 0 to 1000 USD per token.");
  }
  return value;
}

async function ensureGatewayPricingColumns(db: MlflowDatabase): Promise<void> {
  const columnTypes = {
    input_cost_per_token: "DOUBLE PRECISION",
    output_cost_per_token: "DOUBLE PRECISION",
    cache_read_input_token_cost: "DOUBLE PRECISION",
    cache_creation_input_token_cost: "DOUBLE PRECISION",
  } as const;
  const existing = db.dialect === "sqlite"
    ? new Set((await db.prepare("PRAGMA table_info(gateway_model_definitions)").all() as Array<{ name: string }>).map((column) => column.name))
    : new Set((await db.prepare(`
        SELECT column_name AS name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = ?
      `).all("gateway_model_definitions") as Array<{ name: string }>).map((column) => column.name));
  for (const [name, type] of Object.entries(columnTypes)) {
    if (existing.has(name)) continue;
    try {
      await db.exec(`ALTER TABLE gateway_model_definitions ADD COLUMN ${name} ${type}`);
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
