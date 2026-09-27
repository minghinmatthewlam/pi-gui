import { execFile, spawn, type ChildProcess } from "node:child_process";
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, delimiter, dirname, extname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { deflateSync } from "node:zlib";
import { expect, type Page } from "@playwright/test";
import { _electron as electron, type ElectronApplication } from "playwright";
import type { SessionDriverEvent, SessionRef } from "@pi-gui/session-driver";
import type { PiDesktopApi } from "../../src/ipc";
import type {
  DesktopAppState,
  NewThreadEnvironment,
  SelectedTranscriptRecord,
  SessionRecord,
  WorkspaceRecord,
} from "../../src/desktop-state";

const desktopDir = resolve(__dirname, "..", "..");
const packagedReleaseDir = join(desktopDir, "release");
const nativeClipboardImagePath = resolve(
  __dirname,
  "..",
  "..",
  "..",
  "website",
  "public",
  "og.png",
);
const execFileAsync = promisify(execFile);
const require = createRequire(__filename);
const electronExecutablePath = require("electron") as string;
const REAL_AUTH_ENV_VAR = "PI_APP_REAL_AUTH";
const REAL_AUTH_SOURCE_DIR_ENV_VAR = "PI_APP_REAL_AUTH_SOURCE_DIR";
const REQUIRED_REAL_AUTH_FILES = ["auth.json"] as const;
const OPTIONAL_REAL_AUTH_FILES = ["settings.json", "models.json"] as const;
// Provider auth env vars the pi runtime honors that do NOT end in `_API_KEY`
// (see the runtime's `Environment Variables` help block). Every `*_API_KEY`
// var is scrubbed dynamically below, so this only needs the exceptions.
const NON_API_KEY_PROVIDER_ENV_VARS = [
  "ANTHROPIC_OAUTH_TOKEN",
  "AWS_PROFILE",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_BEARER_TOKEN_BEDROCK",
  "CLOUDFLARE_ACCOUNT_ID",
  "CLOUDFLARE_GATEWAY_ID",
] as const;

// Any ambient provider credential connects a provider in the isolated runtime,
// which silently poisons "no providers connected" assertions on developer
// machines that export keys the hardcoded list happened to miss. Scrub the full
// class instead: every `*_API_KEY` var plus the documented non-suffixed ones.
function isProviderAuthEnvVar(key: string): boolean {
  return (
    key.endsWith("_API_KEY") || (NON_API_KEY_PROVIDER_ENV_VARS as readonly string[]).includes(key)
  );
}
export const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7ZfXQAAAAASUVORK5CYII=";

export type PiAppWindow = Window & { piApp?: PiDesktopApi };
export type DesktopTestMode = "foreground" | "background";
const desktopModifierKey = process.platform === "darwin" ? "Meta" : "Control";

export interface DesktopHarness {
  electronApp: ElectronApplication;
  firstWindow(): Promise<Page>;
  focusWindow(): Promise<void>;
  close(): Promise<void>;
}

export interface LaunchDesktopOptions {
  readonly initialWorkspaces?: readonly string[];
  readonly notificationLogPath?: string;
  readonly testMode?: DesktopTestMode;
  readonly agentDir?: string;
  readonly realAuthSourceDir?: string;
  readonly enabledModels?: readonly string[];
  readonly scrubProviderEnv?: boolean;
  readonly envOverrides?: Readonly<Record<string, string | undefined>>;
  readonly inheritParentEnv?: boolean;
  readonly recordVideoDir?: string;
  readonly recordVideoSize?: { readonly width: number; readonly height: number };
}

export interface SeedAgentDirOptions {
  readonly withOpenAiAuth?: boolean;
  readonly withDefaultModel?: boolean;
  readonly enabledModels?: readonly string[];
}

export interface RealAuthConfig {
  readonly enabled: boolean;
  readonly sourceDir?: string;
  readonly skipReason?: string;
}

export function getRealAuthConfig(): RealAuthConfig {
  if (process.env[REAL_AUTH_ENV_VAR] !== "1") {
    return {
      enabled: false,
      skipReason: `Set ${REAL_AUTH_ENV_VAR}=1 and ${REAL_AUTH_SOURCE_DIR_ENV_VAR}=/absolute/path/to/agent to run this spec.`,
    };
  }

  const sourceDir = process.env[REAL_AUTH_SOURCE_DIR_ENV_VAR]?.trim();
  if (!sourceDir) {
    return {
      enabled: false,
      skipReason: `Set ${REAL_AUTH_SOURCE_DIR_ENV_VAR}=/absolute/path/to/agent when ${REAL_AUTH_ENV_VAR}=1.`,
    };
  }

  return {
    enabled: true,
    sourceDir: resolve(sourceDir),
  };
}

function isWorkspacePaths(
  options: readonly string[] | LaunchDesktopOptions,
): options is readonly string[] {
  return Array.isArray(options);
}

function normalizeLaunchOptions(
  options: readonly string[] | LaunchDesktopOptions,
): LaunchDesktopOptions {
  return isWorkspacePaths(options) ? { initialWorkspaces: options } : options;
}

export async function launchDesktop(
  userDataDir: string,
  options: readonly string[] | LaunchDesktopOptions = [],
): Promise<DesktopHarness> {
  const normalized = normalizeLaunchOptions(options);
  const agentDir = await prepareAgentDir(userDataDir, normalized);
  const env = buildDesktopLaunchEnv(userDataDir, agentDir, normalized);
  const electronApp = await electron.launch({
    args: [desktopDir],
    cwd: desktopDir,
    env,
    ...(normalized.recordVideoDir
      ? {
          recordVideo: {
            dir: normalized.recordVideoDir,
            ...(normalized.recordVideoSize ? { size: normalized.recordVideoSize } : {}),
          },
        }
      : {}),
  });

  return createDesktopHarness(electronApp);
}

export async function spawnDesktopProcess(
  userDataDir: string,
  options: readonly string[] | LaunchDesktopOptions = [],
): Promise<ChildProcess> {
  const normalized = normalizeLaunchOptions(options);
  const agentDir = await prepareAgentDir(userDataDir, normalized);
  const env = buildDesktopLaunchEnv(userDataDir, agentDir, normalized);
  return spawn(electronExecutablePath, [desktopDir], {
    cwd: desktopDir,
    env,
    stdio: "ignore",
  });
}

export async function launchPackagedDesktop(
  userDataDir: string,
  options: readonly string[] | LaunchDesktopOptions = [],
): Promise<DesktopHarness> {
  const normalized = normalizeLaunchOptions(options);
  const agentDir = await prepareAgentDir(userDataDir, normalized);
  const env = buildDesktopLaunchEnv(userDataDir, agentDir, normalized);
  const releaseDir = resolvePackagedReleaseDir(process.env.PI_APP_TEST_RELEASE_DIR);
  const executablePath = await resolvePackagedAppExecutable(releaseDir);
  return launchDesktopExecutable(executablePath, env);
}

export async function launchDesktopByExecutable(
  executablePath: string,
  userDataDir: string,
  options: readonly string[] | LaunchDesktopOptions = [],
): Promise<DesktopHarness> {
  const normalized = normalizeLaunchOptions(options);
  const agentDir = await prepareAgentDir(userDataDir, normalized);
  const env = buildDesktopLaunchEnv(userDataDir, agentDir, normalized);
  return launchDesktopExecutable(executablePath, env);
}

async function launchDesktopExecutable(
  executablePath: string,
  env: NodeJS.ProcessEnv,
): Promise<DesktopHarness> {
  const electronApp = await electron.launch({
    executablePath,
    args: [],
    cwd: dirname(executablePath),
    env,
  });

  return createDesktopHarness(electronApp);
}

