import { expect, test } from "@playwright/test";
import type { TimelineToolCall, TimelineTranscriptItem } from "../../contracts/timeline-types";
import { buildDisplayTimelineItems } from "../../src/features/conversation/timeline-turns";

const at = "2026-11-29T12:00:00.000Z";
const message = (id: string): TimelineTranscriptItem => ({
  kind: "message",
  id,
  role: "assistant",
  text: id,
  createdAt: at,
});
const tool = (
  id: string,
  toolName = "bash",
  extra: Partial<TimelineToolCall> = {},
): TimelineToolCall => ({
  kind: "tool",
  id,
  callId: id,
  toolName,
  label: id,
  status: "success",
  createdAt: at,
  ...extra,
});

test("tool batches preserve commentary boundaries and the original calls", () => {
  const calls = [tool("read-1", "read"), tool("read-2", "grep")];
  const rows = buildDisplayTimelineItems([
    message("intent"),
    ...calls,
    message("finding"),
    tool("check-1"),
    tool("check-2"),
    message("final"),
  ]);
  expect(rows.map((row) => row.kind)).toEqual([
    "message",
    "tool-group",
    "message",
    "tool-group",
    "message",
  ]);
  expect(rows[1]).toMatchObject({ id: "read-1", calls });
  expect(rows[3]).toMatchObject({
    id: "check-1",
    calls: [{ callId: "check-1" }, { callId: "check-2" }],
  });
});

test("running tools, failures and images remain visible outside completed groups", () => {
  const rows = buildDisplayTimelineItems(
    [
      tool("done-1"),
      tool("done-2"),
      tool("running", "bash", { status: "running" }),
      tool("failed", "edit", { status: "error", detail: "Permission denied" }),
      tool("image", "read", {
        output: {
          content: [{ type: "image", mimeType: "image/png", src: "pi-gui-image://test/image.png" }],
        },
      }),
      tool("last-1"),
      tool("last-2"),
    ],
    { lastTurnRunning: true },
  );
  expect(rows.map((row) => [row.id, row.kind])).toEqual([
    ["done-1", "tool-group"],
    ["running", "tool"],
    ["failed", "tool"],
    ["image", "tool"],
    ["last-1", "tool-group"],
    ["working-indicator", "working"],
  ]);
});

test("a growing batch keeps its first row id and receives fresh results", () => {
  const first = tool("first");
  const running = tool("second", "bash", { status: "running" });
  const before = buildDisplayTimelineItems([first, running], { lastTurnRunning: true });
  expect(before[0]?.id).toBe("first");
  const after = buildDisplayTimelineItems(
    [first, { ...running, status: "success", output: "checked" }],
    { lastTurnRunning: true },
  );
  expect(after[0]).toMatchObject({
    id: "first",
    kind: "tool-group",
    calls: [first, { output: "checked" }],
  });
});
