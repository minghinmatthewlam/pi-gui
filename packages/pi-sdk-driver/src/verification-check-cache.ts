import {
  normalizedVerificationCommand,
  runsVerificationCommand,
  verificationTargetKey,
} from "./verification-command.js";

export interface CachedVerificationCheck {
  readonly fingerprint: string;
  readonly output: string;
  readonly literalOutputLength: number;
  readonly cachedAt: string;
  readonly exitCode: number;
  /** Optional digest of the original output when the cache stores a bounded excerpt. */
  readonly digest?: string;
  /** Source-mutation generation when this result was recorded; a newer mutation invalidates it. */
  readonly sourceGeneration?: number;
}

const MAX_ENTRIES = 16;
const MAX_CACHED_OUTPUT_CHARS = 12_000;

export interface FailedVerificationCheck {
  readonly fingerprint: string;
  readonly output: string;
  readonly literalOutputLength: number;
  readonly firstFailure: string;
  readonly cachedAt: string;
  readonly exitCode: number;
  readonly callId: string;
  readonly sourceGeneration?: number;
}

export function failedVerificationCacheKey(command: string, cwd: string): string | undefined {
  if (!runsVerificationCommand(command)) return undefined;
  const target = verificationTargetKey(command);
  return target ? `${cwd}\0${target}` : undefined;
}

export class VerificationFailureCache {
  private readonly entries = new Map<string, FailedVerificationCheck>();
  private readonly reused = new Map<string, number>();

  get(
    key: string,
    fingerprint: string,
    sourceGeneration?: number,
  ): FailedVerificationCheck | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (
      entry.fingerprint !== fingerprint ||
      (sourceGeneration !== undefined &&
        entry.sourceGeneration !== undefined &&
        entry.sourceGeneration !== sourceGeneration)
    ) {
      this.entries.delete(key);
      this.reused.delete(key);
      return undefined;
    }
    return entry;
  }

  /** Count cached reuse hits for one still-unchanged failure state. */
  noteReuse(key: string): number {
    const count = (this.reused.get(key) ?? 0) + 1;
    this.reused.set(key, count);
    return count;
  }

  set(key: string, entry: FailedVerificationCheck): void {
    this.entries.set(key, entry);
    this.reused.delete(key);
    while (this.entries.size > MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
      this.reused.delete(oldest);
    }
  }

  delete(key: string): void {
    this.entries.delete(key);
    this.reused.delete(key);
  }

  clear(): void {
    this.entries.clear();
    this.reused.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}

