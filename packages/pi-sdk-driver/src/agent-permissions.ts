import { stat, lstat, readdir } from "node:fs/promises";
import { resolve, relative, isAbsolute, dirname, join } from "node:path";
import type { AgentPermissionMode } from "@pi-gui/session-driver";
import {
  createBashToolDefinition,
  createPowerShellToolDefinition,
  createLocalBashOperations,
  createLocalPowerShellOperations,
  type BashOperations,
  type ExtensionContext,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { assertWorkspacePath, assertBenchmarkCommand } from "./local-operation-safety.js";
import { classifyCommandRisk, describeCommandRisk } from "./command-risk.js";
import { TEST_COMMAND_TIMEOUT_SECONDS } from "./verification-command.js";
import {
  benchmarkIsolationEnabled,
  hasTestRunnerCommand,
  inProcessNodeTest,
  isLocalOnly,
  isSandboxedNodeTest,
} from "./local-only.js";
import { windowsSandboxOperations } from "./windows-sandbox.js";
import { createWindowsSandboxHost } from "./windows-sandbox-host.js";
import { permissionPath } from "./permission-path.js";
import { withPowerShellExitPropagation } from "./powershell-exit.js";
import {
  effectiveShellCwd,
  isSearchNoMatchResult,
  shellBackgroundKind,
  shellResultHint,
} from "./shell-result-metadata.js";
import { workspaceSourceFingerprint } from "./workspace-source-fingerprint.js";
import {
  cachedVerificationFailureMessage,
  cachedVerificationFailureRepeatMessage,
  cachedVerificationMessage,
  failedVerificationCacheKey,
  firstVerificationFailure,
  truncateCachedOutput,
  VerificationCheckCache,
  VerificationFailureCache,
  verificationCacheKey,
} from "./verification-check-cache.js";
import { hashForAudit, type LifecycleAudit } from "./lifecycle-audit.js";

/** A hung test must not consume the whole run budget of a benchmark task. */
const BENCHMARK_TEST_TIMEOUT_SECONDS = 60;
/** No-output watchdog when the caller omits a timeout: a silent shell is usually hung, not busy. */
const DEFAULT_SHELL_IDLE_TIMEOUT_MS = 90_000;
/** Applied when the caller omits a timeout; test runners get the shorter budget. */
const DEFAULT_SHELL_TIMEOUT_SECONDS = 300;

export interface AgentPermissionOptions {
  readonly getMode?: () => AgentPermissionMode;
  readonly helperPath?: string;
  readonly runtimeRoots?: readonly string[];
  readonly sandboxExec?: BashOperations["exec"];
  /** Test seam: shorten the no-output watchdog. */
  readonly shellIdleTimeoutMs?: number;
  /** Test seam: default deadline for non-test shell commands. */
  readonly shellDefaultTimeoutSeconds?: number;
  /** Local JSONL lifecycle audit sink; absent disables auditing. */
  readonly audit?: LifecycleAudit;
}
type Ui = Pick<ExtensionContext, "hasUI" | "ui">;
const DECLINED_NOTE =
  "Do not retry this action (including with host_access or another tool name) and do not ask for it again; report the refusal and continue without it.";
const SEARCH_VALIDATION_LIMIT = 200_000;
const SEARCH_STAT_BATCH = 64;

function isWithinScope(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return (
    rel === "" ||
    (!isAbsolute(rel) && rel !== ".." && !rel.startsWith("..\\") && !rel.startsWith("../"))
  );
}

/**
 * Validates a grep/find scope in the sandbox modes: directories come from one
 * readdir pass (no lstat per entry) and only regular files are stat-ed for hard
 * links, in parallel batches. Symbolic links are skipped like the grep tool does.
 */
async function validateSearchScope(root: string, scope: string): Promise<void> {
  const hardLinked = (file: string) =>
    new Error(
      `Search scope contains hard-linked files; narrow the path or request host access. Offending file: ${relative(root, file) || file}`,
    );
  const rootInfo = await lstat(scope);
  if (rootInfo.isSymbolicLink()) return;
  if (rootInfo.isFile()) {
    if (rootInfo.nlink > 1) throw hardLinked(scope);
    return;
  }
  if (!rootInfo.isDirectory()) return;
  const directories = [scope];
  const files: string[] = [];
  let count = 0;
  while (directories.length) {
    const current = directories.pop()!;
    for (const entry of await readdir(current, { withFileTypes: true })) {
      if (++count > SEARCH_VALIDATION_LIMIT)
        throw new Error("Search scope is too large to validate; narrow the path.");
      if (entry.isSymbolicLink()) continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) directories.push(full);
      else if (entry.isFile()) files.push(full);
    }
  }
  for (let start = 0; start < files.length; start += SEARCH_STAT_BATCH) {
    const batch = files.slice(start, start + SEARCH_STAT_BATCH);
    const offenders = await Promise.all(
      batch.map(async (file) => {
        try {
          const info = await lstat(file);
          return info.isFile() && info.nlink > 1 ? file : undefined;
        } catch (error) {
          // A file that disappears mid-walk cannot be searched anyway.
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
          throw error;
        }
      }),
    );
    const offender = offenders.find((file): file is string => file !== undefined);
    if (offender) throw hardLinked(offender);
  }
}

