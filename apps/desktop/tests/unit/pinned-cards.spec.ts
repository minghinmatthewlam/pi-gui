import { expect, test } from "@playwright/test";
import type { SessionTranscriptPin } from "@pi-gui/session-driver";
import {
  splitPinnedCards,
  visiblePinnedCards,
} from "../../src/features/extensions/pinned-cards-model";

const pin = (key: string, removed = false): SessionTranscriptPin => ({
  kind: "pin",
  id: `pin:${key}`,
  createdAt: "2026-10-01T12:00:00.000Z",
  card: removed ? null : { key, title: key, tone: "neutral", rows: [], actions: [] },
});

test("answered question cards stay as selected records while only one unanswered card remains", () => {
  const question = (key: string, selected?: string) => ({
    kind: "card" as const,
    id: `card:${key}`,
    createdAt: "2026-10-01T12:00:00.000Z",
    card: {
      key,
      title: key,
      tone: "neutral" as const,
      rows: [],
      actions: [{ type: "question" as const, label: key, options: ["A", "B"] }],
      ...(selected ? { selected } : {}),
    },
  });
  const transcript = [
    {
      kind: "message" as const,
      id: "u1",
      role: "user" as const,
      text: "ask",
      createdAt: "2026-10-01T12:00:00.000Z",
    },
    question("first", "A"),
    {
      kind: "message" as const,
      id: "u2",
      role: "user" as const,
      text: "answer",
      createdAt: "2026-10-01T12:01:00.000Z",
    },
    question("old-unanswered"),
    question("new-unanswered"),
  ];
  expect(splitPinnedCards(transcript).timeline.map((item) => item.id)).toEqual([
    "u1",
    "card:first",
    "u2",
    "card:new-unanswered",
  ]);
});

test("the three most recently pinned cards show, after removed and hidden ones drop out", () => {
  const pins = [pin("a"), pin("b"), pin("c", true), pin("d"), pin("e")];
  const ids = (hidden: readonly string[]) =>
    visiblePinnedCards(pins, (candidate) => hidden.includes(candidate.id)).map(({ id }) => id);

  expect(ids([])).toEqual(["pin:b", "pin:d", "pin:e"]);
  // A hidden pin frees its place for an older one.
  expect(ids(["pin:d"])).toEqual(["pin:a", "pin:b", "pin:e"]);
  expect(ids(["pin:a", "pin:b", "pin:d", "pin:e"])).toEqual([]);
});
