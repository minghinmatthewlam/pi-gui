import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { LifecycleAudit } from "./lifecycle-audit.js";
import { isLocalCompletions } from "./local-context-budget.js";

/** Fail-safe numeric diagnostics; never add prompts, summaries or raw errors here. */
export function recordContextDiagnostic(
  record: ((event: Record<string, unknown>) => void) | undefined,
  event: Record<string, unknown>,
): void {
  try {
    record?.(event);
  } catch {
    /* Diagnostics cannot interrupt the agent. */
  }
}

export function contextDiagnosticsExtension(audit: LifecycleAudit): ExtensionFactory {
  return (pi) => {
    let pendingRetrySession: string | undefined;
    pi.on("session_start", () => {
      pendingRetrySession = undefined;
    });
    pi.on("session_before_compact", (event, ctx) => {
      if (!ctx.model || !isLocalCompletions(ctx.model)) return;
      recordContextDiagnostic((row) => audit.record(row), {
        event: "context_compaction_start",
        sessionId: ctx.sessionManager.getSessionId(),
        reason: event.reason,
        willRetry: event.willRetry,
        tokensBefore: event.preparation.tokensBefore,
      });
    });
    pi.on("session_compact", (event, ctx) => {
      if (!ctx.model || !isLocalCompletions(ctx.model)) return;
      const sessionId = ctx.sessionManager.getSessionId();
      pendingRetrySession = event.willRetry ? sessionId : undefined;
      recordContextDiagnostic((row) => audit.record(row), {
        event: "context_compaction_result",
        sessionId,
        reason: event.reason,
        outcome: "completed",
        source: event.fromExtension ? "extension" : "model",
        willRetry: event.willRetry,
        tokensBefore: event.compactionEntry.tokensBefore,
        summaryChars: event.compactionEntry.summary.length,
      });
    });
    pi.on("session_compact_failed", (event, ctx) => {
      if (!ctx.model || !isLocalCompletions(ctx.model)) return;
      pendingRetrySession = undefined;
      recordContextDiagnostic((row) => audit.record(row), {
        event: "context_compaction_result",
        sessionId: ctx.sessionManager.getSessionId(),
        reason: event.reason,
        outcome: event.aborted ? "aborted" : "error",
        aborted: event.aborted,
        source: event.fromExtension ? "extension" : "model",
        willRetry: event.willRetry,
      });
    });
    pi.on("agent_end", (event, ctx) => {
      if (!pendingRetrySession) return;
      const sessionId = pendingRetrySession;
      pendingRetrySession = undefined;
      if (sessionId !== ctx.sessionManager.getSessionId()) return;
      const last = [...event.messages].reverse().find((message) => message.role === "assistant");
      recordContextDiagnostic((row) => audit.record(row), {
        event: "context_retry_result",
        sessionId,
        outcome: !last
          ? "unknown"
          : last.stopReason === "error"
            ? "error"
            : last.stopReason === "aborted"
              ? "aborted"
              : "completed",
      });
    });
  };
}
