import { useEffect, useMemo, useState } from "react";
import { loadWorkspaceImage } from "./markdown-image";
import { parseCompareSpec } from "./markdown-compare-parse";

type CompareState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly before: string; readonly after: string }
  | { readonly status: "error"; readonly message: string };

/**
 * Fenced compare block with two workspace images and a draggable divider. Both images come
 * through the contained image IPC; no network source is loaded.
 */
export function MarkdownCompare({
  code,
  workspaceId,
  workspacePath,
}: {
  readonly code: string;
  readonly workspaceId?: string;
  readonly workspacePath?: string;
}) {
  const parsed = useMemo(
    () => parseCompareSpec(code, workspacePath ?? null),
    [code, workspacePath],
  );
  const beforePath = parsed.ok ? parsed.spec.before.path : null;
  const afterPath = parsed.ok ? parsed.spec.after.path : null;
  const parseError = parsed.ok ? null : parsed.error;
  const [position, setPosition] = useState(50);
  const [state, setState] = useState<CompareState>({ status: "loading" });

  useEffect(() => {
    if (parseError !== null || !beforePath || !afterPath) {
      setState({ status: "error", message: parseError ?? "compare needs two images." });
      return undefined;
    }
    if (!workspaceId) {
      setState({ status: "error", message: "No workspace is selected." });
      return undefined;
    }
    let cancelled = false;
    setState({ status: "loading" });
    void Promise.all([
      loadWorkspaceImage(workspaceId, beforePath),
      loadWorkspaceImage(workspaceId, afterPath),
    ]).then(
      ([before, after]) => {
        if (!cancelled) {
          setState({ status: "ready", before: before.dataUrl, after: after.dataUrl });
        }
      },
      (error: unknown) => {
        if (!cancelled) {
          setState({
            status: "error",
            message: error instanceof Error ? error.message : String(error),
          });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [afterPath, beforePath, parseError, workspaceId]);

  if (state.status === "error") {
    return (
      <div className="message-preview message-compare-error" data-testid="markdown-compare-error">
        <div className="message-preview__toolbar">
          <span className="message-preview__label">Before / After</span>
        </div>
        <div className="message-chart__error" role="alert">
          <p>Compare could not be rendered.</p>
          <p className="message-chart__error-detail">{state.message}</p>
        </div>
        <pre className="message-preview__source">
          <code>{code}</code>
        </pre>
      </div>
    );
  }

  const labels = parsed.ok
    ? { before: parsed.spec.before.label, after: parsed.spec.after.label }
    : { before: "Before", after: "After" };
  return (
    <figure className="message-compare" data-testid="markdown-compare">
      <div className="message-preview__toolbar">
        <span className="message-preview__label">Before / After</span>
        <span className="message-preview__actions">
          <span className="message-compare__value" data-testid="compare-value">
            {Math.round(position)}%
          </span>
        </span>
      </div>
      {state.status === "loading" ? (
        <div className="message-compare__loading" role="status">
          Loading comparison…
        </div>
      ) : (
        <>
          <div className="message-compare__stage">
            <img alt={labels.before} data-testid="compare-before" src={state.before} />
            <div
              className="message-compare__after"
              data-testid="compare-after"
              style={{ clipPath: `inset(0 0 0 ${position}%)` }}
            >
              <img alt={labels.after} src={state.after} />
            </div>
            <div className="message-compare__divider" style={{ left: `${position}%` }} />
            <span className="message-compare__label message-compare__label--before">
              {labels.before}
            </span>
            <span className="message-compare__label message-compare__label--after">
              {labels.after}
            </span>
          </div>
          <input
            aria-label="Before and after comparison position"
            className="message-compare__slider"
            data-testid="compare-slider"
            max={100}
            min={0}
            type="range"
            value={position}
            onChange={(event) => setPosition(Number(event.currentTarget.value))}
          />
        </>
      )}
    </figure>
  );
}