/** Extract the first actionable failure from a bounded or saved shell output. */
export function firstVerificationFailure(text: string, maxChars = 900): string {
  const lines = text
    .replace(/\x1b\[[0-9;]*m/g, "")
    .split(/\r?\n/)
    .map((line) => line.trimEnd());
  const failingMarker = lines.findIndex((line) => /^(?:✖\s+)?failing tests:?$/i.test(line.trim()));
  let start = -1;
  if (failingMarker >= 0) {
    start = lines.findIndex(
      (line, index) => index > failingMarker && /^\s*(?:✖\s+|not ok\b)/i.test(line),
    );
    if (start > 0 && /^\s*test at\s+/i.test(lines[start - 1] ?? "")) start -= 1;
  }
  if (start < 0) {
    start = lines.findIndex((line) =>
      /^\s*(?:✖\s+|not ok\b)|^\s*(?:FAIL|ERROR|Error:|AssertionError|TypeError|ReferenceError|SyntaxError)\b|\berror TS\d+\b|\bERR_[A-Z_]+\b/.test(
        line,
      ),
    );
  }
  if (start < 0) start = lines.findIndex((line) => line.trim().length > 0);
  if (start < 0) return "(no failure output captured)";
  const picked: string[] = [];
  let chars = 0;
  for (let index = start; index < lines.length && picked.length < 10; index += 1) {
    const line = lines[index] ?? "";
    if (picked.length > 0 && /^\s*test at\s+/i.test(line)) break;
    if (
      /^\s*(?:Command exited with code|Check ID:|\[Workflow repair\]|\[Verification summary)/.test(
        line,
      )
    )
      break;
    if (/^\s*ℹ\s+(?:tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\b/.test(line)) break;
    if (chars + line.length + 1 > maxChars) {
      const rest = maxChars - chars - 1;
      if (rest > 16) picked.push(line.slice(0, rest));
      break;
    }
    picked.push(line);
    chars += line.length + 1;
  }
  const excerpt = picked.join("\n").trim();
  return excerpt
    ? excerpt.length > maxChars
      ? `${excerpt.slice(0, maxChars - 1)}…`
      : excerpt
    : "(no failure output captured)";
}

function compactFailureLine(entry: FailedVerificationCheck): string {
  const lines = entry.firstFailure
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const signal =
    lines.find((line) =>
      /(?:AssertionError|TypeError|ReferenceError|SyntaxError|\bError:|\berror TS\d+\b|\bERR_[A-Z_]+\b|\bnot ok\b)/i.test(
        line,
      ),
    ) ??
    lines.find((line) => /✖/.test(line)) ??
    lines[0] ??
    "failure";
  return signal.replace(/\s+/g, " ").slice(0, 180);
}

function failureLogQuery(entry: FailedVerificationCheck): string {
  const query = compactFailureLine(entry)
    .replace(/^\s*✖\s+/, "")
    .replace(/\s+\(\d+(?:\.\d+)?ms\)$/, "")
    .slice(0, 96);
  return query.length >= 4 ? query : "Error";
}

function failureLogCall(entry: FailedVerificationCheck): string {
  return `transcript_output(${JSON.stringify({ id: entry.callId, query: failureLogQuery(entry) })})`;
}

/** First cache hit: a short link to the known failure instead of another shell run. */
export function cachedVerificationFailureMessage(
  entry: FailedVerificationCheck,
  _command: string,
): string {
  return `[Cached failure: call ${entry.callId}, exit ${entry.exitCode}; no rerun. First error: ${compactFailureLine(entry)}. Open log: ${failureLogCall(entry)}. Next: open that fragment, edit the source, or report blocker; an edit runs fresh.]`;
}

/** Later hits for the same unchanged failure: no repeated explanation, one action. */
export function cachedVerificationFailureRepeatMessage(
  entry: FailedVerificationCheck,
  _command: string,
): string {
  return `[Cached failure unchanged: call ${entry.callId}, exit ${entry.exitCode}. Open log fragment: ${failureLogCall(entry)}. Next: open it, edit source, or report blocker; no rerun.]`;
}

/** Concise once-per-target-state summary of a fresh failure after a green run. */
export function newFailureDiagnostic(params: {
  readonly greenCallId: string;
  readonly firstFailure: string;
  readonly changedFiles: readonly string[];
  readonly logCallId?: string;
}): string {
  const first = params.firstFailure.replace(/\s+/g, " ").trim().slice(0, 320);
  const files =
    [...new Set(params.changedFiles.filter(Boolean))].slice(0, 6).join(", ") || "(unknown)";
  const log = params.logCallId
    ? `Log: call ${params.logCallId} (transcript_output id/offset/query).`
    : "Log: this tool result.";
  return `[New failure after green ${params.greenCallId}] First error: ${first}. Changed files: ${files}. ${log} Next: fix this first failure and rerun once; finish if it closes the criteria.`;
}

/** Identical normalized check + effective cwd only; non-verification commands are never cached. */
export function verificationCacheKey(command: string, cwd: string): string | undefined {
  if (!runsVerificationCommand(command)) return undefined;
  const normalized = normalizedVerificationCommand(command);
  return normalized ? `${cwd}\0${normalized}` : undefined;
}

export class VerificationCheckCache {
  private readonly entries = new Map<string, CachedVerificationCheck>();

  get(
    key: string,
    fingerprint: string,
    sourceGeneration?: number,
  ): CachedVerificationCheck | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (
      entry.fingerprint !== fingerprint ||
      (sourceGeneration !== undefined &&
        entry.sourceGeneration !== undefined &&
        entry.sourceGeneration !== sourceGeneration)
    ) {
      this.entries.delete(key);
      return undefined;
    }
    return entry;
  }

  set(key: string, entry: CachedVerificationCheck): void {
    this.entries.set(key, entry);
    while (this.entries.size > MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}

export function truncateCachedOutput(output: string): {
  text: string;
  literalLength: number;
} {
  if (output.length <= MAX_CACHED_OUTPUT_CHARS) {
    return { text: output, literalLength: output.length };
  }
  return {
    text: `[Cached output truncated to last ${MAX_CACHED_OUTPUT_CHARS} chars; original length ${output.length}]\n${output.slice(-MAX_CACHED_OUTPUT_CHARS)}`,
    literalLength: output.length,
  };
}

export function cachedVerificationMessage(entry: CachedVerificationCheck, command: string): string {
  return [
    `[Cached verification result: \`${command}\` already succeeded on an unchanged workspace at ${entry.cachedAt}; no shell rerun was performed. Reuse this result as evidence, or change source files / send a new request to force a fresh run.]`,
    entry.output,
  ]
    .filter(Boolean)
    .join("\n");
}
