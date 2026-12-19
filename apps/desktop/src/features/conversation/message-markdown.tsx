import {
  isValidElement,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { useTranslation } from "../../i18n";
import { CopyIcon } from "../../ui/icons";
import {
  remarkWorkspaceFileLines,
  workspaceFileLineFromAnchorProps,
  type WorkspaceFileLine,
} from "./workspace-file-line";

const REMARK_PLUGINS = [remarkGfm];
const COPIED_FEEDBACK_MS = 1600;
/** Longer blocks stay plain text so a huge paste cannot bloat the transcript DOM. */
const MAX_LINE_NUMBERED_LINES = 1500;
const SELECTED_LINE_CLASS = "code-line--selected";
const LINE_ROW_SELECTOR = "[data-code-line-index]";
const LINE_TEXT_SELECTOR = ".code-line__text";

/** Source text of a rendered code node, without ReactMarkdown's trailing newline. */
function extractCodeText(node: ReactNode): string {
  if (typeof node === "string") {
    return node;
  }
  if (typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractCodeText).join("");
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractCodeText(node.props.children);
  }
  return "";
}

/** Language class carried by the fenced block's `code` element (`language-ts`). */
function extractCodeClassName(node: ReactNode): string | undefined {
  return isValidElement<{ className?: string }>(node) ? node.props.className : undefined;
}

function readLineRows(root: HTMLElement | null): readonly HTMLElement[] {
  return root === null ? [] : Array.from(root.querySelectorAll<HTMLElement>(LINE_ROW_SELECTOR));
}

/** Row index under the pointer, clamped to the first/last line of the block. */
function lineIndexAt(rows: readonly HTMLElement[], clientY: number): number | null {
  for (const [index, row] of rows.entries()) {
    if (clientY < row.getBoundingClientRect().bottom) {
      return index;
    }
  }
  return rows.length === 0 ? null : rows.length - 1;
}

/**
 * Fenced code block with a copy affordance in its top-right corner and a
 * line-number gutter. The button stays invisible until the block is hovered or
 * the button itself is focused, so it never competes with the code text.
 *
 * Each logical source line is its own flex row, which is what keeps wrapping
 * honest: a wrapped line grows taller but keeps a single number on its first
 * visual row, and selecting from the gutter covers every visual row of the
 * lines in range. The gutter is `user-select: none`, so numbers never end up in
 * copied code.
 */
function CodeBlock({ children }: { readonly children?: ReactNode }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const codeRef = useRef<HTMLElement | null>(null);
  const markedRowsRef = useRef<readonly HTMLElement[]>([]);
  const anchorLineRef = useRef<number | null>(null);
  const stopDragRef = useRef<(() => void) | null>(null);

  const source = extractCodeText(children).replace(/\n$/, "");
  const lines = source.split("\n");
  const showLineNumbers = lines.length <= MAX_LINE_NUMBERED_LINES;
  const codeClassName = extractCodeClassName(children);
  const gutterDigits = String(lines.length).length;

  useEffect(
    () => () => {
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current);
      }
    },
    [],
  );

  useEffect(() => () => stopDragRef.current?.(), []);

  const clearMarkedLines = useCallback(() => {
    for (const row of markedRowsRef.current) {
      row.classList.remove(SELECTED_LINE_CLASS);
    }
    markedRowsRef.current = [];
  }, []);

  /**
   * Native range selection over whole lines: it keeps Ctrl+C working and lets
   * the browser paint the highlight, while the row class marks the full width
   * of every line in range (empty and wrapped lines included).
   */
  const selectLines = useCallback(
    (anchor: number, focus: number) => {
      const rows = readLineRows(codeRef.current);
      clearMarkedLines();
      const firstRow = rows[Math.min(anchor, focus)];
      const lastRow = rows[Math.max(anchor, focus)];
      if (firstRow === undefined || lastRow === undefined) {
        return;
      }
      const firstText = firstRow.querySelector<HTMLElement>(LINE_TEXT_SELECTOR);
      const lastText = lastRow.querySelector<HTMLElement>(LINE_TEXT_SELECTOR);
      if (firstText === null || lastText === null) {
        return;
      }
      const range = document.createRange();
      range.setStart(firstText, 0);
      range.setEnd(lastText, lastText.childNodes.length);
      const selection = window.getSelection();
      if (selection !== null) {
        selection.removeAllRanges();
        selection.addRange(range);
      }
      const marked: HTMLElement[] = [];
      for (let index = Math.min(anchor, focus); index <= Math.max(anchor, focus); index += 1) {
        const row = rows[index];
        if (row === undefined) {
          continue;
        }
        row.classList.add(SELECTED_LINE_CLASS);
        marked.push(row);
      }
      markedRowsRef.current = marked;
    },
    [clearMarkedLines],
  );

  const startLineDrag = useCallback(
    (anchor: number) => {
      stopDragRef.current?.();
      const handleMove = (event: MouseEvent) => {
        const index = lineIndexAt(readLineRows(codeRef.current), event.clientY);
        if (index !== null) {
          selectLines(anchor, index);
        }
      };
      const stop = () => {
        window.removeEventListener("mousemove", handleMove);
        window.removeEventListener("mouseup", stop);
        window.removeEventListener("blur", stop);
        stopDragRef.current = null;
      };
      window.addEventListener("mousemove", handleMove);
      window.addEventListener("mouseup", stop);
      window.addEventListener("blur", stop);
      stopDragRef.current = stop;
    },
    [selectLines],
  );

  // Any press outside the gutter (including a new press inside the block) drops
  // the previous whole-line marks before the gutter handlers reapply them.
  useEffect(() => {
    document.addEventListener("mousedown", clearMarkedLines, true);
    return () => document.removeEventListener("mousedown", clearMarkedLines, true);
  }, [clearMarkedLines]);

  const handleLineNumberMouseDown = (event: ReactMouseEvent<HTMLElement>) => {
    if (event.button !== 0) {
      return;
    }
    const rows = readLineRows(codeRef.current);
    const row = event.currentTarget.closest<HTMLElement>(LINE_ROW_SELECTOR);
    const index = row === null ? -1 : rows.indexOf(row);
    if (index < 0) {
      return;
    }
    // Suppress the browser's own text-drag so the gutter owns the selection.
    event.preventDefault();
    const previousAnchor = anchorLineRef.current;
    const anchor = event.shiftKey && previousAnchor !== null ? previousAnchor : index;
    anchorLineRef.current = anchor;
    selectLines(anchor, index);
    if (!event.shiftKey) {
      startLineDrag(anchor);
    }
  };

  const handleCopy = () => {
    void navigator.clipboard
      .writeText(source)
      .then(() => {
        setCopied(true);
        if (resetTimerRef.current !== null) {
          clearTimeout(resetTimerRef.current);
        }
        resetTimerRef.current = setTimeout(() => {
          resetTimerRef.current = null;
          setCopied(false);
        }, COPIED_FEEDBACK_MS);
      })
      .catch((error: unknown) => {
        console.error("[renderer] navigator.clipboard.writeText failed", error);
      });
  };

  return (
    <div className="code-block">
      <button
        aria-label={copied ? t("message.codeCopied") : t("message.copyCode")}
        className={`icon-button code-block__copy ${copied ? "code-block__copy--copied" : ""}`}
        data-testid="code-block-copy"
        type="button"
        onClick={handleCopy}
      >
        {copied ? (
          <span className="code-block__copied" role="status">
            {t("message.codeCopied")}
          </span>
        ) : (
          <CopyIcon />
        )}
      </button>
      <pre>
        <code
          className={codeClassName}
          ref={codeRef}
          style={
            showLineNumbers
              ? ({ "--code-line-gutter-digits": String(gutterDigits) } as CSSProperties)
              : undefined
          }
        >
          {showLineNumbers
            ? lines.map((line, index) => (
                <div className="code-line" data-code-line-index={index + 1} key={index}>
                  {/* The digits are painted by CSS (::before content) so they never
                      enter the DOM text: a Range spanning several lines, Ctrl+C and
                      innerText must all come back without line numbers. */}
                  <span
                    aria-hidden="true"
                    className="code-line__number"
                    data-line-number={index + 1}
                    data-testid="code-line-number"
                    onMouseDown={handleLineNumberMouseDown}
                  />
                  <span className="code-line__text">{line}</span>
                </div>
              ))
            : source}
        </code>
      </pre>
    </div>
  );
}

