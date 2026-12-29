/** One resident session record as the eviction policy sees it. */
export interface ResidentRecord {
  readonly key: string;
  /** Monotonic access counter; older values are evicted first. */
  readonly access: number;
  readonly busy: boolean;
  readonly listeners: number;
  /** A dialog or queued start still needs this record even while it looks idle. */
  readonly pending: boolean;
  readonly closed: boolean;
}

/**
 * Evict the least-recently-used records above `maxResident`. Running sessions,
 * records with a window listener, and records with pending dialogs/queue work are
 * never evicted: dropping them would lose an in-flight turn or a person's input.
 * Reopening an evicted chat reads it from disk again.
 */
export function recordsToEvict(entries: readonly ResidentRecord[], maxResident: number): string[] {
  const excess = entries.length - Math.max(0, maxResident);
  if (excess <= 0) return [];
  return entries
    .filter((entry) => !entry.busy && entry.listeners === 0 && !entry.pending)
    .sort((left, right) => left.access - right.access)
    .slice(0, excess)
    .map((entry) => entry.key);
}
