import { useEffect, useRef, useState, type ReactNode } from "react";
import { AgentStatusIcon } from "./agent-status-icon";

export type StatusMarkKind =
  | "working"
  | "permission"
  | "compaction"
  | "running"
  | "success"
  | "error"
  | "warning"
  | "queued"
  | "neutral";

const MARK_PATHS: Record<Exclude<StatusMarkKind, "working">, ReactNode> = {
  permission: (
    <>
      <rect x="3.5" y="7" width="9" height="6.5" rx="1.5" />
      <path d="M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7" />
    </>
  ),
  compaction: (
    <>
      <path d="M4 3v10M12 3v10" />
      <path d="m6 6 2 2 2-2M6 10l2-2 2 2" />
    </>
  ),
  running: <path d="M13 8a5 5 0 1 1-1.6-3.7" />,
  success: <path d="m3.5 8.5 3 3 6-6" />,
  error: <path d="m4.5 4.5 7 7m0-7-7 7" />,
  warning: (
    <>
      <path d="M8 2.8 14 13H2z" />
      <path d="M8 6.4v3.3M8 11.5v.1" />
    </>
  ),
  queued: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 4.5V8l2.5 1.5" />
    </>
  ),
  neutral: <path d="M3.5 8h9" />,
};

const MARK_HOLD_MS = 180;

/** A status-specific mark that crossfades and scales between states. */
export function StatusMark({ kind }: { readonly kind: StatusMarkKind }) {
  const [displayed, setDisplayed] = useState<StatusMarkKind>(kind);
  const [previous, setPrevious] = useState<StatusMarkKind | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    if (kind === displayed) return;
    setPrevious(displayed);
    setDisplayed(kind);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setPrevious(null), MARK_HOLD_MS);
  }, [displayed, kind]);

  useEffect(() => () => clearTimeout(timer.current), []);

  return (
    <span className="status-mark" aria-hidden="true">
      {previous ? (
        <span className="status-mark__layer status-mark__layer--out" key={previous}>
          {renderMark(previous)}
        </span>
      ) : null}
      <span className="status-mark__layer status-mark__layer--in" key={displayed}>
        {renderMark(displayed)}
      </span>
    </span>
  );
}

function renderMark(kind: StatusMarkKind): ReactNode {
  if (kind === "working") return <AgentStatusIcon />;
  return (
    <svg
      className={kind === "running" ? "status-mark__spin" : undefined}
      fill="none"
      viewBox="0 0 16 16"
    >
      <g stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5">
        {MARK_PATHS[kind]}
      </g>
    </svg>
  );
}
