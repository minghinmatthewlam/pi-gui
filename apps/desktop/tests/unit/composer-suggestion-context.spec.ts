import { expect, test } from "@playwright/test";
import { buildComposerSuggestionContext } from "../../electron/conversation/composer-suggestion-context";
import type { TranscriptMessage } from "../../contracts/timeline-types";

function message(role: "user" | "assistant", text: string, index: number): TranscriptMessage {
  return {
    kind: "message",
    id: `m${index}`,
    role,
    text,
    createdAt: `2026-01-01T00:00:0${index}.000Z`,
  };
}

test("composer suggestion context keeps the latest turn, tool labels and outcome", () => {
  const transcript: TranscriptMessage[] = [
    message("user", "Старая задача про другое", 0),
    message("assistant", "Старый ответ", 1),
    message("user", "Исправь падающий тест", 2),
    {
      kind: "tool",
      id: "t1",
      callId: "call-1",
      toolName: "powershell",
      status: "error",
      label: "Run tests",
      detail: "1 failed",
      createdAt: "2026-01-01T00:00:03.000Z",
      output: "x".repeat(10_000),
    },
    message("assistant", "Нашёл причину в разборе аргументов.", 4),
  ];
  const built = buildComposerSuggestionContext(transcript, {
    outcome: "completed",
    error: "Assertion failed",
  });
  expect(built).toBeDefined();
  expect(built!.language).toBe("ru");
  expect(built!.context).toContain("User: Исправь падающий тест");
  expect(built!.context).toContain("Assistant: Нашёл причину в разборе аргументов.");
  expect(built!.context).toContain("Tool powershell (error): Run tests — 1 failed");
  expect(built!.context).toContain("Turn outcome: completed");
  expect(built!.context).toContain("Turn error: Assertion failed");
  expect(built!.context).not.toContain("Старая задача");
  expect(built!.context).not.toContain("x".repeat(100));
  expect(built!.hasAssistantReply).toBe(true);
  expect(built!.context.length).toBeLessThanOrEqual(1600);
});

test("composer suggestion context caps long transcripts and detects English", () => {
  const transcript: TranscriptMessage[] = [
    message("user", "Fix the failing composer test", 0),
    message("assistant", "y".repeat(5000), 1),
  ];
  const built = buildComposerSuggestionContext(transcript);
  expect(built?.language).toBe("en");
  expect(built!.context.length).toBeLessThanOrEqual(1600);
  expect(built!.context.startsWith("User: Fix the failing composer test")).toBe(true);
  expect(built!.hasAssistantReply).toBe(true);
});

test("composer suggestion context keeps the end of a long assistant reply", () => {
  const transcript: TranscriptMessage[] = [
    message("user", "Почему подсказки не появляются?", 0),
    message("assistant", `${"a".repeat(1200)} Что именно проверить дальше?`, 1),
  ];
  const built = buildComposerSuggestionContext(transcript);
  expect(built).toBeDefined();
  expect(built!.context).toContain("Что именно проверить дальше?");
  expect(built!.context.length).toBeLessThanOrEqual(1600);
});

test("composer suggestion context reports a missing assistant reply after the latest user message", () => {
  const built = buildComposerSuggestionContext([message("user", "Fix the build", 0)]);
  expect(built?.hasAssistantReply).toBe(false);
  expect(built!.context).toBe("User: Fix the build");
});

test("composer suggestion context returns undefined when there is no user message", () => {
  expect(
    buildComposerSuggestionContext([message("assistant", "Only assistant", 0)]),
  ).toBeUndefined();
});
