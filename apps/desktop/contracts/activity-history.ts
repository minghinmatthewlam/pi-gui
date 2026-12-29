/**
 * Opt-in local activity history: one compact record per finished agent run.
 * It stores no screenshots, keystrokes or page content, and can be cleared at any time.
 */
export interface ActivityHistoryEntry {
  readonly id: string;
  readonly at: string;
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly title: string;
  readonly outcome: "completed" | "failed";
  readonly tokens?: number;
}

export interface ActivityHistorySnapshot {
  readonly enabled: boolean;
  readonly entries: readonly ActivityHistoryEntry[];
}

export const ACTIVITY_HISTORY_LIMIT = 500;
export const ACTIVITY_HISTORY_RETENTION_DAYS = 14;
