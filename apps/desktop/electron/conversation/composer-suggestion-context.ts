import type { TranscriptMessage } from "../../contracts/timeline-types";

export interface ComposerSuggestionContextInput {
  readonly outcome?: string;
  readonly error?: string;
}

export interface BuiltComposerSuggestionContext {
  readonly context: string;
  readonly language: "en" | "ru";
  /** Whether any assistant text follows the latest user message. */
  readonly hasAssistantReply: boolean;
}

const MAX_CONTEXT_CHARS = 1600;
const MAX_TRANSCRIPT_CHARS = 1280;
const MAX_USER_MESSAGE_CHARS = 600;
const MAX_ASSISTANT_MESSAGE_CHARS = 650;
const MAX_TOOL_CHARS = 160;
const MAX_ERROR_CHARS = 220;
const MAX_ASSISTANT_MESSAGES = 2;
const MAX_TOOL_LINES = 4;

/**
 * Builds a small, tool-free summary of the latest user turn for the post-turn
 * suggestion call. Tool outputs are represented by their existing labels/details,
 * never by raw multi-KB payloads.
 */
export function buildComposerSuggestionContext(
  transcript: readonly TranscriptMessage[],
  input: ComposerSuggestionContextInput = {},
): BuiltComposerSuggestionContext | undefined {
  let lastUserIndex = -1;
  for (let index = transcript.length - 1; index >= 0; index -= 1) {
    const item = transcript[index];
    if (item?.kind === "message" && item.role === "user" && item.text.trim()) {
      lastUserIndex = index;
      break;
    }
  }
  if (lastUserIndex < 0) return undefined;

  const lastUser = transcript[lastUserIndex];
  if (!lastUser || lastUser.kind !== "message" || lastUser.role !== "user") return undefined;
  const userLine = `User: ${compactText(lastUser.text, MAX_USER_MESSAGE_CHARS)}`;
  const bodyBudget = Math.max(0, MAX_TRANSCRIPT_CHARS - userLine.length - 1);
  const linesNewestFirst: string[] = [];
  let assistantMessages = 0;
  let toolLines = 0;
  let hasAssistantReply = false;

  for (let index = transcript.length - 1; index > lastUserIndex; index -= 1) {
    const item = transcript[index];
    if (!item) continue;
    if (item.kind === "message" && item.role === "assistant") {
      const text = compactAssistantText(item.text, MAX_ASSISTANT_MESSAGE_CHARS);
      if (!text) continue;
      hasAssistantReply = true;
      if (assistantMessages >= MAX_ASSISTANT_MESSAGES) continue;
      const pushed = pushLine(linesNewestFirst, `Assistant: ${text}`, bodyBudget);
      if (pushed === "full") break;
      assistantMessages += 1;
      if (pushed === "truncated") break;
      continue;
    }
    if (item.kind === "tool") {
      if (toolLines >= MAX_TOOL_LINES) continue;
      const detail = compactText(
        [item.label, item.detail].filter((part): part is string => Boolean(part)).join(" — "),
        MAX_TOOL_CHARS,
      );
      const pushed = pushLine(
        linesNewestFirst,
        `Tool ${item.toolName} (${item.status}): ${detail}`,
        bodyBudget,
      );
      if (pushed === "full") break;
      toolLines += 1;
      if (pushed === "truncated") break;
    }
  }

  linesNewestFirst.push(userLine);
  const footer: string[] = [];
  if (input.outcome) footer.push(`Turn outcome: ${compactText(input.outcome, 40)}`);
  if (input.error) footer.push(`Turn error: ${compactText(input.error, MAX_ERROR_CHARS)}`);

  const transcriptText = linesNewestFirst.reverse().join("\n");
  const context = [transcriptText, ...footer]
    .filter(Boolean)
    .join("\n")
    .slice(0, MAX_CONTEXT_CHARS);
  if (!context) return undefined;
  return {
    context,
    language: detectLanguage(lastUser.text),
    hasAssistantReply,
  };
}

function pushLine(
  linesNewestFirst: string[],
  line: string,
  maxChars: number,
): "added" | "truncated" | "full" {
  let current = 0;
  for (const existing of linesNewestFirst) {
    current += existing.length + 1;
  }
  const remaining = maxChars - current;
  if (remaining <= 0) return "full";
  const nextLine =
    line.length <= remaining ? line : `${line.slice(0, Math.max(0, remaining - 1)).trimEnd()}…`;
  if (!nextLine) return "full";
  linesNewestFirst.push(nextLine);
  return line.length <= remaining ? "added" : "truncated";
}

function compactText(text: string, limit: number): string {
  const compact = text.replace(/\s+/g, " ").trim();
  if (compact.length <= limit) return compact;
  return `${compact.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
}

/** Keeps both the opening and the final question/next step of a long reply. */
function compactAssistantText(text: string, limit: number): string {
  const compact = text.replace(/\s+/g, " ").trim();
  if (compact.length <= limit) return compact;
  const tailBudget = Math.floor(limit * 0.65);
  const headBudget = Math.max(1, limit - tailBudget - 2);
  return `${compact.slice(0, headBudget).trimEnd()} … ${compact.slice(-tailBudget).trimStart()}`;
}

function detectLanguage(text: string): "en" | "ru" {
  const cyrillic = (text.match(/[А-Яа-яЁё]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  return cyrillic > 0 && cyrillic >= latin * 0.33 ? "ru" : "en";
}
