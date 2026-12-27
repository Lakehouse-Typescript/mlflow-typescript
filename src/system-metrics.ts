import type { Metric } from "./types.js";

const megabyte = 1_000_000;
const maxTimerDelay = 2_147_483_647;

let systemMetricsEnabledOverride: boolean | undefined;
let systemMetricsSamplingIntervalOverride: number | undefined;
let systemMetricsSamplesBeforeLoggingOverride: number | undefined;
let systemMetricsNodeIdOverride: string | undefined;

export interface SystemMetricsMonitorOptions {
  enabled?: boolean;
  resumed: boolean;
  metricHistory: readonly Metric[];
  logMetrics: (metrics: Metric[]) => Promise<void>;
}

export interface SystemMetricsMonitor {
  stop(): Promise<void>;
}

interface SystemMetricsSettings {
  samplingIntervalSeconds: number;
  samplesBeforeLogging: number;
  nodeId?: string;
}

type MetricSample = Record<string, number>;

export function enableSystemMetricsLogging(): void {
  systemMetricsEnabledOverride = true;
}

export function disableSystemMetricsLogging(): void {
  systemMetricsEnabledOverride = false;
}

export function setSystemMetricsSamplingInterval(intervalSeconds?: number): void {
  if (intervalSeconds === undefined) {
    systemMetricsSamplingIntervalOverride = undefined;
    return;
  }
  assertPositiveFinite(intervalSeconds, "intervalSeconds");
  if (intervalSeconds * 1000 > maxTimerDelay) throw new RangeError("intervalSeconds is too large.");
  systemMetricsSamplingIntervalOverride = intervalSeconds;
}

export function setSystemMetricsSamplesBeforeLogging(samples?: number): void {
  if (samples === undefined) {
    systemMetricsSamplesBeforeLoggingOverride = undefined;
    return;
  }
  if (!Number.isSafeInteger(samples) || samples < 1) {
    throw new RangeError("samples must be a positive safe integer.");
  }
  systemMetricsSamplesBeforeLoggingOverride = samples;
}

export function setSystemMetricsNodeId(nodeId?: string): void {
  if (nodeId === undefined) {
    systemMetricsNodeIdOverride = undefined;
    return;
  }
  const normalizedNodeId = nodeId.trim();
  if (normalizedNodeId.length === 0) throw new TypeError("nodeId must not be empty.");
  systemMetricsNodeIdOverride = normalizedNodeId;
}

export async function startSystemMetricsMonitor(
  options: SystemMetricsMonitorOptions,
): Promise<SystemMetricsMonitor | undefined> {
  const enabled = options.enabled ?? systemMetricsEnabledOverride ?? parseBoolean(process.env.MLFLOW_ENABLE_SYSTEM_METRICS_LOGGING);
  if (!enabled) return undefined;

  try {
    const settings = getSystemMetricsSettings();
    let previousStep: number | undefined;
    if (options.resumed) {
      for (const metric of options.metricHistory) {
        if (!metric.key.startsWith("system/")) continue;
        const step = metric.step ?? 0;
        previousStep = previousStep === undefined ? step : Math.max(previousStep, step);
      }
    }
    const startStep = previousStep === undefined ? 0 : previousStep + 1;
    const systemInformation = await import("systeminformation");
    const monitor = new SystemMetricsSampler(systemInformation, settings, startStep, options.logMetrics);
    await monitor.start();
    return monitor;
  } catch (error) {
    warnOnce("startup", "System metrics monitoring could not start", error);
    return undefined;
  }
}

function getSystemMetricsSettings(): SystemMetricsSettings {
  const samplingIntervalSeconds = systemMetricsSamplingIntervalOverride
    ?? parsePositiveNumber(process.env.MLFLOW_SYSTEM_METRICS_SAMPLING_INTERVAL)
    ?? 10;
  const samplesBeforeLogging = systemMetricsSamplesBeforeLoggingOverride
    ?? parsePositiveInteger(process.env.MLFLOW_SYSTEM_METRICS_SAMPLES_BEFORE_LOGGING)
    ?? 1;
  const environmentNodeId = process.env.MLFLOW_SYSTEM_METRICS_NODE_ID?.trim();
  const nodeId = systemMetricsNodeIdOverride ?? (environmentNodeId || undefined);
  if (samplingIntervalSeconds * 1000 > maxTimerDelay) throw new RangeError("System metrics sampling interval is too large.");
  return { samplingIntervalSeconds, samplesBeforeLogging, ...(nodeId === undefined ? {} : { nodeId }) };
}

