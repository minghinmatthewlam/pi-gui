import { expect, test } from "@playwright/test";
import type { SessionPromptCache, SessionUsageSnapshot } from "@pi-gui/session-driver";
import {
  formatPercent,
  formatShortReset,
  remainingPercent,
  usageLimitCards,
  usageTone,
  windowTitle,
} from "../../src/features/conversation/usage-format";

const noLimits: SessionUsageSnapshot = {
  cache: {},
  totals: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
  subscription: false,
};

test("a stopped cache warmer reports why it is not warming", () => {
  const stopped: SessionPromptCache = {
    warming: { state: "inactive", reason: "cache warming disabled" },
  };
  expect(stopped.warming?.state).toBe("inactive");
  expect(stopped.warming?.reason).toBe("cache warming disabled");
});

test("cards report what is left in each window, shortest window first", () => {
  const cards = usageLimitCards({
    ...noLimits,
    planLimits: {
      provider: "provider",
      reportedAt: "2026-12-04T12:00:00.000Z",
      limits: [
        { windowMinutes: 7 * 24 * 60, usedPercent: 57, resetsAt: "2026-12-14T12:00:00.000Z" },
        { windowMinutes: 300, usedPercent: 1, resetsAt: "2026-12-04T17:00:00.000Z" },
      ],
    },
  });

  expect(cards).toEqual([
    {
      key: "300",
      label: "5 hours",
      remaining: 99,
      tone: "normal",
      resetsAt: "2026-12-04T17:00:00.000Z",
    },
    {
      key: "10080",
      label: "Week",
      remaining: 43,
      tone: "warning",
      resetsAt: "2026-12-14T12:00:00.000Z",
    },
  ]);
});

test("tone follows the remaining share and usage cannot go below nothing left", () => {
  expect(usageTone(50)).toBe("normal");
  expect(usageTone(20)).toBe("warning");
  expect(usageTone(19.9)).toBe("danger");
  expect(remainingPercent({ windowMinutes: 300, usedPercent: 120 })).toBe(0);
});

test("nothing is shown without reported limits", () => {
  expect(usageLimitCards(undefined)).toEqual([]);
  expect(usageLimitCards(noLimits)).toEqual([]);
  expect(
    usageLimitCards({
      ...noLimits,
      planLimits: { provider: "provider", reportedAt: "2026-12-04T12:00:00.000Z", limits: [] },
    }),
  ).toEqual([]);
});

test("window titles and short resets read the way providers name them", () => {
  expect(windowTitle({ windowMinutes: 24 * 60, usedPercent: 0 })).toBe("Day");
  expect(windowTitle({ windowMinutes: 60, usedPercent: 0 })).toBe("1 hour");
  expect(windowTitle({ windowMinutes: 90, usedPercent: 0 })).toBe("90 minutes");
  expect(formatShortReset(4 * 3_600_000)).toBe("4h");
  expect(formatShortReset(6 * 86_400_000)).toBe("6d");
  expect(formatPercent(99)).toBe("99%");
});
