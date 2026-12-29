import { expect, test } from "@playwright/test";
import type { ExtensionCard } from "@pi-gui/session-driver";
import {
  formatGoalTimer,
  goalTimerFromCard,
  goalTimerRemainingMs,
} from "../../src/features/conversation/goal-timer";

test("goal timer formats H.MM budgets as HH:MM and parses card rows", () => {
  expect(formatGoalTimer(24 * 60 * 60_000)).toBe("24:00");
  expect(formatGoalTimer(110 * 60_000)).toBe("01:50");
  expect(formatGoalTimer(65 * 60_000)).toBe("01:05");
  expect(formatGoalTimer(50 * 60_000)).toBe("00:50");
  expect(formatGoalTimer(10 * 60_000)).toBe("00:10");
  expect(formatGoalTimer(5 * 60_000)).toBe("00:05");
  expect(formatGoalTimer(60_001)).toBe("00:02");
  expect(formatGoalTimer(1)).toBe("00:01");
  expect(formatGoalTimer(0)).toBe("00:00");

  const card: ExtensionCard = {
    key: "pi-gui.goal",
    title: "Goal",
    subtitle: "active",
    tone: "neutral",
    rows: [{ label: "Timer remaining", value: "300000" }],
    actions: [],
  };
  const active = goalTimerFromCard(card, "2026-12-17T10:00:00.000Z", "active");
  expect(active).toEqual({
    remainingMs: 300_000,
    atMs: Date.parse("2026-12-17T10:00:00.000Z"),
    running: true,
  });
  expect(goalTimerRemainingMs(active!, active!.atMs + 60_000)).toBe(240_000);

  const paused = goalTimerFromCard(card, "2026-12-17T10:00:00.000Z", "paused");
  expect(paused?.running).toBe(false);
  expect(goalTimerRemainingMs(paused!, paused!.atMs + 600_000)).toBe(300_000);
});