function createDesktopHarness(electronApp: ElectronApplication): DesktopHarness {
  let page: Page | undefined;

  async function getWindow(): Promise<Page> {
    if (!page) {
      page = await electronApp.firstWindow();
      await page.waitForLoadState("domcontentloaded");
      await page.waitForFunction(() => Boolean(globalThis.window.piApp), undefined, {
        timeout: 15_000,
      });
    }
    return page;
  }

  return {
    electronApp,
    firstWindow: () => getWindow(),
    focusWindow: async () => {
      await electronApp.evaluate(({ BrowserWindow, app }) => {
        const window = BrowserWindow.getAllWindows()[0];
        window?.restore();
        window?.show();
        app.focus({ steal: true });
        window?.focus();
      });
      if (process.platform === "darwin") {
        await focusElectronAppProcess(electronApp);
      }
      await electronApp.evaluate(({ BrowserWindow, app }) => {
        const window = BrowserWindow.getAllWindows()[0];
        app.focus({ steal: true });
        window?.focus();
      });
      const appPage = await getWindow();
      await appPage.bringToFront();
      await expect
        .poll(
          async () => {
            const nativeFocused = await electronApp.evaluate(({ BrowserWindow }) => {
              const window = BrowserWindow.getAllWindows()[0];
              return window?.isFocused() ?? false;
            });
            if (nativeFocused) {
              return true;
            }
            return appPage.evaluate(() => document.hasFocus());
          },
          { timeout: 5_000 },
        )
        .toBe(true);
    },
    close: async () => {
      await electronApp.close();
    },
  };
}

async function focusElectronAppProcess(electronApp: ElectronApplication): Promise<void> {
  const pid = await electronApp.evaluate(() => process.pid);
  try {
    await execFileAsync(
      "osascript",
      [
        "-e",
        `tell application "System Events"
          set targetProcess to first application process whose unix id is ${pid}
          set frontmost of targetProcess to true
          return name of targetProcess
        end tell`,
      ],
      { timeout: 5_000 },
    );
  } catch {
    // Fall back to Electron/Playwright focus APIs when System Events access is unavailable.
  }
}

function buildDesktopLaunchEnv(
  userDataDir: string,
  agentDir: string,
  options: LaunchDesktopOptions,
): NodeJS.ProcessEnv {
  const baseEnv = options.inheritParentEnv === false ? {} : process.env;
  const env = {
    ...baseEnv,
    PI_APP_USER_DATA_DIR: userDataDir,
    PI_APP_INITIAL_WORKSPACES: (options.initialWorkspaces ?? []).join(delimiter),
    PI_APP_TEST_MODE: options.testMode ?? process.env.PI_APP_TEST_MODE ?? "foreground",
    // Pin the language for the test harness. The specs assert English copy, so a
    // developer whose own OS locale is zh-CN would otherwise see every text
    // locator fail. A spec that exercises the zh-CN lane overrides this through
    // `envOverrides`.
    PI_APP_LOCALE: process.env.PI_APP_LOCALE ?? "en",
    PI_CODING_AGENT_DIR: agentDir,
    ...(options.notificationLogPath
      ? { PI_APP_NOTIFICATION_LOG_PATH: options.notificationLogPath }
      : {}),
    PI_APP_OPEN_DEVTOOLS: "0",
    ...(options.envOverrides ?? {}),
  };
  for (const [key, value] of Object.entries(options.envOverrides ?? {})) {
    if (value === undefined) {
      delete env[key];
    }
  }

  if (options.scrubProviderEnv || options.realAuthSourceDir) {
    for (const key of Object.keys(env)) {
      if (isProviderAuthEnvVar(key)) {
        delete env[key];
      }
    }
  }

  return env;
}

function resolvePackagedReleaseDir(rawPath: string | undefined): string | undefined {
  const trimmed = rawPath?.trim();
  if (!trimmed) {
    return undefined;
  }
  return resolve(desktopDir, trimmed);
}

async function prepareAgentDir(
  userDataDir: string,
  options: LaunchDesktopOptions,
): Promise<string> {
  if (options.agentDir && options.realAuthSourceDir) {
    throw new Error(
      "Pass either agentDir or realAuthSourceDir to the desktop launch helper, not both.",
    );
  }

  if (options.agentDir) {
    return options.agentDir;
  }

  const agentDir = join(userDataDir, "agent");
  if (options.realAuthSourceDir) {
    await seedAgentDirFromRealAuth(agentDir, options.realAuthSourceDir);
    await writeAgentEnabledModels(agentDir, options.enabledModels);
    return agentDir;
  }

  await seedAgentDir(agentDir, { enabledModels: options.enabledModels });
  return agentDir;
}

async function seedAgentDirFromRealAuth(agentDir: string, sourceDir: string): Promise<void> {
  const resolvedSourceDir = resolve(sourceDir);
  await mkdir(agentDir, { recursive: true });

  for (const fileName of REQUIRED_REAL_AUTH_FILES) {
    await copyAgentFile(resolvedSourceDir, agentDir, fileName, true);
  }

  for (const fileName of OPTIONAL_REAL_AUTH_FILES) {
    await copyAgentFile(resolvedSourceDir, agentDir, fileName, false);
  }
}

async function copyAgentFile(
  sourceDir: string,
  targetDir: string,
  fileName: string,
  required: boolean,
): Promise<void> {
  const sourcePath = join(sourceDir, fileName);
  try {
    await copyFile(sourcePath, join(targetDir, fileName));
  } catch (error) {
    if (required && isMissingPathError(error)) {
      throw new Error(
        `Real-auth source dir is missing required file ${fileName}: ${sourcePath}. ` +
          `Set ${REAL_AUTH_SOURCE_DIR_ENV_VAR} to an agent dir with the full provider state.`,
      );
    }

    if (!required && isMissingPathError(error)) {
      return;
    }

    throw error;
  }
}

