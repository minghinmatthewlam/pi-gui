import type { TimelineToolCall } from "../../../contracts/timeline-types";

export type ToolFailureKind = "no-matches" | "timeout" | "launch" | "check" | "generic";

export interface ToolFailure {
  readonly title: string;
  readonly summary: string;
  readonly kind: ToolFailureKind;
}

const SHELL_TOOLS = ["bash", "powershell", "shell", "exec", "terminal"];
const SEARCH_COMMAND = /(?:^|[\\/])(?:rg|grep)(?:\.exe)?$/i;
const CHECK_COMMAND =
  /\b(?:tsc|vitest|jest|mocha|pytest|playwright|eslint|prettier)\b|\bnode\s+--(?:test|check)\b|(?:^|[;&|]\s*)(?:pnpm|npm|yarn|npx)\b.*\b(?:test|tests|typecheck|type-check|lint|build|check|verify)\b/i;
const CHECK_OUTPUT =
  /\berror TS\d+\b|\bAssertionError\b|\bfailing tests\b|^\s*✖\s*|\btests?\s+failed\b|\bTest Files\b.*\bfailed\b/im;
const LAUNCH_FAILURE =
  /not recognized as the name of a cmdlet|not recognized as an internal or external command|is not recognized as|command not found|Cannot find module|MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|Cannot find package|ENOENT|no such file or directory|PathNotFound|ObjectNotFound|Cannot find path|не удается найти путь|No test files found|No tests found/i;
const TIMEOUT_OUTPUT = /\b(?:timed out|timeout|ETIMEDOUT|idle timeout)\b|Command aborted/i;

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

function outputText(output: unknown): string {
  if (typeof output === "string") return output;
  const content = record(output)?.content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((part: unknown) => {
      const item = record(part);
      return item?.type === "text" && typeof item.text === "string" ? [item.text] : [];
    })
    .join("\n");
}

function shellExitCode(output: unknown): number | undefined {
  const details = record(record(output)?.details);
  const shell = record(details?.piGuiShell);
  return typeof shell?.exitCode === "number" && Number.isFinite(shell.exitCode)
    ? shell.exitCode
    : undefined;
}

function commandOf(input: unknown): string {
  if (typeof input === "string") return input;
  const command = record(input)?.command;
  return typeof command === "string" ? command : "";
}

/** True for one search command without shell chaining, pipes or redirection. */
function isStandaloneSearchCommand(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed || /[\r\n]/.test(trimmed)) return false;
  let quote: "'" | '"' | undefined;
  for (let index = 0; index < trimmed.length; index += 1) {
    const char = trimmed[index]!;
    if (quote) {
      if (char === quote) quote = undefined;
      else if (char === "`" && quote === '"') index += 1;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (char === "`" || "|;&><".includes(char) || (char === "(" && trimmed[index + 1] === "("))
      return false;
  }
  if (quote) return false;
  const first = trimmed.split(/\s+/)[0] ?? "";
  return SEARCH_COMMAND.test(first);
}

/** A search command that returned exit 1 with no diagnostic output means zero matches. */
function isSearchNoMatchResult(
  command: string,
  exitCode: number | undefined,
  text: string,
): boolean {
  if (exitCode !== 1 || !isStandaloneSearchCommand(command)) return false;
  const residual = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^(?:\(no output\)|Command exited with code 1\.?)$/i.test(line));
  return residual.length === 0;
}

/** True when a successful shell result was normalized from a search exit 1. */
export function toolNoMatches(item: TimelineToolCall): boolean {
  if (!SHELL_TOOLS.includes(item.toolName)) return false;
  const details = record(record(item.output)?.details);
  const shell = record(details?.piGuiShell);
  return shell?.noMatches === true;
}

export function toolFailure(item: TimelineToolCall): ToolFailure {
  const shell = SHELL_TOOLS.includes(item.toolName);
  const fallbackTitle = shell
    ? "Command failed"
    : ["read", "grep", "find", "ls"].includes(item.toolName)
      ? "Read failed"
      : ["edit", "write"].includes(item.toolName)
        ? "File change failed"
        : "Tool failed";
  const output = item.output;
  const text = outputText(output);
  const detail = item.detail?.trim();
  const summaryText = text || detail || "";
  const exitCode = shellExitCode(output);
  const command = commandOf(item.input);
  let title = fallbackTitle;
  let kind: ToolFailureKind = "generic";
  if (shell) {
    if (isSearchNoMatchResult(command, exitCode, summaryText)) {
      title = "No matches";
      kind = "no-matches";
    } else if (exitCode === 124 || TIMEOUT_OUTPUT.test(summaryText)) {
      title = "Timed out";
      kind = "timeout";
    } else if (LAUNCH_FAILURE.test(summaryText)) {
      title = "Launch failed";
      kind = "launch";
    } else if (CHECK_COMMAND.test(command) || CHECK_OUTPUT.test(summaryText)) {
      title = "Check failed";
      kind = "check";
    }
  }
  if (kind === "no-matches") return { title, summary: "The search found no matches.", kind };
  const lines = summaryText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const significant =
    /(?:\b[\w.]*Error:|\b[\w.]*Exception:|\berror TS\d+\b|\bAssertionError\b|\bfailing tests\b|^\s*✖\s|ENOENT|EACCES|EPERM|permission denied|access is denied|not found|not recognized|timed out|No test files found|No tests found)/i;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]!;
    if (significant.test(line)) return { title, summary: shorten(line), kind };
  }
  return {
    title,
    summary:
      detail && !/^[\[{'"_]/.test(detail)
        ? shorten(detail)
        : "The tool did not complete successfully. Expand details to inspect the original output.",
    kind,
  };
}

function shorten(text: string): string {
  const clean = text.replace(/^[|│┃]\s*/u, "");
  return clean.length > 240 ? `${clean.slice(0, 237)}…` : clean;
}