class SystemMetricsSampler implements SystemMetricsMonitor {
  private readonly samples = new Map<string, number[]>();
  private sampleCount = 0;
  private step: number;
  private timer: NodeJS.Timeout | undefined;
  private pendingTick: Promise<void> | undefined;
  private networkBaseline: { receive: number; transmit: number } | undefined;
  private stopped = false;
  private disabled = false;
  private readonly warnedSources = new Set<string>();

  constructor(
    private readonly systemInformation: typeof import("systeminformation"),
    private readonly settings: SystemMetricsSettings,
    startStep: number,
    private readonly logMetrics: (metrics: Metric[]) => Promise<void>,
  ) {
    this.step = startStep;
  }

  async start(): Promise<void> {
    await this.collectSample();
    this.timer = setInterval(() => {
      if (this.pendingTick !== undefined || this.stopped || this.disabled) return;
      this.pendingTick = this.tick()
        .catch((error: unknown) => {
          this.disabled = true;
          if (this.timer !== undefined) clearInterval(this.timer);
          warnOnce("sampling", "System metrics sampling stopped", error);
        })
        .finally(() => {
          this.pendingTick = undefined;
        });
    }, this.settings.samplingIntervalSeconds * 1000);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer !== undefined) clearInterval(this.timer);
    try {
      await this.pendingTick;
      if (!this.disabled) await this.collectSample();
      await this.flush();
    } catch (error) {
      this.disabled = true;
      warnOnce("shutdown", "System metrics monitoring could not stop cleanly", error);
    }
  }

  private async tick(): Promise<void> {
    if (this.sampleCount >= this.settings.samplesBeforeLogging) await this.flush();
    if (!this.stopped && !this.disabled) await this.collectSample();
  }

  private async collectSample(): Promise<void> {
    const [cpu, memory, filesystems, networks, gpus] = await Promise.allSettled([
      this.systemInformation.cpuCurrentLoad(),
      this.systemInformation.mem(),
      this.systemInformation.fsSize(),
      this.systemInformation.networkStats("*"),
      this.systemInformation.gpu(),
    ]);
    const metrics: MetricSample = {};

    if (cpu.status === "fulfilled" && Number.isFinite(cpu.value.currentLoad)) {
      metrics.cpu_utilization_percentage = roundOneDecimal(cpu.value.currentLoad);
    } else if (cpu.status === "rejected") {
      this.warnSource("cpu", "CPU metrics could not be sampled", cpu.reason);
    }

    if (memory.status === "fulfilled" && memory.value.total > 0) {
      metrics.system_memory_usage_megabytes = roundOneDecimal(memory.value.used / megabyte);
      metrics.system_memory_usage_percentage = roundOneDecimal((memory.value.used / memory.value.total) * 100);
    } else if (memory.status === "rejected") {
      this.warnSource("memory", "Memory metrics could not be sampled", memory.reason);
    }

    if (filesystems.status === "fulfilled") {
      const disk = selectRootFilesystem(filesystems.value);
      if (disk !== undefined && disk.size > 0) {
        metrics.disk_usage_percentage = roundOneDecimal(disk.use);
        metrics.disk_usage_megabytes = roundOneDecimal(disk.used / megabyte);
        metrics.disk_available_megabytes = roundOneDecimal(disk.available / megabyte);
      }
    } else {
      this.warnSource("disk", "Disk metrics could not be sampled", filesystems.reason);
    }

    if (networks.status === "fulfilled") {
      const totals = networks.value.reduce((total, network) => ({
        receive: total.receive + network.rx_bytes,
        transmit: total.transmit + network.tx_bytes,
      }), { receive: 0, transmit: 0 });
      this.networkBaseline ??= totals;
      metrics.network_receive_megabytes = roundOneDecimal(Math.max(0, totals.receive - this.networkBaseline.receive) / megabyte);
      metrics.network_transmit_megabytes = roundOneDecimal(Math.max(0, totals.transmit - this.networkBaseline.transmit) / megabyte);
    } else {
      this.warnSource("network", "Network metrics could not be sampled", networks.reason);
    }

    if (gpus.status === "fulfilled") {
      for (const [index, gpu] of gpus.value.entries()) {
        const prefix = `gpu_${index}_`;
        if (isFiniteNumber(gpu.memoryUsed)) {
          metrics[`${prefix}memory_usage_megabytes`] = roundOneDecimal(gpu.memoryUsed * 1_048_576 / megabyte);
        }
        if (isFiniteNumber(gpu.memoryUsed) && isFiniteNumber(gpu.memoryTotal) && gpu.memoryTotal > 0) {
          metrics[`${prefix}memory_usage_percentage`] = roundOneDecimal((gpu.memoryUsed / gpu.memoryTotal) * 100);
        }
        if (isFiniteNumber(gpu.utilizationGpu)) metrics[`${prefix}utilization_percentage`] = roundOneDecimal(gpu.utilizationGpu);
        if (isFiniteNumber(gpu.powerDraw)) metrics[`${prefix}power_usage_watts`] = roundOneDecimal(gpu.powerDraw);
        if (isFiniteNumber(gpu.powerDraw) && isFiniteNumber(gpu.powerLimit) && gpu.powerLimit > 0) {
          metrics[`${prefix}power_usage_percentage`] = roundOneDecimal((gpu.powerDraw / gpu.powerLimit) * 100);
        }
      }
    } else {
      this.warnSource("gpu", "GPU metrics could not be sampled", gpus.reason);
    }

    for (const [key, value] of Object.entries(metrics)) {
      const values = this.samples.get(key) ?? [];
      values.push(value);
      this.samples.set(key, values);
    }
    if (Object.keys(metrics).length > 0) this.sampleCount += 1;
  }

  private async flush(): Promise<void> {
    if (this.sampleCount === 0 || this.samples.size === 0 || this.disabled) return;
    const prefix = `system/${this.settings.nodeId === undefined ? "" : `${this.settings.nodeId}/`}`;
    const timestamp = Date.now();
    const metrics: Metric[] = [...this.samples.entries()].map(([key, values]) => ({
      key: `${prefix}${key}`,
      value: key.startsWith("network_") ? values.at(-1)! : roundOneDecimal(values.reduce((sum, value) => sum + value, 0) / values.length),
      timestamp,
      step: this.step,
    }));
    this.samples.clear();
    this.sampleCount = 0;
    try {
      await this.logMetrics(metrics);
      this.step += 1;
    } catch (error) {
      this.disabled = true;
      if (this.timer !== undefined) clearInterval(this.timer);
      warnOnce("logging", "System metrics could not be logged", error);
    }
  }

  private warnSource(source: string, message: string, error: unknown): void {
    if (this.warnedSources.has(source)) return;
    this.warnedSources.add(source);
    warnOnce(source, message, error);
  }
}

