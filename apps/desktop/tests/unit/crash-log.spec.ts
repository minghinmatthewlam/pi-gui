import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  MAX_CRASH_LOG_BYTES,
  appendCrashLog,
  crashLogPath,
  formatCrashEntry,
} from "../../electron/platform/crash-log";

test("crash entries carry a timestamp, scope and stack", () => {
  const at = new Date("2026-12-07T10:00:00.000Z");
  const entry = formatCrashEntry("unhandledRejection", new Error("boom"), at);
  expect(entry.startsWith("[2026-12-07T10:00:00.000Z] [unhandledRejection] Error: boom")).toBe(
    true,
  );
  expect(entry).toContain("Error: boom");
  expect(entry.endsWith("\n")).toBe(true);
  expect(formatCrashEntry("scope", "plain text")).toContain("plain text");
  expect(formatCrashEntry("scope", { reason: "crashed" })).toContain('{"reason":"crashed"}');
});

test("crash log is created under userData and appends", async () => {
  const userData = await mkdtemp(join(tmpdir(), "crash-log-"));
  appendCrashLog(userData, formatCrashEntry("first", "one"));
  appendCrashLog(userData, formatCrashEntry("second", "two"));
  const content = await readFile(crashLogPath(userData), "utf8");
  expect(content).toContain("[first] one");
  expect(content).toContain("[second] two");
});

test("crash log rotates once it reaches the size cap", async () => {
  const userData = await mkdtemp(join(tmpdir(), "crash-log-rotate-"));
  const file = crashLogPath(userData);
  await appendCrashLog(userData, "seed\n");
  await writeFile(file, "x".repeat(MAX_CRASH_LOG_BYTES), "utf8");

  appendCrashLog(userData, "after rotation\n");

  expect(await readFile(`${file}.1`, "utf8")).toHaveLength(MAX_CRASH_LOG_BYTES);
  expect(await readFile(file, "utf8")).toBe("after rotation\n");
});
