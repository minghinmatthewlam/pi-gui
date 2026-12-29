import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  readAgentDiagnostics,
  summarizeLifecycleLines,
} from "../../electron/platform/agent-diagnostics";

test("lifecycle counts ignore malformed and unknown lines", () => {
  const summary = summarizeLifecycleLines([
    JSON.stringify({ ts: "2026-01-01T00:00:00.000Z", event: "approval", decision: "granted" }),
    JSON.stringify({ ts: "2026-01-01T00:00:01.000Z", event: "approval", decision: "denied" }),
    JSON.stringify({
      ts: "2026-01-01T00:00:02.000Z",
      event: "approval",
      decision: "repeat-blocked",
    }),
    JSON.stringify({ ts: "2026-01-01T00:00:03.000Z", event: "shell-exec", risk: "high" }),
    JSON.stringify({ ts: "2026-01-01T00:00:04.000Z", event: "context_compaction_result" }),
    JSON.stringify({ ts: "2026-01-01T00:00:05.000Z", event: "context_request_rejected" }),
    JSON.stringify({ ts: "2026-01-01T00:00:06.000Z", event: "future-event" }),
    "{not json",
    "",
  ]);
  expect(summary).toEqual({
    total: 7,
    approvals: 3,
    denials: 2,
    shellExec: 1,
    compactions: 1,
    contextOverflows: 1,
    contextProjections: 0,
    contextSavedBytes: 0,
    updatedAt: "2026-01-01T00:00:06.000Z",
  });
});

test("lifecycle counts aggregate projection events and saved bytes", () => {
  const summary = summarizeLifecycleLines([
    JSON.stringify({
      ts: "2026-01-01T00:00:00.000Z",
      event: "context_projection",
      savedBytes: 1500,
    }),
    JSON.stringify({
      ts: "2026-01-01T00:00:01.000Z",
      event: "context_projection",
      savedBytes: 250,
    }),
    JSON.stringify({
      ts: "2026-01-01T00:00:02.000Z",
      event: "context_projection",
      savedBytes: -40,
    }),
    JSON.stringify({
      ts: "2026-01-01T00:00:03.000Z",
      event: "context_projection",
      savedBytes: "bad",
    }),
  ]);
  expect(summary.contextProjections).toBe(4);
  expect(summary.contextSavedBytes).toBe(1750);
  expect(summary.updatedAt).toBe("2026-01-01T00:00:03.000Z");
});

test("diagnostics report a missing audit without failing", async () => {
  const userData = await mkdtemp(join(tmpdir(), "agent-diagnostics-missing-"));
  const diagnostics = await readAgentDiagnostics(userData);
  expect(diagnostics.auditExists).toBe(false);
  expect(diagnostics.summary.total).toBe(0);
  expect(diagnostics.auditPath.endsWith(join("audit", "lifecycle.jsonl"))).toBe(true);
  expect(diagnostics.crashLogPath.endsWith(join("logs", "main.log"))).toBe(true);
});

test("diagnostics read only the tail of a long audit", async () => {
  const userData = await mkdtemp(join(tmpdir(), "agent-diagnostics-tail-"));
  await mkdir(join(userData, "audit"), { recursive: true });
  const filler = `${JSON.stringify({ event: "future-event" })}\n`.repeat(50_000);
  const last = JSON.stringify({
    ts: "2026-01-02T00:00:00.000Z",
    event: "approval",
    decision: "denied",
  });
  await writeFile(join(userData, "audit", "lifecycle.jsonl"), `${filler}${last}\n`, "utf8");
  const diagnostics = await readAgentDiagnostics(userData);
  expect(diagnostics.auditExists).toBe(true);
  expect(diagnostics.summary.denials).toBe(1);
  expect(diagnostics.summary.total).toBeLessThan(3_000);
});