async function writeAgentEnabledModels(
  agentDir: string,
  enabledModels: readonly string[] | undefined,
): Promise<void> {
  if (!enabledModels) {
    return;
  }

  const settingsPath = join(agentDir, "settings.json");
  const existingSettings = await readJsonObject(settingsPath);
  const firstModel = enabledModels[0];
  const defaultSelection = firstModel ? splitModelPattern(firstModel) : undefined;
  await writeFile(
    settingsPath,
    `${JSON.stringify(
      {
        ...existingSettings,
        ...(defaultSelection
          ? {
              defaultProvider: defaultSelection.provider,
              defaultModel: defaultSelection.modelId,
            }
          : {}),
        enabledModels: [...enabledModels],
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

async function readJsonObject(filePath: string): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(filePath, "utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? Object.fromEntries(Object.entries(parsed))
      : {};
  } catch (error) {
    if (isMissingPathError(error)) {
      return {};
    }
    throw error;
  }
}

function splitModelPattern(pattern: string): { provider: string; modelId: string } | undefined {
  const separatorIndex = pattern.indexOf("/");
  if (separatorIndex <= 0 || separatorIndex >= pattern.length - 1) {
    return undefined;
  }
  return {
    provider: pattern.slice(0, separatorIndex),
    modelId: pattern.slice(separatorIndex + 1),
  };
}

export async function resolvePackagedAppBundle(releaseDir = packagedReleaseDir): Promise<string> {
  let appBundles: string[];
  try {
    appBundles = await findAppBundles(releaseDir);
  } catch (error) {
    if (isMissingPathError(error)) {
      throw new Error(
        `Packaged release directory not found: ${releaseDir}. Run pnpm --filter @pi-gui/desktop run package:dir first.`,
      );
    }
    throw error;
  }

  const appBundle =
    appBundles.find((candidate) => basename(candidate) === "pi-gui.app") ?? appBundles[0];
  if (!appBundle) {
    throw new Error(
      `No .app bundle found under ${releaseDir}. Run pnpm --filter @pi-gui/desktop run package:dir first.`,
    );
  }

  return appBundle;
}

export async function resolvePackagedAppExecutable(
  releaseDir = packagedReleaseDir,
): Promise<string> {
  return resolveAppBundleExecutable(await resolvePackagedAppBundle(releaseDir));
}

export async function resolveAppBundleExecutable(appBundle: string): Promise<string> {
  const macOsDir = join(appBundle, "Contents", "MacOS");
  const entries = await readdir(macOsDir, { withFileTypes: true });
  const expectedExecutableName = basename(appBundle, ".app");
  const executableEntry =
    entries.find((entry) => entry.isFile() && entry.name === expectedExecutableName) ??
    entries.find((entry) => entry.isFile());

  if (!executableEntry) {
    throw new Error(`No packaged executable found under ${macOsDir}.`);
  }

  return join(macOsDir, executableEntry.name);
}

export async function resolvePackagedReleaseZip(releaseDir = packagedReleaseDir): Promise<string> {
  const entries = await readdir(releaseDir, { withFileTypes: true });
  const zipEntry =
    entries.find((entry) => entry.isFile() && entry.name.endsWith("-arm64.zip")) ??
    entries.find((entry) => entry.isFile() && entry.name.endsWith("-mac.zip")) ??
    entries.find((entry) => entry.isFile() && entry.name.endsWith(".zip"));

  if (!zipEntry) {
    throw new Error(
      `No packaged macOS release zip found under ${releaseDir}. Run pnpm --filter @pi-gui/desktop run package first.`,
    );
  }

  return join(releaseDir, zipEntry.name);
}

export async function extractPackagedReleaseZipAppBundle(
  releaseDir = packagedReleaseDir,
  appName = "pi-gui 2.app",
): Promise<string> {
  const zipPath = await resolvePackagedReleaseZip(releaseDir);
  return extractAppBundleFromReleaseZip(zipPath, appName);
}

export async function extractAppBundleFromReleaseZip(
  zipPath: string,
  appName = "pi-gui 2.app",
): Promise<string> {
  const extractionDir = await mkdtemp(join(tmpdir(), "pi-gui-release-zip-"));
  await execFileAsync("ditto", ["-x", "-k", zipPath, extractionDir]);

  const extractedAppBundle = await resolvePackagedAppBundle(extractionDir);
  const renamedBundle = join(extractionDir, appName);

  if (extractedAppBundle !== renamedBundle) {
    try {
      await rename(extractedAppBundle, renamedBundle);
    } catch (error) {
      if (
        typeof error !== "object" ||
        error === null ||
        !("code" in error) ||
        error.code !== "EXDEV"
      ) {
        throw error;
      }

      await cp(extractedAppBundle, renamedBundle, { recursive: true });
    }
  }

  return realpath(renamedBundle);
}

export async function copyAppBundle(
  sourceAppBundle: string,
  targetAppBundle: string,
): Promise<void> {
  await execFileAsync("ditto", [sourceAppBundle, targetAppBundle]);
}

async function findAppBundles(rootDir: string): Promise<string[]> {
  const entries = await readdir(rootDir, { withFileTypes: true });
  const bundles: string[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }

    const fullPath = join(rootDir, entry.name);
    if (entry.name.endsWith(".app")) {
      bundles.push(fullPath);
      continue;
    }

    bundles.push(...(await findAppBundles(fullPath)));
  }

  return bundles;
}

function isMissingPathError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

export async function makeUserDataDir(prefix = "pi-gui-user-data-"): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

export async function seedAgentDir(
  agentDir: string,
  options: SeedAgentDirOptions = {},
): Promise<void> {
  const {
    withOpenAiAuth = true,
    withDefaultModel = true,
    enabledModels = ["openai/gpt-5", "openai/gpt-4o"],
  } = options;
  await mkdir(agentDir, { recursive: true });
  await writeFile(
    join(agentDir, "auth.json"),
    `${JSON.stringify(
      withOpenAiAuth
        ? {
            openai: { type: "api_key", key: "test-openai-key" },
          }
        : {},
      null,
      2,
    )}\n`,
    "utf8",
  );
  await writeFile(
    join(agentDir, "settings.json"),
    `${JSON.stringify(
      {
        ...(withDefaultModel ? { defaultProvider: "openai", defaultModel: "gpt-5" } : {}),
        defaultThinkingLevel: "medium",
        enabledModels,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

export async function seedBranchedTreeSessionFixture(
  agentDir: string,
  workspacePath: string,
): Promise<{
  readonly sessionId: string;
  readonly title: "Tree fixture session";
}> {
  const { SessionManager } = (await import("@earendil-works/pi-coding-agent")) as {
    SessionManager: {
      create(cwd: string): {
        appendMessage(message: {
          role: "user" | "assistant";
          content: string;
          timestamp: number;
        }): string;
        appendModelChange(provider: string, modelId: string): string;
        appendSessionInfo(name: string): string;
        appendThinkingLevelChange(thinkingLevel: string): string;
        branch(entryId: string): void;
        getSessionId(): string;
      };
    };
  };

  return withAgentDirEnv(agentDir, async () => {
    const sessionManager = SessionManager.create(workspacePath);
    let timestamp = Date.now();
    const nextTimestamp = () => {
      timestamp += 1_000;
      return timestamp;
    };
    const appendUser = (content: string) =>
      sessionManager.appendMessage({
        role: "user",
        content,
        timestamp: nextTimestamp(),
      });
    const appendAssistant = (content: string) =>
      sessionManager.appendMessage({
        role: "assistant",
        content,
        timestamp: nextTimestamp(),
      });

    sessionManager.appendModelChange("openai", "gpt-5.4");
    sessionManager.appendThinkingLevelChange("high");
    appendUser("Root question");
    const rootAnswerId = appendAssistant("Root answer");
    appendUser("Branch alpha");
    appendAssistant("Alpha answer");

    sessionManager.branch(rootAnswerId);
    appendUser("Branch beta");
    const betaAnswerId = appendAssistant("Beta answer");
    appendUser("Beta detail one");
    appendAssistant("Beta detail answer one");
    appendUser("Beta detail two");
    appendAssistant("Beta detail answer two");
    for (let index = 3; index <= 40; index += 1) {
      appendUser(`Beta detail ${index}`);
      appendAssistant(`Beta detail answer ${index}`);
    }

    sessionManager.branch(betaAnswerId);
    sessionManager.appendSessionInfo("Tree fixture session");

    return {
      sessionId: sessionManager.getSessionId(),
      title: "Tree fixture session",
    };
  });
}

export async function seedExternalLinkSessionFixture(
  agentDir: string,
  workspacePath: string,
): Promise<{
  readonly sessionId: string;
  readonly title: "External link fixture session";
}> {
  const { SessionManager } = (await import("@earendil-works/pi-coding-agent")) as {
    SessionManager: {
      create(cwd: string): {
        appendMessage(message: {
          role: "user" | "assistant";
          content: string;
          timestamp: number;
        }): string;
        appendSessionInfo(name: string): string;
        getSessionId(): string;
      };
    };
  };

  return withAgentDirEnv(agentDir, async () => {
    const sessionManager = SessionManager.create(workspacePath);
    let timestamp = Date.now();
    const nextTimestamp = () => {
      timestamp += 1_000;
      return timestamp;
    };

    sessionManager.appendMessage({
      role: "user",
      content: "Show me the related issue.",
      timestamp: nextTimestamp(),
    });
    sessionManager.appendMessage({
      role: "assistant",
      content:
        "Track this in [GitHub issue](https://github.com/minghinmatthewlam/pi-gui/issues/20). Ignore [email fallback](mailto:test@example.com).",
      timestamp: nextTimestamp(),
    });
    sessionManager.appendSessionInfo("External link fixture session");

    return {
      sessionId: sessionManager.getSessionId(),
      title: "External link fixture session",
    };
  });
}

/**
 * Leave one pi session behind for `workspacePath` in `agentDir`, the way the pi
 * CLI does, so the sidebar's pi-history discovery section can offer a folder
 * that was never opened in the app.
 */
export async function seedPiHistorySession(agentDir: string, workspacePath: string): Promise<void> {
  const { SessionManager } = (await import("@earendil-works/pi-coding-agent")) as {
    SessionManager: {
      create(cwd: string): {
        appendMessage(message: {
          role: "user" | "assistant";
          content: string;
          timestamp: number;
        }): string;
      };
    };
  };

  await withAgentDirEnv(agentDir, async () => {
    const sessionManager = SessionManager.create(workspacePath);
    sessionManager.appendMessage({
      role: "user",
      content: "pi history fixture",
      timestamp: Date.now(),
    });
  });
}

export async function seedToolResultTreeSessionFixture(
  agentDir: string,
  workspacePath: string,
): Promise<{
  readonly sessionId: string;
  readonly title: "Tree tool fixture session";
}> {
  const { SessionManager } = (await import("@earendil-works/pi-coding-agent")) as {
    SessionManager: {
      create(cwd: string): {
        appendMessage(message: Record<string, unknown>): string;
        appendSessionInfo(name: string): string;
        getSessionId(): string;
      };
    };
  };

  return withAgentDirEnv(agentDir, async () => {
    const sessionManager = SessionManager.create(workspacePath);
    let timestamp = Date.now();
    const nextTimestamp = () => {
      timestamp += 1_000;
      return timestamp;
    };

    sessionManager.appendMessage({
      role: "user",
      content: "Inspect README",
      timestamp: nextTimestamp(),
    });

    sessionManager.appendMessage({
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "read-readme-call",
          name: "read",
          arguments: {
            path: join(workspacePath, "README.md"),
            offset: 1,
            limit: 20,
          },
        },
      ],
      api: "openai-responses",
      provider: "openai",
      model: "gpt-5.4",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          total: 0,
        },
      },
      stopReason: "toolUse",
      timestamp: nextTimestamp(),
    });

    sessionManager.appendMessage({
      role: "toolResult",
      toolCallId: "read-readme-call",
      toolName: "read",
      content: [{ type: "text", text: "# tree-command-workspace" }],
      isError: false,
      timestamp: nextTimestamp(),
    });

    sessionManager.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: "README inspected." }],
      api: "openai-responses",
      provider: "openai",
      model: "gpt-5.4",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          total: 0,
        },
      },
      stopReason: "stop",
      timestamp: nextTimestamp(),
    });

    sessionManager.appendSessionInfo("Tree tool fixture session");

    return {
      sessionId: sessionManager.getSessionId(),
      title: "Tree tool fixture session",
    };
  });
}

