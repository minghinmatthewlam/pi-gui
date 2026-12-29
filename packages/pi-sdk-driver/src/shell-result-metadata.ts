import { isAbsolute, resolve } from "node:path";

export type ShellBackgroundKind = "powershell-background" | "cmd-background" | "posix-background";

/** Conservative detection of commands that ask the shell to return before a child finishes. */
export function shellBackgroundKind(command: string): ShellBackgroundKind | undefined {
  if (/\bStart-(?:Process|Job|ThreadJob)\b/i.test(command)) return "powershell-background";
  if (/(?:^|[;&|]\s*)start\s+\/b\b/i.test(command)) return "cmd-background";
  if (/(?:^|[^>])&\s*$/.test(command.trim())) return "posix-background";
  return undefined;
}

const CWD_CHANGE =
  /^\s*(?:cd|Set-Location|sl)\s+(?:(?:\/d|-Path)\s+)?(?:"([^"]+)"|'([^']+)'|([^;&|\r\n]+?))\s*(?:&&|;|\r?\n|$)/i;

/**
 * Follows leading literal cd/Set-Location segments so shell metadata reports the
 * directory later commands actually use. Dynamic paths (variables, ~, -) stay at base.
 */
export function effectiveShellCwd(command: string, baseCwd: string): string {
  let cwd = baseCwd;
  let rest = command.trim();
  for (let count = 0; count < 8; count += 1) {
    const match = CWD_CHANGE.exec(rest);
    if (!match) break;
    const target = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    if (!target || target === "-" || /[$%`]/.test(target) || target.startsWith("~")) break;
    cwd = isAbsolute(target) ? resolve(target) : resolve(cwd, target);
    rest = rest.slice(match[0].length).trimStart();
  }
  return cwd;
}

const SEARCH_COMMAND = /(?:^|[\\/])(?:rg|grep)(?:\.exe)?$/i;

/** True for one search command without shell chaining, pipes or redirection. */
export function isStandaloneSearchCommand(command: string): boolean {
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
export function isSearchNoMatchResult(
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

export function shellResultHint(metadata: {
  readonly cwd: string;
  readonly baseCwd: string;
  readonly background?: ShellBackgroundKind;
}): string | undefined {
  const lines: string[] = [];
  if (metadata.cwd !== metadata.baseCwd) lines.push(`Shell cwd: ${metadata.cwd}`);
  if (metadata.background) {
    lines.push(
      `Shell background (${metadata.background}): the shell returned before background work necessarily finished; verify its result or PID before treating it as complete`,
    );
  }
  return lines.length > 0 ? `[${lines.join(" | ")}]` : undefined;
}
