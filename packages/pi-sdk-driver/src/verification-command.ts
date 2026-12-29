/**
 * Blank quoted literals and comments while preserving string length and newlines.
 * Shell guards must ignore `;`, `&`, `|` and escape characters inside arguments such as
 * `--test-name-pattern="a|b"` or an inline `node -e` script.
 */
export function stripShellQuotedText(command: string, preserveQuotedNewlines = true): string {
  const out: string[] = [];
  let quote: "'" | '"' | undefined;
  const blank = (start: number, end: number) => {
    for (let index = start; index < end; index += 1) {
      const char = command[index] ?? "";
      out.push(char === "\n" || char === "\r" ? char : " ");
    }
  };
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]!;
    if (quote === "'") {
      if (char === "'") {
        if (command[index + 1] === "'") {
          out.push("  ");
          index += 1;
          continue;
        }
        quote = undefined;
        out.push(" ");
        continue;
      }
      out.push(char === "\n" || char === "\r" ? (preserveQuotedNewlines ? char : " ") : " ");
      continue;
    }
    if (quote === '"') {
      if (char === "`") {
        if (index + 1 < command.length) {
          out.push("  ");
          index += 1;
        } else out.push(" ");
        continue;
      }
      if (char === "\\" && command[index + 1] === '"') {
        out.push("  ");
        index += 1;
        continue;
      }
      if (char === '"') {
        if (command[index + 1] === '"') {
          out.push("  ");
          index += 1;
          continue;
        }
        quote = undefined;
        out.push(" ");
        continue;
      }
      out.push(char === "\n" || char === "\r" ? (preserveQuotedNewlines ? char : " ") : " ");
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      out.push(" ");
      continue;
    }
    if (char === "<" && command[index + 1] === "#") {
      const end = command.indexOf("#>", index + 2);
      const stop = end < 0 ? command.length : end + 2;
      blank(index, stop);
      index = stop - 1;
      continue;
    }
    if (char === "#") {
      let stop = index;
      while (stop < command.length && command[stop] !== "\n" && command[stop] !== "\r") stop += 1;
      blank(index, stop);
      index = stop - 1;
      continue;
    }
    out.push(char);
  }
  return out.join("");
}

/**
 * Strip one trailing diagnostic exit-code print from a standalone check.
 * Models commonly append `; "EXIT=$LASTEXITCODE"` (or Write-Output/echo variants) to
 * display the shell status. The shell wrapper already propagates the real exit code, so
 * this read-only report does not turn the check into a compound command; anything else
 * after the runner (pipes, mutations, extra commands) remains rejected.
 */