export async function seedForkSessionFixture(
  agentDir: string,
  workspacePath: string,
): Promise<{
  readonly sessionId: string;
  readonly title: "Fork fixture session";
}> {
  const { SessionManager } = (await import("@earendil-works/pi-coding-agent")) as {
    SessionManager: {
      create(cwd: string): {
        appendMessage(message: {
          role: "user" | "assistant";
          content: string;
          timestamp: number;
        }): string;
        appendModelChange(provider: string, modelId: string): string;
        appendSessionInfo(name: string): string;
        appendThinkingLevelChange(thinkingLevel: string): string;
        getSessionId(): string;
      };
    };
  };

  return withAgentDirEnv(agentDir, async () => {
    const sessionManager = SessionManager.create(workspacePath);
    let timestamp = Date.now();
    const nextTimestamp = () => {
      timestamp += 1_000;
      return timestamp;
    };
    const appendUser = (content: string) =>
      sessionManager.appendMessage({ role: "user", content, timestamp: nextTimestamp() });
    const appendAssistant = (content: string) =>
      sessionManager.appendMessage({ role: "assistant", content, timestamp: nextTimestamp() });

    sessionManager.appendModelChange("openai", "gpt-5.4");
    sessionManager.appendThinkingLevelChange("high");
    appendUser("First fork question");
    appendAssistant("First fork answer");
    appendUser("Second fork question");
    appendAssistant("Second fork answer");
    appendUser("Third fork question");
    appendAssistant("Third fork answer");

    sessionManager.appendSessionInfo("Fork fixture session");

    return {
      sessionId: sessionManager.getSessionId(),
      title: "Fork fixture session",
    };
  });
}

async function withAgentDirEnv<T>(agentDir: string, action: () => Promise<T>): Promise<T> {
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  try {
    return await action();
  } finally {
    if (previousAgentDir === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    }
  }
}

export async function makeWorkspace(name: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "pi-gui-workspace-"));
  const workspacePath = join(root, name);
  await mkdir(workspacePath, { recursive: true });
  await writeFile(join(workspacePath, "README.md"), `# ${name}\n`, "utf8");
  return realpath(workspacePath);
}

export async function makeGitWorkspace(name: string): Promise<string> {
  const workspacePath = await makeWorkspace(name);
  await initGitRepo(workspacePath);
  await commitAllInGitRepo(workspacePath, "init");
  return workspacePath;
}

export async function writeProjectExtension(
  workspacePath: string,
  fileName: string,
  source: string,
): Promise<string> {
  const extensionsDir = join(workspacePath, ".pi", "extensions");
  await mkdir(extensionsDir, { recursive: true });
  const extensionPath = join(extensionsDir, fileName);
  await writeFile(extensionPath, source, "utf8");
  return extensionPath;
}

export async function initGitRepo(workspacePath: string): Promise<void> {
  await execFileAsync("git", ["init", "-b", "main"], { cwd: workspacePath });
  await execFileAsync("git", ["config", "user.name", "Pi App Tests"], { cwd: workspacePath });
  await execFileAsync("git", ["config", "user.email", "pi-gui-tests@example.com"], {
    cwd: workspacePath,
  });
}

export async function commitAllInGitRepo(workspacePath: string, message: string): Promise<void> {
  await execFileAsync("git", ["add", "-A"], { cwd: workspacePath });
  await execFileAsync("git", ["commit", "-m", message], { cwd: workspacePath });
}

export async function writeTinyPng(filePath: string): Promise<void> {
  await writeFile(filePath, Buffer.from(TINY_PNG_BASE64, "base64"));
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE: readonly number[] = Array.from({ length: 256 }, (_unused, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeAndData = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(typeAndData), 0);
  return Buffer.concat([length, typeAndData, checksum]);
}

/**
 * Writes a real, decodable PNG that is deliberately too big to cache as-is.
 *
 * The pixels are deterministic but high-frequency noise quantised to 6 bits per
 * channel: deflate cannot do anything with that, so the file lands well over the
 * 10 MB background limit, while WebP still has enough structure to compress it
 * below the limit — exactly the shape the compression prompt is built for.
 */
export async function writeLargeNoisePng(
  filePath: string,
  width: number,
  height: number,
): Promise<void> {
  const rowBytes = width * 3 + 1;
  const raw = Buffer.alloc(rowBytes * height);
  let seed = 0x2545f491;
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowBytes;
    // Filter type 0 keeps the row bytes untouched, so noise stays noise.
    raw[rowStart] = 0;
    for (let x = 0; x < width * 3; x += 3) {
      const offset = rowStart + 1 + x;
      for (let channel = 0; channel < 3; channel += 1) {
        seed ^= seed << 13;
        seed >>>= 0;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        seed >>>= 0;
        raw[offset + channel] = (seed >>> 16) & 0xfc;
      }
    }
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // colour type: truecolour
  // Bytes 10-12 stay zero: deflate compression, adaptive filtering, no interlace.
  const idat = deflateSync(raw, { level: 1 });

  await writeFile(
    filePath,
    Buffer.concat([
      PNG_SIGNATURE,
      pngChunk("IHDR", header),
      pngChunk("IDAT", idat),
      pngChunk("IEND", Buffer.alloc(0)),
    ]),
  );
}

export async function writeTextFile(filePath: string, contents: string): Promise<void> {
  await writeFile(filePath, contents, "utf8");
}

export function desktopShortcut(keyChord: string): string {
  return `${desktopModifierKey}+${keyChord}`;
}

export async function pasteTinyPngViaClipboard(
  harness: DesktopHarness,
  window: Page,
  composerTestId = "composer",
): Promise<void> {
  const composer = window.getByTestId(composerTestId);
  await composer.click();
  await expect(composer).toBeFocused();
  await harness.electronApp.evaluate(({ clipboard, nativeImage }, imagePath) => {
    clipboard.writeImage(nativeImage.createFromPath(imagePath));
  }, nativeClipboardImagePath);
  await composer.press(desktopShortcut("V"));
  await expect(window.locator(".composer-attachment")).toBeVisible();
}

export async function pasteTinyPngFromClipboardFiles(
  window: Page,
  fileName = "screenshot.png",
  composerTestId = "composer",
): Promise<void> {
  await dispatchTinyPngPaste(window, fileName, composerTestId, "files");
}

export async function pasteTinyPng(
  window: Page,
  fileName = "screenshot.png",
  composerTestId = "composer",
): Promise<void> {
  await dispatchTinyPngPaste(window, fileName, composerTestId, "data-transfer");
}

export async function dragFilesOverComposer(
  window: Page,
  filePaths: readonly string[],
  composerSurfaceTestId = "composer-surface",
): Promise<void> {
  const files = await Promise.all(filePaths.map(loadComposerDragFile));
  await dispatchComposerDragEvent(window, "dragenter", files, composerSurfaceTestId);
  await dispatchComposerDragEvent(window, "dragover", files, composerSurfaceTestId);
}

export async function dropFilesOnComposer(
  window: Page,
  filePaths: readonly string[],
  composerSurfaceTestId = "composer-surface",
): Promise<void> {
  const files = await Promise.all(filePaths.map(loadComposerDragFile));
  await dispatchComposerDragEvent(window, "drop", files, composerSurfaceTestId);
}

async function dispatchTinyPngPaste(
  window: Page,
  fileName: string,
  composerTestId: string,
  mode: "files" | "data-transfer",
): Promise<void> {
  await window.evaluate(
    ({ encodedPng, name, testId, clipboardMode }) => {
      const composer = document.querySelector<HTMLTextAreaElement>(`[data-testid='${testId}']`);
      if (!composer) {
        throw new Error(`Composer was unavailable for test id: ${testId}`);
      }

      const bytes = Uint8Array.from(atob(encodedPng), (char) => char.charCodeAt(0));
      const file = new File([bytes], name, { type: "image/png" });
      const event = new Event("paste", { bubbles: true, cancelable: true });
      const clipboardData =
        clipboardMode === "files"
          ? {
              items: [],
              files: [file],
              types: ["Files"],
            }
          : (() => {
              const transfer = new DataTransfer();
              transfer.items.add(file);
              return transfer;
            })();

      Object.defineProperty(event, "clipboardData", {
        configurable: true,
        value: clipboardData,
      });

      composer.focus();
      composer.dispatchEvent(event);
    },
    { encodedPng: TINY_PNG_BASE64, name: fileName, testId: composerTestId, clipboardMode: mode },
  );
}

async function dispatchComposerDragEvent(
  window: Page,
  eventType: "dragenter" | "dragover" | "drop",
  files: readonly {
    readonly encoded: string;
    readonly mimeType: string;
    readonly name: string;
    readonly path: string;
  }[],
  composerSurfaceTestId: string,
): Promise<void> {
  await window.evaluate(
    ({ eventName, entries, surfaceTestId }) => {
      const surface = document.querySelector<HTMLElement>(`[data-testid='${surfaceTestId}']`);
      if (!surface) {
        throw new Error(`Composer surface was unavailable for test id: ${surfaceTestId}`);
      }

      const transfer = new DataTransfer();
      for (const entry of entries) {
        const bytes = Uint8Array.from(atob(entry.encoded), (char) => char.charCodeAt(0));
        const file = new File([bytes], entry.name, { type: entry.mimeType });
        Object.defineProperty(file, "path", {
          configurable: true,
          value: entry.path,
        });
        transfer.items.add(file);
      }

      const event = new Event(eventName, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", {
        configurable: true,
        value: transfer,
      });
      surface.dispatchEvent(event);
    },
    { eventName: eventType, entries: files, surfaceTestId: composerSurfaceTestId },
  );
}

