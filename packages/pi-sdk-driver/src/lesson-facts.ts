import { createHash } from "node:crypto";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import {
  ProjectNoteStore,
  conflictKeyOf,
  normalizedCommand,
  recordHelpedUsage,
  referencedProjectPaths,
  toolResultFailed,
  type ProjectNote,
} from "./project-notes.js";
import { messageText } from "./session-supervisor-utils.js";

/**
 * Micro-skill facts, MVP: a shell command that failed and a variant that worked become one
 * project note linked to the successful call. Everything here is deterministic — no extra model
 * calls, no new store, and the existing note staleness rules apply (a tool note is dropped from
 * automatic loading as soon as the workspace source changes).
 *
 * Design: docs/agent-adaptation-micro-skills.md.
 */

/** Shell tools only: their failures are about this machine, which is what a lesson can carry. */
const SHELL_TOOLS = new Set(["bash", "powershell"]);
const MAX_LESSONS_PER_RUN = 2;
const MAX_TEXT = 300;
const MIN_SIMILARITY = 0.5;
const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const WRAPPER_TOKENS = new Set([
  "cmd",
  "/c",
  "/d",
  "/s",
  "powershell",
  "powershell.exe",
  "pwsh",
  "pwsh.exe",
  "-command",
  "-noprofile",
  "-noninteractive",
  "set-location",
  "cd",
]);
/** Credentials must never be copied into a durable note. */
const SECRET_PATTERN =
  /\b(?:sk-[A-Za-z0-9]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|Bearer\s+\S{12,}|api[_-]?key\s*=\s*\S{8,}|password\s*=\s*\S{6,})/i;

export interface LessonFact {
  readonly id: string;
  readonly text: string;
  readonly tags: readonly string[];
  /** Successful call the lesson is anchored to. */
  readonly evidenceCallId: string;
  readonly toolName: string;
  readonly checkedAt: string;
  readonly excerpt: string;
  /** Stable key for the failed command, so a newer fix replaces an older one. */
  readonly intentKey: string;
  /** The failed and working commands; scopes the note's freshness. */
  readonly commands: readonly string[];
}

interface ShellCall {
  readonly id: string;
  readonly toolName: string;
  readonly command: string;
}

