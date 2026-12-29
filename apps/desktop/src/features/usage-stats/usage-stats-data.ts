import { isAutomatedModel } from "../../../contracts/usage-stats";
import type { UsageDayEntry, UsageStatsSnapshot } from "../../../contracts/usage-stats";

export { isAutomatedModel };

/** Compact token count: 2.1B / 502.4M / 12.4K, matching the screenshot's style. */
export function formatTokens(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(Math.round(n));
}

export function formatDuration(ms: number): string {
  if (ms <= 0) return "0m";
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rem = minutes % 60;
  if (hours < 24) return rem > 0 ? `${hours}h ${rem}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

/** "3 d" / "1 d" streak label. */
export function formatDayStreak(days: number): string {
  return `${days} d`;
}

/** Keep the period window aligned to the trailing N days. */
export function lastNDays(days: readonly UsageDayEntry[], n: number): UsageDayEntry[] {
  return days.slice(-n);
}

/**
 * Per-model series for the trailing window used by the chart, automated models excluded.
 */
export function aggregateByModelForPeriod(
  days: readonly UsageDayEntry[],
  n: number,
): {
  series: { date: string; byModel: { model: string; tokens: number }[] }[];
  models: string[];
  total: number;
} {
  const window = lastNDays(days, n);
  const totals = new Map<string, number>();
  let total = 0;
  for (const d of window) {
    for (const [model, tokens] of Object.entries(d.byModel)) {
      if (isAutomatedModel(model)) continue;
      total += tokens;
      totals.set(model, (totals.get(model) ?? 0) + tokens);
    }
  }
  const models = [...totals.entries()].sort((a, b) => b[1] - a[1]).map(([model]) => model);
  const series = window.map((d) => ({
    date: d.date,
    byModel: Object.entries(d.byModel)
      .filter(([model]) => !isAutomatedModel(model))
      .map(([model, tokens]) => ({ model, tokens }))
      .sort((a, b) => b.tokens - a.tokens),
  }));
  return { series, models, total };
}

const MODEL_COLORS = ["#4a9df8", "#2ecc71", "#f5a524", "#c78bfa", "#ff7ab2", "#64d8d8"];

/** Deterministic color per model so the chart legend stays stable across reloads. */
export function modelColor(model: string): string {
  let hash = 0;
  for (let i = 0; i < model.length; i++) hash = (hash * 31 + model.charCodeAt(i)) >>> 0;
  return MODEL_COLORS[hash % MODEL_COLORS.length] ?? "#4a9df8";
}

export function dateLabel(date: string): string {
  const parts = date.split("-").map(Number);
  const m = parts[1] ?? 1;
  const d = parts[2] ?? 1;
  const months = [
    "jan",
    "feb",
    "mar",
    "apr",
    "may",
    "jun",
    "jul",
    "aug",
    "sep",
    "oct",
    "nov",
    "dec",
  ];
  const month = months[m - 1] ?? "";
  return `${d} ${month}.`;
}

export function peakDayDateLabel(snapshot: UsageStatsSnapshot): string | null {
  return snapshot.peakDailyDate;
}
