import { expect, test } from "@playwright/test";
import type { TimelineTranscriptItem, TranscriptMessage } from "../../contracts/timeline-types";
import {
  buildDisplayTimelineItems,
  completedResponseMessageIds,
} from "../../src/features/conversation/timeline-turns";

test("compaction replaces stale thinking with an explicit live phase", () => {
  const rows = buildDisplayTimelineItems(
    [
      {
        kind: "activity",
        id: "assistant-thinking",
        label: "Thinking…",
        createdAt: new Date().toISOString(),
      },
    ],
    { lastTurnRunning: true, activityPhase: "compacting" } as never,
  );
  expect(rows.at(-1)).toMatchObject({ kind: "working", phase: "compacting" });
  expect(rows.filter((item) => item.id === "assistant-thinking")).toHaveLength(0);
});

test("the working row carries reconnect attempt data", () => {
  const retry = {
    attempt: 1,
    maxAttempts: 5,
    delayMs: 2000,
    reason: "network" as const,
    scheduledAt: new Date().toISOString(),
  };
  const rows = buildDisplayTimelineItems([message("u1", "user", 0)], {
    lastTurnRunning: true,
    activityPhase: "retrying",
    retry,
  } as never);
  expect(rows.at(-1)).toMatchObject({ kind: "working", phase: "retrying", retry });
});

test("an incomplete last run appends a warning status row", () => {
  const transcript = [message("u1", "user", 0)];
  const incomplete = buildDisplayTimelineItems(transcript, { lastRunOutcome: "incomplete" });
  expect(incomplete.at(-1)).toMatchObject({
    kind: "run-status",
    tone: "warning",
    label: "Last run did not finish",
  });
});

test("a stopped or failed last run appends a run-status row after the transcript", () => {
  const transcript = [message("u1", "user", 0), message("a1", "assistant", 2)];
  const stopped = buildDisplayTimelineItems(transcript, { lastRunOutcome: "stopped" });
  expect(stopped.at(-1)).toMatchObject({
    kind: "run-status",
    tone: "warning",
    label: "Interrupted — stopped by user",
  });
  const failed = buildDisplayTimelineItems(transcript, { lastRunOutcome: "failed" });
  expect(failed.at(-1)).toMatchObject({
    kind: "run-status",
    tone: "error",
    label: "Last run failed",
  });
  const completed = buildDisplayTimelineItems(transcript, { lastRunOutcome: "completed" });
  expect(completed.at(-1)?.kind).not.toBe("run-status");
});

const base = Date.parse("2026-09-24T12:00:00.000Z");
const at = (seconds: number) => new Date(base + seconds * 1000).toISOString();

function message(id: string, role: "user" | "assistant", seconds: number): TranscriptMessage {
  return { kind: "message", id, role, text: id, createdAt: at(seconds) };
}

function tool(id: string, seconds: number): TranscriptMessage {
  return {
    kind: "tool",
    id,
    callId: id,
    toolName: "bash",
    status: "success",
    label: id,
    createdAt: at(seconds),
  };
}

const ids = (transcript: readonly TranscriptMessage[], lastTurnRunning = false) =>
  buildDisplayTimelineItems(transcript, { lastTurnRunning }).map((item) => item.id);

test("response metadata belongs only to the final assistant reply after its turn settles", () => {
  const reply = (id: string, stopReason: string): TranscriptMessage => ({
    kind: "message",
    id,
    role: "assistant",
    text: id,
    createdAt: at(1),
    response: { stopReason, output: 10 },
  });
  const transcript = [
    message("u1", "user", 0),
    reply("progress", "toolUse"),
    tool("t1", 2),
    reply("final", "stop"),
  ];
  expect([...completedResponseMessageIds(transcript, true)]).toEqual([]);
  expect([...completedResponseMessageIds(transcript, false)]).toEqual(["final"]);
  expect([
    ...completedResponseMessageIds(
      [...transcript, message("u2", "user", 3), reply("next", "stop")],
      true,
    ),
  ]).toEqual(["final"]);
  expect([...completedResponseMessageIds(transcript.slice(0, 2), false)]).toEqual([]);
  expect([...completedResponseMessageIds([...transcript, tool("late-tool", 4)], false)]).toEqual(
    [],
  );
});

test("readiness cards are hidden from the displayed transcript while goal and generic cards remain", () => {
  const card = (id: string, key: string): TimelineTranscriptItem => ({
    kind: "card",
    id,
    createdAt: at(1),
    card: {
      key,
      title: key,
      subtitle: "",
      tone: "neutral",
      rows: [],
      actions: [],
    },
  });
  const transcript: TimelineTranscriptItem[] = [
    message("u1", "user", 0),
    card("goal-card", "pi-gui.goal"),
    card("readiness-card", "readiness-task-only"),
    card("generic-card", "deploy-result"),
  ];
  const ids = buildDisplayTimelineItems(transcript).map((item) => item.id);
  expect(ids).toContain("goal-card");
  expect(ids).toContain("generic-card");
  expect(ids).not.toContain("readiness-card");
});

