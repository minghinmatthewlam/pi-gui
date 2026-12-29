import { useTranslation } from "../../i18n";
import { useEffect, useRef, useState } from "react";
import type { SessionRecord, WorkspaceRecord } from "../../../contracts/desktop-state";
import type { PiDesktopApi } from "../../../contracts/ipc";
import { BellIcon, ClockIcon } from "../../ui/icons";
import type { ThreadListEntry } from "./thread-groups";
import { ActivityHistoryDialog } from "./activity-history-dialog";

/** Running and unread threads, newest first, for the sidebar activity tray. */
export function activitySections(
  entries: readonly ThreadListEntry[],
  selectedSessionId?: string,
): {
  readonly running: readonly ThreadListEntry[];
  readonly unseen: readonly ThreadListEntry[];
} {
  return {
    running: entries.filter((entry) => entry.session.status === "running"),
    unseen: entries.filter(
      (entry) => entry.session.hasUnseenUpdate && entry.session.id !== selectedSessionId,
    ),
  };
}

/**
 * Codex-style activity tray: one place for running and unread threads, so long local runs
 * do not need the sidebar to be scanned by hand.
 */
export function ActivityBell({
  entries,
  workspaces,
  selectedSession,
  api,
  onSelectSession,
}: {
  readonly entries: readonly ThreadListEntry[];
  readonly workspaces: readonly WorkspaceRecord[];
  readonly selectedSession?: SessionRecord;
  readonly api?: PiDesktopApi;
  readonly onSelectSession: (target: { workspaceId: string; sessionId: string }) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const { running, unseen } = activitySections(entries, selectedSession?.id);
  const count = running.length + unseen.length;

  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const workspaceName = (entry: ThreadListEntry) =>
    workspaces.find((workspace) => workspace.id === entry.workspaceId)?.name ?? entry.contextLabel;

  const row = (entry: ThreadListEntry) => (
    <button
      className="activity-bell__row"
      key={`${entry.workspaceId}:${entry.session.id}`}
      type="button"
      onClick={() => {
        setOpen(false);
        onSelectSession({ workspaceId: entry.workspaceId, sessionId: entry.session.id });
      }}
    >
      <span className="activity-bell__row-title">{entry.session.title}</span>
      <span className="activity-bell__row-meta">
        {workspaceName(entry)} · {entry.session.status}
      </span>
    </button>
  );

  return (
    <div className="activity-bell" ref={rootRef}>
      <button
        aria-expanded={open}
        aria-label={t("shell.activity")}
        className={`sidebar__nav-item activity-bell__trigger${open ? " sidebar__nav-item--active" : ""}`}
        data-testid="activity-bell"
        type="button"
        onClick={() => setOpen((current) => !current)}
      >
        <BellIcon />
        <span>{t("shell.activity")}</span>
        {count > 0 ? (
          <span className="activity-bell__badge" data-testid="activity-count">
            {count}
          </span>
        ) : null}
      </button>
      {open ? (
        <div
          aria-label={t("shell.activity")}
          className="activity-bell__popover"
          data-testid="activity-popover"
          role="dialog"
        >
          {count === 0 ? (
            <p className="activity-bell__empty">{t("shell.nothing.needs.you")}</p>
          ) : (
            <>
              {running.length > 0 ? (
                <section>
                  <h3>{t("shell.running")}</h3>
                  {running.map(row)}
                </section>
              ) : null}
              {unseen.length > 0 ? (
                <section>
                  <h3>{t("shell.unseen")}</h3>
                  {unseen.map(row)}
                </section>
              ) : null}
            </>
          )}
          <p className="activity-bell__hint">{t("shell.open.a.thread.to.mark.it.read")}</p>
          {api ? (
            <button
              className="activity-bell__history"
              data-testid="activity-history-open"
              type="button"
              onClick={() => {
                setOpen(false);
                setHistoryOpen(true);
              }}
            >
              <ClockIcon />
              {t("shell.history")}
            </button>
          ) : null}
        </div>
      ) : null}
      {historyOpen && api ? (
        <ActivityHistoryDialog
          api={api}
          onClose={() => setHistoryOpen(false)}
          onSelectSession={onSelectSession}
        />
      ) : null}
    </div>
  );
}