async function loadComposerDragFile(filePath: string): Promise<{
  readonly encoded: string;
  readonly mimeType: string;
  readonly name: string;
  readonly path: string;
}> {
  const buffer = await readFile(filePath);
  return {
    encoded: buffer.toString("base64"),
    mimeType: mimeTypeForTestFile(filePath),
    name: basename(filePath),
    path: filePath,
  };
}

function mimeTypeForTestFile(filePath: string): string {
  switch (extname(filePath).toLowerCase()) {
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".gif":
      return "image/gif";
    case ".webp":
      return "image/webp";
    case ".txt":
    case ".md":
      return "text/plain";
    case ".json":
      return "application/json";
    default:
      return "application/octet-stream";
  }
}

export async function stubNextOpenDialogResult(
  harness: DesktopHarness,
  result: { readonly canceled: boolean; readonly filePaths: readonly string[] },
): Promise<void> {
  await harness.electronApp.evaluate(({ dialog }, nextResult) => {
    const original = dialog.showOpenDialog;
    (globalThis as { __PI_TEST_OPEN_DIALOG_COUNT?: number }).__PI_TEST_OPEN_DIALOG_COUNT = 0;
    dialog.showOpenDialog = async (...args: Parameters<typeof dialog.showOpenDialog>) => {
      dialog.showOpenDialog = original;
      const globals = globalThis as { __PI_TEST_OPEN_DIALOG_COUNT?: number };
      globals.__PI_TEST_OPEN_DIALOG_COUNT = (globals.__PI_TEST_OPEN_DIALOG_COUNT ?? 0) + 1;
      return { canceled: nextResult.canceled, filePaths: [...nextResult.filePaths] };
    };
  }, result);
}

export async function stubNextOpenDialog(
  harness: DesktopHarness,
  filePaths: readonly string[],
): Promise<void> {
  await stubNextOpenDialogResult(harness, { canceled: false, filePaths });
}

export async function getOpenDialogInvocationCount(harness: DesktopHarness): Promise<number> {
  return harness.electronApp.evaluate(() => {
    return (
      (globalThis as { __PI_TEST_OPEN_DIALOG_COUNT?: number }).__PI_TEST_OPEN_DIALOG_COUNT ?? 0
    );
  });
}

export async function triggerNativeOpenFolderShortcut(harness: DesktopHarness): Promise<void> {
  await harness.electronApp.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.webContents.sendInputEvent({
      type: "keyDown",
      keyCode: "o",
      modifiers: ["meta"],
    });
  });
}

export async function getApplicationMenuItemInfo(
  harness: DesktopHarness,
  menuItemId: string,
): Promise<{ id: string; label: string; accelerator: string; parentLabel: string | null } | null> {
  return harness.electronApp.evaluate(({ Menu }, targetId) => {
    const menu = Menu.getApplicationMenu();
    if (!menu) {
      return null;
    }

    const stack = menu.items.map((item) => ({ item, parentLabel: item.label ?? null }));
    while (stack.length > 0) {
      const entry = stack.shift();
      if (!entry) {
        continue;
      }
      const { item, parentLabel } = entry;
      if (item.id === targetId) {
        return {
          id: item.id,
          label: item.label,
          accelerator: item.accelerator ? String(item.accelerator) : "",
          parentLabel,
        };
      }
      for (const child of item.submenu?.items ?? []) {
        stack.push({ item: child, parentLabel: item.label || parentLabel });
      }
    }

    return null;
  }, menuItemId);
}

export async function triggerApplicationMenuItem(
  harness: DesktopHarness,
  menuItemId: string,
): Promise<boolean> {
  return harness.electronApp.evaluate(({ BrowserWindow, Menu }, targetId) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(targetId);
    if (!item?.click) {
      return false;
    }
    Reflect.apply(item.click, item, [item, BrowserWindow.getFocusedWindow() ?? undefined, {}]);
    return true;
  }, menuItemId);
}

/** Resizes the Electron window and waits for the renderer to observe it. */
export async function setElectronWindowSize(
  harness: DesktopHarness,
  window: Page,
  width: number,
  height: number,
): Promise<void> {
  const didSetSize = await harness.electronApp.evaluate(
    ({ BrowserWindow }, size) => {
      const appWindow = BrowserWindow.getAllWindows()[0];
      if (!appWindow) {
        return false;
      }
      appWindow.setBounds({ x: 40, y: 40, width: size.width, height: size.height });
      return true;
    },
    { width, height },
  );
  expect(didSetSize).toBe(true);
  await expect
    .poll(() =>
      window.evaluate(() => ({
        height: globalThis.window.innerHeight,
        width: globalThis.window.innerWidth,
      })),
    )
    .toEqual({ height, width });
}

export async function getDesktopState(window: Page): Promise<DesktopAppState> {
  const state = await window.evaluate(() => {
    const app = globalThis.window.piApp;
    if (!app) {
      throw new Error("piApp IPC bridge is unavailable");
    }
    return app.getState();
  });

  if (!state) {
    throw new Error("Desktop state was unavailable");
  }

  return state;
}

export async function getSelectedTranscript(
  window: Page,
): Promise<SelectedTranscriptRecord | null> {
  return window.evaluate(async () => {
    const app = globalThis.window.piApp;
    if (!app) {
      throw new Error("piApp IPC bridge is unavailable");
    }
    return app.getSelectedTranscript();
  });
}

