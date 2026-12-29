import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { statSync } from "node:fs";
import path from "node:path";

export interface BuildFileInfo {
  readonly path: string;
  readonly mtimeMs: number;
}

export interface BuildStateInput {
  readonly isPackaged: boolean;
  readonly execPath: string;
  /** Development entry (the `out/main` bundle Electron was started with). */
  readonly entryPath?: string;
  /** Electron's `process.resourcesPath`; only used when the app is packaged. */
  readonly resourcesPath?: string;
  readonly processStartedAt: number;
  readonly now: number;
  readonly statFile: (file: string) => { readonly mtimeMs: number } | undefined;
}

export interface BuildStateReport {
  readonly mode: "development" | "packaged" | "unknown";
  readonly executable: string;
  readonly bundle?: BuildFileInfo;
  readonly processStartedAt: number;
  /** True when the bundle on disk is newer than this process: a restart is required. */
  readonly restartRequired?: boolean;
  readonly text: string;
}

function iso(milliseconds: number): string {
  return new Date(milliseconds).toISOString();
}

/**
 * Which build is actually serving this chat. An edit plus a build prove nothing about the
 * running process, so completion claims about desktop/UI work start here.
 */
export function describeBuildState(input: BuildStateInput): BuildStateReport {
  const mode: BuildStateReport["mode"] = input.isPackaged
    ? "packaged"
    : input.entryPath
      ? "development"
      : "unknown";
  const bundlePath =
    mode === "packaged"
      ? input.resourcesPath && path.join(input.resourcesPath, "app.asar")
      : mode === "development"
        ? input.entryPath
        : undefined;
  const stat = bundlePath ? input.statFile(bundlePath) : undefined;
  const bundle = bundlePath && stat ? { path: bundlePath, mtimeMs: stat.mtimeMs } : undefined;
  const restartRequired =
    bundle === undefined ? undefined : bundle.mtimeMs > input.processStartedAt;
  const lines = [
    `Build serving this chat: ${mode}.`,
    `Executable: ${input.execPath}`,
    bundle
      ? `Bundle: ${bundle.path} (built ${iso(bundle.mtimeMs)})`
      : `Bundle: unknown${bundlePath ? ` (${bundlePath} is missing)` : ""}`,
    `Process started: ${iso(input.processStartedAt)}`,
    restartRequired === undefined
      ? "Restart required: unknown."
      : restartRequired
        ? "Restart required: yes. The bundle on disk is newer than this process; the running app does not include it."
        : "Restart required: no. The running process already includes the newest bundle on disk.",
    "This reports the process behind this chat only; other pi-gui instances may run different builds.",
    "Unknown: whether source files changed after the bundle was built.",
  ];
  return {
    mode,
    executable: input.execPath,
    ...(bundle ? { bundle } : {}),
    processStartedAt: input.processStartedAt,
    ...(restartRequired === undefined ? {} : { restartRequired }),
    text: lines.join("\n"),
  };
}

function isDefaultApp(): boolean {
  return (process as NodeJS.Process & { defaultApp?: boolean }).defaultApp === true;
}

/**
 * Electron dev runs as `electron .`, so argv[1] is the app folder, not the main script.
 * The main module knows the real entry; argv[1] is only a fallback when it is a file.
 */
export function pickDevEntry(
  argv1: string | undefined,
  mainModulePath: string | undefined,
  isFile: (file: string) => boolean,
): string | undefined {
  if (mainModulePath && isFile(mainModulePath)) return mainModulePath;
  if (!argv1) return undefined;
  const resolved = path.resolve(argv1);
  return isFile(resolved) ? resolved : undefined;
}

function detectIsPackaged(): boolean {
  if (!process.versions.electron) return false;
  // Electron sets defaultApp only when started with a script path (`electron .`).
  return !isDefaultApp();
}

export const buildStateTool: ToolDefinition = {
  name: "build_state",
  label: "Build state",
  defaultActive: true,
  description:
    "Which build serves this chat (dev bundle or packaged), build time and process start. Call before claiming a desktop/UI change is done; a build does not prove the running app changed.",
  parameters: {
    type: "object",
    properties: {},
  },
  async execute() {
    const now = Date.now();
    const electron = Boolean(process.versions.electron);
    const isPackaged = detectIsPackaged();
    const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    const mainModule = (process as NodeJS.Process & { mainModule?: { filename?: string } })
      .mainModule;
    const entryPath =
      electron && isDefaultApp()
        ? pickDevEntry(process.argv[1], mainModule?.filename, (file) => {
            try {
              return statSync(file).isFile();
            } catch {
              return false;
            }
          })
        : undefined;
    const report = describeBuildState({
      isPackaged,
      execPath: process.execPath,
      ...(entryPath ? { entryPath } : {}),
      ...(isPackaged && resourcesPath ? { resourcesPath } : {}),
      processStartedAt: now - process.uptime() * 1000,
      now,
      statFile: (file) => {
        try {
          const stat = statSync(file);
          return stat.isFile() ? { mtimeMs: stat.mtimeMs } : undefined;
        } catch {
          return undefined;
        }
      },
    });
    return {
      content: [{ type: "text" as const, text: report.text }],
      details: {
        mode: report.mode,
        executable: report.executable,
        ...(report.bundle ? { bundle: report.bundle } : {}),
        processStartedAt: report.processStartedAt,
        ...(report.restartRequired === undefined
          ? {}
          : { restartRequired: report.restartRequired }),
      },
    };
  },
};
