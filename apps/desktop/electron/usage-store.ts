import { promises as fs } from "node:fs";
import { isAutomatedModel } from "../contracts/usage-stats";
import type { UsageDayEntry, UsageStatsSnapshot } from "../contracts/usage-stats";
import { readJsonWithBackup, writeFileAtomicQueued } from "./persistence/atomic-file-write";
import {
  listSessionFiles,
  localDateKey,
  readSessionUsage,
  type DayUsage,
  type SessionUsage,
} from "./usage-sessions";

interface ScannedFile {
  readonly mtimeMs: number;
  readonly size: number;
  /** Empty for a file that holds a session which spent nothing. */
  readonly sessionId: string;
}

/** Shape of the persisted file; version-stamped so it can be migrated later. */
interface UsageStatsData {
  /** 4: per-model cache-weighted and cache-read tokens are stored alongside raw tokens. */
  readonly version: 4;
  /** Files still on disk; size and mtime decide whether one is read again. */
  readonly files: Record<string, ScannedFile>;
  /** Sessions still on disk, replaced from their file whenever it changes. */
  readonly sessions: Record<string, SessionUsage>;
  /** Sessions whose file is gone, such as a deleted chat. Kept so deletion does not erase usage. */
  readonly retired: Record<string, SessionUsage>;
}

/**
 * Usage statistics over every saved chat, dated by the entries that spent the tokens.
 * Session files are the single source, so nothing is counted twice, and a chat whose file
 * is deleted keeps its last known usage.
 */
export class UsageStatsStore {
  private data: UsageStatsData | null = null;
  private syncing: Promise<void> | null = null;

  constructor(
    private readonly filePath: string,
    private readonly sessionsRoot: string,
  ) {}

  /** Brings the saved usage in line with the session files; concurrent calls share one pass. */
  sync(): Promise<void> {
    return (this.syncing ??= this.resync().finally(() => {
      this.syncing = null;
    }));
  }

  async getSnapshot(): Promise<UsageStatsSnapshot> {
    const data = await this.load();
    interface AggregateDay extends DayUsage {
      weightedTokens: number;
      cacheReadTokens: number;
      hasBreakdown: boolean;
      breakdownComplete: boolean;
    }
    const days = new Map<string, AggregateDay>();
    let longestSessionMs = 0;
    let sessionCount = 0;
    for (const usage of [...Object.values(data.sessions), ...Object.values(data.retired)]) {
      let sessionTokens = 0;
      for (const [date, day] of Object.entries(usage.days)) {
        const total = days.get(date) ?? {
          tokens: 0,
          byModel: {},
          weightedTokens: 0,
          cacheReadTokens: 0,
          hasBreakdown: false,
          breakdownComplete: true,
        };
        let dayTokens = 0;
        for (const [model, tokens] of Object.entries(day.byModel)) {
          if (isAutomatedModel(model)) continue;
          dayTokens += tokens;
          total.byModel[model] = (total.byModel[model] ?? 0) + tokens;
          const weighted = day.weightedByModel?.[model];
          const cacheRead = day.cacheReadByModel?.[model];
          const hasBreakdown = typeof weighted === "number" && typeof cacheRead === "number";
          total.weightedTokens += hasBreakdown ? weighted : tokens;
          total.cacheReadTokens += hasBreakdown ? cacheRead : 0;
          if (hasBreakdown) total.hasBreakdown = true;
          else total.breakdownComplete = false;
        }
        // A day that only held fixture or unattributed tokens is not the user's usage.
        if (dayTokens <= 0) continue;
        total.tokens += dayTokens;
        sessionTokens += dayTokens;
        days.set(date, total);
      }
      if (sessionTokens <= 0) continue;
      sessionCount++;
      longestSessionMs = Math.max(longestSessionMs, usage.endAt - usage.startAt);
    }
    const sorted = [...days].sort(([a], [b]) => (a < b ? -1 : 1));
    const allDays: UsageDayEntry[] = sorted.map(([date, day]) => ({
      date,
      tokens: day.tokens,
      byModel: { ...day.byModel },
      weightedTokens: day.weightedTokens,
      cacheReadTokens: day.cacheReadTokens,
    }));
    const totalTokens = allDays.reduce((sum, d) => sum + d.tokens, 0);
    const totalWeightedTokens = allDays.reduce((sum, d) => sum + d.weightedTokens, 0);
    const cacheReadTokens = allDays.reduce((sum, d) => sum + d.cacheReadTokens, 0);
    const cacheBreakdownAvailable =
      days.size > 0 && [...days.values()].every((day) => day.hasBreakdown && day.breakdownComplete);
    let peakDailyTokens = 0;
    let peakDailyDate: string | null = null;
    for (const d of allDays) {
      if (d.tokens > peakDailyTokens) {
        peakDailyTokens = d.tokens;
        peakDailyDate = d.date;
      }
    }
    const sortedDates = sorted.map(([date]) => date);
    let bestStreak = 0;
    let run = 0;
    let prevDate: string | null = null;
    for (const date of sortedDates) {
      run = prevDate && isConsecutiveDay(prevDate, date) ? run + 1 : 1;
      bestStreak = Math.max(bestStreak, run);
      prevDate = date;
    }
    const activeDates = new Set(sortedDates);
    let currentStreak = 0;
    let cursor = sortedDates[sortedDates.length - 1];
    while (cursor && activeDates.has(cursor)) {
      currentStreak++;
      cursor = previousDayKey(cursor);
    }
    const modelTotals: Record<string, number> = {};
    for (const d of allDays) {
      for (const [model, value] of Object.entries(d.byModel)) {
        modelTotals[model] = (modelTotals[model] ?? 0) + value;
      }
    }
    return {
      totalTokens,
      totalWeightedTokens,
      cacheReadTokens,
      cacheBreakdownAvailable,
      peakDailyTokens,
      peakDailyDate,
      longestSessionMs,
      currentStreakDays: currentStreak,
      bestStreakDays: bestStreak,
      sessionCount,
      days: allDays.slice(-90),
      modelTotals,
      generatedAt: Date.now(),
    };
  }