test("the marker sits directly above the turn's final assistant reply", () => {
  const transcript = [
    message("u1", "user", 0),
    message("a1", "assistant", 2),
    tool("t1", 5),
    tool("t2", 9),
    message("a2", "assistant", 12),
    message("u2", "user", 20),
    tool("t3", 23),
    message("a3", "assistant", 30),
  ];
  expect(ids(transcript)).toEqual([
    "u1",
    "a1",
    "t1",
    "turn-marker:u1",
    "a2",
    "u2",
    "t3",
    "turn-marker:u2",
    "a3",
  ]);
  const markers = buildDisplayTimelineItems(transcript).filter(
    (item) => item.kind === "turn-marker",
  );
  expect(markers.map((marker) => marker.durationMs)).toEqual([12_000, 10_000]);
});

test("a turn without an assistant reply gets its marker at the end of the turn", () => {
  expect(ids([message("u1", "user", 0), tool("t1", 4), message("u2", "user", 10)])).toEqual([
    "u1",
    "t1",
    "turn-marker:u1",
    "u2",
  ]);
});

test("the running turn has no marker until it finishes", () => {
  const transcript = [
    message("u1", "user", 0),
    message("a1", "assistant", 5),
    message("u2", "user", 10),
    message("a2", "assistant", 15),
  ];
  expect(ids(transcript, true)).toEqual([
    "u1",
    "turn-marker:u1",
    "a1",
    "u2",
    "a2",
    "working-indicator",
  ]);
  expect(ids(transcript, false)).toEqual([
    "u1",
    "turn-marker:u1",
    "a1",
    "u2",
    "turn-marker:u2",
    "a2",
  ]);
});

test("turns shorter than a second get no marker", () => {
  expect(ids([message("u1", "user", 0), message("a1", "assistant", 0.5)])).toEqual(["u1", "a1"]);
});

test("an extension message or card posted after the run neither stretches the marker nor moves it", () => {
  const custom = (id: string, seconds: number): TranscriptMessage => ({
    kind: "custom",
    id,
    customType: "ci-status",
    text: id,
    createdAt: at(seconds),
  });
  const transcript = [
    message("u1", "user", 0),
    message("a1", "assistant", 2),
    custom("steered", 3),
    message("a2", "assistant", 6),
    custom("late-ci-report", 600),
    {
      kind: "card",
      id: "late-ci-card",
      createdAt: at(900),
      card: { title: "CI passed", tone: "success", rows: [], actions: [] },
    },
  ];
  expect(ids(transcript)).toEqual([
    "u1",
    "a1",
    "steered",
    "turn-marker:u1",
    "a2",
    "late-ci-report",
    "late-ci-card",
  ]);
  const marker = buildDisplayTimelineItems(transcript).find((item) => item.kind === "turn-marker");
  expect(marker?.durationMs).toBe(6_000);
});

test("a keyed card updated long after its turn does not stretch that turn's marker", () => {
  const transcript: TranscriptMessage[] = [
    message("u1", "user", 0),
    {
      kind: "card",
      id: "card:ci",
      // The card's latest write, an hour and a half after the turn ended.
      createdAt: at(5_400),
      card: { key: "ci", title: "CI passed", tone: "success", rows: [], actions: [] },
    },
    message("a1", "assistant", 60),
  ];
  const marker = buildDisplayTimelineItems(transcript).find((item) => item.kind === "turn-marker");
  expect(marker?.durationMs).toBe(60_000);
});

test("the working line follows the running turn's newest row and carries the run start", () => {
  const transcript = [message("u1", "user", 0), message("a1", "assistant", 2), tool("t1", 5)];
  const items = buildDisplayTimelineItems(transcript, {
    lastTurnRunning: true,
    runningSince: at(1),
  });
  expect(items.map((item) => item.id)).toEqual(["u1", "a1", "t1", "working-indicator"]);
  // The phase is derived: the last assistant reply is already settled, so the
  // run is waiting on the model again.
  expect(items.at(-1)).toEqual({
    kind: "working",
    id: "working-indicator",
    startedAt: at(1),
    phase: "waiting",
  });

  const grown = buildDisplayTimelineItems([...transcript, tool("t2", 8)], {
    lastTurnRunning: true,
  });
  expect(grown.map((item) => item.id)).toEqual(["u1", "a1", "t1", "working-indicator"]);
  expect(ids(transcript)).not.toContain("working-indicator");
});

test("live thinking and micro-skill activity share one working status row", () => {
  const microSkill = { phase: "recording" as const, note: "verify.mjs", at: 123 };
  const thinking = {
    kind: "activity" as const,
    id: "assistant-thinking",
    label: "Thinking…",
    createdAt: at(0),
  };
  const rows = buildDisplayTimelineItems([message("u1", "user", 0), thinking], {
    lastTurnRunning: true,
    runningSince: at(1),
    microSkill,
  });
  expect(rows.filter((item) => item.id === "assistant-thinking")).toHaveLength(0);
  expect(rows.at(-1)).toEqual({
    kind: "working",
    id: "working-indicator",
    startedAt: at(1),
    phase: "thinking",
    microSkill,
  });

  const waiting = buildDisplayTimelineItems([message("u1", "user", 0), tool("t1", 5)], {
    lastTurnRunning: true,
    microSkill,
  });
  expect(waiting.at(-1)).toMatchObject({
    kind: "working",
    id: "working-indicator",
    phase: "waiting",
    microSkill,
  });

  const completed = buildDisplayTimelineItems(
    [message("u1", "user", 0), message("a1", "assistant", 2)],
    { lastTurnRunning: false, microSkill },
  );
  expect(completed.at(-1)).toMatchObject({
    kind: "working",
    id: "working-indicator",
    microSkill,
  });
});
