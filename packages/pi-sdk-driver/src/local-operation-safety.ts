import type { ExtensionFactory, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { benchmarkIsolationEnabled, isLocalOnly, isLoopbackModel } from "./local-only.js";
import { classifyCommandRisk, describeCommandRisk } from "./command-risk.js";
import { workspaceSourceFingerprint } from "./workspace-source-fingerprint.js";
import { workspaceChangeState } from "./tool-result-freshness.js";
import type { AgentPermissionPolicy } from "./agent-permissions.js";
import { runsTestCommand, TEST_COMMAND_TIMEOUT_SECONDS } from "./verification-command.js";

function outsideWorkspace(base: string, target: string): boolean {
  const rel = relative(base, target);
  return isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`) || rel.startsWith("../");
}

/** A conservative command scan; the benchmark prompt does not need host paths. */
export async function assertBenchmarkCommand(root: string, command: string): Promise<void> {
  if (/(?:^|[\s"'`\\/])\.\.(?:[\\/]|$|[\s"'`])/m.test(command))
    throw new Error("Benchmark isolation: parent-directory paths are blocked.");
  if (
    /\$env:|\$HOME\b|%USERPROFILE%|%APPDATA%|%TEMP%|%TMP%|(?:^|[\s"'`])~(?:[\\/]|\s|$)/i.test(
      command,
    )
  )
    throw new Error("Benchmark isolation: environment and home paths are blocked.");
  const absolute = command.match(/(?:[A-Za-z]:[\\/][^"'`;\s|]*|\\\\[^"'`;\s|]+)/g) ?? [];
  if (absolute.length === 0) return;
  const base = await realpath(root).catch(() => resolve(root));
  for (const token of absolute) {
    const target = resolve(token.replace(/[\\/]+$/, ""));
    if (outsideWorkspace(base, target))
      throw new Error(`Benchmark isolation: path outside the workspace is blocked (${token}).`);
  }
}

/** Approval is explicit authority to run host code, not an operating-system sandbox. */
export async function approveLocalCommand(
  ctx: Pick<ExtensionContext, "hasUI" | "ui">,
  command: string,
  signal?: AbortSignal,
): Promise<void> {
  if (!isLocalOnly()) return;
  signal?.throwIfAborted();
  const riskNote = describeCommandRisk(classifyCommandRisk(command));
  if (
    !ctx.hasUI ||
    !ctx.ui ||
    !(await ctx.ui.confirm(
      "Run host command?",
      `${riskNote ? `${riskNote}\n\n` : ""}This command runs with your permissions. It can change files outside this project and access the network. Local-only limits the model endpoint, not command permissions. Approval applies only to this invocation.\n\n${command}`,
      signal ? { signal } : undefined,
    ))
  )
    throw new Error(
      "Host command requires explicit user approval; confirmation was declined or unavailable.",
    );
  signal?.throwIfAborted();
}

export async function assertWorkspacePath(root: string, path: string): Promise<void> {
  const base = await realpath(root);
  const inside = (target: string) => {
    const rel = relative(base, target);
    return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..\\`) && !rel.startsWith("../");
  };
  let target = resolve(base, path);
  if (!inside(target) || /[\x00-\x1f]/.test(path))
    throw new Error("File tool path must stay inside the workspace.");
  // New files are checked through their nearest existing parent, including junctions.
  for (;;) {
    try {
      if (!inside(await realpath(target))) throw new Error("File tool link leaves the workspace.");
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = dirname(target);
      if (parent === target) throw error;
      target = parent;
    }
  }
}

/** SDK shell execution owns process-tree cancellation; this adds the missing default deadline. */
export function createLocalOperationSafetyExtension(
  policy?: AgentPermissionPolicy,
  permissionOwnedTools: ReadonlySet<string> = new Set(),
): ExtensionFactory {
  return (pi) => {
    const starts = new Map<string, { monotonic: number; timestamp: string }>();
    const sourceBefore = new Map<string, string | undefined>();
    let localBatchBefore: { root: string; promise: Promise<string | undefined> } | undefined;
    const captureBatchBefore = (root: string): Promise<string | undefined> => {
      if (policy) return policy.captureBatchBeforeWorkspace(root);
      if (!localBatchBefore || localBatchBefore.root !== root) {
        localBatchBefore = { root, promise: workspaceSourceFingerprint(root) };
      }
      return localBatchBefore.promise;
    };
    const resetBatchBefore = () => {
      localBatchBefore = undefined;
      policy?.resetBatchBeforeWorkspace();
    };
    pi.on("before_agent_start", () => {
      policy?.captureMode();
      starts.clear();
      sourceBefore.clear();
      localBatchBefore = undefined;
      policy?.clearWorkspaceSnapshots();
    });
    pi.on("session_shutdown", () => {
      starts.clear();
      sourceBefore.clear();
      resetBatchBefore();
    });
    pi.on("tool_call", (event, ctx) => {
      const parentToolCallId = (event as { parentToolCallId?: unknown }).parentToolCallId;
      if (
        typeof parentToolCallId === "string" &&
        (event.toolName === "task_checklist" || event.toolName === "goal_status")
      )
        return {
          block: true,
          reason: `Call ${event.toolName} as a top-level tool, not inside codemode: acceptance evidence and goal state must be recorded by direct tool calls so the transcript can verify the call ID.`,
        };
      const isolated = benchmarkIsolationEnabled();
      if (!isolated && !policy && !isLocalOnly() && (!ctx.model || !isLoopbackModel(ctx.model)))
        return;
      starts.set(event.toolCallId, {
        monotonic: performance.now(),
        timestamp: new Date().toISOString(),
      });
      const enforce = async () => {
        try {
          const input = event.input as Record<string, unknown>;
          if (event.toolName === "computer_use")
            policy?.assertComputerUseAllowed(String(input.action));
          if (["read", "write", "edit", "grep", "find", "ls"].includes(event.toolName)) {
            const path = input.path ?? ".";
            if (typeof path !== "string") throw new Error("File tool path must be text.");
            if (isolated) await assertWorkspacePath(ctx.cwd, path);
            else if (policy && event.toolName === "grep")
              await policy.authorizeSearch(ctx, path, ctx.cwd);
            else if (policy)
              await policy.authorizeFile(
                ctx,
                path,
                ["write", "edit"].includes(event.toolName),
                ctx.cwd,
                event.toolName === "read",
              );
            else await assertWorkspacePath(ctx.cwd, path);
          }
          if (
            policy &&
            !permissionOwnedTools.has(event.toolName) &&
            ![
              "read",
              "write",
              "edit",
              "grep",
              "find",
              "ls",
              "bash",
              "powershell",
              "project_verify",
              "project_pointers",
              "code",
              "session_search",
              "project_notes",
              "task_checklist",
              "goal_status",
              "ask_user",
              "tool_search",
              "transcript_output",
              "analyze_image",
              "agent_self_check",
            ].includes(event.toolName) &&
            !event.toolName.startsWith("skill_")
          )
            await policy.authorizeExternalTool(ctx, event.toolName);
          if (isolated && ["bash", "powershell"].includes(event.toolName))
            await assertBenchmarkCommand(ctx.cwd, String(input.command ?? ""));
          if (!policy && ["bash", "powershell"].includes(event.toolName))
            await approveLocalCommand(ctx, String(input.command ?? ""));
          const tracked =
            ["bash", "powershell", "project_verify", "edit", "write"].includes(event.toolName) &&
            !(event.toolName === "project_verify" && input.check === "files");
          if (tracked) {
            const fingerprint = await captureBatchBefore(ctx.cwd);
            sourceBefore.set(event.toolCallId, fingerprint);
            policy?.rememberToolBeforeWorkspace(event.toolCallId, fingerprint);
            if (policy && (event.toolName === "edit" || event.toolName === "write"))
              policy.bumpSourceMutationGeneration();
          }
        } catch (error) {
          return { block: true, reason: error instanceof Error ? error.message : String(error) };
        }
        return undefined;
      };
      if (event.toolName !== "bash" && event.toolName !== "powershell")
        return policy || isLocalOnly() || isolated ? enforce() : undefined;
      const timeout = event.input.timeout;
      if (
        timeout !== undefined &&
        (typeof timeout !== "number" ||
          !Number.isFinite(timeout) ||
          timeout <= 0 ||
          timeout * 1000 > 2_147_483_647)
      ) {
        return {
          block: true,
          reason: "timeout must be a positive finite number of seconds, at most 2147483.647.",
        };
      }
      // A hung test must fail while the run still has budget to fix it (R8 T12).
      if (timeout === undefined)
        event.input.timeout = runsTestCommand(String(event.input.command ?? ""))
          ? TEST_COMMAND_TIMEOUT_SECONDS
          : 300;
      return policy || isLocalOnly() || isolated ? enforce() : undefined;
    });
    pi.on("tool_result", async (event, ctx) => {
      resetBatchBefore();
      const started = starts.get(event.toolCallId);
      starts.delete(event.toolCallId);
      if (!started) return;
      if (
        event.details !== undefined &&
        (!event.details || typeof event.details !== "object" || Array.isArray(event.details))
      )
        return;
      const prior = event.details ?? {};
      if (
        event.toolName === "computer_use" &&
        "permissionDenied" in prior &&
        prior.permissionDenied === true
      )
        policy?.recordComputerUseDecline();
      let workspace:
        | {
            changed: boolean;
            changeState: ReturnType<typeof workspaceChangeState>;
            fingerprint?: string;
          }
        | undefined;
      if (sourceBefore.has(event.toolCallId)) {
        const before = sourceBefore.get(event.toolCallId);
        sourceBefore.delete(event.toolCallId);
        const cacheHit =
          (prior as { piGuiVerificationCache?: { hit?: unknown } }).piGuiVerificationCache?.hit ===
            true ||
          (prior as { piGuiVerificationFailureReuse?: { hit?: unknown } })
            .piGuiVerificationFailureReuse?.hit === true;
        if (cacheHit) {
          workspace = {
            changed: false,
            changeState: "unchanged",
            ...(before ? { fingerprint: before } : {}),
          };
        } else if (!event.isError && (event.toolName === "edit" || event.toolName === "write")) {
          // A successful edit/write already proves a source mutation; no second full scan is needed.
          workspace = { changed: true, changeState: "changed" };
        } else {
          const after = policy
            ? await policy.workspaceAfterFingerprint(event.toolCallId, ctx.cwd)
            : await workspaceSourceFingerprint(ctx.cwd);
          const changeState = workspaceChangeState(before, after);
          workspace = {
            changed: changeState !== "unchanged",
            changeState,
            ...(after ? { fingerprint: after } : {}),
          };
        }
      }
      policy?.clearToolWorkspace(event.toolCallId);
      return {
        details: {
          ...prior,
          ...(workspace ? { piGuiWorkspace: workspace } : {}),
          piGuiOperation: {
            startedAt: started.timestamp,
            finishedAt: new Date().toISOString(),
            durationMs: Math.max(0, Math.round(performance.now() - started.monotonic)),
          },
        },
      };
    });
  };
}
export const localOperationSafetyExtension = createLocalOperationSafetyExtension();
