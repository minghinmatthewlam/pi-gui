import { expect, test } from "@playwright/test";
import { summarizeTaskDiagnostics, buildDiagnosticReport } from "../../contracts/task-diagnostics";
import type { TranscriptMessage } from "../../contracts/timeline-types";

test("diagnostics distinguish repeated work from rechecks after successful edits", () => {
  const row = (id: string, toolName: string, input: unknown, extra = {}): TranscriptMessage => ({
    kind: "tool",
    id,
    callId: id,
    toolName,
    input,
    status: "success",
    label: toolName,
    createdAt: "2026-11-27T10:00:00Z",
    ...extra,
  });
  const transcript: TranscriptMessage[] = [
    row("r1", "read", { path: "a.ts", limit: 10 }),
    row("r2", "read", { limit: 10, path: "a.ts" }),
    row("b1", "bash", { command: "npm test", timeout: 300 }),
    row("b2", "bash", { command: "npm test", timeout: 400 }),
    row("w", "write", { path: "a.ts" }),
    row("b3", "bash", { command: "npm test" }),
    row(
      "b4",
      "bash",
      { command: "npm test" },
      {
        status: "error",
        durationMs: 120,
        output: {
          content: [{ type: "text", text: "Invalid arguments: timeout" }],
          details: { truncation: { truncated: true, totalBytes: 1000, outputBytes: 200 } },
        },
      },
    ),
    {
      kind: "message",
      id: "u",
      role: "user",
      text: "Next task",
      createdAt: "2026-11-27T11:00:00Z",
    },
    row("b5", "bash", { command: "npm test" }),
  ];
  expect(summarizeTaskDiagnostics(transcript)).toMatchObject({
    calls: 8,
    repeatedReads: 1,
    repeatedCommands: 2,
    errors: 1,
    argumentErrors: 1,
    clippedResults: 1,
    omittedBytes: 800,
    measuredToolMs: 120,
    changedFiles: ["a.ts"],
  });
});

test("reports bound output excerpts and disclose loaded-history coverage", () => {
  const transcript: TranscriptMessage[] = Array.from({ length: 505 }, (_, index) => ({
    kind: "tool",
    id: String(index),
    callId: String(index),
    toolName: "bash",
    label: "command",
    status: "success",
    createdAt: "2026-11-27T10:00:00Z",
    input: { command: "npm test" },
    output: { content: [{ type: "text", text: "x".repeat(10000) }] },
  }));
  const report = buildDiagnosticReport(transcript, { sessionId: "chat", title: "Test" });
  expect(report.coverage).toMatchObject({ scope: "loaded chat", omittedOperations: 5 });
  expect(report.operations).toHaveLength(500);
  expect(JSON.parse(report.operations[0]!.argumentsExcerpt)).toEqual({ command: "npm test" });
  expect(report.operations[0]?.outputExcerpt.length).toBeLessThanOrEqual(2000);
  expect(report.statistics.calls).toBe(505);
  expect(JSON.stringify(report)).not.toContain('"input":');
});
