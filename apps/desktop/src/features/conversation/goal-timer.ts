import { useEffect, useState } from "react";
import type { ExtensionCard } from "@pi-gui/session-driver";

export interface GoalTimerInfo {
  readonly remainingMs: number;
  readonly atMs: number;
  readonly running: boolean;
}

const GOAL_TIMER_ROW = "timer remaining";

/** Reads the active goal card's timer row; the card timestamp anchors live countdown. */
export function goalTimerFromCard(
  card: ExtensionCard,
  createdAt: string,
  status?: string,
): GoalTimerInfo | undefined {
  const row = card.rows.find((entry) => entry.label.trim().toLowerCase() === GOAL_TIMER_ROW);
  if (!row) return undefined;
  const remainingMs = Number(row.value);
  const atMs = Date.parse(createdAt);
  if (!Number.isFinite(remainingMs) || Number.isNaN(atMs)) return undefined;
  return {
    remainingMs: Math.max(0, remainingMs),
    atMs,
    running: status?.trim().toLowerCase() === "active",
  };
}

/** Active-time countdown: paused cards keep their stored remainder. */
export function goalTimerRemainingMs(timer: GoalTimerInfo, nowMs: number = Date.now()): number {
  const elapsed = timer.running ? Math.max(0, nowMs - timer.atMs) : 0;
  return Math.max(0, timer.remainingMs - elapsed);
}

/** HH:MM (max 24:00); ceiling keeps 00:01 visible for the whole last minute. */
export function formatGoalTimer(remainingMs: number): string {
  const totalMinutes = Math.ceil(Math.max(0, remainingMs) / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

export function useGoalTimerText(timer: GoalTimerInfo | undefined): string | undefined {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!timer?.running) return;
    setNowMs(Date.now());
    const interval = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(interval);
  }, [timer?.running, timer?.atMs, timer?.remainingMs]);
  if (!timer) return undefined;
  return formatGoalTimer(goalTimerRemainingMs(timer, timer.running ? nowMs : timer.atMs));
}
