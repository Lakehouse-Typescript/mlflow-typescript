import type {
  MlflowReviewItemType,
  MlflowReviewQueueStatus,
  MlflowReviewQueueType,
} from "../types.js";
import { invalidParameter } from "./service-error.js";

export interface NormalizedReviewQueue {
  name: string;
  queueType: MlflowReviewQueueType;
  users: string[];
  schemaIds: string[];
}

export function normalizeReviewQueueType(value: unknown): MlflowReviewQueueType {
  if (typeof value !== "string") throw invalidParameter("queue_type must be USER or CUSTOM.");
  const normalized = value.toUpperCase();
  if (normalized !== "USER" && normalized !== "CUSTOM") throw invalidParameter("queue_type must be USER or CUSTOM.");
  return normalized;
}

export function normalizeReviewItemType(value: unknown): MlflowReviewItemType {
  if (typeof value !== "string" || value.toUpperCase() !== "TRACE") {
    throw invalidParameter("item_type must be TRACE.");
  }
  return "TRACE";
}

export function normalizeReviewQueueStatus(value: unknown): MlflowReviewQueueStatus {
  if (typeof value !== "string") throw invalidParameter("status must be PENDING, COMPLETE, or DECLINED.");
  const normalized = value.toUpperCase();
  if (normalized !== "PENDING" && normalized !== "COMPLETE" && normalized !== "DECLINED") {
    throw invalidParameter("status must be PENDING, COMPLETE, or DECLINED.");
  }
  return normalized;
}

export function normalizeReviewUser(value: unknown, field = "user"): string {
  if (typeof value !== "string") throw invalidParameter(`${field} must be a string.`);
  const normalized = value.trim().toLowerCase();
  const length = [...normalized].length;
  if (length === 0 || length > 250) throw invalidParameter(`${field} must contain 1 to 250 characters.`);
  return normalized;
}

export function normalizeReviewUsers(value: unknown): string[] {
  if (!Array.isArray(value)) throw invalidParameter("users must be an array of strings.");
  const users = [...new Set(value.map((user) => normalizeReviewUser(user)))];
  if (users.length > 10) throw invalidParameter("A review queue can have at most 10 assigned users.");
  return users;
}

export function normalizeReviewSchemaIds(value: unknown): string[] {
  if (!Array.isArray(value)) throw invalidParameter("schema_ids must be an array of strings.");
  return [...new Set(value.map((schemaId) => {
    if (typeof schemaId !== "string") throw invalidParameter("schema_ids must contain only strings.");
    const normalized = schemaId.trim();
    const length = [...normalized].length;
    if (length === 0 || length > 36) throw invalidParameter("Each schema_id must contain 1 to 36 characters.");
    return normalized;
  }))];
}

export function normalizeReviewItemIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) throw invalidParameter("item_ids must be a non-empty array of strings.");
  return [...new Set(value.map((itemId) => {
    if (typeof itemId !== "string") throw invalidParameter("item_ids must contain only strings.");
    const normalized = itemId.trim();
    const length = [...normalized].length;
    if (length === 0 || length > 50) throw invalidParameter("Each item_id must contain 1 to 50 characters.");
    return normalized;
  }))];
}

export function validateReviewQueue(
  name: unknown,
  queueTypeValue: unknown,
  usersValue: unknown = [],
  schemaIdsValue: unknown = [],
): NormalizedReviewQueue {
  const queueType = normalizeReviewQueueType(queueTypeValue);
  const users = normalizeReviewUsers(usersValue);
  const schemaIds = normalizeReviewSchemaIds(schemaIdsValue);
  if (queueType === "USER") {
    const normalizedName = normalizeReviewUser(name, "name");
    if (users.length === 0) users.push(normalizedName);
    if (users.length !== 1 || users[0] !== normalizedName) {
      throw invalidParameter("A user queue must have exactly one assigned user equal to its name.");
    }
    if (schemaIds.length > 0) throw invalidParameter("A user queue resolves to all experiment schemas and cannot attach schema_ids.");
    return { name: normalizedName, queueType, users, schemaIds };
  }
  if (typeof name !== "string") throw invalidParameter("name must be a string.");
  const normalizedName = name.trim();
  const length = [...normalizedName].length;
  if (length === 0 || length > 250) throw invalidParameter("name must contain 1 to 250 characters.");
  if (normalizedName.toLowerCase() === "default") throw invalidParameter("default is reserved for the default user queue.");
  return { name: normalizedName, queueType, users, schemaIds };
}

export function normalizeReviewQueueName(value: unknown): string {
  if (typeof value !== "string") throw invalidParameter("name must be a string.");
  const name = value.trim();
  const length = [...name].length;
  if (length === 0 || length > 250) throw invalidParameter("name must contain 1 to 250 characters.");
  if (name.toLowerCase() === "default") throw invalidParameter("default is reserved for the default user queue.");
  return name;
}

export function normalizeReviewQueueOwner(value: unknown): string {
  if (typeof value !== "string") throw invalidParameter("new_owner must be a string.");
  const owner = value.trim();
  const length = [...owner].length;
  if (length === 0 || length > 250) throw invalidParameter("new_owner must contain 1 to 250 characters.");
  return owner;
}
