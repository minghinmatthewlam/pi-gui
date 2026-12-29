import type { TranscriptMessage, TimelineToolCall } from "./timeline-types";

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function textOutput(output: unknown): string {
  const value = object(output);
  return Array.isArray(value.content)
    ? value.content
        .flatMap((part: unknown) => {
          const item = object(part);
          return item.type === "text" && typeof item.text === "string" ? [item.text] : [];
        })
        .join("\n")
    : "";
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "undefined";
}

const finite = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;

/** Observed repetitions are signals, not a judgement that the work was unnecessary. */
export function summarizeTaskDiagnostics(transcript: readonly TranscriptMessage[]) {
  const result = {
    calls: 0,
    repeatedReads: 0,
    repeatedCommands: 0,
    errors: 0,
    argumentErrors: 0,
    clippedResults: 0,
    omittedBytes: 0,
    measuredToolMs: 0,
    measuredCalls: 0,
    changedFiles: [] as string[],
    compactions: 0,
  };
  const reads = new Set<string>();
  const commands = new Set<string>();
  const changedFiles = new Set<string>();
  for (const item of transcript) {
    if (item.kind === "message" && item.role === "compactionSummary") result.compactions++;
    if (item.kind === "message" && item.role === "user") {
      reads.clear();
      commands.clear();
    }
    if (item.kind !== "tool") continue;
    result.calls++;
    const input = object(item.input);
    if (item.toolName === "read") {
      const key = stable(input);
      if (reads.has(key)) result.repeatedReads++;
      reads.add(key);
    }
    if (["bash", "powershell", "project_verify"].includes(item.toolName)) {
      const { timeout: _timeout, ...args } = input;
      const key = `${item.toolName}:${stable(args)}`;
      if (commands.has(key)) result.repeatedCommands++;
      commands.add(key);
    }
    if (item.status === "success" && ["edit", "write"].includes(item.toolName)) {
      reads.clear();
      commands.clear();
      if (typeof input.path === "string") changedFiles.add(input.path);
    }
    if (item.status === "error") {
      result.errors++;
      if (
        /invalid (?:arguments?|parameters?)|validation (?:error|failed)|must be (?:a |an )?(?:positive|integer|number|string)|required property/i.test(
          textOutput(item.output).slice(0, 2000),
        )
      )
        result.argumentErrors++;
    }
    if (item.durationMs !== undefined && Number.isFinite(item.durationMs) && item.durationMs >= 0) {
      result.measuredCalls++;
      result.measuredToolMs += item.durationMs;
    }
    const details = object(object(item.output).details);
    const truncation = object(details.truncation);
    if (truncation.truncated === true) {
      result.clippedResults++;
      result.omittedBytes += Math.max(
        0,
        finite(truncation.totalBytes) - finite(truncation.outputBytes),
      );
    }
  }
  result.changedFiles = [...changedFiles].sort();
  return result;
}

export function buildDiagnosticReport(
  transcript: readonly TranscriptMessage[],
  session: { sessionId: string; title: string; provider?: string; model?: string },
  extra?: { memory?: unknown; usage?: unknown },
) {
  const tools = transcript.filter((item): item is TimelineToolCall => item.kind === "tool");
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    session,
    ...extra,
    coverage: {
      scope: "loaded chat",
      omittedOperations: Math.max(0, tools.length - 500),
      note: "Repetitions are observations. Output clipping counts SDK truncation only; request-specific context compression is not measured. Excerpts are bounded. File changes cover successful edit/write tools; shell changes may not be listed. Tool time sums measured operations, not elapsed wall time.",
    },
    statistics: summarizeTaskDiagnostics(transcript),
    requests: transcript
      .filter((item) => item.kind === "message" && item.role === "user")
      .slice(-20)
      .map((item) => ({
        id: item.id,
        text: item.kind === "message" ? item.text.slice(0, 2000) : "",
        createdAt: item.createdAt,
      })),
    responses: transcript
      .filter((item) => item.kind === "message" && item.role === "assistant" && item.response)
      .slice(-50)
      .map((item) => (item.kind === "message" ? { id: item.id, ...item.response } : {})),
    checkpoints: transcript.filter((item) => item.kind === "card").slice(-20),
    operations: tools.slice(-500).map((item) => ({
      callId: item.callId,
      tool: item.toolName,
      status: item.status,
      createdAt: item.createdAt,
      durationMs: item.durationMs,
      argumentsExcerpt: stable(item.input).slice(0, 2000),
      outputExcerpt: textOutput(item.output).slice(0, 2000),
    })),
  };
}
