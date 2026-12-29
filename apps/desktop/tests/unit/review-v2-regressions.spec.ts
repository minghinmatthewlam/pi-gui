import { expect, test } from "@playwright/test";
import {
  makeTranscriptMessage,
  shouldSkipSelectedTranscriptPublish,
} from "../../electron/application/app-store-utils";
import { resolvedNavigateComposerDraft } from "../../src/features/conversation/hooks/use-tree-fork-modals";
import type { TranscriptMessage } from "../../contracts/desktop-state";

const transcriptA: TranscriptMessage[] = [makeTranscriptMessage("user", "hello")];
const transcriptB: TranscriptMessage[] = [...transcriptA, makeTranscriptMessage("assistant", "hi")];
const schemaInfoV1 = { version: 1 };
const schemaInfoV2 = { version: 2 };

test("a schema-info-only change republishes the selected transcript", () => {
  // Regression: the version-skew banner read lands after the transcript settled;
  // the skip must not swallow a republish whose schemaInfo changed.
  const last = { sessionKey: "ws-1:s1", transcript: transcriptA, schemaInfo: schemaInfoV1 };
  expect(shouldSkipSelectedTranscriptPublish(last, "ws-1:s1", transcriptA, schemaInfoV2)).toBe(
    false,
  );
});

test("an unchanged transcript and schema info skips the publish", () => {
  const last = { sessionKey: "ws-1:s1", transcript: transcriptA, schemaInfo: schemaInfoV1 };
  expect(shouldSkipSelectedTranscriptPublish(last, "ws-1:s1", transcriptA, schemaInfoV1)).toBe(
    true,
  );
});

test("a transcript change always republishes", () => {
  const last = { sessionKey: "ws-1:s1", transcript: transcriptA, schemaInfo: schemaInfoV1 };
  expect(shouldSkipSelectedTranscriptPublish(last, "ws-1:s1", transcriptB, schemaInfoV1)).toBe(
    false,
  );
});

test("another session never skips", () => {
  const last = { sessionKey: "ws-1:s1", transcript: transcriptA, schemaInfo: schemaInfoV1 };
  expect(shouldSkipSelectedTranscriptPublish(last, "ws-1:s2", transcriptA, schemaInfoV1)).toBe(
    false,
  );
  expect(shouldSkipSelectedTranscriptPublish(undefined, "ws-1:s1", transcriptA, null)).toBe(false);
});

test("tree navigation adopts replayed editor text over an empty composer", () => {
  expect(resolvedNavigateComposerDraft("   ", "replayed instructions", "saved draft")).toBe(
    "replayed instructions",
  );
  expect(resolvedNavigateComposerDraft("", undefined, "saved draft")).toBe("saved draft");
});

test("tree navigation keeps a typed draft over the target session's draft", () => {
  expect(resolvedNavigateComposerDraft("still typing", "replayed text", "saved draft")).toBe(
    "saved draft",
  );
});
