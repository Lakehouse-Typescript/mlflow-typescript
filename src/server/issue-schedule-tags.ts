export const issueScheduleTag = "mlflow.issueDetection.schedule";
export const issueScheduleFilterTag = "mlflow.issueDetection.scheduleTraceFilter";
export const issueScheduleStateTag = "mlflow.issueDetection.scheduleState";
export const issueSchedulePrioritiesTag = "mlflow.issueDetection.priorities";
export const issueCheckpointTag = "mlflow.issueDetection.checkpoint";
export const issueSchedulePollMs = 15 * 60_000;
export const defaultIssueCategories = ["correctness", "latency", "execution", "adherence", "relevance", "safety", "cost"];

export function issueScheduleFingerprint(schedule: string, filters?: string, priorities?: string): string {
  return JSON.stringify([schedule, filters ?? null, priorities ?? null]);
}

type Cadence = "hourly" | "daily" | "weekly";
export interface TaggedIssueSchedule {
  cadence: Cadence;
  timezone: string;
  fireTime: string;
  weekday: number;
  paused: boolean;
  model?: { endpointName: string } | { provider: string; model: string; secretId?: string };
  filter: string;
  timing: string;
}
export interface TaggedIssueScheduleState {
  version: 1;
  lastFireTimeMs: number;
  lastDispatchedAtMs?: number;
  lastRunId?: string;
  timing?: string;
  nextFireTimeMs?: number;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function parse(raw: string | undefined): unknown {
  try { return raw === undefined ? undefined : JSON.parse(raw); } catch { return undefined; }
}

function identifier(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text.length > 0 && text.length <= 200 && !/[\s\x00-\x1f]/u.test(text) ? text : undefined;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string): Intl.DateTimeFormat {
  let result = formatters.get(zone);
  if (result === undefined) {
    result = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone, calendar: "gregory", numberingSystem: "latn", hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    if (formatters.size >= 256) formatters.clear();
    formatters.set(zone, result);
  }
  return result;
}

function timeZone(value: unknown): string {
  if (typeof value === "string" && value.length > 0 && value.length <= 100) {
    try { formatter(value); return value; } catch { /* Use UTC for unavailable zones. */ }
  }
  return "UTC";
}

export function parseTaggedIssueSchedule(raw: string | undefined, rawFilters?: string): TaggedIssueSchedule | undefined {
  const data = record(parse(raw));
  if (data?.version !== 1 || typeof data.cadence !== "string" || !["hourly", "daily", "weekly"].includes(data.cadence)) return undefined;
  const cadence = data.cadence as Cadence;
  const timezone = timeZone(data.timezone);
  const match = typeof data.fireTime === "string" ? /^(\d{1,2}):(\d{1,2})$/.exec(data.fireTime.trim()) : null;
  const hour = match === null ? 9 : Number(match[1]);
  const minute = match === null ? 0 : Number(match[2]);
  const fireTime = hour <= 23 && minute <= 59
    ? String(hour).padStart(2, "0") + ":" + String(minute).padStart(2, "0") : "09:00";
  const weekday = Number.isInteger(data.weekday) && Number(data.weekday) >= 0 && Number(data.weekday) <= 6
    ? Number(data.weekday) : 0;
  const selection = record(data.model);
  const endpointName = identifier(selection?.endpointName);
  const provider = identifier(selection?.provider);
  const model = identifier(selection?.model);
  const secretId = typeof selection?.secretId === "string" && selection.secretId.trim() ? selection.secretId : undefined;
  const selectedModel = endpointName ? { endpointName } : provider && model
    ? { provider, model, ...(secretId === undefined ? {} : { secretId }) } : undefined;
  const filters = parse(rawFilters);
  const clauses: string[] = [];
  if (Array.isArray(filters)) for (const item of filters.slice(0, 20)) {
    const entry = record(item);
    const key = typeof entry?.key === "string" ? entry.key.trim() : "";
    const value = typeof entry?.value === "string" ? entry.value : "";
    if (!key || (entry?.operator !== undefined && entry.operator !== "=")
      || /[`'"\\\x00-\x1f\x7f]/u.test(key + value)) continue;
    clauses.push((entry?.field === "tag" ? "tags" : "request_metadata") + ".`" + key + "` = '" + value + "'");
  }
  return { cadence, timezone, fireTime, weekday, paused: data.paused === true,
    ...(selectedModel === undefined ? {} : { model: selectedModel }), filter: clauses.join(" AND "),
    timing: [cadence, fireTime, weekday, timezone].join("|") };
}

export function parseTaggedIssueScheduleState(raw: string | undefined): TaggedIssueScheduleState | undefined {
  const data = record(parse(raw));
  if (data?.version !== 1 || !Number.isSafeInteger(data.lastFireTimeMs)) return undefined;
  return { version: 1, lastFireTimeMs: Number(data.lastFireTimeMs),
    ...(Number.isSafeInteger(data.lastDispatchedAtMs) ? { lastDispatchedAtMs: Number(data.lastDispatchedAtMs) } : {}),
    ...(typeof data.lastRunId === "string" ? { lastRunId: data.lastRunId } : {}),
    ...(typeof data.timing === "string" && data.timing ? { timing: data.timing } : {}),
    ...(Number.isSafeInteger(data.nextFireTimeMs) ? { nextFireTimeMs: Number(data.nextFireTimeMs) } : {}) };
}

function wallTime(instant: number, zone: string): number {
  const parts = Object.fromEntries(formatter(zone).formatToParts(new Date(instant))
    .filter((part) => part.type !== "literal").map((part) => [part.type, Number(part.value)]));
  return Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!, parts.second!);
}

function resolveWall(wall: number, zone: string): number {
  const offsets = new Set<number>();
  for (const delta of [-2, -1, 0, 1, 2]) {
    const instant = wall + delta * 86_400_000;
    offsets.add(wallTime(instant, zone) - Math.floor(instant / 1000) * 1000);
  }
  const candidates = [...offsets].map((offset) => {
    const instant = wall - offset;
    return { instant, difference: wallTime(instant, zone) - wall };
  });
  const exact = candidates.filter((item) => item.difference === 0).sort((a, b) => a.instant - b.instant);
  if (exact[0] !== undefined) return exact[0].instant;
  const forward = candidates.filter((item) => item.difference > 0)
    .sort((a, b) => a.difference - b.difference || a.instant - b.instant);
  if (forward[0] !== undefined) return forward[0].instant;
  throw new RangeError("Unable to resolve the scheduled local time.");
}

function fireCandidates(schedule: TaggedIssueSchedule, reference: number): { base: number; step: number } {
  const wall = new Date(wallTime(reference, schedule.timezone));
  const [hour, minute] = schedule.fireTime.split(":").map(Number);
  wall.setUTCSeconds(0, 0);
  wall.setUTCMinutes(minute!);
  if (schedule.cadence === "hourly") return { base: wall.getTime(), step: 3_600_000 };
  wall.setUTCHours(hour!);
  if (schedule.cadence === "daily") return { base: wall.getTime(), step: 86_400_000 };
  const weekday = (wall.getUTCDay() + 6) % 7;
  wall.setUTCDate(wall.getUTCDate() - (weekday - schedule.weekday + 7) % 7);
  return { base: wall.getTime(), step: 7 * 86_400_000 };
}

export function nextTaggedIssueFireTime(schedule: TaggedIssueSchedule, after: number): number {
  const { base, step } = fireCandidates(schedule, after);
  for (let index = 0; index < 4; index++) {
    const candidate = resolveWall(base + step * index, schedule.timezone);
    if (candidate > after) return candidate;
  }
  throw new RangeError("Unable to find the next scheduled occurrence.");
}

export function latestTaggedIssueFireTime(schedule: TaggedIssueSchedule, at: number): number | undefined {
  const { base, step } = fireCandidates(schedule, at);
  const candidates = [1, 0, -1, -2].map((index) => resolveWall(base + step * index, schedule.timezone))
    .filter((candidate) => candidate <= at);
  return candidates.length === 0 ? undefined : Math.max(...candidates);
}

export function syncTaggedIssueScheduleState(
  schedule: TaggedIssueSchedule, state: TaggedIssueScheduleState | undefined, anchor: number,
): TaggedIssueScheduleState {
  if (state?.timing === schedule.timing) return state;
  const lastFireTimeMs = state === undefined || state.timing !== undefined ? anchor : state.lastFireTimeMs;
  return { ...state, version: 1, lastFireTimeMs, timing: schedule.timing,
    nextFireTimeMs: nextTaggedIssueFireTime(schedule, lastFireTimeMs) };
}

export function parseIssueSchedulePriorities(raw: string | undefined): { categories: string[]; instructions: string } {
  const data = record(parse(raw));
  const selection = record(data?.categories);
  const categories = selection === undefined ? [] : Object.entries(selection)
    .filter(([key, value]) => key.trim() && value === true).map(([key]) => key.trim());
  return { categories: categories.length ? [...new Set(categories)].slice(0, 100) : [...defaultIssueCategories],
    instructions: typeof data?.instructions === "string" ? data.instructions.slice(0, 10_000) : "" };
}