  private async resync(): Promise<void> {
    const data = await this.load();
    const seen = new Set<string>();
    let changed = false;
    for (const path of await listSessionFiles(this.sessionsRoot)) {
      seen.add(path);
      try {
        const { mtimeMs, size } = await fs.stat(path);
        const before = data.files[path];
        if (before?.size === size && before.mtimeMs === Math.floor(mtimeMs)) continue;
        const usage = await readSessionUsage(path);
        // Not a session, or not readable whole right now: keep what was saved and look again later.
        if (!usage) continue;
        if (before?.sessionId) delete data.sessions[before.sessionId];
        const sessionId = usage.startAt > 0 ? usage.id : "";
        if (sessionId) {
          data.sessions[sessionId] = usage;
          delete data.retired[sessionId];
        }
        data.files[path] = { mtimeMs: Math.floor(mtimeMs), size, sessionId };
        changed = true;
      } catch {
        // Removed or locked while scanning; the next pass decides again.
      }
    }
    for (const [path, scanned] of Object.entries(data.files)) {
      if (seen.has(path)) continue;
      delete data.files[path];
      const usage = data.sessions[scanned.sessionId];
      if (usage) {
        delete data.sessions[scanned.sessionId];
        data.retired[scanned.sessionId] = usage;
      }
      changed = true;
    }
    if (changed) await this.persist();
  }

  private async load(): Promise<UsageStatsData> {
    if (this.data) return this.data;
    const saved = await readJsonWithBackup(this.filePath);
    if (isSavedData(saved.value)) this.data = saved.value;
    else if (isLegacyData(saved.value, 2) || isLegacyData(saved.value, 3)) {
      // Unchanged files were skipped, so every chat is read again; deleted chats keep their usage.
      this.data = { version: 4, files: {}, sessions: {}, retired: saved.value.retired };
    } else {
      this.data = { version: 4, files: {}, sessions: {}, retired: {} };
      if (saved.corrupted)
        // This file is rebuilt from session files; invalid bytes must not block the next save.
        await fs.rm(this.filePath, { force: true });
    }
    return this.data;
  }

  private async persist(): Promise<void> {
    try {
      await writeFileAtomicQueued(this.filePath, JSON.stringify(this.data), (value) => value);
    } catch (error) {
      console.error("[usage-store] persist failed", error);
    }
  }
}

/** A store saved before version 4; its retired chats are in the current shape. */
function isLegacyData(
  value: unknown,
  version: 2 | 3,
): value is { version: 2 | 3; retired: Record<string, SessionUsage> } {
  if (!value || typeof value !== "object") return false;
  const saved = value as { version?: unknown; retired?: unknown };
  return saved.version === version && !!saved.retired && typeof saved.retired === "object";
}

function isSavedData(value: unknown): value is UsageStatsData {
  if (!value || typeof value !== "object") return false;
  const saved = value as Partial<UsageStatsData>;
  return (
    saved.version === 4 &&
    [saved.files, saved.sessions, saved.retired].every((part) => !!part && typeof part === "object")
  );
}

function previousDayKey(dateKey: string): string {
  const parts = dateKey.split("-").map(Number);
  const date = new Date(parts[0] ?? 0, (parts[1] ?? 1) - 1, (parts[2] ?? 1) - 1);
  return localDateKey(date.getTime());
}

function isConsecutiveDay(a: string, b: string): boolean {
  return previousDayKey(b) === a;
}
