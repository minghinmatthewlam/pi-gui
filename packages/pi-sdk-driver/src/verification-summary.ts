import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { isCustomNodeCheck, runsVerificationCommand } from "./verification-command.js";

/**
 * Structured facts extracted from common test-runner output. These are attached to
 * verification tool results so the model and UI can cite exact counts instead of
 * re-deriving them from mixed suites or trusting memory.
 */
export interface VerificationSummary {
  readonly passed: number;
  readonly failed: number;
  readonly ignored: number;
  readonly suites?: number;
  readonly runner?: string;
}

const CARGO_RESULT = /^test result: (?:ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored;/gm;
const DOTNET_RESULT = /Failed:\s*(\d+),\s*Passed:\s*(\d+),\s*Skipped:\s*(\d+)/;
const MAVEN_RESULT =
  /Tests run:\s*(\d+),\s*Failures:\s*(\d+),\s*Errors:\s*(\d+),\s*Skipped:\s*(\d+)/;
const NODE_LINE = /^(?:ℹ|#)\s+(tests|suites|pass|fail|cancelled|skipped|todo)\s+(\d+)\s*$/gm;
const TEST_LINE = /^\s*Tests:\s*(.+)$/gm;

function count(part: string, label: string): number {
  const match = new RegExp(`(\\d+)\\s+${label}\\b`, "i").exec(part);
  return match ? Number(match[1]) : 0;
}

function cargoSummary(text: string): VerificationSummary | undefined {
  const matches = [...text.matchAll(CARGO_RESULT)];
  if (matches.length === 0) return undefined;
  let passed = 0;
  let failed = 0;
  let ignored = 0;
  for (const match of matches) {
    passed += Number(match[1]);
    failed += Number(match[2]);
    ignored += Number(match[3]);
  }
  return { passed, failed, ignored, suites: matches.length, runner: "cargo" };
}

function nodeSummary(text: string): VerificationSummary | undefined {
  const blocks: Record<string, number>[] = [];
  let current: Record<string, number> | undefined;
  for (const match of text.matchAll(NODE_LINE)) {
    const key = match[1]!;
    const value = Number(match[2]);
    if (key === "tests") {
      current = {};
      blocks.push(current);
    }
    if (!current) continue;
    current[key] = value;
  }
  const block = blocks.at(-1);
  if (!block || block.tests === undefined) return undefined;
  const ignored = (block.skipped ?? 0) + (block.todo ?? 0);
  return {
    passed: block.pass ?? 0,
    failed: block.fail ?? 0,
    ignored,
    ...(block.suites !== undefined ? { suites: block.suites } : {}),
    runner: "node-test",
  };
}

function pytestSummary(text: string): VerificationSummary | undefined {
  const lines = text.split(/\r?\n/).reverse();
  const line = lines.find(
    (candidate) =>
      /\b(?:passed|failed|skipped|errors?|xfailed|xpassed)\b/i.test(candidate) &&
      /\bin\s+\d/i.test(candidate) &&
      /(?:=|\b\d+\s+(?:passed|failed|skipped|errors?|xfailed|xpassed)\b)/i.test(candidate),
  );
  if (!line) return undefined;
  const passed = count(line, "passed");
  const failed = count(line, "failed") + count(line, "error") + count(line, "errors");
  const ignored = count(line, "skipped") + count(line, "xfailed");
  if (!passed && !failed && !ignored) return undefined;
  return { passed, failed, ignored, runner: "pytest" };
}

function jestSummary(text: string): VerificationSummary | undefined {
  const matches = [...text.matchAll(TEST_LINE)];
  const line = matches.at(-1)?.[1];
  if (!line || !/\b(?:passed|failed|skipped|todo)\b/i.test(line)) return undefined;
  const passed = count(line, "passed");
  const failed = count(line, "failed");
  const ignored = count(line, "skipped") + count(line, "todo");
  if (!passed && !failed && !ignored) return undefined;
  const suitesLine = /^\s*Test Suites:\s*(.+)$/m.exec(text)?.[1];
  const suitesMatch = suitesLine ? /(\d+)\s+total\b/i.exec(suitesLine) : null;
  const suites = suitesMatch ? Number(suitesMatch[1]) : undefined;
  return {
    passed,
    failed,
    ignored,
    ...(suites !== undefined ? { suites } : {}),
    runner: "jest/vitest",
  };
}

function dotnetSummary(text: string): VerificationSummary | undefined {
  const match = DOTNET_RESULT.exec(text);
  if (!match) return undefined;
  return {
    passed: Number(match[2]),
    failed: Number(match[1]),
    ignored: Number(match[3]),
    runner: "dotnet",
  };
}

function mavenSummary(text: string): VerificationSummary | undefined {
  const match = MAVEN_RESULT.exec(text);
  if (!match) return undefined;
  return {
    passed: Number(match[1]) - Number(match[2]) - Number(match[3]) - Number(match[4]),
    failed: Number(match[2]) + Number(match[3]),
    ignored: Number(match[4]),
    runner: "maven",
  };
}

/** Parses the first recognized runner format; undefined for unknown or empty output. */
export function summarizeVerificationOutput(text: string): VerificationSummary | undefined {
  return (
    cargoSummary(text) ??
    nodeSummary(text) ??
    pytestSummary(text) ??
    jestSummary(text) ??
    dotnetSummary(text) ??
    mavenSummary(text)
  );
}

export function formatVerificationSummary(
  summary: VerificationSummary | undefined,
  exitCode: number | undefined,
): string | undefined {
  if (!summary && exitCode === undefined) return undefined;
  const parts: string[] = [`exit=${exitCode === undefined ? "unknown" : exitCode}`];
  if (summary) {
    parts.push(
      `passed=${summary.passed}`,
      `failed=${summary.failed}`,
      `ignored=${summary.ignored}`,
    );
    if (summary.suites !== undefined) parts.push(`suites=${summary.suites}`);
    if (summary.runner) parts.push(`runner=${summary.runner}`);
  }
  return `[Verification summary: ${parts.join("; ")}.]`;
}

function exitCodeOf(details: unknown, structuredContent: unknown): number | undefined {
  for (const source of [details, structuredContent]) {
    if (!source || typeof source !== "object" || Array.isArray(source)) continue;
    const record = source as Record<string, unknown>;
    const shell = record.piGuiShell;
    for (const value of [
      shell && typeof shell === "object" ? (shell as Record<string, unknown>).exitCode : undefined,
      record.exitCode,
      record.exit_code,
    ]) {
      if (typeof value === "number" && Number.isFinite(value)) return value;
    }
  }
  return undefined;
}

const SHELL_TOOLS = new Set(["bash", "powershell"]);

function workspaceConfirmedUnchanged(details: unknown): boolean {
  if (!details || typeof details !== "object" || Array.isArray(details)) return false;
  const workspace = (details as { piGuiWorkspace?: unknown }).piGuiWorkspace;
  return Boolean(
    workspace &&
    typeof workspace === "object" &&
    !Array.isArray(workspace) &&
    (workspace as { changed?: unknown }).changed === false,
  );
}

/**
 * Appends deterministic verification facts to shell tool results. It is model-agnostic:
 * every provider sees the same counts and exit status, including when a command exited
 * non-zero or mixed several test suites.
 */
export const verificationSummaryExtension: ExtensionFactory = (pi) => {
  pi.on("tool_result", (event) => {
    if (!SHELL_TOOLS.has(event.toolName)) return;
    const command = typeof event.input?.command === "string" ? event.input.command : "";
    const customNodeCheck =
      workspaceConfirmedUnchanged(event.details) && isCustomNodeCheck(command);
    if (!command || !(runsVerificationCommand(command) || customNodeCheck)) return;
    const existingDetails =
      event.details && typeof event.details === "object" && !Array.isArray(event.details)
        ? (event.details as Record<string, unknown>)
        : undefined;
    if (existingDetails && "piGuiVerification" in existingDetails) return;
    const text = event.content
      .filter((part) => part.type === "text")
      .map((part) => (part as { text?: unknown }).text)
      .filter((part): part is string => typeof part === "string")
      .join("\n");
    const summary = summarizeVerificationOutput(text);
    const exitCode = exitCodeOf(event.details, event.structuredContent);
    const marker = formatVerificationSummary(summary, exitCode);
    if (!marker) return;
    const checkId =
      typeof event.toolCallId === "string" && event.toolCallId.trim()
        ? event.toolCallId.trim()
        : undefined;
    const successful = event.isError !== true && exitCode === 0;
    return {
      content: [
        ...event.content,
        ...(successful && checkId ? [{ type: "text" as const, text: `Check ID: ${checkId}` }] : []),
        { type: "text" as const, text: marker },
      ],
      details: {
        ...(existingDetails ?? {}),
        piGuiVerification: {
          ...(exitCode !== undefined ? { exitCode } : {}),
          ...(summary ?? {}),
        },
      },
      ...(event.structuredContent !== undefined
        ? { structuredContent: event.structuredContent }
        : {}),
    };
  });
};
