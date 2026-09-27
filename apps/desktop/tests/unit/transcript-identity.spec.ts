import { expect, test } from "@playwright/test";
import {
  isSameTranscriptMessage,
  reuseUnchangedTranscriptMessages,
} from "../../src/transcript-identity";
import { stabilizeTurnMarkers } from "../../src/timeline-turns";
import type {
  TimelineToolCall,
  TimelineTurnMarker,
  TranscriptMessage,
} from "../../src/timeline-types";

function message(id: string, text: string): TranscriptMessage {
  return {
    kind: "message",
    id,
    role: "assistant",
    text,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function toolCall(overrides: Partial<TimelineToolCall> = {}): TranscriptMessage {
  return Object.assign(
    {
      kind: "tool",
      id: "tool-1",
      callId: "call-1",
      toolName: "read_file",
      status: "running",
      label: "Read a file",
      createdAt: "2026-01-01T00:00:00.000Z",
    } satisfies TimelineToolCall,
    overrides,
  );
}

function marker(id: string, durationMs: number): TimelineTurnMarker {
  return { kind: "turn-marker", id, durationMs };
}

test("reuses every message object when a pushed transcript is unchanged", () => {
  const previous = [message("m1", "hello"), message("m2", "world")];
  // IPC pushes rebuild the object graph, so equal values arrive as new objects.
  const next = [message("m1", "hello"), message("m2", "world")];

  const reused = reuseUnchangedTranscriptMessages(previous, next);

  expect(reused).toBe(previous);
  expect(reused[0]).toBe(previous[0]);
  expect(reused[1]).toBe(previous[1]);
});

test("keeps unchanged messages and replaces only the changed one", () => {
  const previous = [message("m1", "hello"), message("m2", "world")];
  const next = [message("m1", "hello"), message("m2", "world and more")];

  const reused = reuseUnchangedTranscriptMessages(previous, next);

  expect(reused).not.toBe(previous);
  expect(reused[0]).toBe(previous[0]);
  expect(reused[1]).toBe(next[1]);
});

test("stops reusing when the transcript loses or reorders items", () => {
  const previous = [message("m1", "hello"), message("m2", "world")];
  const shortened = [message("m2", "world")];
  const reordered = [message("m2", "world"), message("m1", "hello")];

  expect(reuseUnchangedTranscriptMessages(previous, shortened)).not.toBe(previous);
  expect(reuseUnchangedTranscriptMessages(previous, reordered)).not.toBe(previous);
});

test("treats any render-affecting tool change as a new row", () => {
  const running = toolCall();

  expect(isSameTranscriptMessage(running, toolCall())).toBe(true);
  expect(isSameTranscriptMessage(running, toolCall({ detail: "halfway" }))).toBe(false);
  expect(isSameTranscriptMessage(running, toolCall({ metadata: "1.2s" }))).toBe(false);
  expect(isSameTranscriptMessage(running, toolCall({ status: "success" }))).toBe(false);
  expect(isSameTranscriptMessage(running, toolCall({ output: "done" }))).toBe(false);
  expect(isSameTranscriptMessage(running, toolCall({ label: "Read another file" }))).toBe(false);
  expect(isSameTranscriptMessage(running, toolCall({ input: { path: "a.ts" } }))).toBe(false);

  // Nested payloads compare by value, so an equal payload keeps the row stable.
  const withInput = toolCall({ input: { path: "a.ts", flags: ["x", 1] } });
  const sameInput = toolCall({ input: { path: "a.ts", flags: ["x", 1] } });
  const changedInput = toolCall({ input: { path: "a.ts", flags: ["x", 2] } });

  expect(isSameTranscriptMessage(withInput, sameInput)).toBe(true);
  expect(isSameTranscriptMessage(withInput, changedInput)).toBe(false);
});

test("compares message attachments by value", () => {
  const withAttachment: TranscriptMessage = {
    ...message("m1", "see image"),
    attachments: [{ kind: "image", mimeType: "image/png", data: "AAAA" }],
  };
  const sameAttachment: TranscriptMessage = {
    ...message("m1", "see image"),
    attachments: [{ kind: "image", mimeType: "image/png", data: "AAAA" }],
  };
  const differentAttachment: TranscriptMessage = {
    ...message("m1", "see image"),
    attachments: [{ kind: "image", mimeType: "image/png", data: "BBBB" }],
  };

  expect(isSameTranscriptMessage(withAttachment, sameAttachment)).toBe(true);
  expect(isSameTranscriptMessage(withAttachment, differentAttachment)).toBe(false);
  expect(isSameTranscriptMessage(withAttachment, message("m1", "see image"))).toBe(false);
});

test("keeps derived turn markers stable and drops stale cache entries", () => {
  const cache = new Map<string, TimelineTurnMarker>();
  const first = [marker("turn-marker:m1", 8_000), message("m2", "next")];

  const stabilizedFirst = stabilizeTurnMarkers(first, cache);
  expect(stabilizedFirst[0]).toBe(first[0]);

  // A later push rebuilds the marker object; the cached one is reused instead.
  const second = [marker("turn-marker:m1", 8_000), message("m2", "next and more")];
  const stabilizedSecond = stabilizeTurnMarkers(second, cache);
  expect(stabilizedSecond[0]).toBe(first[0]);
  expect(stabilizedSecond[1]).toBe(second[1]);

  // A changed duration is a real change.
  const third = [marker("turn-marker:m1", 9_000)];
  expect(stabilizeTurnMarkers(third, cache)[0]).toBe(third[0]);

  // Markers that vanished from the transcript leave the cache.
  stabilizeTurnMarkers([message("m2", "only a message")], cache);
  expect(cache.size).toBe(0);
});
