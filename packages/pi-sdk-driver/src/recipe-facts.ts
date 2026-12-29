import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { join } from "node:path";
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
 * Micro-skill recipes, MVP: a completed request whose work ended with a real verification
 * command becomes one short note — "for a request like this, this is how the project was
 * checked". Deterministic, no model calls, and the fact is a normal project note, so the note
 * staleness rules and the injection budget apply unchanged.
 *
 * Recipes stay in the notes store rather than `.pi/skills`: a generated recipe is a command
 * sequence, not prose, and hand-written skills keep their existing `/skill` flow.
 */

const MAX_RECIPES = 8;
const MAX_TEXT = 300;
const RECIPE_TAG = "recipe";
const MAX_COMMANDS = 3;
const SUMMARY_LENGTH = 80;
const SECRET_PATTERN =
  /\b(?:sk-[A-Za-z0-9]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|Bearer\s+\S{12,}|api[_-]?key\s*=\s*\S{8,}|password\s*=\s*\S{6,})/i;
/** Commands whose success means "this checks the project": they are worth repeating. */
const VERIFICATION_COMMAND =
  /\b(?:pnpm|npm|yarn|bun|cargo|go|dotnet|pytest|vitest|jest|playwright)\b[^\n]*\b(?:test|build|check|typecheck|lint|e2e)\b/i;
const VERIFICATION_KINDS = ["typecheck", "lint", "build", "test", "e2e", "check", "files"];
/** Project manifests that define how checks run; changing one invalidates its recipes. */
const ROOT_MANIFESTS = [
  "package.json",
  "pnpm-workspace.yaml",
  "pnpm-lock.yaml",
  "package-lock.json",
  "yarn.lock",
  "bun.lockb",
  "tsconfig.json",
  "Cargo.toml",
  "Cargo.lock",
  "pyproject.toml",
  "go.mod",
];

export interface RecipeFact {
  readonly id: string;
  readonly text: string;
  readonly tags: readonly string[];
  readonly evidenceCallId: string;
  readonly checkedAt: string;
  readonly excerpt: string;
  /** Stable key for the verification intent; replaces older recipes of the same kind. */
  readonly intentKey: string;
  /** Verification commands that closed the request; used for helped accounting. */
  readonly commands: readonly string[];
}

function verificationKind(command: string): string {
  const verify = /^project_verify\s+(.+)$/i.exec(command.trim());
  if (verify) {
    const check = verify[1]!
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-");
    return `pv:${check.slice(0, 48)}`;
  }
  const kinds = VERIFICATION_KINDS.filter((kind) =>
    new RegExp(`\\b${kind}\\b`, "i").test(command),
  ).sort();
  return kinds.length > 0
    ? `sh:${kinds.join("+")}`
    : `sh:${createHash("sha256").update(command).digest("hex").slice(0, 8)}`;
}

/**
 * Dedupe key based on what kind of verification was run, not the exact package manager or
 * command text. `npm run build` and `pnpm run build` are one intent, so switching managers
 * replaces the stale recipe instead of leaving both.
 */
