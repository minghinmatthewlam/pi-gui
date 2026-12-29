import { expect, test } from "@playwright/test";
import type { ExtensionCard, SessionTranscriptCard } from "@pi-gui/session-driver";
import type { TurnChangeSummary } from "../../contracts/review";
import type { TimelineTranscriptItem } from "../../contracts/timeline-types";
import { deriveGoalProgress, GOAL_CARD_KEY } from "../../src/features/conversation/goal-progress";

const card = (id: string, createdAt: string, value: ExtensionCard): SessionTranscriptCard => ({
  kind: "card",
  id,
  createdAt,
  card: value,
});

const goalCard = (status: string, createdAt: string): SessionTranscriptCard =>
  card(`card:${GOAL_CARD_KEY}`, createdAt, {
    key: GOAL_CARD_KEY,
    title: "Goal",
    subtitle: status,
    tone: status === "complete" ? "success" : "neutral",
    rows: [{ label: "Objective", value: "Ship the goal progress UI" }],
    actions: [],
  });

const readinessCard = (createdAt: string, taskId = "goal-demo"): SessionTranscriptCard =>
  card(`card:readiness-${taskId}`, createdAt, {
    key: `readiness-${taskId}`,
    title: "Task checks",
    subtitle: "4/6 verified",
    tone: "neutral",
    rows: [
      { kind: "criterion", label: "Проверить окружение", value: "verified" },
      { kind: "criterion", label: "Написать программу", value: "verified" },
      { kind: "criterion", label: "Сгенерировать иллюстрации", value: "verified" },
      { kind: "criterion", label: "Написать .docx", value: "verified" },
      { kind: "criterion", label: "Финальная проверка", value: "pending" },
      { kind: "criterion", label: "Отчёт пользователю", value: "pending" },
      { kind: "next", label: "Next", value: "Проставить номера страниц" },
    ],
    actions: [],
  });

const userMessage = (id: string, createdAt: string): TimelineTranscriptItem => ({
  kind: "message",
  id,
  sourceMessageId: id,
  role: "user",
  text: "Goal: ship the goal progress UI",
  createdAt,
});

const turnChanges: TurnChangeSummary[] = [
  {
    checkpointId: "before-goal",
    checkoutId: "checkout",
    entryIds: ["earlier-user"],
    files: [{ path: "ignored.txt", lines: { added: 999, removed: 5 } }],
  },
  {
    checkpointId: "goal-turn",
    checkoutId: "checkout",
    entryIds: ["goal-user"],
    files: [
      { path: "alpha.txt", lines: { added: 70, removed: 0 } },
      { path: "beta.txt", lines: { added: 68, removed: 0 } },
    ],
  },
];

test("goal progress derives status, checklist, next-step order and goal file totals", () => {
  const timeline: TimelineTranscriptItem[] = [
    goalCard("active", "2026-12-15T10:00:00.000Z"),
    userMessage("goal-user", "2026-12-15T10:00:01.000Z"),
    readinessCard("2026-12-15T10:00:05.000Z"),
  ];
  const progress = deriveGoalProgress(timeline, turnChanges);
  expect(progress?.status).toBe("active");
  expect(progress?.goal?.objective).toBe("Ship the goal progress UI");
  expect(progress?.checklist).toMatchObject({ verified: 4, total: 6 });
  expect(progress?.checklist?.items.map((item) => item.kind)).toEqual([
    "verified",
    "verified",
    "verified",
    "verified",
    "next",
    "pending",
    "pending",
  ]);
  // A turn captured before the goal card must not contribute to the goal's file totals.
  expect(progress?.changes).toMatchObject({ added: 138, removed: 0 });
  expect(progress?.changes?.files.map((file) => file.path)).toEqual(["alpha.txt", "beta.txt"]);
});

test("the newest readiness write wins even when an older card sits later in the transcript", () => {
  const timeline: TimelineTranscriptItem[] = [
    goalCard("active", "2026-12-15T10:00:00.000Z"),
    card("card:readiness-new", "2026-12-15T10:02:00.000Z", {
      key: "readiness-new",
      title: "Task checks",
      subtitle: "1/1 verified",
      tone: "success",
      rows: [{ kind: "criterion", label: "Fresh check", value: "verified" }],
      actions: [],
    }),
    readinessCard("2026-12-15T10:01:00.000Z", "older"),
  ];
  const progress = deriveGoalProgress(timeline, []);
  expect(progress?.checklist?.verified).toBe(1);
  expect(progress?.checklist?.total).toBe(1);
  expect(progress?.checklist?.items[0]?.text).toBe("Fresh check");
});

test("a completed goal keeps its progress data derivable while the UI hides the chips", () => {
  const timeline: TimelineTranscriptItem[] = [
    goalCard("complete", "2026-12-15T10:05:00.000Z"),
    userMessage("goal-user", "2026-12-15T10:00:01.000Z"),
    readinessCard("2026-12-15T10:04:00.000Z"),
  ];
  const progress = deriveGoalProgress(timeline, turnChanges);
  expect(progress?.status).toBe("complete");
  expect(progress?.checklist?.total).toBe(6);
});

test("readiness-only task checklist yields active composer progress without a goal card", () => {
  const timeline: TimelineTranscriptItem[] = [
    userMessage("task-user", "2026-12-15T10:00:01.000Z"),
    readinessCard("2026-12-15T10:00:05.000Z", "task-only"),
  ];
  const progress = deriveGoalProgress(timeline, []);
  expect(progress?.status).toBe("active");
  expect(progress?.checklist).toMatchObject({ verified: 4, total: 6 });
  expect(progress?.checklist?.items).toHaveLength(7);
  expect(progress?.goal).toBeUndefined();
  expect(progress?.changes).toBeUndefined();
});
