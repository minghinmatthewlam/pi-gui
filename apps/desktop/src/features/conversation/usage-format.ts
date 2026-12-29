import { useEffect, useState } from "react";
import type { SessionPlanLimit, SessionUsageSnapshot } from "@pi-gui/session-driver";

export type UsageTone = "normal" | "warning" | "danger";

export interface UsageLimitCard {
  readonly key: string;
  readonly label: string;
  /** Share of the window that is still available, 0-100. */
  readonly remaining: number;
  readonly tone: UsageTone;
  readonly resetsAt?: string;
}

/** Share of a plan window that is still available, never below zero. */
export function remainingPercent(limit: SessionPlanLimit): number {
  return Math.max(0, Math.min(100, 100 - limit.usedPercent));
}

/** Color state of a remaining share: ample, running low, nearly spent. */
export function usageTone(remaining: number): UsageTone {
  if (remaining < 20) return "danger";
  if (remaining < 50) return "warning";
  return "normal";
}

/** Provider-reported windows, shortest first; empty until the provider reports any. */
export function usageLimitCards(
  usage: SessionUsageSnapshot | undefined,
): readonly UsageLimitCard[] {
  return (usage?.planLimits?.limits ?? [])
    .map((limit) => {
      const remaining = remainingPercent(limit);
      return {
        key: String(limit.windowMinutes),
        label: windowTitle(limit),
        remaining,
        tone: usageTone(remaining),
        ...(limit.resetsAt ? { resetsAt: limit.resetsAt } : {}),
      };
    })
    .sort((left, right) => Number(left.key) - Number(right.key));
}

/** "5 hours", "Day" or "Week", the way providers name their windows. */
export function windowTitle(limit: SessionPlanLimit): string {
  if (limit.windowMinutes === 7 * 24 * 60) return "Week";
  if (limit.windowMinutes === 24 * 60) return "Day";
  if (limit.windowMinutes % 60 === 0) {
    return limit.windowMinutes === 60 ? "1 hour" : `${limit.windowMinutes / 60} hours`;
  }
  return `${limit.windowMinutes} minutes`;
}

/** Adjective form for "43% of the weekly limit". */
export function windowLabel(limit: SessionPlanLimit): string {
  if (limit.windowMinutes === 7 * 24 * 60) return "weekly";
  if (limit.windowMinutes === 24 * 60) return "daily";
  if (limit.windowMinutes % 60 === 0) return `${limit.windowMinutes / 60}-hour`;
  return `${limit.windowMinutes}-minute`;
}

export function formatPercent(value: number): string {
  return `${Math.round(value)}%`;
}

/** "4h" or "6d" until a reset; a reset already passed reads as no time left. */
export function formatShortReset(ms: number): string {
  const hours = Math.max(0, ms / 3_600_000);
  return hours >= 48 ? `${Math.round(hours / 24)}d` : `${Math.round(hours)}h`;
}

/** Coarse "1 d 16 h" / "2 hr 57 min" for plan-limit resets, like Claude's hover. */
export function formatDuration(ms: number): string {
  const totalMinutes = Math.max(0, Math.round(ms / 60_000));
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days} d ${hours} h`;
  if (hours > 0) return `${hours} hr ${minutes} min`;
  return `${minutes} min`;
}

/** Current time; re-renders on the interval only while something on screen counts down. */
export function useNow(ticking: boolean, intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  const [wasTicking, setWasTicking] = useState(ticking);
  if (ticking !== wasTicking) {
    // Read the clock during the render that starts the countdown, so it never shows a stale value.
    setWasTicking(ticking);
    setNow(Date.now());
  }
  useEffect(() => {
    if (!ticking) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [ticking, intervalMs]);
  return now;
}