interface ShellResult {
  readonly callId: string;
  readonly toolName: string;
  readonly command: string;
  readonly isError: boolean;
  readonly text: string;
  readonly checkedAt: string;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

function commandOf(call: { readonly name?: unknown; readonly arguments?: unknown }): string {
  const args = object(call.arguments);
  const command = args?.command;
  return typeof command === "string" ? command.replace(/\s+/g, " ").trim() : "";
}

function intentTokens(command: string): Set<string> {
  const tokens = command
    .toLowerCase()
    .replace(/["'`]/g, " ")
    .split(/[^a-z0-9_.\-/]+/)
    .filter((token) => token.length >= 3);
  return new Set(tokens);
}

function similarity(left: Set<string>, right: Set<string>): number {
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  const union = left.size + right.size - shared;
  return union === 0 ? 0 : shared / union;
}

function lessonId(toolName: string, failed: string, worked: string): string {
  const digest = createHash("sha256").update(`${toolName}\n${failed}\n${worked}`).digest("hex");
  return `lesson-${digest.slice(0, 12)}`;
}

function lessonIntentKey(toolName: string, failed: string): string {
  const digest = createHash("sha256")
    .update(`${toolName}\n${normalizedCommand(failed)}`)
    .digest("hex");
  return `lesson:${toolName}:${digest.slice(0, 12)}`;
}

/** Words after dropping env assignments, shell wrappers and option flags. */
function coreTokens(command: string): string[] {
  return command
    .toLowerCase()
    .replace(/["'`]/g, " ")
    .split(/[^a-z0-9_.\-/=]+/)
    .filter(Boolean)
    .filter((token) => !/^[a-z_][a-z0-9_]*=/.test(token))
    .filter((token) => !/^\d+$/.test(token))
    .filter((token) => !WRAPPER_TOKENS.has(token))
    .filter((token) => !token.startsWith("-"));
}

/**
 * The part of a command that names what is being fixed: a script after `run`, an existing
 * file-like argument, or the last meaningful verb (`typecheck`, `exit`). Two commands with
 * different targets are a different attempt (npm run build vs npm run test), not a fix.
 */
function commandTarget(command: string): string {
  const tokens = coreTokens(command);
  const runIndex = tokens.findIndex(
    (token, index) => index > 0 && PACKAGE_MANAGERS.has(tokens[index - 1]!) && token === "run",
  );
  if (runIndex >= 0 && tokens[runIndex + 1]) return tokens[runIndex + 1]!;
  const fileLike = tokens.find((token) => /\.[a-z0-9]{1,8}$/i.test(token));
  if (fileLike) return fileLike;
  const meaningful = tokens.filter((token) => !token.startsWith("@") && !token.includes("/"));
  return meaningful[meaningful.length - 1] ?? tokens[tokens.length - 1] ?? "";
}

function isFixOfSameProblem(failure: ShellResult, success: ShellResult): boolean {
  if (failure.toolName !== success.toolName) return false;
  if (normalizedCommand(failure.command) === normalizedCommand(success.command)) return false;
  if (SECRET_PATTERN.test(failure.command) || SECRET_PATTERN.test(success.command)) return false;
  const failureTarget = commandTarget(failure.command);
  const successTarget = commandTarget(success.command);
  if (!failureTarget || failureTarget !== successTarget) return false;
  return similarity(intentTokens(failure.command), intentTokens(success.command)) >= MIN_SIMILARITY;
}

function firstLine(text: string, limit: number): string {
  const line = text.split(/\r?\n/).find((row) => row.trim()) ?? text;
  return line.replace(/\s+/g, " ").trim().slice(0, limit);
}

/**
 * Walks one branch and returns at most one lesson per failed command that later worked in a
 * different form. Order matters: only a success after the failure counts, so a lesson can never
 * describe a fix that happened before the error.
 */
export function extractLessonFacts(branch: readonly unknown[]): LessonFact[] {
  const calls = new Map<string, ShellCall>();
  const results: ShellResult[] = [];
  for (const raw of branch) {
    const entry = object(raw);
    const message = object(entry?.message);
    if (!message) continue;
    const content = Array.isArray(message.content) ? message.content : [];
    if (message.role === "assistant") {
      for (const part of content) {
        const call = object(part);
        if (call?.type !== "toolCall" || typeof call.id !== "string") continue;
        const toolName = String(call.name ?? "");
        if (!SHELL_TOOLS.has(toolName)) continue;
        const command = commandOf(call);
        if (!command) continue;
        calls.set(call.id, { id: call.id, toolName, command });
      }
      continue;
    }
    if (message.role !== "toolResult" || typeof message.toolCallId !== "string") continue;
    const call = calls.get(message.toolCallId);
    if (!call) continue;
    results.push({
      callId: call.id,
      toolName: call.toolName,
      command: call.command,
      isError: toolResultFailed(message as unknown as Record<string, unknown>),
      text: messageText(message as unknown as Record<string, unknown>).slice(0, 600),
      checkedAt:
        typeof entry?.timestamp === "string" && Number.isFinite(Date.parse(entry.timestamp))
          ? entry.timestamp
          : new Date().toISOString(),
    });
  }

  const lessons = new Map<string, LessonFact>();
  const failures: ShellResult[] = [];
  for (const current of results) {
    if (current.isError) {
      failures.push(current);
      continue;
    }
    // Pair the latest still-unused failure that describes the same target. A later identical
    // failure supersedes an earlier one, and one failure cannot spawn several conflicting fixes.
    let matchedIndex = -1;
    for (let index = failures.length - 1; index >= 0; index -= 1) {
      if (isFixOfSameProblem(failures[index]!, current)) {
        matchedIndex = index;
        break;
      }
    }
    if (matchedIndex === -1) continue;
    const failure = failures.splice(matchedIndex, 1)[0]!;
    const failed = firstLine(failure.command, 120);
    const worked = firstLine(current.command, 120);
    const reason = firstLine(failure.text, 80);
    const id = lessonId(current.toolName, failure.command, current.command);
    if (lessons.has(id)) continue;
    lessons.set(id, {
      id,
      text: `"${failed}" failed (${reason}); "${worked}" worked on this machine. Recheck before reuse.`.slice(
        0,
        MAX_TEXT,
      ),
      tags: ["lesson", current.toolName],
      evidenceCallId: current.callId,
      toolName: current.toolName,
      checkedAt: current.checkedAt,
      excerpt:
        `Failed: ${firstLine(failure.command, 100)} → Worked: ${firstLine(current.command, 100)}`.slice(
          0,
          MAX_TEXT,
        ),
      intentKey: lessonIntentKey(current.toolName, failure.command),
      commands: [failure.command, current.command],
    });
  }
  return [...lessons.values()];
}

export function lessonFactsExtension(
  root: string,
  isEnabled: () => boolean = () => true,
  onSaved?: (sessionId: string, note: string) => void,
  onHelped?: (sessionId: string, note: string) => void,
): ExtensionFactory {
  return (pi) => {
    const store = new ProjectNoteStore(root);
    pi.on("agent_end", async (_event, ctx) => {
      // Read per run so the Settings toggle applies without restarting the session.
      if (!isEnabled()) return;
      if (process.env.PI_GUI_LESSON_FACTS === "0") return;
      if (!ctx.model) return;
      try {
        const branch = ctx.sessionManager.getBranch();
        const sessionId =
          typeof ctx.sessionManager.getSessionId === "function"
            ? ctx.sessionManager.getSessionId()
            : "";
        const facts = extractLessonFacts(branch).slice(0, MAX_LESSONS_PER_RUN);
        const existing = facts.length > 0 ? await store.read() : [];
        let savedAny = false;
        const savedIds: string[] = [];
        for (const fact of facts) {
          const saved = existing.find((note) => note.id === fact.id);
          if (saved?.text === fact.text) continue;
          // A newer fix for the same failed command replaces the contradiction.
          for (const old of existing) {
            if (old.id === fact.id || !old.tags.includes("lesson")) continue;
            if (conflictKeyOf(old) !== fact.intentKey) continue;
            await store.remove(old.id);
          }
          const paths = await referencedProjectPaths(root, fact.commands);
          const note: ProjectNote = {
            id: fact.id,
            text: fact.text,
            tags: [...fact.tags],
            checkedAt: fact.checkedAt,
            source: {
              kind: "tool",
              id: fact.evidenceCallId,
              toolName: fact.toolName,
              excerpt: fact.excerpt,
              intentKey: fact.intentKey,
              ...(fact.commands[1]
                ? {
                    workingCommand: fact.commands[1],
                    workingCommands: [fact.commands[1]],
                  }
                : {}),
              fingerprintKind: paths.length > 0 ? "paths" : "none",
              ...(paths.length > 0 ? { paths } : {}),
            },
          };
          await store.put(note);
          savedIds.push(note.id);
          savedAny = true;
        }
        if (savedAny) onSaved?.(sessionId, facts[0]?.text ?? "lesson");
        // A lesson generated by this very run was not injected, so it cannot have helped it.
        const helped = await recordHelpedUsage(store, branch, "lesson", savedIds);
        if (helped.length > 0) onHelped?.(sessionId, helped[0]!.text);
      } catch {
        // Learning must never break a run; a skipped lesson is re-derived from the next branch.
      }
    });
  };
}
