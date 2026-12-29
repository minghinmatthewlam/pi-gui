import { useEffect, useRef, useState, type ReactNode } from "react";
import { StatusMark, type StatusMarkKind } from "./status-mark";
/**
 * One status vocabulary for the whole app: a colored dot plus a label.
 * Tones map to the shared `--status-*` color tokens (styles/tokens.css) so the
 * timeline, the sidebar and the composer all speak the same status language.
 */
export type StatusTone = "neutral" | "running" | "success" | "warning" | "error";

export function StatusPill({
  tone,
  testId,
  mark,
  children,
}: {
  readonly tone: StatusTone;
  readonly testId?: string;
  /** Replaces the dot with a status-specific mark; the mark crossfades on change. */
  readonly mark?: StatusMarkKind;
  readonly children: ReactNode;
}) {
  const className = ["status-pill", `status-pill--${tone}`].filter(Boolean).join(" ");
  return (
    <span className={className} data-testid={testId}>
      {mark ? <StatusMark kind={mark} /> : <span className="status-pill__dot" aria-hidden="true" />}
      <span className="status-pill__label">{children}</span>
    </span>
  );
}

const LABEL_HOLD_MS = 180;

/** Status label that crossfades when the phase changes instead of snapping to new text. */
export function StatusText({ text }: { readonly text: string }) {
  const [displayed, setDisplayed] = useState(text);
  const [previous, setPrevious] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    if (text === displayed) return;
    setPrevious(displayed);
    setDisplayed(text);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setPrevious(null), LABEL_HOLD_MS);
  }, [displayed, text]);

  useEffect(() => () => clearTimeout(timer.current), []);

  return (
    <span className="status-pill__label status-pill__label--transition">
      {previous ? (
        <span
          className="status-pill__label-layer status-pill__label-layer--out"
          key={`out:${previous}`}
        >
          {previous}
        </span>
      ) : null}
      <span
        className="status-pill__label-layer status-pill__label-layer--in"
        key={`in:${displayed}`}
      >
        {displayed}
      </span>
    </span>
  );
}