export async function waitForSelectedSessionReady(
  window: Page,
  target: {
    readonly sessionId: string;
    readonly workspaceId?: string;
  },
  timeout = 15_000,
): Promise<void> {
  let expectedComposerDraft = "";
  let expectedTitle = "";

  await expect
    .poll(
      async () => {
        const [state, selectedTranscript] = await Promise.all([
          getDesktopState(window),
          getSelectedTranscript(window),
        ]);
        const workspace = state.workspaces.find(
          (entry) =>
            (!target.workspaceId || entry.id === target.workspaceId) &&
            entry.sessions.some((session) => session.id === target.sessionId),
        );
        const session = workspace?.sessions.find((entry) => entry.id === target.sessionId);
        if (
          !workspace ||
          !session ||
          !state.runtimeByWorkspace[workspace.id] ||
          state.selectedWorkspaceId !== workspace.id ||
          state.selectedSessionId !== session.id ||
          selectedTranscript?.workspaceId !== workspace.id ||
          selectedTranscript.sessionId !== session.id
        ) {
          return false;
        }
        expectedComposerDraft = state.composerDraft;
        expectedTitle = session.title;
        return true;
      },
      {
        intervals: [50, 100, 250, 500],
        message: `wait for selected session ${target.sessionId} to finish hydrating`,
        timeout,
      },
    )
    .toBe(true);

  await expect(window.locator(".topbar__session")).toHaveText(expectedTitle, { timeout });
  await expect(window.getByTestId("transcript-skeleton")).toHaveCount(0, { timeout });
  await expect(window.getByTestId("composer")).toHaveValue(expectedComposerDraft, { timeout });

  let previousLayout = "";
  await expect
    .poll(
      async () => {
        const layout = await window.evaluate(() => {
          const composer = document.querySelector<HTMLElement>('[data-testid="composer-surface"]');
          const timeline = document.querySelector<HTMLElement>('[data-testid="timeline-pane"]');
          if (!composer || !timeline) {
            return "";
          }
          return [
            composer.getBoundingClientRect().height,
            timeline.getBoundingClientRect().height,
            timeline.clientHeight,
            timeline.scrollHeight,
          ].join(":");
        });
        const stable = Boolean(layout) && layout === previousLayout;
        previousLayout = layout;
        return stable;
      },
      {
        intervals: [50, 100, 250],
        message: `wait for selected session ${target.sessionId} layout to settle`,
        timeout,
      },
    )
    .toBe(true);
}

export interface TimelineScrollMetrics {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly remainingFromBottom: number;
}

export async function getTimelineScrollMetrics(window: Page): Promise<TimelineScrollMetrics> {
  return window.evaluate(() => {
    const pane = document.querySelector<HTMLDivElement>("[data-testid='timeline-pane']");
    if (!pane) {
      throw new Error("Timeline pane was unavailable");
    }

    return {
      scrollTop: pane.scrollTop,
      scrollHeight: pane.scrollHeight,
      clientHeight: pane.clientHeight,
      remainingFromBottom: pane.scrollHeight - pane.scrollTop - pane.clientHeight,
    };
  });
}

export async function jumpTimelineToBottom(window: Page): Promise<void> {
  await window.evaluate(() => {
    const pane = document.querySelector<HTMLDivElement>("[data-testid='timeline-pane']");
    if (!pane) {
      throw new Error("Timeline pane was unavailable");
    }
    pane.scrollTop = pane.scrollHeight;
    pane.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
}

export async function scrollTimelineAwayFromBottom(window: Page, pixels = 160): Promise<void> {
  const minimumRemainingFromBottom = Math.min(500, Math.max(1, pixels * 0.5));
  await expect
    .poll(async () =>
      window.evaluate(
        async ({ distance, minimumRemaining }) => {
          const pane = document.querySelector<HTMLDivElement>("[data-testid='timeline-pane']");
          if (!pane) {
            throw new Error("Timeline pane was unavailable");
          }

          const maxScrollTop = pane.scrollHeight - pane.clientHeight;
          if (maxScrollTop <= minimumRemaining) {
            return maxScrollTop;
          }

          pane.dispatchEvent(
            new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -distance }),
          );
          pane.scrollTop = Math.max(0, maxScrollTop - distance);
          pane.dispatchEvent(new Event("scroll", { bubbles: true }));
          await new Promise<void>((resolve) => {
            globalThis.window.requestAnimationFrame(() => {
              globalThis.window.requestAnimationFrame(() => resolve());
            });
          });
          return pane.scrollHeight - pane.scrollTop - pane.clientHeight;
        },
        { distance: pixels, minimumRemaining: minimumRemainingFromBottom },
      ),
    )
    .toBeGreaterThan(minimumRemainingFromBottom);
}

export interface OrchestrationRuntimeToolTestInput {
  readonly toolName: string;
  readonly toolCallId?: string;
  readonly sessionRef: SessionRef;
  readonly params: unknown;
}

export interface OrchestrationRuntimeToolTestResult {
  readonly content: readonly { readonly type: string; readonly text?: string }[];
  readonly details?: Readonly<Record<string, unknown>>;
}

export async function runOrchestrationRuntimeTool(
  harness: DesktopHarness,
  input: OrchestrationRuntimeToolTestInput,
): Promise<OrchestrationRuntimeToolTestResult> {
  await harness.firstWindow();
  return harness.electronApp.evaluate(async (_, payload) => {
    const hooks = (
      globalThis as {
        __PI_APP_TEST_HOOKS?: {
          runOrchestrationRuntimeTool?: (
            input: OrchestrationRuntimeToolTestInput,
          ) => Promise<OrchestrationRuntimeToolTestResult>;
        };
      }
    ).__PI_APP_TEST_HOOKS;
    if (!hooks?.runOrchestrationRuntimeTool) {
      throw new Error("Orchestration runtime-tool hook is unavailable");
    }
    return hooks.runOrchestrationRuntimeTool(payload);
  }, input);
}

export async function emitTestSessionEvent(
  harness: DesktopHarness,
  event: SessionDriverEvent,
): Promise<void> {
  await harness.electronApp.evaluate(async (_, payload) => {
    const hooks = (
      globalThis as {
        __PI_APP_TEST_HOOKS?: { emitSessionEvent?: (event: SessionDriverEvent) => Promise<void> };
      }
    ).__PI_APP_TEST_HOOKS;
    if (!hooks?.emitSessionEvent) {
      throw new Error("Test session-event hook is unavailable");
    }
    await hooks.emitSessionEvent(payload);
  }, event);
}

/**
 * Deterministically drive the main-process window-activation path (the same one
 * the real `focus` event fires), so a test can assert the focus reconcile without
 * depending on flaky native focus stealing.
 */
export async function triggerWindowActivation(harness: DesktopHarness): Promise<void> {
  await harness.electronApp.evaluate(async () => {
    const hooks = (
      globalThis as {
        __PI_APP_TEST_HOOKS?: { handleWindowActivation?: () => void };
      }
    ).__PI_APP_TEST_HOOKS;
    if (!hooks?.handleWindowActivation) {
      throw new Error("Window-activation hook is unavailable");
    }
    hooks.handleWindowActivation();
  });
}

export async function setDeferredThreadTitleMode(harness: DesktopHarness): Promise<void> {
  await harness.electronApp.evaluate(async () => {
    const hooks = (
      globalThis as {
        __PI_APP_TEST_HOOKS?: { setDeferredThreadTitleMode?: () => void };
      }
    ).__PI_APP_TEST_HOOKS;
    if (!hooks?.setDeferredThreadTitleMode) {
      throw new Error("Deferred thread-title hook is unavailable");
    }
    hooks.setDeferredThreadTitleMode();
  });
}

export async function waitForDeferredThreadTitleRequest(
  harness: DesktopHarness,
  timeout = 15_000,
): Promise<void> {
  await expect
    .poll(
      async () =>
        harness.electronApp.evaluate(async () => {
          const hooks = (
            globalThis as {
              __PI_APP_TEST_HOOKS?: { hasDeferredThreadTitle?: () => boolean };
            }
          ).__PI_APP_TEST_HOOKS;
          if (!hooks?.hasDeferredThreadTitle) {
            throw new Error("Deferred thread-title hook is unavailable");
          }
          return hooks.hasDeferredThreadTitle();
        }),
      { timeout },
    )
    .toBe(true);
}

export async function resolveDeferredThreadTitleEventually(
  harness: DesktopHarness,
  title: string,
  timeout = 15_000,
): Promise<void> {
  let resolved = false;
  await expect
    .poll(
      async () => {
        if (resolved) {
          return "resolved";
        }
        try {
          await resolveDeferredThreadTitle(harness, title);
          resolved = true;
          return "resolved";
        } catch (error) {
          if (String(error).includes("Deferred thread-title request is unavailable")) {
            return "pending";
          }
          throw error;
        }
      },
      { timeout },
    )
    .toBe("resolved");
}

