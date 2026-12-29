import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { SystemTemperatureSample } from "../../contracts/ipc";

/*
 * Best-effort hardware temperatures for the status bar.
 *
 * Performance contract: reads never block IPC. Every call returns the newest
 * cached sample; background samplers refresh it on their own cadence.
 * - NVIDIA GPUs: one short-lived `nvidia-smi` query, throttled to 2s.
 * - CPU/RAM/SSD: one long-lived PowerShell process that reads ACPI thermal
 *   zones and storage reliability counters, throttled to 5s. Spawning
 *   PowerShell per read would cost more than the sensors themselves.
 * Sensors that report nothing plausible stay null and the UI shows an em-dash.
 */

const GPU_INTERVAL_MS = 2_000;
const WMI_INTERVAL_MS = 5_000;
const WMI_IDLE_TIMEOUT_MS = 15_000;
const RETRY_AFTER_MS = 30_000;
const MAX_PLAUSIBLE_CELSIUS = 120;

const EMPTY_SAMPLE: SystemTemperatureSample = {
  gpuCelsius: null,
  cpuCelsius: null,
  ramCelsius: null,
  ssdCelsius: null,
};

function plausibleCelsius(value: number): number | null {
  if (!Number.isFinite(value) || value < 0 || value > MAX_PLAUSIBLE_CELSIUS) return null;
  return Math.round(value);
}

export function parseNvidiaSmiTemperatures(stdout: string): number | null {
  const values: number[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const match = line.trim().match(/^(\d+(?:\.\d+)?)/);
    if (!match) continue;
    const celsius = plausibleCelsius(Number(match[1]));
    if (celsius !== null) values.push(celsius);
  }
  return values.length === 0 ? null : Math.max(...values);
}

export interface WmiTemperatureReport {
  readonly gpuCelsius: number | null;
  readonly cpuCelsius: number | null;
  readonly ramCelsius: number | null;
  readonly ssdCelsius: number | null;
}

const EMPTY_WMI_REPORT: WmiTemperatureReport = {
  gpuCelsius: null,
  cpuCelsius: null,
  ramCelsius: null,
  ssdCelsius: null,
};

interface ThermalZoneEntry {
  readonly name?: string;
  readonly celsius?: number;
}

interface StorageEntry {
  readonly device?: string;
  readonly celsius?: number | null;
}

interface HardwareSensorEntry {
  readonly name?: string;
  readonly celsius?: number | null;
}

/** LibreHardwareMonitor exposes CPU, DIMM, NVMe and GPU temperatures through WMI. */
function sensorCategory(name: string): keyof Omit<WmiTemperatureReport, never> | undefined {
  if (/dimm|memory/i.test(name)) return "ramCelsius";
  if (/storage|nvme|ssd|drive|hdd/i.test(name)) return "ssdCelsius";
  if (/gpu/i.test(name)) return "gpuCelsius";
  if (/cpu package|cpu temperature|core \((?:max|average)|ccd|tctl|package/i.test(name))
    return "cpuCelsius";
  return undefined;
}

export function parseWmiTemperatureReport(json: string): WmiTemperatureReport {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return EMPTY_WMI_REPORT;
  }
  if (!parsed || typeof parsed !== "object") return EMPTY_WMI_REPORT;
  const report = parsed as { zones?: unknown; disks?: unknown; sensors?: unknown };
  const zones: ThermalZoneEntry[] = Array.isArray(report.zones)
    ? (report.zones as ThermalZoneEntry[])
    : [];
  const disks: StorageEntry[] = Array.isArray(report.disks) ? (report.disks as StorageEntry[]) : [];
  const sensors: HardwareSensorEntry[] = Array.isArray(report.sensors)
    ? (report.sensors as HardwareSensorEntry[])
    : [];
  const hottest = (current: number | null, value: number | null): number | null =>
    value === null ? current : current === null ? value : Math.max(current, value);
  const collected = { ...EMPTY_WMI_REPORT } as Record<string, number | null>;
  for (const sensor of sensors) {
    if (typeof sensor?.name !== "string") continue;
    const category = sensorCategory(sensor.name);
    if (!category || typeof sensor.celsius !== "number") continue;
    collected[category] = hottest(collected[category] ?? null, plausibleCelsius(sensor.celsius));
  }
  let cpu: number | null = collected.cpuCelsius ?? null;
  let ram: number | null = collected.ramCelsius ?? null;
  for (const zone of zones) {
    if (typeof zone?.celsius !== "number") continue;
    const celsius = plausibleCelsius(zone.celsius);
    if (celsius === null) continue;
    if (/dimm|memory/i.test(zone.name ?? "")) {
      ram = ram === null ? celsius : Math.max(ram, celsius);
    } else {
      cpu = cpu === null ? celsius : Math.max(cpu, celsius);
    }
  }
  let ssd: number | null = collected.ssdCelsius ?? null;
  for (const disk of disks) {
    if (typeof disk?.celsius !== "number") continue;
    const celsius = plausibleCelsius(disk.celsius);
    if (celsius !== null) ssd = ssd === null ? celsius : Math.max(ssd, celsius);
  }
  return {
    gpuCelsius: collected.gpuCelsius ?? null,
    cpuCelsius: cpu,
    ramCelsius: ram,
    ssdCelsius: ssd,
  };
}