export function createAgentPermissionPolicy(root: string, options: AgentPermissionOptions = {}) {
  let mode: AgentPermissionMode = options.getMode?.() ?? (isLocalOnly() ? "ask" : "full");
  // Record every run, not only mode changes: an audit reader must see which
  // authority a silent run used even when the setting stayed the same.
  const auditMode = () => {
    options.audit?.record({ event: "permission-mode", mode });
  };
  // Successful search-scope validations for this run, cleared by any shell
  // execution (which could create a hard link) and at the start of each run.
  const validatedSearchScopes: string[] = [];
  const clearSearchScopes = () => {
    validatedSearchScopes.length = 0;
  };
  // One restricted shell per session instead of one AppContainer process per command:
  // the launcher profile, grants and PowerShell startup are paid once. Created on the
  // first sandboxed command, so sessions that never use the sandbox spawn nothing.
  const sandboxHost =
    options.sandboxExec || process.platform !== "win32" || !options.helperPath
      ? undefined
      : createWindowsSandboxHost({
          helperPath: options.helperPath,
          root,
          ...(options.runtimeRoots ? { runtimeRoots: options.runtimeRoots } : {}),
        });
  const sandbox =
    options.sandboxExec ??
    sandboxHost?.exec ??
    windowsSandboxOperations(options.helperPath, options.runtimeRoots).exec;
  const shellAuditMeta = (decision: string, command: string, hostAccess: boolean) => {
    const risk = classifyCommandRisk(command);
    return {
      event: "shell-exec",
      decision,
      hostAccess,
      // Fixed labels only: the audit never stores command text.
      risk: risk.level,
      riskReasons: risk.reasons,
      // Correlate repeated commands without storing their text (audit holds no payloads).
      commandHash: hashForAudit(command),
      commandChars: command.length,
    };
  };
  // Actions the user declined stay declined for this session; a retry of the
  // same action (same command, different permission flag or tool name) is
  // refused without another dialog.
  const declinedActions = new Set<string>();
  let guiMutationDenied = false;
  let batchBeforeWorkspace: { root: string; promise: Promise<string | undefined> } | undefined;
  let sourceMutationGeneration = 0;
  const callBeforeWorkspace = new Map<string, string | undefined>();
  const callAfterWorkspace = new Map<string, string | undefined>();
  const trimWorkspaceCalls = (map: Map<string, string | undefined>) => {
    while (map.size > 64) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  };
  const shellIdleTimeoutMs = options.shellIdleTimeoutMs ?? DEFAULT_SHELL_IDLE_TIMEOUT_MS;
  const defaultShellTimeoutSeconds =
    options.shellDefaultTimeoutSeconds ?? DEFAULT_SHELL_TIMEOUT_SECONDS;
  const watchShell = (command: string, execOptions: Parameters<BashOperations["exec"]>[2]) => {
    const explicitTimeout = execOptions.timeout !== undefined;
    const timeout =
      execOptions.timeout ??
      (hasTestRunnerCommand(command) ? TEST_COMMAND_TIMEOUT_SECONDS : defaultShellTimeoutSeconds);
    // An explicit deadline is the caller's contract: rely on it instead of aborting a
    // deliberately silent long-running command at the default no-output window.
    const idleTimeoutMs = explicitTimeout ? 0 : shellIdleTimeoutMs;
    const controller = new AbortController();
    const external = execOptions.signal;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let idleTimedOut = false;
    const abortFromExternal = () => controller.abort(external?.reason);
    if (external?.aborted) abortFromExternal();
    else external?.addEventListener("abort", abortFromExternal, { once: true });
    const armIdle = () => {
      if (idleTimeoutMs <= 0) return;
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        idleTimedOut = true;
        controller.abort(new Error("shell output idle timeout"));
      }, idleTimeoutMs);
    };
    armIdle();
    return {
      options: {
        ...execOptions,
        timeout,
        signal: controller.signal,
        onData: (data: Buffer) => {
          armIdle();
          execOptions.onData?.(data);
        },
      } satisfies Parameters<BashOperations["exec"]>[2],
      idleTimedOut: () => idleTimedOut,
      dispose: () => {
        if (idleTimer) clearTimeout(idleTimer);
        external?.removeEventListener("abort", abortFromExternal);
      },
    };
  };
  const watched = <T>(
    command: string,
    execOptions: Parameters<BashOperations["exec"]>[2],
    run: (options: Parameters<BashOperations["exec"]>[2]) => Promise<T>,
  ): Promise<T> => {
    const watch = watchShell(command, execOptions);
    return run(watch.options)
      .catch((error: unknown) => {
        if (watch.idleTimedOut())
          throw new Error(
            `Shell command produced no output for ${Math.round(shellIdleTimeoutMs / 1000)} s; stopped to avoid a hung run. Pass an explicit timeout to allow a longer silent command.`,
          );
        throw error;
      })
      .finally(watch.dispose);
  };
  return {
    root,
    /** Ends the persistent sandbox shell; the next sandboxed command starts a new one. */
    dispose() {
      sandboxHost?.dispose();
    },
    /** Share one pre-batch snapshot across the sequentially prepared hooks of a parallel batch. */
    captureBatchBeforeWorkspace(root: string): Promise<string | undefined> {
      if (!batchBeforeWorkspace || batchBeforeWorkspace.root !== root) {
        batchBeforeWorkspace = { root, promise: workspaceSourceFingerprint(root) };
      }
      return batchBeforeWorkspace.promise;
    },
    resetBatchBeforeWorkspace(): void {
      batchBeforeWorkspace = undefined;
    },
    /** A planned edit/write invalidates cached verification before a parallel shell can read it. */
    bumpSourceMutationGeneration(): void {
      sourceMutationGeneration += 1;
    },
    get sourceMutationGeneration(): number {
      return sourceMutationGeneration;
    },
    rememberToolBeforeWorkspace(toolCallId: string, fingerprint: string | undefined): void {
      callBeforeWorkspace.set(toolCallId, fingerprint);
      trimWorkspaceCalls(callBeforeWorkspace);
    },
    hasToolBeforeWorkspace(toolCallId: string): boolean {
      return callBeforeWorkspace.has(toolCallId);
    },
    takeToolBeforeWorkspace(toolCallId: string): string | undefined {
      const fingerprint = callBeforeWorkspace.get(toolCallId);
      callBeforeWorkspace.delete(toolCallId);
      return fingerprint;
    },
    async workspaceAfterFingerprint(toolCallId: string, root: string): Promise<string | undefined> {
      if (callAfterWorkspace.has(toolCallId)) return callAfterWorkspace.get(toolCallId);
      const fingerprint = await workspaceSourceFingerprint(root);
      callAfterWorkspace.set(toolCallId, fingerprint);
      trimWorkspaceCalls(callAfterWorkspace);
      return fingerprint;
    },
    clearToolWorkspace(toolCallId: string): void {
      callBeforeWorkspace.delete(toolCallId);
      callAfterWorkspace.delete(toolCallId);
    },
    clearWorkspaceSnapshots(): void {
      batchBeforeWorkspace = undefined;
      callBeforeWorkspace.clear();
      callAfterWorkspace.clear();
      clearSearchScopes();
    },
    get mode() {
      return mode;
    },
    assertComputerUseAllowed(action: string) {
      if (guiMutationDenied && !["list", "observe", "verify", "finish", "release"].includes(action))
        throw new Error(
          "GUI mutation is blocked after a declined operation in this run. Do not bypass the refusal through another tool; wait for a new user request.",
        );
    },
    recordComputerUseDecline() {
      declinedActions.add("gui:declined");
      guiMutationDenied = true;
    },
    captureMode() {
      guiMutationDenied = false;
      clearSearchScopes();
      mode = options.getMode?.() ?? (isLocalOnly() ? "ask" : "full");
      auditMode();
      if (mode === "full") return;
      if (dirname(resolve(root)) === resolve(root))
        throw new Error("Choose a project folder, not a whole drive, for the Pi sandbox.");
      for (const protectedPath of [options.helperPath, ...(options.runtimeRoots ?? [])]) {
        if (!protectedPath) continue;
        const rel = relative(resolve(root), resolve(protectedPath));
        if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith("../") && !rel.startsWith("..\\"))
          throw new Error(
            "The sandbox folder includes Pi's private executable/cache. Choose a narrower project folder.",
          );
      }
    },
    async confirmOnce(
      ctx: Ui,
      key: string,
      title: string,
      text: string,
      signal?: AbortSignal,
      auditExtra: Record<string, unknown> = {},
    ) {
      const auditKey = {
        kind: key.slice(0, Math.max(0, key.indexOf(":"))),
        hash: hashForAudit(key),
      };
      if (declinedActions.has(key)) {
        guiMutationDenied = true;
        options.audit?.record({
          event: "approval",
          decision: "repeat-blocked",
          ...auditKey,
          ...auditExtra,
        });
        throw new Error(`This action was declined earlier in this session. ${DECLINED_NOTE}`);
      }
      signal?.throwIfAborted();
      const granted =
        !!ctx.hasUI &&
        !!ctx.ui &&
        (await ctx.ui.confirm(title, text, signal ? { signal } : undefined));
      options.audit?.record({
        event: "approval",
        decision: granted ? "granted" : "denied",
        ...auditKey,
        ...auditExtra,
      });
      if (!granted) {
        guiMutationDenied = true;
        declinedActions.add(key);
        throw new Error(
          `Explicit user approval was declined or unavailable. No action was authorized. ${DECLINED_NOTE}`,
        );
      }
      signal?.throwIfAborted();
    },
    async authorizeExternalTool(ctx: Ui, name: string) {
      if (mode !== "full")
        await this.confirmOnce(
          ctx,
          `ext:${name}`,
          "Allow an external tool?",
          `${name} can act outside the Pi command sandbox. Approve only this tool invocation.`,
        );
    },
    async authorizeSearch(ctx: Ui, path: string, cwd = root) {
      path = await permissionPath(path, cwd);
      await this.authorizeFile(ctx, path, false);
      if (mode === "full") return;
      const scope = resolve(root, path);
      if (validatedSearchScopes.some((entry) => isWithinScope(entry, scope))) return;
      await validateSearchScope(root, scope);
      validatedSearchScopes.push(scope);
    },
    async authorizeFile(ctx: Ui, path: string, write: boolean, cwd = root, readVariants = false) {
      if (mode === "full") return;
      path = await permissionPath(path, cwd, readVariants);
      let outside = false;
      try {
        await assertWorkspacePath(root, path);
      } catch {
        outside = true;
      }
      if (!outside) {
        try {
          if ((await stat(resolve(root, path))).nlink > 1)
            throw new Error("Hard-linked file requires explicit host access.");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
      if (outside || (mode === "ask" && write))
        await this.confirmOnce(
          ctx,
          `${write ? "change" : "read"}:${path}`,
          outside ? "Allow access outside the sandbox?" : "Allow file changes?",
          `${write ? "Change" : "Read"}: ${path}\n\nSandbox folder: ${root}${outside ? "\nThis action uses your host permissions outside the sandbox." : ""}`,
        );
    },
    async execute(
      command: string,
      cwd: string,
      execOptions: Parameters<BashOperations["exec"]>[2],
      ctx: Ui,
      host: BashOperations,
      hostAccess = false,
    ) {
      clearSearchScopes();
      const runCommand =
        process.platform === "win32" ? withPowerShellExitPropagation(command) : command;
      const auditShell = (decision: string, run: ReturnType<BashOperations["exec"]>) => {
        if (!options.audit) return run;
        const meta = shellAuditMeta(decision, command, hostAccess);
        const started = Date.now();
        return run.then(
          (result) => {
            options.audit?.record({ ...meta, ok: true, durationMs: Date.now() - started });
            return result;
          },
          (error: unknown) => {
            options.audit?.record({
              ...meta,
              ok: false,
              durationMs: Date.now() - started,
              error: error instanceof Error ? error.name : "Error",
            });
            throw error;
          },
        );
      };
      if (mode === "full") {
        if (benchmarkIsolationEnabled()) {
          // Benchmark isolation has no host route: every command runs in the workspace
          // sandbox. Node tests stay in one process there (child-process IPC hangs) under a
          // bounded deadline; any other runner is refused instead of left to time out.
          if (isSandboxedNodeTest(command)) {
            try {
              await assertBenchmarkCommand(root, command);
            } catch {
              throw new Error(
                "Benchmark isolation: test runner paths must stay inside the workspace.",
              );
            }
            return auditShell(
              "sandbox-test",
              watched(command, execOptions, (options) =>
                sandbox(inProcessNodeTest(runCommand), root, {
                  ...options,
                  timeout: Math.min(options.timeout ?? 300, BENCHMARK_TEST_TIMEOUT_SECONDS),
                }),
              ),
            );
          }
          if (hasTestRunnerCommand(command))
            throw new Error(
              "Benchmark isolation: this command mentions a test runner without being a plain `node --test` invocation, so it cannot run. Run node tests alone as `node --test <files>` (the sandbox runs them in-process); other runners, combined commands and paths outside the workspace are unavailable.",
            );
          await assertWorkspacePath(root, cwd);
          return auditShell(
            "sandbox-isolated",
            watched(command, execOptions, (options) => sandbox(runCommand, root, options)),
          );
        }
        return auditShell(
          "host-full",
          watched(command, execOptions, (options) => host.exec(runCommand, cwd, options)),
        );
      }
      const commandRisk = classifyCommandRisk(command);
      const riskNote = describeCommandRisk(commandRisk);
      const riskAudit = { risk: commandRisk.level, riskReasons: commandRisk.reasons };
      if (declinedActions.has(`command:${command}`)) {
        options.audit?.record(shellAuditMeta("repeat-blocked", command, hostAccess));
        throw new Error(
          `This exact command was already declined in this session. ${DECLINED_NOTE}`,
        );
      }
      if (hostAccess) {
        await this.confirmOnce(
          ctx,
          `command:${command}`,
          "Run outside the Pi sandbox?",
          `${riskNote ? `${riskNote}\n\n` : ""}This command can change files outside ${root} and access the network with your permissions. Approval applies only to this command.\n\n${command}`,
          execOptions.signal,
          riskAudit,
        );
        return auditShell(
          "host",
          watched(command, execOptions, (options) => host.exec(runCommand, cwd, options)),
        );
      }
      if (mode === "ask")
        await this.confirmOnce(
          ctx,
          `command:${command}`,
          "Run in the Pi sandbox?",
          `Folder: ${root}\nNetwork: blocked\n\n${riskNote ? `${riskNote}\n\n` : ""}${command}`,
          execOptions.signal,
          riskAudit,
        );
      await assertWorkspacePath(root, cwd);
      return auditShell(
        "sandbox",
        watched(command, execOptions, (options) => sandbox(runCommand, root, options)),
      );
    },
  };
}
export type AgentPermissionPolicy = ReturnType<typeof createAgentPermissionPolicy>;