export async function resolveDeferredThreadTitle(
  harness: DesktopHarness,
  title: string,
): Promise<void> {
  await harness.electronApp.evaluate(async (_, nextTitle) => {
    const hooks = (
      globalThis as {
        __PI_APP_TEST_HOOKS?: { resolveDeferredThreadTitle?: (title: string) => void };
      }
    ).__PI_APP_TEST_HOOKS;
    if (!hooks?.resolveDeferredThreadTitle) {
      throw new Error("Deferred thread-title resolve hook is unavailable");
    }
    hooks.resolveDeferredThreadTitle(nextTitle);
  }, title);
}

export async function rejectDeferredThreadTitle(harness: DesktopHarness): Promise<void> {
  await harness.electronApp.evaluate(async () => {
    const hooks = (
      globalThis as {
        __PI_APP_TEST_HOOKS?: { rejectDeferredThreadTitle?: () => void };
      }
    ).__PI_APP_TEST_HOOKS;
    if (!hooks?.rejectDeferredThreadTitle) {
      throw new Error("Deferred thread-title reject hook is unavailable");
    }
    hooks.rejectDeferredThreadTitle();
  });
}

export async function seedTranscriptMessages(
  harness: DesktopHarness,
  window: Page,
  options: {
    readonly count: number;
    readonly textFactory?: (index: number) => string;
  },
): Promise<{ readonly sessionRef: SessionRef; readonly messages: readonly string[] }> {
  const state = await getDesktopState(window);
  const selectedWorkspace = state.workspaces.find(
    (workspace) => workspace.id === state.selectedWorkspaceId,
  );
  const selectedSession = selectedWorkspace?.sessions.find(
    (session) => session.id === state.selectedSessionId,
  );
  assertExists(selectedWorkspace, "Expected selected workspace while seeding transcript");
  assertExists(selectedSession, "Expected selected session while seeding transcript");

  const sessionRef = {
    workspaceId: selectedWorkspace.id,
    sessionId: selectedSession.id,
  } satisfies SessionRef;
  const workspace = {
    workspaceId: selectedWorkspace.id,
    path: selectedWorkspace.path,
    displayName: selectedWorkspace.name,
  };
  const messages = Array.from({ length: options.count }, (_, index) =>
    options.textFactory ? options.textFactory(index) : `seeded transcript row ${index}`,
  );

  for (const [index, text] of messages.entries()) {
    const startedAt = new Date(Date.now() + index * 2_000).toISOString();
    const completedAt = new Date(Date.now() + index * 2_000 + 1_000).toISOString();
    const runId = `test-run-${index}`;

    await emitTestSessionEvent(harness, {
      type: "sessionUpdated",
      sessionRef,
      timestamp: startedAt,
      runId,
      snapshot: {
        ref: sessionRef,
        workspace,
        title: selectedSession.title,
        status: "running",
        updatedAt: startedAt,
        preview: text,
        runningRunId: runId,
      },
    });
    await emitTestSessionEvent(harness, {
      type: "assistantDelta",
      sessionRef,
      timestamp: startedAt,
      runId,
      text,
    });
    await emitSuccessfulRunCompletion(harness, {
      sessionRef,
      workspace,
      title: selectedSession.title,
      runId,
      completedAt,
      preview: text,
    });
  }

  return { sessionRef, messages };
}

export async function streamAssistantDeltas(
  harness: DesktopHarness,
  window: Page,
  chunks: readonly string[],
  runId = `stream-run-${Date.now()}`,
): Promise<{ readonly sessionRef: SessionRef; readonly fullText: string }> {
  const state = await getDesktopState(window);
  const selectedWorkspace = state.workspaces.find(
    (workspace) => workspace.id === state.selectedWorkspaceId,
  );
  const selectedSession = selectedWorkspace?.sessions.find(
    (session) => session.id === state.selectedSessionId,
  );
  assertExists(selectedWorkspace, "Expected selected workspace while streaming transcript");
  assertExists(selectedSession, "Expected selected session while streaming transcript");

  const sessionRef = {
    workspaceId: selectedWorkspace.id,
    sessionId: selectedSession.id,
  } satisfies SessionRef;
  const workspace = {
    workspaceId: selectedWorkspace.id,
    path: selectedWorkspace.path,
    displayName: selectedWorkspace.name,
  };
  const startedAt = new Date().toISOString();
  const completedAt = new Date(Date.now() + chunks.length * 1_000 + 1_000).toISOString();
  const fullText = chunks.join("");

  await emitTestSessionEvent(harness, {
    type: "sessionUpdated",
    sessionRef,
    timestamp: startedAt,
    runId,
    snapshot: {
      ref: sessionRef,
      workspace,
      title: selectedSession.title,
      status: "running",
      updatedAt: startedAt,
      preview: fullText,
      runningRunId: runId,
    },
  });

  for (const [index, chunk] of chunks.entries()) {
    await emitTestSessionEvent(harness, {
      type: "assistantDelta",
      sessionRef,
      timestamp: new Date(Date.now() + index * 1_000).toISOString(),
      runId,
      text: chunk,
    });
  }

  await emitSuccessfulRunCompletion(harness, {
    sessionRef,
    workspace,
    title: selectedSession.title,
    runId,
    completedAt,
    preview: fullText,
  });

  return { sessionRef, fullText };
}

async function emitSuccessfulRunCompletion(
  harness: DesktopHarness,
  options: {
    readonly sessionRef: SessionRef;
    readonly workspace: {
      readonly workspaceId: string;
      readonly path: string;
      readonly displayName: string;
    };
    readonly title: string;
    readonly runId: string;
    readonly completedAt: string;
    readonly preview: string;
  },
): Promise<void> {
  const { completedAt, preview, runId, sessionRef, title, workspace } = options;

  await emitTestSessionEvent(harness, {
    type: "runCompleted",
    sessionRef,
    timestamp: completedAt,
    runId,
    snapshot: {
      ref: sessionRef,
      workspace,
      title,
      status: "idle",
      updatedAt: completedAt,
      preview,
    },
  });
}

export function persistedSessionDataPaths(
  userDataDir: string,
  sessionRef: SessionRef,
): {
  transcriptPath: string;
  attachmentPath: string;
  encodedSessionKey: string;
  rawSessionKey: string;
} {
  const rawSessionKey = `${sessionRef.workspaceId}:${sessionRef.sessionId}`;
  const encodedSessionKey = encodeURIComponent(rawSessionKey);
  return {
    transcriptPath: join(userDataDir, "transcripts", `${encodedSessionKey}.json`),
    attachmentPath: join(userDataDir, "attachments", `${encodedSessionKey}.json`),
    encodedSessionKey,
    rawSessionKey,
  };
}

export function assertExists<T>(value: T | undefined | null, message: string): asserts value is T {
  if (value == null) {
    throw new Error(message);
  }
}

export async function waitForWorkspaceByPath(
  window: Page,
  workspacePath: string,
  timeout = 15_000,
): Promise<WorkspaceRecord> {
  await expect
    .poll(
      async () => {
        const state = await getDesktopState(window);
        return state.workspaces.find((workspace) => workspace.path === workspacePath) ?? null;
      },
      { timeout },
    )
    .not.toBeNull();

  const state = await getDesktopState(window);
  const workspace = state.workspaces.find((entry) => entry.path === workspacePath);
  assertExists(workspace, `Expected workspace for path ${workspacePath}`);
  return workspace;
}

export async function addWorkspaceViaIpc(window: Page, workspacePath: string): Promise<void> {
  await window.evaluate(async (pathValue) => {
    const app = globalThis.window.piApp;
    if (!app) {
      throw new Error("piApp IPC bridge is unavailable");
    }
    await app.addWorkspacePath(pathValue);
  }, workspacePath);
}

export async function waitForSessionByTitle(
  window: Page,
  workspaceId: string,
  title: string,
  timeout = 15_000,
): Promise<SessionRecord> {
  await expect
    .poll(
      async () => {
        const state = await getDesktopState(window);
        const workspace = state.workspaces.find((entry) => entry.id === workspaceId);
        return workspace?.sessions.find((session) => session.title === title) ?? null;
      },
      { timeout },
    )
    .not.toBeNull();

  const state = await getDesktopState(window);
  const workspace = state.workspaces.find((entry) => entry.id === workspaceId);
  const session = workspace?.sessions.find((entry) => entry.title === title);
  assertExists(session, `Expected session ${title}`);
  return session;
}

export async function selectSession(window: Page, sessionTitle: string): Promise<void> {
  await clickSession(window, sessionTitle);
  await expect(window.locator(".topbar__session")).toHaveText(sessionTitle);
}

