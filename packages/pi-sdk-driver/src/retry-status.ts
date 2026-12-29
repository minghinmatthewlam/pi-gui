import type { SessionRetryReason, SessionRetryStatus } from "@pi-gui/session-driver";
import type { SettingsManager } from "@earendil-works/pi-coding-agent";

/**
 * App-wide reconnect defaults for desktop sessions that have no explicit
 * `retry` settings in Pi's settings files. Five attempts (visible as 1/5 … 5/5)
 * with a fast bounded exponential backoff: 1s, 2s, 4s, 8s, 10s.
 */
export const APP_RETRY_DEFAULTS = {
  maxRetries: 5,
  baseDelayMs: 1_000,
  maxAgentDelayMs: 10_000,
} as const;

const patchedMarker = Symbol("pi-gui-retry-defaults");
type PatchedSettingsManager = SettingsManager & { [patchedMarker]?: true };

/**
 * Shadow `getRetrySettings` on one session settings manager. Pi's own retry
 * loop, compaction retries and any other caller all read this method, so one
 * seam supplies the app defaults. A user who configured any `retry` section
 * keeps Pi's resolved values for omitted fields, so explicit `maxRetries`,
 * delays or `enabled: false` stay authoritative.
 */
export function patchRetryDefaults(settingsManager: SettingsManager): void {
  const marked = settingsManager as PatchedSettingsManager;
  if (marked[patchedMarker]) return;
  marked[patchedMarker] = true;

  const original = settingsManager.getRetrySettings.bind(settingsManager);
  settingsManager.getRetrySettings = () => {
    const resolved = original();
    if (!resolved.enabled) return resolved;
    const configured = settingsManager.getSettings().retry;
    if (!configured || Object.keys(configured).length === 0) {
      return { ...resolved, ...APP_RETRY_DEFAULTS };
    }
    return resolved;
  };
}

/**
 * Map the provider/transport failure text into one stable UI category.
 * Deterministic failures (auth, quota, context overflow) are not retried by
 * Pi and never reach this classifier.
 */
export function classifyRetryReason(errorMessage: string): SessionRetryReason {
  const text = errorMessage.toLowerCase();
  if (
    /overloaded|\b529\b|server[_\s-]?busy|at capacity|high demand|currently experiencing/.test(text)
  ) {
    return "overloaded";
  }
  if (/\b429\b|rate[_\s-]?limit|too many requests/.test(text)) return "rate_limit";
  if (/timed?\s?out|timeout|deadline exceeded|etimedout/.test(text)) return "timeout";
  if (
    /econnrefused|econnreset|etimedout|enetunreach|ehostunreach|epipe|econnaborted|enotfound|eai_again|getaddrinfo|no such host|dns|network|fetch failed|connection.?error|connection.?refused|connection.?reset|connection.?lost|connection.?closed|socket hang up|unreachable|upstream.?connect|tls handshake|err_internet|err_name/.test(
      text,
    )
  ) {
    return "network";
  }
  if (
    /stream|premature close|ended without|other side closed|websocket|reset before headers|terminated|unexpected eof|err_stream/.test(
      text,
    )
  ) {
    return "stream";
  }
  if (
    /\b5\d\d\b|server.?error|internal.?error|service.*unavailable|provider returned|upstream|bad gateway|gateway time/.test(
      text,
    )
  ) {
    return "server";
  }
  if (/provider|gateway/.test(text)) return "provider";
  return "unknown";
}

/** Build the bounded retry snapshot carried to the renderer and timeline. */
export function retryStatusFromEvent(
  event: {
    readonly attempt: number;
    readonly maxAttempts: number;
    readonly delayMs: number;
    readonly errorMessage: string;
  },
  scheduledAt: string,
): SessionRetryStatus {
  const attempt = Number.isFinite(event.attempt) ? Math.max(1, Math.trunc(event.attempt)) : 1;
  const maxAttempts = Number.isFinite(event.maxAttempts)
    ? Math.max(attempt, Math.trunc(event.maxAttempts))
    : attempt;
  const delayMs = Number.isFinite(event.delayMs) ? Math.max(0, Math.trunc(event.delayMs)) : 0;
  return {
    attempt,
    maxAttempts,
    delayMs,
    reason: classifyRetryReason(event.errorMessage),
    scheduledAt,
  };
}
