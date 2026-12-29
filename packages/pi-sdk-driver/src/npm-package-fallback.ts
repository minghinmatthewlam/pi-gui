import { configureLocalCompaction, withLocalContextBudget } from "./local-context-budget.js";
import { withCredentialContext } from "./credential-context.js";
import { existsSync } from "node:fs";
import { win32 } from "node:path";
import type { LifecycleAudit } from "./lifecycle-audit.js";
import {
  SessionManager,
  SettingsManager,
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  getAgentDir,
  type AgentSessionRuntime,
  type CreateAgentSessionOptions,
  type CreateAgentSessionServicesOptions,
  type CreateAgentSessionRuntimeResult,
  type ModelRuntime,
} from "@earendil-works/pi-coding-agent";

export type PiResourceLoaderOptions = NonNullable<
  CreateAgentSessionServicesOptions["resourceLoaderOptions"]
>;

/** `ModelInfo` is not exported from the package, so derive it from the session options. */
export type PiModelInfo = NonNullable<CreateAgentSessionOptions["model"]>;

export interface PiCreateAgentSessionOptions extends CreateAgentSessionOptions {
  readonly contextAudit?: LifecycleAudit;
  readonly resourceLoaderOptions?: PiResourceLoaderOptions;
  /** Extension flag values, applied by pi once the services load the extensions that registered them. */
  readonly extensionFlagValues?: CreateAgentSessionServicesOptions["extensionFlagValues"];
  /**
   * Pick the initial model against the cwd-bound runtime the services just built.
   *
   * `createAgentSessionServices` flushes the extension providers registered for
   * this cwd into this runtime, so a model that only exists because of a
   * workspace's extension can only be resolved here — after the services load and
   * before the session is constructed, which is exactly the seam `pi` exposes
   * `createAgentSessionFromServices` for. Ignored when `model` is set.
   */
  readonly resolveInitialModel?: (modelRuntime: ModelRuntime) => PiModelInfo | undefined;
}

export function isGlobalNpmLookupError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("npm root -g");
}

export function createSettingsManagerWithoutNpmPackages(
  current: SettingsManager,
): SettingsManager | null {
  const globalSettings = current.getGlobalSettings() as Record<string, unknown>;
  const projectSettings = current.getProjectSettings() as Record<string, unknown>;
  const nextGlobalPackages = filterOutNpmPackageSources(globalSettings.packages);
  const nextProjectPackages = filterOutNpmPackageSources(projectSettings.packages);

  const globalChanged = nextGlobalPackages !== globalSettings.packages;
  const projectChanged = nextProjectPackages !== projectSettings.packages;
  if (!globalChanged && !projectChanged) {
    return null;
  }

  const nextGlobalSettings = globalChanged
    ? { ...globalSettings, packages: nextGlobalPackages }
    : globalSettings;
  const nextProjectSettings = projectChanged
    ? { ...projectSettings, packages: nextProjectPackages }
    : projectSettings;
  return SettingsManager.fromStorage({
    withLock(scope, fn) {
      const currentJson =
        scope === "global"
          ? JSON.stringify(nextGlobalSettings)
          : JSON.stringify(nextProjectSettings);
      fn(currentJson);
    },
  });
}

/**
 * Split a Windows PATH into searchable directories. Windows separates with ";",
 * but a PATH inherited from Git Bash/MSYS can be POSIX-style ":"-separated with
 * "/c/dir" drive mounts; a Windows PATH always contains ";" so ":" is safe.
 */
export function windowsPathSearchEntries(searchPath: string): string[] {
  const entries = searchPath.includes(";") ? searchPath.split(";") : searchPath.split(":");
  return entries.map((entry) => {
    const mount = /^\/([a-zA-Z])(\/.*)?$/.exec(entry.trim());
    const drive = mount?.[1];
    if (!drive) return entry;
    return `${drive.toUpperCase()}:${(mount[2] ?? "").replaceAll("/", "\\")}`;
  });
}

export function findGitBashOnWindowsPath(
  searchPath: string,
  exists: (path: string) => boolean = existsSync,
): string | undefined {
  for (const entry of windowsPathSearchEntries(searchPath)) {
    const directory = entry.trim().replace(/^"(.*)"$/, "$1");
    if (!win32.isAbsolute(directory) || !exists(win32.join(directory, "git.exe"))) continue;
    const bash = win32.resolve(directory, "..", "bin", "bash.exe");
    if (exists(bash)) return bash;
  }
  return undefined;
}