export async function clickSession(window: Page, sessionTitle: string): Promise<void> {
  await revealSessionGroup(window, sessionTitle);
  await window.locator(".session-row__select", { hasText: sessionTitle }).click();
}

/**
 * Expand the sidebar group that owns `sessionTitle` so its session rows render.
 * Groups start collapsed unless a previous run expanded them, and a collapsed
 * group renders no session rows at all, so clicking a session from a freshly
 * seeded workspace (fixtures written straight to disk) has to reveal its group
 * through the same workspace-row affordance a user clicks.
 */
export async function revealSessionGroup(window: Page, sessionTitle: string): Promise<void> {
  const row = window.locator(".session-row__select", { hasText: sessionTitle });
  if ((await row.count()) > 0) {
    return;
  }

  const groupName = await readOwningGroupName(window, sessionTitle);
  if (!groupName) {
    throw new Error(`No sidebar group owns a session titled: ${sessionTitle}`);
  }
  await window.locator(".workspace-row__select", { hasText: groupName }).first().click();
  await expect(row).toBeVisible({ timeout: 15_000 });
}

async function readOwningGroupName(window: Page, sessionTitle: string): Promise<string | null> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const groupName = await window.evaluate(async (title) => {
      const app = globalThis.window.piApp;
      if (!app) {
        throw new Error("piApp IPC bridge is unavailable");
      }
      const state = await app.getState();
      for (const workspace of state.workspaces) {
        if (!workspace.sessions.some((session) => session.title === title)) {
          continue;
        }
        const groupId = workspace.rootWorkspaceId ?? workspace.id;
        return state.workspaces.find((entry) => entry.id === groupId)?.name ?? null;
      }
      return null;
    }, sessionTitle);
    if (groupName) {
      return groupName;
    }
    await new Promise((resolve) => globalThis.setTimeout(resolve, 100));
  }
  return null;
}

export async function openNewThread(window: Page): Promise<void> {
  const composer = window.getByTestId("new-thread-composer");
  if (await composer.isVisible().catch(() => false)) {
    return;
  }
  const button = window
    .locator(".sidebar")
    .getByRole("button", { name: "New thread", exact: true });
  await expect(button).toBeVisible({ timeout: 15_000 });
  await expect(button).toBeEnabled({ timeout: 15_000 });
  await button.click();
  await expect(composer).toBeVisible({ timeout: 15_000 });
}

export async function expectNewThreadWorkspace(window: Page, workspacePath: string): Promise<void> {
  const workspace = await waitForWorkspaceByPath(window, workspacePath);
  await expect(window.getByTestId("new-thread-composer")).toBeVisible({ timeout: 15_000 });
  await expect(window.locator(".new-thread__workspace")).toHaveValue(workspace.id);
}

export async function startThreadFromSurface(
  window: Page,
  options: {
    readonly environment?: NewThreadEnvironment;
    readonly prompt?: string;
    readonly workspaceName?: string;
  } = {},
): Promise<void> {
  const { environment = "local", prompt = "Start thread", workspaceName } = options;

  await openNewThread(window);
  if (workspaceName) {
    await window.locator(".new-thread__workspace").selectOption({ label: workspaceName });
  }
  if (environment === "worktree") {
    await window.getByRole("button", { name: "Worktree", exact: true }).click();
  } else {
    await window.getByRole("button", { name: "Local", exact: true }).click();
  }
  const startButton = window.getByRole("button", { name: "Start thread" });
  if (prompt) {
    await window.getByLabel("New thread prompt").fill(prompt);
  }
  await expect(startButton).toBeEnabled({ timeout: 15_000 });
  await startButton.click();
  await expect(window.getByTestId("composer")).toBeVisible({ timeout: 15_000 });
  await expect(window.getByTestId("composer")).toBeFocused({ timeout: 15_000 });
}

export async function startThreadViaIpc(
  window: Page,
  options: {
    readonly environment?: NewThreadEnvironment;
    readonly prompt?: string;
    readonly provider?: string;
    readonly modelId?: string;
    readonly thinkingLevel?: string;
    readonly workspaceName?: string;
  } = {},
): Promise<void> {
  const {
    environment = "local",
    prompt = "Start thread",
    provider,
    modelId,
    thinkingLevel,
    workspaceName,
  } = options;

  const rootWorkspaceId = await window.evaluate(
    async ({ requestedWorkspaceName }) => {
      const app = globalThis.window.piApp;
      if (!app) {
        throw new Error("piApp IPC bridge is unavailable");
      }

      const state = await app.getState();
      const targetWorkspace = requestedWorkspaceName
        ? state.workspaces.find((workspace) => workspace.name === requestedWorkspaceName)
        : state.workspaces.find((workspace) => workspace.id === state.selectedWorkspaceId);
      if (!targetWorkspace) {
        throw new Error(
          requestedWorkspaceName
            ? `Workspace not found: ${requestedWorkspaceName}`
            : "No selected workspace while starting thread",
        );
      }
      return targetWorkspace.rootWorkspaceId ?? targetWorkspace.id;
    },
    { requestedWorkspaceName: workspaceName },
  );

  await window.evaluate(
    async ({
      rootWorkspaceId,
      nextEnvironment,
      nextPrompt,
      nextProvider,
      nextModelId,
      nextThinkingLevel,
    }) => {
      const app = globalThis.window.piApp;
      if (!app) {
        throw new Error("piApp IPC bridge is unavailable");
      }
      await app.startThread({
        rootWorkspaceId,
        environment: nextEnvironment,
        prompt: nextPrompt,
        provider: nextProvider,
        modelId: nextModelId,
        thinkingLevel: nextThinkingLevel,
      });
    },
    {
      rootWorkspaceId,
      nextEnvironment: environment,
      nextPrompt: prompt,
      nextProvider: provider,
      nextModelId: modelId,
      nextThinkingLevel: thinkingLevel,
    },
  );
  await expect(window.getByTestId("composer")).toBeVisible({ timeout: 15_000 });
}

export async function createNamedThread(
  window: Page,
  title: string,
  options: {
    readonly environment?: NewThreadEnvironment;
    readonly workspaceName?: string;
  } = {},
): Promise<void> {
  const { environment = "local", workspaceName } = options;
  if (environment !== "local") {
    await startThreadFromSurface(window, {
      environment,
      prompt: title,
      workspaceName,
    });
    return;
  }

  const targetWorkspaceId = await window.evaluate(
    ({ requestedWorkspaceName }) => {
      const app = globalThis.window.piApp;
      if (!app) {
        throw new Error("piApp IPC bridge is unavailable");
      }
      return app.getState().then((state) => {
        if (requestedWorkspaceName) {
          const namedWorkspace = state.workspaces.find(
            (workspace) => workspace.name === requestedWorkspaceName,
          );
          if (!namedWorkspace) {
            throw new Error(`Workspace not found: ${requestedWorkspaceName}`);
          }
          return namedWorkspace.id;
        }

        if (!state.selectedWorkspaceId) {
          throw new Error("No selected workspace");
        }

        return state.selectedWorkspaceId;
      });
    },
    { requestedWorkspaceName: workspaceName },
  );

  await createSessionViaIpc(window, targetWorkspaceId, title);
  await selectSession(window, title);
  const composer = window.getByTestId("composer");
  await expect(composer).toBeVisible({ timeout: 15_000 });
  await composer.click();
  await expect(composer).toBeFocused({ timeout: 15_000 });
}

export async function createSessionViaIpc(
  window: Page,
  workspaceIdOrPath: string,
  title: string,
): Promise<void> {
  await window.evaluate(
    async ({ workspaceTarget, targetTitle }) => {
      const app = globalThis.window.piApp;
      if (!app) {
        throw new Error("piApp IPC bridge is unavailable");
      }

      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        const state = await app.getState();
        const workspace = state.workspaces.find(
          (entry) => entry.id === workspaceTarget || entry.path === workspaceTarget,
        );
        if (workspace) {
          await app.createSession({ workspaceId: workspace.id, title: targetTitle });
          return;
        }
        await new Promise((resolve) => globalThis.window.setTimeout(resolve, 100));
      }

      throw new Error(`Workspace not found: ${workspaceTarget}`);
    },
    { workspaceTarget: workspaceIdOrPath, targetTitle: title },
  );

  await expect(window.locator(".session-row__select", { hasText: title })).toBeVisible({
    timeout: 15_000,
  });
}