export function recipeIntentKey(commands: readonly string[]): string {
  const profile = [...new Set(commands.map(verificationKind))].sort().join(",");
  return `recipe:${profile}`.slice(0, 120);
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * Files a recipe's freshness depends on: files named in its commands plus root and ancestor
 * manifests (package manager, scripts, tsconfig). Bounded to the note schema's 8 paths.
 */
async function recipePaths(root: string, commands: readonly string[]): Promise<string[]> {
  const referenced = await referencedProjectPaths(root, commands);
  const paths = new Set(referenced);
  for (const path of referenced) {
    const parts = path.split("/");
    for (let depth = 1; depth < parts.length; depth += 1) {
      const manifest = `${parts.slice(0, depth).join("/")}/package.json`;
      if (await isFile(join(root, manifest))) paths.add(manifest);
    }
  }
  for (const manifest of ROOT_MANIFESTS) {
    if (paths.size >= 8) break;
    if (await isFile(join(root, manifest))) paths.add(manifest);
  }
  return [...paths].slice(0, 8);
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

function commandOf(call: { readonly name?: unknown; readonly arguments?: unknown }): string {
  const args = object(call.arguments);
  const command = args?.command;
  return typeof command === "string" ? command.replace(/\s+/g, " ").trim() : "";
}

function summaryOf(prompt: string): string {
  const line = prompt.replace(/\s+/g, " ").trim();
  return line.length > SUMMARY_LENGTH ? `${line.slice(0, SUMMARY_LENGTH - 1)}…` : line;
}

/** One recipe per verified request: the last user prompt plus the checks that closed it. */
export function extractRecipeFacts(branch: readonly unknown[]): RecipeFact[] {
  let lastUserIndex = -1;
  let prompt = "";
  for (let index = 0; index < branch.length; index += 1) {
    const message = object(object(branch[index])?.message);
    if (message?.role !== "user") continue;
    const text = messageText(message as unknown as Record<string, unknown>)
      .replace(/\s+/g, " ")
      .trim();
    if (!text) continue;
    lastUserIndex = index;
    prompt = text;
  }
  if (lastUserIndex === -1 || !prompt || SECRET_PATTERN.test(prompt)) return [];

  const calls = new Map<string, { name: string; command: string; check: string }>();
  const checks: { callId: string; command: string; checkedAt: string }[] = [];
  let endedInError = false;
  for (let index = 0; index < branch.length; index += 1) {
    const entry = object(branch[index]);
    const message = object(entry?.message);
    if (!message) continue;
    if (message.role === "assistant") {
      for (const part of Array.isArray(message.content) ? message.content : []) {
        const call = object(part);
        if (call?.type !== "toolCall" || typeof call.id !== "string") continue;
        const check = object(call.arguments)?.check;
        calls.set(call.id, {
          name: String(call.name ?? ""),
          command: commandOf(call),
          check: typeof check === "string" ? check : "",
        });
      }
      if (
        index > lastUserIndex &&
        typeof message.stopReason === "string" &&
        message.stopReason === "error"
      )
        endedInError = true;
      continue;
    }
    if (message.role !== "toolResult" || typeof message.toolCallId !== "string") continue;
    if (index <= lastUserIndex || toolResultFailed(message as Record<string, unknown>)) continue;
    const call = calls.get(message.toolCallId);
    if (!call) continue;
    const verification =
      call.name === "project_verify" ? `project_verify ${call.check}`.trim() : call.command;
    if (!verification) continue;
    if (call.name !== "project_verify" && !VERIFICATION_COMMAND.test(verification)) continue;
    checks.push({
      callId: message.toolCallId,
      command: verification,
      checkedAt:
        typeof entry?.timestamp === "string" && Number.isFinite(Date.parse(entry.timestamp))
          ? entry.timestamp
          : new Date().toISOString(),
    });
  }
  if (!checks.length || endedInError) return [];

  const unique: { callId: string; command: string; checkedAt: string }[] = [];
  for (const check of checks) {
    if (unique.some((entry) => entry.command === check.command)) continue;
    unique.push(check);
  }
  const chosen = unique.slice(-MAX_COMMANDS);
  const commands = chosen.map((check) => normalizedCommand(check.command));
  const digest = createHash("sha256").update(commands.join("\n")).digest("hex");
  const sequence = commands.join("; ");
  return [
    {
      id: `recipe-${digest.slice(0, 12)}`,
      text: `For "${summaryOf(prompt)}" these checks worked: ${sequence}`.slice(0, MAX_TEXT),
      tags: [RECIPE_TAG, "verification"],
      evidenceCallId: chosen[chosen.length - 1]!.callId,
      checkedAt: chosen[chosen.length - 1]!.checkedAt,
      excerpt: sequence.slice(0, MAX_TEXT),
      intentKey: recipeIntentKey(commands),
      commands,
    },
  ];
}

export function recipeFactsExtension(
  root: string,
  isEnabled: () => boolean = () => true,
  onSaved?: (sessionId: string, note: string) => void,
  onHelped?: (sessionId: string, note: string) => void,
): ExtensionFactory {
  return (pi) => {
    const store = new ProjectNoteStore(root);
    pi.on("agent_end", async (_event, ctx) => {
      if (!isEnabled()) return;
      if (process.env.PI_GUI_RECIPE_FACTS === "0") return;
      if (!ctx.model) return;
      try {
        const branch = ctx.sessionManager.getBranch();
        const sessionId =
          typeof ctx.sessionManager.getSessionId === "function"
            ? ctx.sessionManager.getSessionId()
            : "";
        const fact = extractRecipeFacts(branch)[0];
        let savedId: string | undefined;
        if (fact) {
          const existing = await store.read();
          const same = existing.find((note) => note.id === fact.id);
          if (same?.text !== fact.text) {
            const paths = await recipePaths(root, fact.commands);
            const note: ProjectNote = {
              id: fact.id,
              text: fact.text,
              tags: [...fact.tags],
              checkedAt: fact.checkedAt,
              source: {
                kind: "tool",
                id: fact.evidenceCallId,
                toolName: "project_verify",
                excerpt: fact.excerpt,
                intentKey: fact.intentKey,
                workingCommands: [...fact.commands],
                fingerprintKind: paths.length > 0 ? "paths" : "none",
                ...(paths.length > 0 ? { paths } : {}),
              },
            };
            // Same verification intent with a different command or package manager: replace it.
            for (const old of existing) {
              if (old.id === fact.id || !old.tags.includes(RECIPE_TAG)) continue;
              if (conflictKeyOf(old) !== fact.intentKey) continue;
              await store.remove(old.id);
            }
            // Keep a bounded set: the oldest recipe leaves before the new one arrives.
            const recipes = existing
              .filter(
                (entry) =>
                  entry.tags.includes(RECIPE_TAG) &&
                  entry.id !== fact.id &&
                  conflictKeyOf(entry) !== fact.intentKey,
              )
              .sort((left, right) => left.checkedAt.localeCompare(right.checkedAt));
            for (const old of recipes.slice(0, Math.max(0, recipes.length - (MAX_RECIPES - 1))))
              await store.remove(old.id);
            await store.put(note);
            savedId = note.id;
            onSaved?.(sessionId, note.text);
          }
        }
        const helped = await recordHelpedUsage(store, branch, RECIPE_TAG, savedId ? [savedId] : []);
        if (helped.length > 0) onHelped?.(sessionId, helped[0]!.text);
      } catch {
        // Learning must never break a run.
      }
    });
  };
}