async function createAgentSessionServicesWithNpmFallback(
  cwd: string,
  agentDir: string,
  options?: Pick<
    PiCreateAgentSessionOptions,
    "settingsManager" | "modelRuntime" | "resourceLoaderOptions" | "extensionFlagValues"
  >,
) {
  try {
    return await createAgentSessionServices({
      cwd,
      agentDir,
      ...(options?.settingsManager ? { settingsManager: options.settingsManager } : {}),
      ...(options?.modelRuntime ? { modelRuntime: options.modelRuntime } : {}),
      ...(options?.resourceLoaderOptions
        ? { resourceLoaderOptions: options.resourceLoaderOptions }
        : {}),
      ...(options?.extensionFlagValues ? { extensionFlagValues: options.extensionFlagValues } : {}),
    });
  } catch (error) {
    if (!isGlobalNpmLookupError(error)) {
      throw error;
    }

    const currentSettingsManager =
      options?.settingsManager ?? SettingsManager.create(cwd, agentDir);
    const fallbackSettingsManager = createSettingsManagerWithoutNpmPackages(currentSettingsManager);
    if (!fallbackSettingsManager) {
      throw error;
    }

    console.warn(
      `[pi-gui] Falling back to session resource loading without npm package sources for ${cwd}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );

    return createAgentSessionServices({
      cwd,
      agentDir,
      settingsManager: fallbackSettingsManager,
      ...(options?.modelRuntime ? { modelRuntime: options.modelRuntime } : {}),
      ...(options?.resourceLoaderOptions
        ? { resourceLoaderOptions: options.resourceLoaderOptions }
        : {}),
      ...(options?.extensionFlagValues ? { extensionFlagValues: options.extensionFlagValues } : {}),
    });
  }
}

async function createAgentSessionResultWithNpmFallback(
  cwd: string,
  agentDir: string,
  sessionManager: SessionManager,
  options?: PiCreateAgentSessionOptions,
): Promise<CreateAgentSessionRuntimeResult> {
  const services = await createAgentSessionServicesWithNpmFallback(cwd, agentDir, options);
  if (process.platform === "win32" && !services.settingsManager.getShellPath()) {
    const gitBash = findGitBashOnWindowsPath(process.env.PATH ?? "");
    if (gitBash) services.settingsManager.applyOverrides({ shellPath: gitBash });
  }
  const model = options?.model ?? options?.resolveInitialModel?.(services.modelRuntime);
  const result = await createAgentSessionFromServices({
    services,
    sessionManager,
    ...(options?.sessionStartEvent ? { sessionStartEvent: options.sessionStartEvent } : {}),
    ...(model ? { model } : {}),
    ...(options?.thinkingLevel ? { thinkingLevel: options.thinkingLevel } : {}),
    ...(options?.scopedModels ? { scopedModels: options.scopedModels } : {}),
    ...(options?.tools ? { tools: options.tools } : {}),
    ...(options?.customTools ? { customTools: options.customTools } : {}),
  });
  result.session.agent.streamFunction = withCredentialContext(
    withLocalContextBudget(
      result.session.agent.streamFunction,
      services.settingsManager,
      () => result.session.isCompacting,
      options?.contextAudit
        ? (event) =>
            options.contextAudit?.record({
              ...event,
              sessionId: result.session.sessionManager.getSessionId(),
            })
        : undefined,
    ),
  );
  if (result.session.model) {
    configureLocalCompaction(services.settingsManager, result.session.model);
  }
  return {
    ...result,
    services,
    diagnostics: services.diagnostics,
  };
}

export async function createAgentSessionRuntimeWithNpmFallback(
  options?: PiCreateAgentSessionOptions,
): Promise<AgentSessionRuntime> {
  const cwd = options?.cwd ?? process.cwd();
  const agentDir = options?.agentDir ?? getAgentDir();
  const initialSessionManager = options?.sessionManager ?? SessionManager.create(cwd);
  const {
    cwd: _optionCwd,
    agentDir: _optionAgentDir,
    sessionManager: _optionSessionManager,
    sessionStartEvent: _optionSessionStartEvent,
    resourceLoaderOptions: stableResourceLoaderOptions,
    model: initialModel,
    resolveInitialModel: initialModelResolver,
    thinkingLevel: initialThinkingLevel,
    ...stableOptions
  } = options ?? {};
  let useInitialSessionOptions = true;
  return createAgentSessionRuntime(
    ({ cwd: runtimeCwd, agentDir: runtimeAgentDir, sessionManager, sessionStartEvent }) => {
      const includeInitialSessionOptions = useInitialSessionOptions;
      useInitialSessionOptions = false;
      return createAgentSessionResultWithNpmFallback(runtimeCwd, runtimeAgentDir, sessionManager, {
        ...stableOptions,
        ...(stableResourceLoaderOptions
          ? { resourceLoaderOptions: stableResourceLoaderOptions }
          : {}),
        cwd: runtimeCwd,
        agentDir: runtimeAgentDir,
        sessionManager,
        ...(sessionStartEvent ? { sessionStartEvent: sessionStartEvent } : {}),
        ...(includeInitialSessionOptions && initialModel ? { model: initialModel } : {}),
        ...(includeInitialSessionOptions && initialModelResolver
          ? { resolveInitialModel: initialModelResolver }
          : {}),
        ...(includeInitialSessionOptions && initialThinkingLevel
          ? { thinkingLevel: initialThinkingLevel }
          : {}),
      });
    },
    {
      cwd,
      agentDir,
      sessionManager: initialSessionManager,
      ...(options?.sessionStartEvent ? { sessionStartEvent: options.sessionStartEvent } : {}),
    },
  );
}

function filterOutNpmPackageSources(value: unknown): unknown {
  if (!Array.isArray(value)) {
    return value;
  }

  const filtered = value.filter((entry) => !isNpmPackageSource(entry));
  return filtered.length === value.length ? value : filtered;
}

function isNpmPackageSource(value: unknown): boolean {
  if (typeof value === "string") {
    return value.trim().startsWith("npm:");
  }

  if (typeof value !== "object" || value === null || !("source" in value)) {
    return false;
  }

  return typeof value.source === "string" && value.source.trim().startsWith("npm:");
}
