import { expect, test } from "@playwright/test";
import {
  parseNvidiaSmiTemperatures,
  parseWmiTemperatureReport,
  readSystemTemperature,
  resetSystemTemperatureSampling,
  systemTemperatureSamplingRequested,
} from "../../electron/platform/system-temperature";

test("nvidia-smi output parses to the hottest plausible GPU temperature", () => {
  expect(parseNvidiaSmiTemperatures("45\n")).toBe(45);
  expect(parseNvidiaSmiTemperatures("61\n73\n")).toBe(73);
  expect(parseNvidiaSmiTemperatures(" 42.5 \r\n")).toBe(43);
});

test("nvidia-smi output without a plausible reading stays null", () => {
  expect(parseNvidiaSmiTemperatures("")).toBeNull();
  expect(parseNvidiaSmiTemperatures("[N/A]\n")).toBeNull();
  expect(parseNvidiaSmiTemperatures("No devices were detected\n")).toBeNull();
  expect(parseNvidiaSmiTemperatures("250\n")).toBeNull();
});

test("WMI report separates CPU, memory and storage sensors", () => {
  const report = parseWmiTemperatureReport(
    JSON.stringify({
      zones: [
        { name: "\\_TZ.THM0", celsius: 48.2 },
        { name: "\\_TZ.THM1", celsius: 55 },
        { name: "DIMM 0", celsius: 41.7 },
      ],
      disks: [{ device: "PhysicalDrive0", celsius: 39 }],
    }),
  );
  expect(report).toEqual({
    gpuCelsius: null,
    cpuCelsius: 55,
    ramCelsius: 42,
    ssdCelsius: 39,
  });
});

test("LibreHardwareMonitor sensors feed CPU, DIMM, storage and GPU temperatures", () => {
  const report = parseWmiTemperatureReport(
    JSON.stringify({
      zones: [],
      disks: [],
      sensors: [
        { name: "CPU Package", celsius: 61 },
        { name: "Core (Tctl)", celsius: 58 },
        { name: "DIMM 1", celsius: 44.5 },
        { name: "NVMe 1", celsius: 39 },
        { name: "GPU Core", celsius: 52 },
      ],
    }),
  );
  expect(report).toEqual({
    gpuCelsius: 52,
    cpuCelsius: 61,
    ramCelsius: 45,
    ssdCelsius: 39,
  });
});

test("WMI report drops implausible or missing sensors", () => {
  expect(
    parseWmiTemperatureReport(
      JSON.stringify({
        zones: [{ name: "\\_TZ.THM0", celsius: 300 }],
        disks: [{ device: "PhysicalDrive0", celsius: null }],
        sensors: [{ name: "CPU Package", celsius: 500 }],
      }),
    ),
  ).toEqual({ gpuCelsius: null, cpuCelsius: null, ramCelsius: null, ssdCelsius: null });
  expect(parseWmiTemperatureReport("not json")).toEqual({
    gpuCelsius: null,
    cpuCelsius: null,
    ramCelsius: null,
    ssdCelsius: null,
  });
  expect(parseWmiTemperatureReport(JSON.stringify({ zones: [], disks: [], sensors: [] }))).toEqual({
    gpuCelsius: null,
    cpuCelsius: null,
    ramCelsius: null,
    ssdCelsius: null,
  });
});

test("the status bar sample does not start the PowerShell sensor process", () => {
  // The topbar shows only the GPU chip; CPU/RAM/SSD sampling must stay opt-in.
  resetSystemTemperatureSampling();
  const sample = readSystemTemperature();
  expect(sample.cpuCelsius).toBeNull();
  expect(sample.ramCelsius).toBeNull();
  expect(sample.ssdCelsius).toBeNull();
  expect(systemTemperatureSamplingRequested().wmi).toBe(false);
  resetSystemTemperatureSampling();
});

test("CPU/RAM/SSD sampling is requested only when a caller opts in", () => {
  test.skip(process.platform !== "win32", "the PowerShell sampler is Windows-only");
  resetSystemTemperatureSampling();
  readSystemTemperature({ includeWmi: true });
  expect(systemTemperatureSamplingRequested().wmi).toBe(true);
  resetSystemTemperatureSampling();
});
