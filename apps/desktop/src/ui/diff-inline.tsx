import { Fragment, useMemo, useState } from "react";
import { HighlightedLine } from "./highlighted-line";
import { MAX_HIGHLIGHTED_LINES } from "./syntax-highlight";

/** Index and working-tree moves a hunk row can offer, mirroring ReviewChangeAction. */
export type InlineDiffHunkAction = "stage" | "unstage" | "revert";

const HUNK_ACTION_LABELS: Record<InlineDiffHunkAction, string> = {
  stage: "Stage",
  unstage: "Unstage",
  revert: "Discard",
};

const HUNK_ACTION_TITLES: Record<InlineDiffHunkAction, string> = {
  stage: "Stage this hunk",
  unstage: "Unstage this hunk",
  revert: "Discard this hunk's changes",
};

interface DiffLine {
  readonly type: "added" | "removed" | "context" | "header" | "unmodified";
  readonly content: string;
  readonly lineNumber?: number;
  /** Stable identity for a line comment; set when the diff is parsed. */
  readonly key?: string;
  /** Set on the first row of each hunk so hunk actions can attach to it. */
  readonly hunkIndex?: number;
}

function CommentEditor({
  onSave,
  onCancel,
}: {
  readonly onSave: (note: string) => void;
  readonly onCancel: () => void;
}) {
  const [value, setValue] = useState("");
  return (
    <div className="diff-line__comment-editor">
      <input
        aria-label="Review comment"
        autoFocus
        data-testid="review-comment-input"
        placeholder="Comment for the agent…"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            onSave(value.trim());
          } else if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
          }
        }}
      />
    </div>
  );
}

export function InlineDiff({
  diff,
  language,
  unmodifiedGaps = false,
  hunkActions,
  onHunkAction,
  hunkActionsDisabled = false,
  comments,
  commentTarget,
  onComment,
  onCommentSave,
  onCommentCancel,
  onCommentDelete,
}: {
  readonly diff: string;
  readonly language?: string;
  /** Replace hunk headers with "N unmodified lines" rows for the new-file lines they skip. */
  readonly unmodifiedGaps?: boolean;
  /** Hunk moves to offer on each hunk's first row; empty hides the buttons. */
  readonly hunkActions?: readonly InlineDiffHunkAction[];
  readonly onHunkAction?: (hunkIndex: number, action: InlineDiffHunkAction) => void;
  readonly hunkActionsDisabled?: boolean;
  /** Saved notes keyed by DiffLine.key. */
  readonly comments?: Readonly<Record<string, string>>;
  /** Key of the line whose comment input is open. */
  readonly commentTarget?: string | null;
  readonly onComment?: (line: DiffLine) => void;
  readonly onCommentSave?: (key: string, note: string) => void;
  readonly onCommentCancel?: () => void;
  readonly onCommentDelete?: (key: string) => void;
}) {
  const lines = useMemo(() => parseDiff(diff, unmodifiedGaps), [diff, unmodifiedGaps]);
  const highlightActive = language !== undefined && lines.length <= MAX_HIGHLIGHTED_LINES;

  if (lines.length === 0) {
    return null;
  }

  return (
    <pre className="diff-inline" data-language={highlightActive ? language : undefined}>
      {lines.map((line, index) => {
        const key = line.key ?? String(index);
        const note = comments?.[key];
        const commentable = line.type !== "header" && line.type !== "unmodified";
        return (
          <Fragment key={key}>
            <div className={`diff-line diff-line--${line.type}`}>
              {line.lineNumber !== undefined ? (
                <span className="diff-line__number">{line.lineNumber}</span>
              ) : (
                <span className="diff-line__number" />
              )}
              <span className="diff-line__content">
                {highlightActive && line.type !== "header" && line.type !== "unmodified" ? (
                  <HighlightedLine content={line.content} language={language!} />
                ) : (
                  line.content
                )}
              </span>
              {commentable && line.hunkIndex === undefined && onComment ? (
                <span className="diff-line__comment-action">
                  <button
                    className="diff-line__comment-button"
                    type="button"
                    data-testid="review-line-comment"
                    data-line-key={key}
                    title="Comment on this line"
                    onClick={() => onComment(line)}
                  >
                    +
                  </button>
                </span>
              ) : null}
              {line.hunkIndex !== undefined && hunkActions?.length && onHunkAction ? (
                <span className="diff-line__hunk-actions">
                  {hunkActions.map((action) => (
                    <button
                      key={action}
                      className="diff-hunk-action"
                      type="button"
                      data-testid={`review-hunk-${action}-${line.hunkIndex}`}
                      title={HUNK_ACTION_TITLES[action]}
                      disabled={hunkActionsDisabled}
                      onClick={() => onHunkAction(line.hunkIndex!, action)}
                    >
                      {HUNK_ACTION_LABELS[action]}
                    </button>
                  ))}
                </span>
              ) : null}
            </div>
            {note ? (
              <div
                className="diff-line__comment"
                data-testid="review-line-note"
                data-line-key={key}
              >
                <span className="diff-line__comment-text">{note}</span>
                {onCommentDelete ? (
                  <button
                    className="diff-line__comment-remove"
                    type="button"
                    aria-label="Remove comment"
                    onClick={() => onCommentDelete(key)}
                  >
                    ×
                  </button>
                ) : null}
              </div>
            ) : null}
            {commentTarget === key ? (
              <CommentEditor
                onCancel={() => onCommentCancel?.()}
                onSave={(value) => onCommentSave?.(key, value)}
              />
            ) : null}
          </Fragment>
        );
      })}
    </pre>
  );
}