// Compile once per sampler. Each newline on stdin produces one JSON report.
const wmiScript = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
while ($null -ne [Console]::ReadLine()) {
    $zones = @(Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature | ForEach-Object {
        [pscustomobject]@{ name = $_.InstanceName; celsius = [math]::Round(($_.CurrentTemperature / 10) - 273.15, 1) }
    })
    $disks = @(Get-PhysicalDisk | Get-StorageReliabilityCounter | ForEach-Object {
        [pscustomobject]@{ device = $_.DeviceId; celsius = $_.Temperature }
    })
    # ACPI is unsupported on many boards and the storage counters need elevation; a running
    # LibreHardwareMonitor supplies CPU, DIMM, NVMe and GPU temperatures through its own WMI class.
    $sensors = @(Get-CimInstance -Namespace root/LibreHardwareMonitor -ClassName Sensor | Where-Object {
        $_.SensorType -eq 'Temperature'
    } | ForEach-Object {
        [pscustomobject]@{ name = $_.Name; celsius = $_.Value }
    })
    [Console]::WriteLine(@{ zones = $zones; disks = $disks; sensors = $sensors } | ConvertTo-Json -Compress -Depth 4)
}
`;

interface WmiSampler {
  readonly process: ChildProcessWithoutNullStreams;
  idle?: ReturnType<typeof setTimeout>;
  pending: boolean;
  report?: WmiTemperatureReport;
}

let wmiSampler: WmiSampler | undefined;
let wmiRetryAfter = 0;
let wmiSample: WmiTemperatureReport | undefined;
let lastWmiTriggerAt = 0;

let gpuSample: number | null = null;
let gpuUnavailable = false;
let gpuRetryAfter = 0;
let lastGpuTriggerAt = 0;

function startWmiSampler(): WmiSampler {
  const powershell = join(
    process.env.SystemRoot ?? "C:/Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const child = spawn(
    powershell,
    [
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(wmiScript, "utf16le").toString("base64"),
    ],
    { windowsHide: true, stdio: "pipe" },
  );
  const active: WmiSampler = { process: child, pending: false };
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    active.report = parseWmiTemperatureReport(line);
    wmiSample = active.report;
    active.pending = false;
  });
  child.stderr.resume();
  child.stdin.on("error", () => undefined);
  child.on("error", () => undefined);
  child.once("close", () => {
    clearTimeout(active.idle);
    lines.close();
    if (wmiSampler === active) {
      wmiSampler = undefined;
      wmiRetryAfter = Date.now() + RETRY_AFTER_MS;
    }
  });
  return active;
}

function triggerWmiSample(now: number): void {
  if (process.platform !== "win32" || now < wmiRetryAfter) return;
  if (now - lastWmiTriggerAt < WMI_INTERVAL_MS) return;
  const active = (wmiSampler ??= startWmiSampler());
  lastWmiTriggerAt = now;
  clearTimeout(active.idle);
  active.idle = setTimeout(() => {
    if (wmiSampler === active) {
      wmiSampler = undefined;
      active.process.kill();
    }
  }, WMI_IDLE_TIMEOUT_MS);
  active.idle.unref();
  if (!active.pending && active.process.stdin.writable) {
    active.pending = true;
    active.process.stdin.write("\n");
  }
}

function triggerGpuSample(now: number): void {
  if (gpuUnavailable || now < gpuRetryAfter) return;
  if (now - lastGpuTriggerAt < GPU_INTERVAL_MS) return;
  lastGpuTriggerAt = now;
  execFile(
    "nvidia-smi",
    ["--query-gpu=temperature.gpu", "--format=csv,noheader,nounits"],
    { windowsHide: true, timeout: 5_000 },
    (error, stdout) => {
      if (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT") {
          gpuUnavailable = true;
        } else {
          gpuRetryAfter = Date.now() + RETRY_AFTER_MS;
        }
        return;
      }
      const parsed = parseNvidiaSmiTemperatures(stdout);
      if (parsed !== null) gpuSample = parsed;
    },
  );
}

/**
 * Newest cached sample; starts background samplers on first use. Never blocks:
 * the first call may legitimately return nulls while sensors warm up.
 */
export interface SystemTemperatureOptions {
  /**
   * CPU/RAM/SSD need a long-lived PowerShell sampler. The status bar shows only the GPU chip, so
   * the answer given to the renderer must not start that process unless a caller really needs it.
   */
  readonly includeWmi?: boolean;
}

/**
 * Newest cached sample; starts background samplers on first use. Never blocks:
 * the first call may legitimately return nulls while sensors warm up.
 */
export function readSystemTemperature(
  options: SystemTemperatureOptions = {},
): SystemTemperatureSample {
  const now = Date.now();
  triggerGpuSample(now);
  const includeWmi = options.includeWmi === true;
  if (includeWmi) triggerWmiSample(now);
  return {
    gpuCelsius: gpuSample ?? (includeWmi ? (wmiSample?.gpuCelsius ?? null) : null),
    cpuCelsius: includeWmi ? (wmiSample?.cpuCelsius ?? null) : null,
    ramCelsius: includeWmi ? (wmiSample?.ramCelsius ?? null) : null,
    ssdCelsius: includeWmi ? (wmiSample?.ssdCelsius ?? null) : null,
  };
}

/** Test/diagnostic hook: whether the PowerShell sampler was asked to sample since the last reset. */
export function systemTemperatureSamplingRequested(): { readonly wmi: boolean } {
  return { wmi: lastWmiTriggerAt > 0 };
}

export function resetSystemTemperatureSampling(): void {
  clearTimeout(wmiSampler?.idle);
  wmiSampler?.process.kill();
  wmiSampler = undefined;
  wmiSample = undefined;
  wmiRetryAfter = 0;
  gpuSample = null;
  gpuUnavailable = false;
  gpuRetryAfter = 0;
  lastGpuTriggerAt = 0;
  lastWmiTriggerAt = 0;
}
