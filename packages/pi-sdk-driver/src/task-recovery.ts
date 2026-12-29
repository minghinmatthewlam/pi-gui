import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { isLoopbackModel, isNoEgress } from "./local-only.js";
import { installTurnReference } from "./turn-reference.js";
import { ProjectNoteStore, renderProjectNote, selectProjectNotes } from "./project-notes.js";

const exec = promisify(execFile);
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}
const oneLine = (value: string, limit: number) => value.replace(/[\r\n\t]/g, " ").slice(0, limit);

/** Read-only, bounded snapshot; never runs a build or claims an old check is still valid. */
export async function buildTaskRecovery(root: string, branch: readonly unknown[]): Promise<string> {
  let git = "Git state unavailable (not a repository or git failed).";
  try {
    const result = await exec(
      "git",
      ["--no-optional-locks", "status", "--porcelain=v1", "--branch", "--untracked-files=no"],
      {
        cwd: root,
        timeout: 1500,
        maxBuffer: 65536,
        windowsHide: true,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
      },
    );
    const lines = result.stdout.trim().split(/\r?\n/);
    git = `${oneLine(lines[0] ?? "", 90)}; ${Math.max(0, lines.length - 1)} uncommitted tracked changes${
      lines.length > 1
        ? `: ${lines
            .slice(1, 4)
            .map((line) => oneLine(line, 80))
            .join("; ")}`
        : ""
    }. Untracked files not scanned.`;
  } catch {
    /* A workspace need not be a git repository. */
  }
  const calls = new Map<string, { name: string; input: Record<string, unknown> }>();
  const changed = new Set<string>();
  const checks: string[] = [];
  for (const entry of branch) {
    const message = object(object(entry).message);
    if (message.role === "assistant" && Array.isArray(message.content)) {
      for (const part of message.content) {
        const call = object(part);
        if (
          call.type === "toolCall" &&
          typeof call.id === "string" &&
          typeof call.name === "string"
        )
          calls.set(call.id, { name: call.name, input: object(call.arguments) });
      }
    }
    if (message.role !== "toolResult" || typeof message.toolCallId !== "string") continue;
    const call = calls.get(message.toolCallId);
    if (!call) continue;
    if (
      ["edit", "write"].includes(call.name) &&
      message.isError === false &&
      typeof call.input.path === "string"
    ) {
      changed.delete(call.input.path);
      changed.add(call.input.path);
    }
    const command =
      call.name === "project_verify"
        ? `project_verify ${String(call.input.check)}`
        : call.input.command;
    if (
      typeof command === "string" &&
      (call.name === "project_verify" ||
        /\b(?:test|build|check|typecheck|lint|pytest|clippy)\b/i.test(command))
    )
      checks.push(
        `${oneLine(command, 100)}: ${message.isError === false ? "passed then" : message.isError === true ? "failed" : "unknown"}`,
      );
  }
  let startup = "";
  try {
    const notes = selectProjectNotes(
      await new ProjectNoteStore(root).readCurrent(),
      "startup start dev serve launch запуск",
      80,
    );
    if (notes.length)
      startup = `\nSaved startup reference: ${notes.map(renderProjectNote).join("; ")}`;
  } catch {
    /* The notes extension reports malformed note stores separately. */
  }
  const basic = `Workspace recovery (reference data; verify current state before relying on old checks):\n${git}\nRecent edited paths: ${
    [...changed]
      .slice(-5)
      .map((path) => oneLine(path, 80))
      .join(", ") || "none recorded"
  }\nLast checks: ${checks.slice(-2).join("; ") || "none recorded"}`;
  return basic.length + startup.length <= 1200 ? basic + startup : basic.slice(0, 1200);
}

export function taskRecoveryExtension(
  root: string,
  isEgressBlocked?: () => boolean,
): ExtensionFactory {
  return (pi) => {
    const setReference = installTurnReference(pi);
    let first = true;
    pi.on("session_start", () => {
      first = true;
    });
    pi.on("before_agent_start", async (event, ctx) => {
      if (!ctx.model) return;
      if ((isNoEgress() || isEgressBlocked?.()) && !isLoopbackModel(ctx.model)) return;
      const branch = ctx.sessionManager.getBranch();
      const hasWork = branch.some(
        (entry) => entry.type === "message" && entry.message.role === "toolResult",
      );
      const continuing =
        event.messageType === "user" &&
        /\b(?:continue|resume|carry on)\b|продолж|дальше|возобнов/i.test(event.prompt);
      const shouldRestore = hasWork && (first || continuing);
      first = false;
      if (shouldRestore) setReference(await buildTaskRecovery(root, branch));
    });
  };
}