function parseDiff(diff: string, unmodifiedGaps: boolean): DiffLine[] {
  const lines = diff.split("\n");
  // A patch ends with a newline; that final empty piece is not a blank context line.
  if (lines.at(-1) === "") lines.pop();
  const result: DiffLine[] = [];
  let lineNumber = 0;
  let oldLineNumber = 0;
  // The next new-file line not yet shown, so a hunk header can count the lines it skips.
  let nextUnshown = 1;
  // File headers only come before a file's first hunk; inside one, "---" is a removed "--" line.
  let inHunk = false;
  // The hunk whose rows are being parsed; its first row carries the hunk index.
  let currentHunk = -1;
  let hunkMarked = false;
  const push = (line: DiffLine) => {
    // A line comment must survive re-renders of the same patch, so key it by the
    // side, number and content rather than by array position.
    const keyed = { ...line, key: `${line.type}:${line.lineNumber ?? "x"}:${line.content}` };
    if (currentHunk >= 0 && !hunkMarked) {
      result.push({ ...keyed, hunkIndex: currentHunk });
      hunkMarked = true;
    } else {
      result.push(keyed);
    }
  };

  for (const line of lines) {
    if (line.startsWith("diff ")) {
      inHunk = false;
      currentHunk = -1;
      continue;
    }
    if (line.startsWith("@@")) {
      inHunk = true;
      currentHunk += 1;
      hunkMarked = false;
      const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
      oldLineNumber = match ? Number(match[1]) : 0;
      lineNumber = match ? Number(match[2]) : 0;
      if (!unmodifiedGaps) {
        push({ type: "header", content: line });
        continue;
      }
      // A hunk that only deletes reports the line before it, so it skips one line fewer.
      const deletesOnly = /^@@ -\d+(?:,\d+)? \+\d+,0 /.test(line);
      const skipped = lineNumber + (deletesOnly ? 1 : 0) - nextUnshown;
      if (skipped > 0)
        push({
          type: "unmodified",
          content: `${skipped} unmodified ${skipped === 1 ? "line" : "lines"}`,
        });
      if (deletesOnly) lineNumber += 1;
      nextUnshown = lineNumber;
      continue;
    }
    if (!inHunk && (line.startsWith("---") || line.startsWith("+++"))) {
      continue;
    }
    if (line.startsWith("+")) {
      push({ type: "added", content: line.slice(1), lineNumber });
      lineNumber += 1;
      nextUnshown = lineNumber;
    } else if (line.startsWith("-")) {
      push({
        type: "removed",
        content: line.slice(1),
        lineNumber: oldLineNumber || undefined,
      });
      if (oldLineNumber) oldLineNumber += 1;
    } else if (line.startsWith(" ") || line === "") {
      push({ type: "context", content: line.slice(1), lineNumber });
      if (oldLineNumber) oldLineNumber += 1;
      lineNumber += 1;
      nextUnshown = lineNumber;
    }
  }

  return result;
}

export function summarizeDiff(diff: string) {
  const lines = parseDiff(diff, false);
  const added = lines.filter((line) => line.type === "added");
  const removed = lines.filter((line) => line.type === "removed");
  const changed = /^@@ -\d+/m.test(diff) ? (added.length > 0 ? added : removed) : [];
  const ranges: { start: number; end: number }[] = [];
  for (const line of changed) {
    if (!line.lineNumber) continue;
    const previous = ranges.at(-1);
    if (previous && previous.end + 1 === line.lineNumber) previous.end = line.lineNumber;
    else ranges.push({ start: line.lineNumber, end: line.lineNumber });
  }
  const label = ranges
    .slice(0, 3)
    .map(({ start, end }) => (start === end ? `L${start}` : `L${start}–${end}`))
    .join(", ");
  return {
    added: added.length,
    removed: removed.length,
    lines: label
      ? `${label}${ranges.length > 3 ? ", …" : ""}${!added.length ? " (before)" : ""}`
      : undefined,
  };
}

export function extractDiffFromOutput(output: unknown): string | undefined {
  if (typeof output === "string" && (output.includes("@@") || output.startsWith("diff "))) {
    return output;
  }
  if (isObj(output)) {
    if (
      isObj(output.details) &&
      typeof output.details.patch === "string" &&
      output.details.patch.includes("@@")
    ) {
      return output.details.patch;
    }
    if (typeof output.diff === "string") {
      return output.diff;
    }
    if (isObj(output.details) && typeof output.details.diff === "string") {
      return output.details.diff;
    }
    if (Array.isArray(output.content)) {
      for (const part of output.content) {
        if (isObj(part) && part.type === "text" && typeof part.text === "string") {
          if (part.text.includes("@@") || part.text.startsWith("diff ")) {
            return part.text;
          }
        }
      }
    }
  }
  return undefined;
}

function isObj(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
