import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { messageText } from "./session-supervisor-utils.js";

/** A command whose failure is a verification result, not an exploratory miss. */
const RUNNER =
  /\b(?:pnpm|npm|yarn|bun)(?:\.cmd)?(?:\s+(?:--filter|--dir|-C)\s+\S+)*\s+(?:(?:exec|run)\s+)?(?:playwright\s+test|vitest|jest|test[\w:-]*|typecheck|lint|build|check)\b|\b(?:npx\s+)?(?:playwright\s+test|vitest|jest)\b|\bnode(?:\.exe)?\s+--test\b|\btsc\b|\bcargo\s+(?:test|check|build|clippy)\b|\bgo\s+(?:test|build|vet)\b|\bpytest\b|\b(?:powershell|pwsh)(?:\.exe)?\b[^\n;&|]*(?:build|package|release|verify|check|test|start|launch)[^\s;&|"']*\.(?:ps1|bat|cmd)\b/i;

const STOP_WORDS = new Set([
  "pnpm",
  "npm",
  "yarn",
  "bun",
  "node",
  "exec",
  "run",
  "test",
  "tests",
  "build",
  "typecheck",
  "lint",
  "playwright",
  "cargo",
  "check",
  "files",
  "project",
  "verify",
  "bash",
  "powershell",
  "spec",
]);

export function isVerificationCommand(command: string): boolean {
  return RUNNER.test(command);
}

/** Distinctive words a final report would name when it admits this failure. */
export function reportTokens(key: string): string[] {
  const words = key.match(/[A-Za-z0-9_.-]{4,}/g) ?? [];
  return [...new Set(words)]
    .map((word) => word.split(".")[0] ?? word)
    .filter((word) => !STOP_WORDS.has(word.toLowerCase()))
    .slice(0, 4);
}

/** What a verification command runs: runner, options, named targets and wrapper context. */
interface VerificationShape {
  readonly runner: string;
  readonly flags: string[];
  readonly targets: string[];
  readonly cwd?: string;
  readonly env?: string[];
}

function splitShellStatements(command: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let quote: string | undefined;
  let depth = 0;
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]!;
    if (quote) {
      if (char === quote) quote = undefined;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "(" || char === "{") depth += 1;
    else if (char === ")" || char === "}") depth = Math.max(0, depth - 1);
    if (depth === 0 && (char === ";" || char === "\n" || char === "\r")) {
      parts.push(command.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(command.slice(start));
  return parts;
}

function beforePipeline(statement: string): string {
  let quote: string | undefined;
  let depth = 0;
  for (let index = 0; index < statement.length; index += 1) {
    const char = statement[index]!;
    if (quote) {
      if (char === quote) quote = undefined;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "(" || char === "{") depth += 1;
    else if (char === ")" || char === "}") depth = Math.max(0, depth - 1);
    if (depth === 0 && char === "|" && statement[index - 1] !== "|" && statement[index + 1] !== "|")
      return statement.slice(0, index);
  }
  return statement;
}

function normalizePath(value: string): string {
  return value
    .trim()
    .replace(/^["']|["']$/g, "")
    .replace(/\\/g, "/")
    .replace(/\/+$/g, "")
    .toLowerCase();
}

function normalizeRunner(runner: string): string {
  return runner
    .toLowerCase()
    .replace(/\s+run\s+/, " ")
    .replace(/\s+/g, " ");
}

/** Undefined for an unknown wrapper or an unreadable directory change. */
function verificationShape(command: string): VerificationShape | undefined {
  const statements = splitShellStatements(command);
  const env: string[] = [];
  let cwd: string | undefined;
  let shape: VerificationShape | undefined;
  for (const raw of statements) {
    const statement = raw.trim();
    if (!statement) continue;
    const location = /^(?:Set-Location|Push-Location|cd)\s+(.+)$/i.exec(statement);
    if (location) {
      cwd = normalizePath(location[1] ?? "");
      continue;
    }
    const assignment = /^[$]env:([A-Za-z_][\w]*)\s*=\s*(.+)$/i.exec(statement);
    if (assignment) {
      env.push(`${assignment[1]}=${normalizePath(assignment[2] ?? "")}`);
      continue;
    }
    const base = beforePipeline(statement)
      .replace(/\s*2>&1\s*$/, "")
      .trim();
    if (!isVerificationCommand(base)) continue;
    const runner = RUNNER.exec(base);
    if (!runner) continue;
    // A leading cd on the same statement (`cd test && node --test`) is not a known wrapper:
    // the working directory is unreadable, so it must not clear another failure.
    const prefix = base.slice(0, runner.index).trim();
    if (prefix && !/^(?:(?:pnpm|npm|yarn|bun)(?:\.cmd)?\s+exec\s+|npx\s+)$/i.test(prefix)) continue;
    if (shape) return undefined;
    const flags: string[] = [];
    const targets: string[] = [];
    const rest = base.slice(runner.index + runner[0].length);
    for (const word of rest.match(/"[^"]*"|'[^']*'|[^\s"']+/g) ?? []) {
      const token = word
        .replaceAll("\\", "/")
        .replace(/^(?:\.\/)+/, "")
        .replace(/^["']|["']$/g, "");
      (token.startsWith("-") ? flags : targets).push(token);
    }
    shape = {
      runner: normalizeRunner(runner[0]),
      flags: flags.sort(),
      targets,
      ...(cwd ? { cwd } : {}),
      ...(env.length ? { env: env.sort() } : {}),
    };
  }
  return shape;
}

function sameContext(left: VerificationShape, right: VerificationShape): boolean {
  return (
    (left.cwd ?? "") === (right.cwd ?? "") &&
    (left.env ?? []).join("\n") === (right.env ?? []).join("\n")
  );
}

function isDynamicTarget(target: string): boolean {
  return /[$*?[\]]/.test(target);
}

/** A deleted temporary Playwright spec cannot remain a blocker after a green Playwright run. */
function missingPlaywrightSpec(shape: VerificationShape, cwd: string | undefined): boolean {
  if (!/playwright/i.test(shape.runner)) return false;
  const specs = shape.targets.filter((target) => /\.(?:spec|test)\.[cm]?[jt]sx?$/i.test(target));
  return specs.length > 0 && specs.every((target) => !existsSync(resolve(cwd ?? ".", target)));
}

/** The passing run is the same runner with the same options and names every failed target. */
function answers(passed: VerificationShape, failed: VerificationShape, cwd?: string): boolean {
  if (passed.runner !== failed.runner) return false;
  if (passed.flags.join(" ") !== failed.flags.join(" ")) return false;
  if (!sameContext(passed, failed)) return false;
  if (failed.targets.length === 0) return false;
  const dynamic = failed.targets.filter(isDynamicTarget);
  const concrete = failed.targets.filter((target) => !isDynamicTarget(target));
  if (dynamic.length > 0) {
    return passed.targets.length > 0 && concrete.every((target) => passed.targets.includes(target));
  }
  if (failed.targets.every((target) => passed.targets.includes(target))) return true;
  return missingPlaywrightSpec(failed, cwd);
}

function verificationKey(
  toolName: string,
  input: Record<string, unknown>,
): { key: string; label: string; shape: VerificationShape | undefined } | undefined {
  if (toolName === "project_verify") {
    const check = typeof input.check === "string" ? input.check : "check";
    return { key: `project_verify:${check}`, label: `project_verify ${check}`, shape: undefined };
  }
  if (toolName !== "bash" && toolName !== "powershell") return undefined;
  const command = typeof input.command === "string" ? input.command : "";
  if (!isVerificationCommand(command)) return undefined;
  const normalized = command.replace(/\s+/g, " ").trim();
  return {
    key: normalized.slice(0, 200),
    label: normalized.slice(0, 140),
    shape: verificationShape(command),
  };
}

function resultText(event: { content?: readonly { type?: string; text?: string }[] }): string {
  const content = event.content;
  if (!content) return "";
  return content
    .filter(
      (part): part is { type?: string; text: string } =>
        part?.type === "text" && typeof part.text === "string",
    )
    .map((part) => part.text)
    .join("\n");
}

/** A shell wrapper can hide the runner's nonzero exit status behind a final Write-Output. */
function verificationFailed(event: {
  isError?: boolean;
  content?: readonly { type?: string; text?: string }[];
}): boolean {
  if (event.isError) return true;
  const text = resultText(event);
  return (
    /(?:^|[\r\n; ])(?:PW|TSC|BUILD|TEST|CHECK|CARGO)_EXIT\s*=\s*[1-9]\d*\b/i.test(text) ||
    /\[Verification summary: exit=[1-9]\d*/i.test(text)
  );
}

function lastAssistantText(branch: readonly { type?: string; message?: unknown }[]): string {
  for (let index = branch.length - 1; index >= 0; index -= 1) {
    const entry = branch[index];
    const message = entry?.message as { role?: string } | undefined;
    if (entry?.type === "message" && message?.role === "assistant")
      return messageText(message as Record<string, unknown>);
  }
  return "";
}

/**
 * A failed test/build must not disappear behind a later green run. Before a run settles, an
 * unmentioned failed verification forces one more request: rerun it or name it as a blocker.
 * Session 01a246f1 reported "519 unit passed" after two core specs had just failed.
 */
export const verificationLedgerExtension: ExtensionFactory = (pi) => {
  const failed = new Map<string, { label: string; shape: VerificationShape | undefined }>();
  // Allow one correction and one follow-up when the failed check is still unacknowledged.
  const maxNudges = 2;
  let nudges = 0;
  let awaitingUser = false;
  pi.on("before_agent_start", (event) => {
    if (event.messageType === "custom") return;
    failed.clear();
    nudges = 0;
    awaitingUser = false;
  });
  pi.on("tool_result", (event, ctx) => {
    if (!ctx.model) return;
    if (
      !event.isError &&
      (event.toolName === "ask_user" ||
        (event.toolName === "goal_status" && event.input?.action === "blocked"))
    )
      awaitingUser = true;
    const entry = verificationKey(event.toolName, event.input ?? {});
    if (!entry) return;
    if (verificationFailed(event))
      failed.set(entry.key, { label: entry.label, shape: entry.shape });
    else {
      failed.delete(entry.key);
      // A wider run that passed includes the failed one (R9 T01: one red file, then two green).
      // Dynamic glob/variable targets and deleted temporary Playwright specs are stale once
      // a matching green run passes; they cannot be rerun literally.
      if (entry.shape)
        for (const [key, record] of failed)
          if (record.shape && answers(entry.shape, record.shape, ctx.cwd)) failed.delete(key);
    }
  });
  pi.on("agent_before_settle", (event, ctx) => {
    if (event.outcome !== "completed" || nudges >= maxNudges || failed.size === 0) return;
    // The returned context entry makes continuation valid even after a final assistant reply.
    if (!ctx.model) return;
    const text = lastAssistantText(ctx.sessionManager.getBranch());
    const admittedFailure =
      /fail|failed|ошиб|провал|упал|не прошл|pre-existing|preexisting|baseline|предсуществ|до (?:моих )?правок|before (?:my|the) change/i.test(
        text,
      );
    const mentioned = [...failed.keys()].every((key) => {
      const tokens = reportTokens(key);
      // A generic check such as `npm test` has no distinctive token to look for;
      // the admitted-failure sentence is then the only acknowledgement required.
      return (
        tokens.length === 0 ||
        tokens.some((token) => text.toLowerCase().includes(token.toLowerCase()))
      );
    });
    if (admittedFailure && mentioned) return;
    nudges += 1;
    const labels = [...failed.values()].slice(0, 3).map((record) => record.label);
    return {
      continue: !awaitingUser,
      entries: [
        {
          type: "custom_message" as const,
          customType: "pi-gui.verification-ledger",
          display: true,
          content:
            `Unresolved failed check: ${labels.map((label) => `\`${label}\``).join(", ")}. ` +
            (awaitingUser
              ? "Waiting for the user's decision; no automatic retry was started."
              : "Rerun it successfully or name it as a blocker in the final report; do not claim the task is done while it fails."),
        },
      ],
    };
  });
};
