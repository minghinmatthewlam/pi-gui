import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  ACTIVITY_HISTORY_LIMIT,
  ACTIVITY_HISTORY_RETENTION_DAYS,
  type ActivityHistoryEntry,
  type ActivityHistorySnapshot,
} from "../../contracts/activity-history";

function isEntry(value: unknown): value is ActivityHistoryEntry {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.id === "string" &&
    typeof row.at === "string" &&
    typeof row.workspaceId === "string" &&
    typeof row.sessionId === "string" &&
    typeof row.title === "string" &&
    (row.outcome === "completed" || row.outcome === "failed") &&
    (row.tokens === undefined || typeof row.tokens === "number")
  );
}

/**
 * Opt-in, bounded local activity log. Disabling it clears what was stored; a record holds
 * only a run outcome, title, session ids and token totals, never prompts, files or screenshots.
 */
export class ActivityHistoryStore {
  private enabled = false;
  private entries: ActivityHistoryEntry[] = [];

  constructor(private readonly filePath: string) {}

  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.filePath, "utf8")) as {
        enabled?: unknown;
        entries?: unknown;
      };
      this.enabled = raw.enabled === true;
      this.entries = Array.isArray(raw.entries) ? raw.entries.filter(isEntry) : [];
      this.prune();
      this.entries = this.entries.slice(0, ACTIVITY_HISTORY_LIMIT);
    } catch {
      this.enabled = false;
      this.entries = [];
    }
  }

  snapshot(): ActivityHistorySnapshot {
    return { enabled: this.enabled, entries: [...this.entries] };
  }

  async setEnabled(enabled: boolean): Promise<ActivityHistorySnapshot> {
    this.enabled = enabled;
    if (!enabled) this.entries = [];
    await this.persist();
    return this.snapshot();
  }

  async clear(): Promise<ActivityHistorySnapshot> {
    this.entries = [];
    await this.persist();
    return this.snapshot();
  }

  async record(entry: Omit<ActivityHistoryEntry, "id" | "at">): Promise<void> {
    if (!this.enabled) return;
    this.entries = [
      { ...entry, id: randomUUID(), at: new Date().toISOString() },
      ...this.entries,
    ].slice(0, ACTIVITY_HISTORY_LIMIT);
    this.prune();
    await this.persist();
  }

  private prune(): void {
    const cutoff = Date.now() - ACTIVITY_HISTORY_RETENTION_DAYS * 86_400_000;
    this.entries = this.entries.filter((entry) => {
      const at = Date.parse(entry.at);
      return Number.isFinite(at) && at >= cutoff;
    });
  }

  private async persist(): Promise<void> {
    try {
      await mkdir(dirname(this.filePath), { recursive: true });
      const temporary = `${this.filePath}.tmp`;
      await writeFile(
        temporary,
        `${JSON.stringify({ enabled: this.enabled, entries: this.entries }, null, 2)}\n`,
        "utf8",
      );
      await rename(temporary, this.filePath);
    } catch (error) {
      console.error("[activity-history] persist failed", error);
    }
  }
}
