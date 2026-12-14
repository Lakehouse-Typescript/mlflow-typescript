import { isIP } from "node:net";

export type MlflowXFrameOptions = "SAMEORIGIN" | "DENY" | "NONE";

export interface MlflowNetworkSecurityOptions {
  allowedHosts?: readonly string[];
  corsAllowedOrigins?: readonly string[];
  xFrameOptions?: MlflowXFrameOptions | undefined;
  disableSecurityMiddleware?: boolean;
}

export interface NormalizedMlflowNetworkSecurityOptions {
  allowedHosts: string[];
  corsAllowedOrigins: string[];
  xFrameOptions: MlflowXFrameOptions;
  disabled: boolean;
}

const localhostHosts = ["localhost", "127.0.0.1", "[::1]", "0.0.0.0"];
const privateIpv4Hosts = ["192.168.*", "10.*", ...Array.from({ length: 16 }, (_, index) => `172.${index + 16}.*`)];
const privateIpv6Hosts = ["fc00:*", "fd00:*"];
const localhostOriginPatterns = [
  /^http:\/\/localhost(?::[0-9]+)?$/i,
  /^http:\/\/127\.0\.0\.1(?::[0-9]+)?$/i,
  /^http:\/\/\[::1\](?::[0-9]+)?$/i,
];
const localhostOriginHosts = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const stateChangingMethods = new Set(["POST", "PUT", "DELETE", "PATCH"]);
const corsMethods = ["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"];
const ipv4PrefixGlob = /^(?:[0-9]+\.)+\*(?:\.(?:[0-9]+|\*))*?(?::[0-9*]+)?$/;

export function parseSecurityList(value: string | undefined, optionName: string): string[] | undefined {
  if (value === undefined || value.trim().length === 0) return undefined;
  const values = value.split(",").map((entry) => entry.trim()).filter((entry) => entry.length > 0);
  if (values.length === 0) throw new TypeError(`${optionName} must contain at least one value.`);
  return values;
}

export function parseXFrameOptions(value: string): MlflowXFrameOptions {
  const normalized = value.trim().toUpperCase();
  if (normalized === "SAMEORIGIN" || normalized === "DENY" || normalized === "NONE") return normalized;
  throw new TypeError("xFrameOptions must be SAMEORIGIN, DENY, or NONE.");
}

export function normalizeMlflowNetworkSecurityOptions(
  options: MlflowNetworkSecurityOptions = {},
): NormalizedMlflowNetworkSecurityOptions {
  const configuredHosts = normalizeList(options.allowedHosts);
  const configuredOrigins = normalizeList(options.corsAllowedOrigins) ?? [];
  const xFrameOptions = options.xFrameOptions ?? "SAMEORIGIN";
  if (xFrameOptions !== "SAMEORIGIN" && xFrameOptions !== "DENY" && xFrameOptions !== "NONE") {
    throw new TypeError("xFrameOptions must be SAMEORIGIN, DENY, or NONE.");
  }
  return {
    allowedHosts: configuredHosts ?? defaultAllowedHosts(),
    corsAllowedOrigins: configuredOrigins,
    xFrameOptions,
    disabled: options.disableSecurityMiddleware ?? false,
  };
}

export function isHealthEndpoint(path: string): boolean {
  return path === "/health" || path === "/version";
}

export function isMlflowApiEndpoint(path: string): boolean {
  return (
    (path.startsWith("/api/") && path !== "/api/test")
    || path.startsWith("/ajax-api/")
    || path.startsWith("/gateway/")
  );
}

export function isAllowedHostHeader(allowedHosts: readonly string[], host: string | undefined): boolean {
  if (host === undefined || host.trim().length === 0) return false;
  if (allowedHosts.includes("*")) return true;

  const normalizedHost = host.toLowerCase();
  const ipHost = hostAddress(normalizedHost);
  return allowedHosts.some((patternValue) => {
    const pattern = patternValue.toLowerCase();
    const match = globMatches(normalizedHost, pattern)
      || (ipHost !== normalizedHost && globMatches(ipHost, pattern));
    if (!match) return false;
    if (ipv4PrefixGlob.test(pattern)) return isIP(hostAddress(ipHost)) === 4;
    if (privateIpv6Hosts.includes(pattern)) return !ipHost.includes("%") && isIP(hostAddress(ipHost)) === 6;
    return true;
  });
}

export function isAllowedCorsOrigin(origin: string, configuredOrigins: readonly string[]): boolean {
  if (configuredOrigins.includes("*")) return true;
  if (configuredOrigins.some((pattern) => globMatches(origin.toLowerCase(), pattern.toLowerCase()))) return true;
  return localhostOriginPatterns.some((pattern) => pattern.test(origin));
}

export function isLocalhostOrigin(origin: string): boolean {
  try {
    return localhostOriginHosts.has(new URL(origin).hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function shouldBlockCrossOriginRequest(
  path: string,
  method: string,
  origin: string | undefined,
  configuredOrigins: readonly string[],
): boolean {
  if (!isMlflowApiEndpoint(path) || origin === undefined || origin.length === 0) return false;
  if (!stateChangingMethods.has(method.toUpperCase()) || isLocalhostOrigin(origin)) return false;
  return !isAllowedCorsOrigin(origin, configuredOrigins);
}

export function corsHeadersForOrigin(
  origin: string,
  configuredOrigins: readonly string[],
): Record<string, string> | undefined {
  if (!isAllowedCorsOrigin(origin, configuredOrigins)) return undefined;
  if (configuredOrigins.includes("*")) {
    return {
      "access-control-allow-origin": "*",
      "access-control-expose-headers": "*",
    };
  }
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-credentials": "true",
    "access-control-expose-headers": "*",
    vary: "Origin",
  };
}

export function allowedCorsMethods(): readonly string[] {
  return corsMethods;
}

export function appendVaryHeader(existing: string | string[] | number | undefined, value: string): string {
  const values = (Array.isArray(existing) ? existing : [existing])
    .flatMap((entry) => typeof entry === "string" ? entry.split(",") : [])
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (values.some((entry) => entry.toLowerCase() === value.toLowerCase() || entry === "*")) {
    return values.join(", ");
  }
  values.push(value);
  return values.join(", ");
}

function normalizeList(values: readonly string[] | undefined): string[] | undefined {
  if (values === undefined) return undefined;
  const normalized = values.map((entry) => entry.trim()).filter((entry) => entry.length > 0);
  return normalized.length === 0 ? undefined : normalized;
}

function defaultAllowedHosts(): string[] {
  return [
    ...localhostHosts,
    ...localhostHosts.map((host) => `${host}:*`),
    ...privateIpv4Hosts,
    ...privateIpv6Hosts,
  ];
}

function globMatches(value: string, pattern: string): boolean {
  if (!pattern.includes("*")) return value === pattern;
  const expression = new RegExp(`^${pattern.split("*").map(escapeRegExp).join(".*")}$`, "i");
  return expression.test(value);
}

function escapeRegExp(value: string): string {
  return value.replace(/[|\\{}()[\]^$+?.]/g, "\\$&");
}

function hostAddress(host: string): string {
  if (host.startsWith("[")) {
    const closingBracket = host.indexOf("]");
    return closingBracket < 0 ? host : host.slice(1, closingBracket);
  }
  const colon = host.lastIndexOf(":");
  if (colon > 0 && host.indexOf(":") === colon && /^[0-9]+$/.test(host.slice(colon + 1))) {
    return host.slice(0, colon);
  }
  return host;
}
