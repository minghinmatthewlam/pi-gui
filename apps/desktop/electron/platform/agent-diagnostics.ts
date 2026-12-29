import { open, stat } from "node:fs/promises";
import path from "node:path";
import type { AgentDiagnostics, AgentDiagnosticsSummary } from "../../contracts/agent-diagnostics";
import { crashLogPath } from "./crash-log";

/** Read at most this much of the audit tail; a long-lived install keeps appending. */
const MAX_AUDIT_READ_BYTES = 1024 * 1024;
const MAX_EVENTS = 2_000;

/** Counts only fixed event fields; malformed lines and unknown fields are ignored. */
export function summarizeLifecycleLines(lines: readonly string[]): AgentDiagnosticsSummary {
  let total = 0;
  let approvals = 0;
  let denials = 0;
  let shellExec = 0;
  let compactions = 0;
  let contextOverflows = 0;
  let contextProjections = 0;
  let contextSavedBytes = 0;
  let updatedAt: string | undefined;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let event: unknown;
    try {
      event = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!event || typeof event !== "object") continue;
    const record = event as Record<string, unknown>;
    total += 1;
    if (typeof record.ts === "string") updatedAt = record.ts;
    switch (record.event) {
      case "approval":
        approvals += 1;
        if (record.decision === "denied" || record.decision === "repeat-blocked") denials += 1;
        break;
      case "shell-exec":
        shellExec += 1;
        break;
      case "context_compaction_result":
        compactions += 1;
        break;
      case "context_request_rejected":
      case "context_overflow":
        contextOverflows += 1;
        break;
      case "context_projection":
        contextProjections += 1;
        if (typeof record.savedBytes === "number" && Number.isFinite(record.savedBytes)) {
          contextSavedBytes += Math.max(0, Math.trunc(record.savedBytes));
        }
        break;
      default:
        break;
    }
  }
  return {
    total,
    approvals,
    denials,
    shellExec,
    compactions,
    contextOverflows,
    contextProjections,
    contextSavedBytes,
    ...(updatedAt ? { updatedAt } : {}),
  };
}

async function readAuditTail(filePath: string): Promise<string | undefined> {
  let size: number;
  try {
    size = (await stat(filePath)).size;
  } catch {
    return undefined;
  }
  const handle = await open(filePath, "r");
  try {
    const start = Math.max(0, size - MAX_AUDIT_READ_BYTES);
    const length = size - start;
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, start);
    const text = buffer.toString("utf8");
    // A tail can start mid-line; drop the first partial line unless it starts at byte 0.
    return start === 0 ? text : text.slice(text.indexOf("\n") + 1);
  } finally {
    await handle.close();
  }
}

export async function readAgentDiagnostics(userDataDir: string): Promise<AgentDiagnostics> {
  const auditPath = path.join(userDataDir, "audit", "lifecycle.jsonl");
  const tail = await readAuditTail(auditPath);
  const lines = (tail ?? "").split("\n").slice(-MAX_EVENTS);
  return {
    auditPath,
    crashLogPath: crashLogPath(userDataDir),
    auditExists: tail !== undefined,
    summary: summarizeLifecycleLines(lines),
  };
}