export function installPermissionShellTools(
  pi: Parameters<ExtensionFactory>[0],
  policy: AgentPermissionPolicy,
) {
  // The persistent sandbox shell belongs to this session and must not outlive it.
  pi.on("session_shutdown", () => {
    policy.dispose();
  });
  const verificationCache = new VerificationCheckCache();
  const verificationFailureCache = new VerificationFailureCache();
  pi.on("before_agent_start", (event) => {
    if (event.messageType === "custom") return;
    verificationCache.clear();
    verificationFailureCache.clear();
    policy.clearWorkspaceSnapshots();
  });
  pi.on("user_bash", (_event, ctx) => ({
    operations: {
      exec: (command, cwd, execOptions) =>
        policy.execute(
          command,
          cwd,
          execOptions,
          ctx,
          process.platform === "win32"
            ? createLocalPowerShellOperations()
            : createLocalBashOperations(),
        ),
    },
  }));
  for (const name of process.platform === "win32" ? ["bash", "powershell"] : ["bash"]) {
    pi.registerTool({
      name,
      label: name === "powershell" ? "PowerShell" : "Shell",
      description: `Execute a command. ${process.platform === "win32" ? "Use PowerShell syntax in every permission mode; bash is a compatibility name for PowerShell on Windows, not WSL." : "Use the configured shell."} Sandbox blocks network and paths outside the workspace. For host access set host_access:true and explain why in the command context; explicit user approval is required. Never retry a denied approval via another tool.`,
      parameters: {
        type: "object",
        required: ["command"],
        properties: {
          command: { type: "string" },
          timeout: {
            type: "number",
            minimum: 1,
            maximum: 1800,
            description: `Seconds; test commands default to ${TEST_COMMAND_TIMEOUT_SECONDS}s unless raised. An explicit timeout disables the separate no-output idle guard.`,
          },
          host_access: {
            type: "boolean",
            description: "Request explicit approval outside the sandbox; default false",
          },
        },
      },
      async execute(id, input, signal, onUpdate, ctx) {
        const params = input as { command: string; timeout?: number; host_access?: boolean };
        const started = Date.now();
        let commandCwd = policy.root;
        const baseCwdForKey = effectiveShellCwd(params.command, policy.root);
        const cacheKey = verificationCacheKey(params.command, baseCwdForKey);
        const failureKey = failedVerificationCacheKey(params.command, baseCwdForKey);
        const sourceGenerationBefore = policy.sourceMutationGeneration;
        let fingerprintBefore: string | undefined;
        if (cacheKey || failureKey) {
          fingerprintBefore = policy.hasToolBeforeWorkspace(id)
            ? policy.takeToolBeforeWorkspace(id)
            : await workspaceSourceFingerprint(policy.root);
        }
        if (cacheKey && fingerprintBefore) {
          const cached = verificationCache.get(cacheKey, fingerprintBefore, sourceGenerationBefore);
          if (cached) {
            const cwd = effectiveShellCwd(params.command, policy.root);
            const background = shellBackgroundKind(params.command);
            const hint = shellResultHint({
              cwd,
              baseCwd: policy.root,
              ...(background ? { background } : {}),
            });
            return {
              content: [
                { type: "text" as const, text: cachedVerificationMessage(cached, params.command) },
                ...(hint ? [{ type: "text" as const, text: hint }] : []),
              ],
              details: {
                piGuiShell: {
                  exitCode: 0,
                  cwd,
                  ...(cwd !== policy.root ? { baseCwd: policy.root } : {}),
                  durationMs: 0,
                  cached: true,
                },
                piGuiVerificationCache: {
                  hit: true,
                  fingerprint: fingerprintBefore,
                  cachedAt: cached.cachedAt,
                },
              },
              structuredContent: { exit_code: 0 },
            };
          }
        }
        if (failureKey && fingerprintBefore) {
          const reused = verificationFailureCache.get(
            failureKey,
            fingerprintBefore,
            sourceGenerationBefore,
          );
          if (reused) {
            const reuseCount = verificationFailureCache.noteReuse(failureKey);
            const cwd = effectiveShellCwd(params.command, policy.root);
            const background = shellBackgroundKind(params.command);
            const hint = shellResultHint({
              cwd,
              baseCwd: policy.root,
              ...(background ? { background } : {}),
            });
            return {
              content: [
                {
                  type: "text" as const,
                  text:
                    reuseCount > 1
                      ? cachedVerificationFailureRepeatMessage(reused, params.command)
                      : cachedVerificationFailureMessage(reused, params.command),
                },
                ...(hint ? [{ type: "text" as const, text: hint }] : []),
              ],
              isError: true,
              details: {
                piGuiShell: {
                  exitCode: reused.exitCode,
                  cwd,
                  ...(cwd !== policy.root ? { baseCwd: policy.root } : {}),
                  durationMs: 0,
                  reusedFailure: true,
                },
                piGuiVerificationFailureReuse: {
                  hit: true,
                  sourceCallId: reused.callId,
                  fingerprint: fingerprintBefore,
                  cachedAt: reused.cachedAt,
                  exitCode: reused.exitCode,
                  reuseCount,
                },
              },
              structuredContent: { exit_code: reused.exitCode },
            };
          }
        }
        const host =
          process.platform === "win32"
            ? createLocalPowerShellOperations()
            : createLocalBashOperations();
        const operations: BashOperations = {
          exec: (command, cwd, execOptions) => {
            commandCwd = cwd;
            return policy.execute(
              command,
              cwd,
              execOptions,
              ctx,
              host,
              params.host_access === true,
            );
          },
        };
        const tool =
          process.platform !== "win32"
            ? createBashToolDefinition(policy.root, { operations })
            : createPowerShellToolDefinition(policy.root, { operations });
        const result = await tool.execute(
          id,
          {
            command: params.command,
            ...(params.timeout === undefined ? {} : { timeout: params.timeout }),
          },
          signal,
          onUpdate,
          ctx,
        );
        // Pi's native ToolResultMessage keeps details, but not structuredContent.
        const exitCode = (result.structuredContent as { exit_code?: unknown } | undefined)
          ?.exit_code;
        const output = result.content
          .filter((part) => part.type === "text")
          .map((part) => (part as { text?: unknown }).text)
          .filter((part): part is string => typeof part === "string")
          .join("\n");
        const searchNoMatch = isSearchNoMatchResult(
          params.command,
          typeof exitCode === "number" && Number.isFinite(exitCode) ? exitCode : undefined,
          output,
        );
        if (cacheKey || failureKey) {
          const success =
            exitCode === 0 && (result as { isError?: boolean }).isError !== true && !searchNoMatch;
          if (success) {
            if (failureKey) verificationFailureCache.delete(failureKey);
            if (cacheKey) {
              const fingerprint = await policy.workspaceAfterFingerprint(id, policy.root);
              if (fingerprint && policy.sourceMutationGeneration === sourceGenerationBefore) {
                const truncated = truncateCachedOutput(output);
                verificationCache.set(cacheKey, {
                  fingerprint,
                  output: truncated.text,
                  literalOutputLength: truncated.literalLength,
                  cachedAt: new Date().toISOString(),
                  exitCode: 0,
                  sourceGeneration: sourceGenerationBefore,
                });
              }
            }
          } else {
            if (cacheKey) verificationCache.delete(cacheKey);
            if (
              failureKey &&
              fingerprintBefore &&
              typeof exitCode === "number" &&
              Number.isFinite(exitCode) &&
              exitCode !== 0
            ) {
              const fingerprintAfter = await policy.workspaceAfterFingerprint(id, policy.root);
              if (
                fingerprintAfter === fingerprintBefore &&
                policy.sourceMutationGeneration === sourceGenerationBefore
              ) {
                const truncated = truncateCachedOutput(output);
                verificationFailureCache.set(failureKey, {
                  fingerprint: fingerprintBefore,
                  output: truncated.text,
                  literalOutputLength: truncated.literalLength,
                  firstFailure: firstVerificationFailure(output),
                  cachedAt: new Date().toISOString(),
                  exitCode,
                  callId: id,
                  sourceGeneration: sourceGenerationBefore,
                });
              } else {
                verificationFailureCache.delete(failureKey);
              }
            }
          }
        }
        const baseCwd = commandCwd;
        const cwd = effectiveShellCwd(params.command, baseCwd);
        const background = shellBackgroundKind(params.command);
        const hint = shellResultHint({ cwd, baseCwd, ...(background ? { background } : {}) });
        const priorDetails =
          result.details && typeof result.details === "object" && !Array.isArray(result.details)
            ? (result.details as Record<string, unknown>)
            : {};
        const existingShell =
          priorDetails.piGuiShell && typeof priorDetails.piGuiShell === "object"
            ? (priorDetails.piGuiShell as Record<string, unknown>)
            : {};
        const baseContent = searchNoMatch
          ? [
              {
                type: "text" as const,
                text: "No matches. The search exited with code 1 because nothing matched.",
              },
            ]
          : result.content;
        return {
          ...result,
          ...(searchNoMatch ? { isError: false } : {}),
          ...(hint
            ? { content: [...baseContent, { type: "text" as const, text: hint }] }
            : searchNoMatch
              ? { content: baseContent }
              : {}),
          details: {
            ...priorDetails,
            piGuiShell: {
              ...existingShell,
              ...(typeof exitCode === "number" && Number.isFinite(exitCode) ? { exitCode } : {}),
              ...(searchNoMatch ? { noMatches: true } : {}),
              cwd,
              ...(cwd !== baseCwd ? { baseCwd } : {}),
              ...(background ? { background } : {}),
              durationMs: Math.max(0, Date.now() - started),
            },
          },
        };
      },
    });
  }
}