const EXIT_REPORT_TAIL =
  /^(?:\s*(?:(?:echo|Write-Output|Write-Host)\s+)?["']?(?:[A-Za-z0-9_-]+[\s_-]+)?(?:EXIT|STATUS|SYNTAX|RESULT|CODE)\s*(?:=|:)\s*\$(?:LASTEXITCODE|\?)["']?\s*|\s*if\s*\(\s*(?:\$LASTEXITCODE\s+(?:-eq|==)\s+0|\$\?)\s*\)\s*\{\s*(?:(?:echo|Write-Output|Write-Host)\s+)?["'][^"']*["']\s*(?:\}\s*else\s*\{\s*(?:(?:echo|Write-Output|Write-Host)\s+)?["'][^"']*["']\s*)?\}\s*)$/i;

export function withoutExitReportTail(command: string): string {
  const separator = stripShellQuotedText(command).lastIndexOf(";");
  if (separator < 0 || !EXIT_REPORT_TAIL.test(command.slice(separator + 1))) return command;
  return command.slice(0, separator).trimEnd();
}

/** Split a shell command on unquoted statement/operator boundaries. */
function shellSegments(command: string): string[] {
  const masked = stripShellQuotedText(command, false);
  const segments: string[] = [];
  let start = 0;
  for (let index = 0; index < masked.length; index += 1) {
    if (/[;&|\r\n]/.test(masked[index]!)) {
      segments.push(command.slice(start, index));
      start = index + 1;
    }
  }
  segments.push(command.slice(start));
  return segments;
}

/** Split only top-level semicolon/newline statements, keeping their text. */
function statementSegments(command: string): string[] {
  const masked = stripShellQuotedText(command, false);
  const segments: string[] = [];
  let start = 0;
  for (let index = 0; index < masked.length; index += 1) {
    if (masked[index] === ";" || masked[index] === "\r" || masked[index] === "\n") {
      const part = command.slice(start, index).trim();
      if (part) segments.push(part);
      start = index + 1;
    }
  }
  const tail = command.slice(start).trim();
  if (tail) segments.push(tail);
  return segments;
}

const FAILURE_GUARD_SEGMENT =
  /^if\s*\(\s*\$LASTEXITCODE\s+(?:-ne|!=)\s*0\s*\)\s*\{\s*exit\s+(?:\$LASTEXITCODE|1)\s*\}$/i;

function isFailureGuardSegment(segment: string): boolean {
  return FAILURE_GUARD_SEGMENT.test(segment.trim());
}

function isExitReportSegment(segment: string): boolean {
  return EXIT_REPORT_TAIL.test(segment.trim());
}

function isConditionalTemporaryCleanupReportSegment(segment: string): boolean {
  const trimmed = segment.trim();
  const match =
    /^if\s*\(\s*-not\s*\(\s*Test-Path\s+(?:"([^"]+)"|'([^']+)'|([^()\s{}]+))\s*\)\s*\)\s*\{\s*(?:Write-Output|Write-Host|echo)(?:\s+(?:"[^"]*"|'[^']*'|[^\s{};]+))?\s*\}$/i.exec(
      trimmed,
    );
  const target = match?.[1] ?? match?.[2] ?? match?.[3] ?? "";
  return Boolean(match && isTemporaryVerificationPath(target));
}

function isTemporaryCleanupSegment(segment: string): boolean {
  return (
    isTemporaryCleanupSegmentBase(segment) ||
    isTemporaryNodeCleanupSegment(segment) ||
    isConditionalTemporaryCleanupReportSegment(segment)
  );
}

/**
 * Temporary verification helpers (scratch scripts, dotfiles, *.tmp probes) are not
 * project source. Creating or deleting one must not stale a check of the product code.
 */
const SCRIPT_FILE = /\.(?:[cm]?js|ts|tsx|jsx)$/i;
const HELPER_STEM = /(?:^|[-_.])(?:scratch|tmp|temp|verify|check|probe|smoke|bench)(?:[-_.]|$)/i;

export function isTemporaryVerificationPath(value: string): boolean {
  const normalized = value
    .trim()
    .replace(/^["']|["']$/g, "")
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "");
  if (!normalized) return false;
  const parts = normalized.split("/").filter(Boolean);
  const base = parts.pop() ?? "";
  if (!base) return false;
  if (/(?:^|\/)(?:scratch|\.tmp)(?:\/|$)/i.test(normalized)) return true;
  if (parts.some((part) => /^(?:src|lib|apps|packages|scripts)$/i.test(part))) return false;
  const helper = SCRIPT_FILE.test(base) && HELPER_STEM.test(base);
  if (parts.some((part) => /^(?:test|tests|__tests__)$/i.test(part))) {
    return helper && !/\.(?:test|spec)\.[^.]+$/i.test(base);
  }
  if (/^\.[^/]*(?:tmp|test|verify|check|probe)/i.test(base)) return true;
  if (/\.tmp(?:\.|$)/i.test(base)) return true;
  if (/^(?:tmp|temp|verify|check|probe)[-_.]/i.test(base)) return true;
  if (/^scratch(?:[-_.]|$)/i.test(base)) return true;
  if (/^test[-_][\w.-]+\.(?:[cm]?js|ts)$/i.test(base)) return true;
  return helper;
}

function isTemporaryCleanupSegmentBase(segment: string): boolean {
  const trimmed = segment.trim();
  if (!/^(?:Remove-Item|Remove-ChildItem|ri|rm|del|erase)\b/i.test(trimmed)) return false;
  const syntax = stripShellQuotedText(trimmed);
  if (/[|&<>]/.test(syntax) || /\$\(/.test(syntax) || syntax.includes("`")) return false;
  const quoted = [...trimmed.matchAll(/"([^"]+)"|'([^']+)'/g)]
    .map((match) => match[1] ?? match[2] ?? "")
    .filter(Boolean);
  let paths = quoted;
  if (!paths.length) {
    const rest = trimmed.replace(/^(?:Remove-Item|Remove-ChildItem|ri|rm|del|erase)\b/i, "");
    paths = rest
      .replace(/[(),]/g, " ")
      .split(/\s+/)
      .filter(Boolean)
      .filter((token) => !token.startsWith("-") && !/^\$/.test(token))
      .filter((token) => !/^(?:Join-Path|SilentlyContinue|Continue|Stop|Ignore)$/i.test(token));
  }
  return paths.length > 0 && paths.every((path) => isTemporaryVerificationPath(path));
}

function isTemporaryNodeCleanupSegment(segment: string): boolean {
  const trimmed = segment.trim();
  if (!/^node(?:\.exe)?\s+(?:-e|--eval)\b/i.test(trimmed)) return false;
  if (/[|&<>]/.test(stripShellQuotedText(trimmed))) return false;
  if (
    /\b(?:writeFile|appendFile|mkdir|rename|copyFile|cpSync|createWriteStream|truncate|open|symlink|link|chmod)\w*\b/i.test(
      trimmed,
    )
  )
    return false;
  const matches = [...trimmed.matchAll(/\.(?:rm|rmSync|unlink|unlinkSync)\(\s*(['"])([^'"]+)\1/g)];
  if (!matches.length) return false;
  const calls = (trimmed.match(/\.(?:rm|rmSync|unlink|unlinkSync)\(/g) ?? []).length;
  return (
    matches.length === calls &&
    matches.every((match) => isTemporaryVerificationPath(match[2] ?? ""))
  );
}

/** True only when a shell command merely removes/reads temporary verification files. */
export function shellChangesOnlyTemporaryArtifacts(command: string): boolean {
  let removed = false;
  for (const segment of statementSegments(command)) {
    if (isTemporaryCleanupSegment(segment)) {
      removed = true;
      continue;
    }
    if (
      /^(?:Test-Path|Write-Output|Write-Host|echo)\b/i.test(segment) &&
      !/[|&<>]/.test(stripShellQuotedText(segment))
    )
      continue;
    if (/^\$[A-Za-z_]\w*\s*=\s*\$LASTEXITCODE\s*$/i.test(segment)) continue;
    if (/^exit\s+\$[A-Za-z_]\w*\s*$/i.test(segment)) continue;
    return false;
  }
  return removed;
}

/**
 * Remove a trailing exit-preserving cleanup of temporary verification files. The check
 * must remain the command whose exit status is preserved; a cleanup that masks a failed
 * check stays compound and ineligible.
 */
function stripVerificationEpilogue(command: string): string {
  let text = withoutExitReportTail(command.trim());
  let segments = statementSegments(text);
  if (!segments.length) return text;
  // Leading temporary cleanup cannot change the product tree or the final check status.
  let first = 0;
  while (first < segments.length - 1 && isTemporaryCleanupSegment(segments[first]!)) first += 1;
  if (first > 0) {
    segments = segments.slice(first);
    text = segments.join("; ");
  }
  if (segments.length < 2) return text;
  // A trailing cleanup is only safe when a failure-preserving exit guard/report follows the
  // check. A bare `check; rm tmp` can mask a failed check on shells without our wrapper.
  let end = segments.length;
  let cleanupStart = end;
  while (cleanupStart > 0 && isTemporaryCleanupSegment(segments[cleanupStart - 1]!))
    cleanupStart -= 1;
  if (cleanupStart > 0 && cleanupStart < end) {
    const previous = segments[cleanupStart - 1]!;
    if (isExitReportSegment(previous) || isFailureGuardSegment(previous)) end = cleanupStart;
  }
  segments = segments.slice(0, end);
  if (segments.length < 2) return segments.join("; ").trim();
  while (
    segments.length > 1 &&
    (isExitReportSegment(segments.at(-1)!) || isFailureGuardSegment(segments.at(-1)!))
  )
    segments = segments.slice(0, -1);
  if (segments.length < 2) return segments.join("; ").trim();
  if (/^exit\s+\$LASTEXITCODE\s*$/i.test(segments.at(-1)!)) segments = segments.slice(0, -1);
  if (segments.length >= 3) {
    const exit = /^exit\s+\$([A-Za-z_]\w*)\s*$/i.exec(segments.at(-1)!);
    if (exit) {
      const variable = exit[1]!;
      const assignment = new RegExp(`^\\$${variable}\\s*=\\s*\\$LASTEXITCODE\\s*$`, "i");
      let assignIndex = -1;
      for (let index = segments.length - 2; index >= 0; index -= 1) {
        const segment = segments[index]!;
        if (isTemporaryCleanupSegment(segment) || isExitReportSegment(segment)) continue;
        if (assignment.test(segment)) assignIndex = index;
        break;
      }
      if (
        assignIndex > 0 &&
        segments
          .slice(assignIndex + 1, -1)
          .every((segment) => isTemporaryCleanupSegment(segment) || isExitReportSegment(segment))
      ) {
        return segments.slice(0, assignIndex).join("; ").trim();
      }
    }
  }
  return segments.join("; ").trim();
}

/** Commands whose exit status is a verification result, not a source change. */
export const CHECK_COMMAND =
  /^(?:cargo\s+(?:check|test|build|clippy|fmt\s+--check)|node(?:\.exe)?\s+--test\b|node(?:\.exe)?\s+(?:--check|-c)\b|(?:npm|pnpm|yarn|bun)(?:\.cmd)?(?:\s+(?:--filter|--dir|-C)\s+\S+)*\s+(?:run\s+)?(?:test[\w:-]*|build|typecheck|lint|check[\w:-]*|game:final)|node(?:\.exe)?\s+\S*gameflow\.mjs\s+(?:--project\s+\S+\s+)?final\b|(?:npm|pnpm|yarn|bun)(?:\.cmd)?(?:\s+(?:--filter|--dir|-C)\s+\S+)*\s+exec\s+(?:playwright\s+test|vitest|jest)\b|(?:npx\s+)?(?:playwright\s+test|vitest|jest)\b|go\s+(?:test|build|vet)\b|pytest|python(?:3|\.exe)?\s+-m\s+(?:pytest|compileall)|dotnet\s+(?:test|build)|(?:npx\s+(?:(?:--yes|-y)\s+)?(?:(?:-p|--package)(?:\s+|=)\S+\s+)?)?tsc\s+(?:-p\s+\S+\s+)?--noEmit\b|(?:npx\s+)?eslint\b|(?:npx\s+)?prettier\s+--check\b|mypy\b|ruff\s+check\b|swift\s+test\b|flutter\s+test\b|deno\s+(?:test|check)\b|gradle\w*\s+(?:test|check)\b|mvn\w*\s+(?:test|verify)\b|git\s+diff\s+--check)\b/i;

/**
 * Tests stop earlier than other commands: a hung test must leave budget to fix what it
 * found (R8 T12: one unbounded request in a red test used the whole default deadline).
 */
export const TEST_COMMAND_TIMEOUT_SECONDS = 120;

const TEST_RUNNER_START =
  /^(?:node(?:\.exe)?\s+(?:--test\b|["']?(?:[^"'\s]*[._/-])?(?:test|spec)[^"'\s]*\.[cm]?js\b)|(?:npx\s+)?(?:playwright\s+test|vitest|jest)\b|(?:npm|pnpm|yarn|bun)(?:\.cmd)?\s+(?:run\s+)?test[\w:-]*\b|(?:cargo|go|dotnet)\s+test\b|pytest\b)/i;

/** True when any segment of a compound command starts a test runner. */
export function runsTestCommand(command: string): boolean {
  return shellSegments(command).some((part) => TEST_RUNNER_START.test(part.trim()));
}

/**
 * A formatter or linter run that rewrites files is a source change, not evidence that the tree
 * passes. `--check` and plain lint runs stay valid.
 */
const MUTATING_FLAG = /(?:^|\s)(?:--fix|--fix-dry-run|--write|--write-only|--in-place)(?:\s|=|$)/i;

/** PowerShell build/package/check scripts whose nonzero exit is verification evidence. */
export function isBuildOrVerificationScript(command: string): boolean {
  return (
    /\b(?:powershell|pwsh)(?:\.exe)?\b[^\n;&|]*(?:build|package|release|verify|check|test|start|launch)[^\s;&|"']*\.(?:ps1|bat|cmd)\b/i.test(
      command,
    ) ||
    /(?:^|[;&\r\n]\s*)(?:&\s*)?["']?(?:[A-Za-z]:)?[^"'\r\n;&|]*[\\/][^"'\r\n;&|]*(?:build|package|release|verify|check|test|start|launch)[^"'\r\n;&|]*\.(?:ps1|bat|cmd)\b/i.test(
      command,
    )
  );
}

const NO_OP_COMMAND =
  /^(?:true|:|exit\s+0|cmd(?:\.exe)?\s+\/c\s+exit\s+0|node(?:\.exe)?\s+-e\s+["']process\.exit\(0\)["']|(?:powershell|pwsh)(?:\.exe)?\s+.*\bexit\s+0["']?)$/i;

/** A leading directory change is not part of the check itself. */
function withoutWorkingDirectory(command: string): string {
  return command.replace(
    /^\s*(?:cd|Set-Location|Push-Location)\s+(?:"[^"]*"|'[^']*'|[^;&|]+?)\s*;\s*/i,
    "",
  );
}

/** The check text without a leading cwd change, with whitespace collapsed for comparisons. */
export function normalizedVerificationCommand(command: string): string {
  return stripVerificationEpilogue(withoutWorkingDirectory(command.trim())).replace(/\s+/g, " ");
}

/**
 * Identity of a verification target for repeat protection and cached failures. Reporter flags,
 * redirects and path spelling do not make a rerun of the same failing test a new diagnostic.
 */
/** Leading environment assignments make a check a different diagnostic from the same runner. */
function environmentChangeKey(command: string): string {
  let rest = command.trim();
  const parts: string[] = [];
  for (let count = 0; count < 8; count += 1) {
    const match =
      /^(?:\$env:[A-Za-z_]\w*\s*=\s*(?:"[^"]*"|'[^']*'|[^;\s]+)\s*;\s*|[A-Za-z_]\w*=\s*(?:"[^"]*"|'[^']*'|[^\s;]+)\s+|set\s+[A-Za-z_]\w*\s*=\s*[^;&\r\n]+?\s*&&\s*)/i.exec(
        rest,
      );
    if (!match) break;
    parts.push(match[0].replace(/\s+/g, " ").trim().toLowerCase());
    rest = rest.slice(match[0].length);
  }
  return parts.join("|");
}

export function verificationTargetKey(command: string): string | undefined {
  if (!runsVerificationCommand(command)) return undefined;
  const env = environmentChangeKey(command);
  const envSuffix = env ? `|env:${env}` : "";
  const files = new Set<string>();
  const filePattern = /(?:^|[\s"'`(=,;])((?:[\w.-]+[\\/])*[\w.-]+\.(?:test|spec)\.[cm]?[jt]sx?)/gi;
  for (const match of command.replace(/\\/g, "/").matchAll(filePattern)) {
    const file = (match[1] ?? "").replace(/^\.\//, "").toLowerCase();
    if (file) files.add(file);
  }
  if (files.size) return `test:${[...files].sort().join(",")}${envSuffix}`;
  const normalized = normalizedVerificationCommand(command);
  const script = normalized.match(
    /^(?:(?:npm|pnpm|yarn|bun)\s+(?:--filter\s+\S+\s+)?(?:run\s+)?(?:test|typecheck|build|lint)[\w:-]*)/i,
  );
  if (script) return `script:${(script[1] ?? script[0]).toLowerCase()}${envSuffix}`;
  return normalized ? `cmd:${normalized.toLowerCase().slice(0, 160)}${envSuffix}` : undefined;
}

/** A standalone command that can be cited as evidence: no chaining or shell syntax. */
export function isVerificationCommand(command: string): boolean {
  const standalone = stripVerificationEpilogue(withoutWorkingDirectory(command.trim())).replace(
    /\s+2>&1$/,
    "",
  );
  const syntax = stripShellQuotedText(standalone, false);
  return Boolean(
    standalone &&
    !/[;&|`\r\n]/.test(syntax) &&
    !standalone.includes("$") &&
    !/(?:^|\s)--(?:help|version)(?:\s|$)/.test(standalone) &&
    !MUTATING_FLAG.test(standalone) &&
    !NO_OP_COMMAND.test(standalone) &&
    CHECK_COMMAND.test(standalone),
  );
}

/** True when any segment of a compound command is a whitelisted check. */
export function runsVerificationCommand(command: string): boolean {
  return shellSegments(command).some((part) => isVerificationCommand(part));
}

/** A whitelisted check, or any standalone custom command explained by a reason. */
function checkCommandSegment(standalone: string, reason?: string): boolean {
  const syntax = stripShellQuotedText(standalone, false);
  if (
    !standalone ||
    /[;&|`\r\n]/.test(syntax) ||
    standalone.includes("$") ||
    /(?:^|\s)--(?:help|version)(?:\s|$)/.test(standalone) ||
    MUTATING_FLAG.test(standalone) ||
    NO_OP_COMMAND.test(standalone)
  )
    return false;
  if (CHECK_COMMAND.test(standalone)) return true;
  return Boolean(
    reason?.trim() &&
    !/^(?:echo|printf|Write-Output|pwd|ls|cat|Get-Content|git\s+(?:status|log|show))\b/i.test(
      standalone,
    ),
  );
}

export function checkCommand(command: string, reason?: string): boolean {
  const standalone = stripVerificationEpilogue(withoutWorkingDirectory(command.trim())).replace(
    /\s+2>&1$/,
    "",
  );
  const segments = statementSegments(standalone);
  if (!segments.length) return false;
  if (segments.length === 1) return checkCommandSegment(segments[0]!, reason);
  // Multiple checks are safe only with an explicit failure guard between every adjacent pair.
  if (segments.length % 2 === 0) return false;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
    if (index % 2 === 0) {
      if (!checkCommandSegment(segment, reason)) return false;
    } else if (!isFailureGuardSegment(segment)) return false;
  }
  return true;
}

const CUSTOM_NODE_CHECK =
  /^node(?:\.exe)?\s+(?:(?:--input-type(?:=|\s+)\S+\s+)?(?:-e|--eval)\b|(?:[A-Za-z]:)?[\w./\\-]+\.(?:[cm]?js|ts)\b)/i;

/**
 * A standalone custom Node execution (a script or inline evaluation), not a built-in
 * node --test/--check runner. Callers require confirmed workspace-unchanged details before
 * accepting it without a criterion reason; it can assert behavior but must not mutate source.
 */
export function isCustomNodeCheck(command: string): boolean {
  return (
    CUSTOM_NODE_CHECK.test(command.trim()) &&
    checkCommand(command, "custom node check") &&
    !checkCommand(command)
  );
}