function markdownComponents(
  onOpenWorkspaceFileLine?: (target: WorkspaceFileLine) => void,
): Components {
  return {
    code: ({ className, children }) => {
      const code = String(children).replace(/\n$/, "");
      return <code className={className}>{code}</code>;
    },
    pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
    a: ({ href, children, ...props }) => {
      const file = onOpenWorkspaceFileLine ? workspaceFileLineFromAnchorProps(props) : null;
      if (file && onOpenWorkspaceFileLine) {
        return (
          <button
            className="message__file-link"
            data-end-line={file.endLine}
            data-line={file.line}
            data-path={file.path}
            data-testid="workspace-file-link"
            type="button"
            onClick={() => onOpenWorkspaceFileLine(file)}
          >
            {children}
          </button>
        );
      }
      return (
        <a href={href} rel="noreferrer" target="_blank">
          {children}
        </a>
      );
    },
    table: ({ children }) => (
      <div className="message__table-scroll">
        <table>{children}</table>
      </div>
    ),
  };
}

const PLAIN_MARKDOWN_COMPONENTS = markdownComponents();

// Memoized: remark parsing is the dominant render cost on long threads, and the
// timeline re-renders on every streaming tick. `text` is a string, so shallow
// comparison skips the re-parse for every message except the one still growing.
export const MessageMarkdown = memo(function MessageMarkdown({
  text,
  workspacePath,
  onOpenWorkspaceFileLine,
  annotationRoot = false,
}: {
  readonly text: string;
  /** Marks this text as what transcript annotations anchor to. */
  readonly annotationRoot?: boolean;
  readonly workspacePath?: string;
  readonly onOpenWorkspaceFileLine?: (target: WorkspaceFileLine) => void;
}) {
  const components = useMemo(
    () =>
      onOpenWorkspaceFileLine
        ? markdownComponents(onOpenWorkspaceFileLine)
        : PLAIN_MARKDOWN_COMPONENTS,
    [onOpenWorkspaceFileLine],
  );
  const remarkPlugins = useMemo(
    () =>
      onOpenWorkspaceFileLine
        ? [remarkGfm, remarkWorkspaceFileLines(workspacePath ?? null)]
        : REMARK_PLUGINS,
    [onOpenWorkspaceFileLine, workspacePath],
  );
  return (
    <div className="message__content" data-annotation-root={annotationRoot ? "" : undefined}>
      <ReactMarkdown components={components} remarkPlugins={remarkPlugins}>
        {text}
      </ReactMarkdown>
    </div>
  );
});