function selectRootFilesystem(filesystems: Awaited<ReturnType<typeof import("systeminformation")["fsSize"]>>):
  Awaited<ReturnType<typeof import("systeminformation")["fsSize"]>>[number] | undefined {
  const normalizedCwd = process.cwd().replaceAll("\\", "/");
  if (process.platform === "win32") {
    const cwdDrive = normalizedCwd.slice(0, 2).toLowerCase();
    return filesystems.find((filesystem) => filesystem.mount.replaceAll("\\", "/").slice(0, 2).toLowerCase() === cwdDrive)
      ?? filesystems[0];
  }
  return filesystems.find((filesystem) => filesystem.mount === "/")
    ?? filesystems.find((filesystem) => {
      const mount = filesystem.mount.replace(/\/$/, "");
      return normalizedCwd === mount || normalizedCwd.startsWith(`${mount}/`);
    })
    ?? filesystems[0];
}

function parseBoolean(value: string | undefined): boolean {
  return value !== undefined && ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

function parsePositiveNumber(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : undefined;
}

function parsePositiveInteger(value: string | undefined): number | undefined {
  const number = parsePositiveNumber(value);
  return number !== undefined && Number.isSafeInteger(number) ? number : undefined;
}

function assertPositiveFinite(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${name} must be a positive finite number.`);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function roundOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

function warnOnce(source: string, message: string, error: unknown): void {
  const details = error instanceof Error ? error.message : String(error);
  console.warn(`[mlflow-typescript] ${message} (${source}): ${details}`);
}
