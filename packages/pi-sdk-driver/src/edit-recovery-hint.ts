import { readFile, stat } from "node:fs/promises";
import * as path from "node:path";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { isLoopbackModel } from "./local-only.js";

/**
 * One short recovery hint for a failed `edit`: when the replacement text is already
 * present in the file, the edit was likely applied before, and re-reading or
 * re-applying wastes local-model turns. Detection is read-only and conservative;
 * anything ambiguous keeps the original Pi error untouched.
 */

const MAX_HINT_FILE_BYTES = 1_000_000;
const SINGLE_NOT_FOUND = "Could not find the exact text in ";
const EDIT_INDEX_PATTERN = /Could not find edits\[(\d+)\] in /;
/** Below this length a whitespace-collapsed match is too easy to hit by accident. */
const MIN_FUZZY_LENGTH = 40;
const MIN_NEAR_MATCH_CHARS = 20;
const MIN_ANCHOR_LENGTH = 12;

const normalize = (text: string): string => text.replace(/\r\n/g, "\n");
const collapse = (text: string): string => normalize(text).replace(/\s+/g, " ").trim();

interface NearMatch {
  readonly startLine: number;
  readonly endLine: number;
  readonly kind: "whitespace" | "anchor";
}

/** Finds a unique whitespace-insensitive occurrence and maps it back to file lines. */
function whitespaceNearMatch(fileText: string, oldText: string): NearMatch | undefined {
  const target = collapse(oldText);
  if (target.length < MIN_NEAR_MATCH_CHARS) return undefined;
  const lines = normalize(fileText).split("\n");
  let folded = "";
  const spans: Array<{ start: number; end: number; line: number }> = [];
  for (let i = 0; i < lines.length; i += 1) {
    const part = lines[i]!.replace(/\s+/g, " ").trim();
    if (!part) continue;
    if (folded.length > 0) folded += " ";
    const start = folded.length;
    folded += part;
    spans.push({ start, end: folded.length, line: i + 1 });
  }
  const first = folded.indexOf(target);
  if (first < 0 || folded.indexOf(target, first + 1) >= 0) return undefined;
  const last = first + target.length - 1;
  const startSpan = spans.find((span) => span.start <= first && first < span.end);
  const endSpan = spans.find((span) => span.start <= last && last < span.end);
  if (!startSpan || !endSpan) return undefined;
  return { startLine: startSpan.line, endLine: endSpan.line, kind: "whitespace" };
}

/** Unique first-line anchor for a stale multi-line oldText; conservative on ambiguity. */
function anchorNearMatch(fileText: string, oldText: string): NearMatch | undefined {
  const oldLines = normalize(oldText)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (oldLines.length < 2) return undefined;
  const anchor = oldLines[0]!;
  if (anchor.length < MIN_ANCHOR_LENGTH) return undefined;
  const fileLines = normalize(fileText).split("\n");
  const candidates = fileLines
    .map((line, index) => ({ line: index + 1, text: line.trim() }))
    .filter((entry) => entry.text === anchor);
  if (candidates.length !== 1) return undefined;
  const startLine = candidates[0]!.line;
  return {
    startLine,
    endLine: Math.min(fileLines.length, startLine + oldLines.length - 1),
    kind: "anchor",
  };
}

function textOf(content: readonly unknown[]): string {
  const part = content.find((item) => (item as { type?: string })?.type === "text");
  return typeof (part as { text?: unknown })?.text === "string"
    ? (part as { text: string }).text
    : "";
}

export const editRecoveryHintExtension: ExtensionFactory = (pi) => {
  pi.on("tool_result", async (event, ctx) => {
    if (event.toolName !== "edit" || !event.isError) return;
    if (!ctx.model || !isLoopbackModel(ctx.model)) return;
    const original = textOf(event.content);
    const editIndex = original.includes(SINGLE_NOT_FOUND)
      ? 0
      : Number(EDIT_INDEX_PATTERN.exec(original)?.[1] ?? Number.NaN);
    if (!Number.isInteger(editIndex)) return;
    const input = event.input as { path?: unknown; edits?: unknown };
    if (typeof input.path !== "string" || !Array.isArray(input.edits)) return;
    const edit = input.edits[editIndex] as { oldText?: unknown; newText?: unknown } | undefined;
    if (typeof edit?.oldText !== "string" || typeof edit?.newText !== "string") return;

    const label = original.includes(SINGLE_NOT_FOUND) ? "This edit" : `edits[${editIndex}]`;
    let file: string;
    try {
      const absolute = path.resolve(ctx.cwd, input.path);
      if ((await stat(absolute)).size > MAX_HINT_FILE_BYTES) return;
      file = normalize(await readFile(absolute, "utf8"));
    } catch {
      return; // Unreadable file: the original error already says what it can.
    }
    if (file.includes(normalize(edit.oldText))) return; // Contradictory; do not guess.
    const replacement = normalize(edit.newText);
    const alreadyApplied =
      file.includes(replacement) ||
      (replacement.length >= MIN_FUZZY_LENGTH && collapse(file).includes(collapse(replacement)));
    if (alreadyApplied) {
      return {
        content: [
          ...event.content,
          {
            type: "text" as const,
            text: `Hint: ${label} replacement text is already present in the file, so the edit appears to have been applied before. Do not re-apply it; continue with the task.`,
          },
        ],
      };
    }
    const near = whitespaceNearMatch(file, edit.oldText) ?? anchorNearMatch(file, edit.oldText);
    if (!near) return;
    const text =
      near.kind === "whitespace"
        ? `Hint: ${label} oldText differs from the current file only by whitespace/newlines. Closest match is at lines ${near.startLine}-${near.endLine}; re-read that range and retry with the exact current text.`
        : `Hint: ${label} oldText was not found; the first line matches near line ${near.startLine} (possible range ${near.startLine}-${near.endLine}). Re-read that range before retrying.`;
    return {
      content: [...event.content, { type: "text" as const, text }],
    };
  });
};
