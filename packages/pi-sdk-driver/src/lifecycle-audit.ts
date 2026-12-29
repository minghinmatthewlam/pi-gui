import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname } from "node:path";

/** One lifecycle event; extra fields ride along, secrets and payloads stay out. */
export type LifecycleAuditEvent = Record<string, unknown>;

export interface LifecycleAudit {
  record(event: LifecycleAuditEvent): void;
}

export interface LifecycleAuditOptions {
  /** Rotate the file to `<path>.1` past this size; default 5 MiB. */
  readonly maxBytes?: number;
}

/**
 * Local JSONL audit of permission and sandbox lifecycle events (future-ideas #7:
 * local lifecycle audit). Callers log decisions — approvals, escalations, shell
 * outcomes — never raw command text or payloads; use {@link hashForAudit} to
 * correlate repeated commands without storing them. Every write is fail-safe:
 * an audit problem must never break a session.
 */
export function createLifecycleAudit(
  filePath: string,
  options: LifecycleAuditOptions = {},
): LifecycleAudit {
  const maxBytes = options.maxBytes ?? 5_000_000;
  let warned = false;
  const warnOnce = (error: unknown) => {
    if (warned) return;
    warned = true;
    console.warn("[pi-sdk-driver] lifecycle audit disabled:", error);
  };
  return {
    record(event) {
      try {
        mkdirSync(dirname(filePath), { recursive: true });
        try {
          if (statSync(filePath).size > maxBytes) renameSync(filePath, `${filePath}.1`);
        } catch {
          // A missing file needs no rotation.
        }
        appendFileSync(
          filePath,
          `${JSON.stringify({ ts: new Date().toISOString(), ...event })}\n`,
          "utf8",
        );
      } catch (error) {
        warnOnce(error);
      }
    },
  };
}

/** Short content hash so audits can correlate repeated commands without storing them. */
export function hashForAudit(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 12);
}
