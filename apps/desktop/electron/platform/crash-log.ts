import { app, dialog } from "electron";
import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";

const LOG_DIRECTORY = "logs";
const LOG_FILE = "main.log";
const ROTATED_LOG_FILE = "main.log.1";

export const MAX_CRASH_LOG_BYTES = 5 * 1024 * 1024;

export function crashLogPath(userDataDir: string): string {
  return path.join(userDataDir, LOG_DIRECTORY, LOG_FILE);
}

function describeError(value: unknown): string {
  if (value instanceof Error) {
    return `${value.name}: ${value.message}\n${value.stack ?? ""}`.trimEnd();
  }
  if (typeof value === "string") {
    return value;
  }
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

export function formatCrashEntry(scope: string, value: unknown, at = new Date()): string {
  return `[${at.toISOString()}] [${scope}] ${describeError(value)}\n`;
}

function rotateCrashLog(file: string): void {
  let size = 0;
  try {
    size = statSync(file).size;
  } catch {
    return; // No log yet: the first append creates it.
  }
  if (size < MAX_CRASH_LOG_BYTES) {
    return;
  }
  const rotated = `${file}.1`;
  try {
    rmSync(rotated, { force: true });
    renameSync(file, rotated);
  } catch {
    // Keep appending to the oversized file rather than dropping the entry.
  }
}

export function appendCrashLog(userDataDir: string, entry: string): void {
  try {
    const file = crashLogPath(userDataDir);
    mkdirSync(path.dirname(file), { recursive: true });
    rotateCrashLog(file);
    appendFileSync(file, entry.endsWith("\n") ? entry : `${entry}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
  } catch {
    // Diagnostics must never turn one failure into two.
  }
}

let installed = false;

/**
 * Records main-process failures that Electron otherwise swallows: rejected promises and
 * crashed renderer/utility processes. An uncaught exception keeps its visible failure (a
 * listener replaces Electron's default dialog) and leaves a bounded log behind.
 */
export function installCrashLogging(userDataDir: string): void {
  if (installed) {
    return;
  }
  installed = true;

  process.on("unhandledRejection", (reason) => {
    appendCrashLog(userDataDir, formatCrashEntry("unhandledRejection", reason));
  });

  process.on("uncaughtException", (error) => {
    appendCrashLog(userDataDir, formatCrashEntry("uncaughtException", error));
    if (app.isReady()) {
      const summary = describeError(error).split("\n")[0] ?? "Unexpected error";
      dialog.showErrorBox(
        "Pi GUI stopped after an unexpected error",
        `${summary}\n\nA diagnostic log was written to:\n${crashLogPath(userDataDir)}`,
      );
    }
    app.exit(1);
  });

  app.on("render-process-gone", (_event, contents, details) => {
    appendCrashLog(
      userDataDir,
      formatCrashEntry("render-process-gone", {
        webContentsId: contents.id,
        reason: details.reason,
        exitCode: details.exitCode,
      }),
    );
  });

  app.on("child-process-gone", (_event, details) => {
    appendCrashLog(
      userDataDir,
      formatCrashEntry("child-process-gone", {
        type: details.type,
        reason: details.reason,
        exitCode: details.exitCode,
      }),
    );
  });
}
