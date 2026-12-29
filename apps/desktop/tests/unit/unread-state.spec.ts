import { expect, test } from "@playwright/test";
import { hasUnseenSessionUpdate } from "../../electron/application/app-store-utils";
import type { TranscriptMessage } from "../../contracts/timeline-types";

const readAt = "2026-12-13T00:01:00.000Z";
const answer: TranscriptMessage = {
  kind: "message",
  id: "answer",
  role: "assistant",
  text: "Done",
  createdAt: "2026-12-13T00:00:00.000Z",
};

test("metadata and resume activity do not make a read conversation unread again", () => {
  expect(
    hasUnseenSessionUpdate("idle", "2026-12-13T00:02:00.000Z", readAt, [
      answer,
      {
        kind: "activity",
        id: "resume",
        label: "Resumed session",
        createdAt: "2026-12-13T00:02:00.000Z",
      },
    ]),
  ).toBe(false);
});

test("a new response still becomes unread while a running turn does not", () => {
  const transcript = [answer, { ...answer, id: "new", createdAt: "2026-12-13T00:03:00.000Z" }];
  expect(hasUnseenSessionUpdate("idle", answer.createdAt, readAt, transcript)).toBe(true);
  expect(hasUnseenSessionUpdate("running", answer.createdAt, readAt, transcript)).toBe(false);
});
