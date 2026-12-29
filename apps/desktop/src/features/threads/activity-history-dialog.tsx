import { useTranslation } from "../../i18n";
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { ActivityHistorySnapshot } from "../../../contracts/activity-history";
import type { PiDesktopApi } from "../../../contracts/ipc";
import { trapDialogFocus } from "../../ui/dialog-focus";
import { TrashIcon } from "../../ui/icons";

/** Opt-in local history of finished runs; disabling it clears what was stored. */
export function ActivityHistoryDialog({
  api,
  onClose,
  onSelectSession,
}: {
  readonly api: PiDesktopApi;
  readonly onClose: () => void;
  readonly onSelectSession: (target: { workspaceId: string; sessionId: string }) => void;
}) {
  const { t, locale } = useTranslation();
  const [snapshot, setSnapshot] = useState<ActivityHistorySnapshot | null>(null);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .getActivityHistory()
      .then((next) => {
        if (!cancelled) setSnapshot(next);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [api]);

  useEffect(() => {
    dialogRef.current?.querySelector<HTMLButtonElement>(".activity-history__close")?.focus();
  }, []);

  const run = (action: () => Promise<ActivityHistorySnapshot>) => {
    setBusy(true);
    setError(undefined);
    action()
      .then(setSnapshot)
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setBusy(false));
  };

  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [onClose]);

  const setEnabled = (enabled: boolean) => {
    // Keep the controlled checkbox responsive while the IPC write is in flight.
    setSnapshot((current) =>
      current ? { ...current, enabled, entries: enabled ? current.entries : [] } : current,
    );
    run(() => api.setActivityHistoryEnabled(enabled));
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === "Tab") trapDialogFocus(event, dialogRef.current);
  };

  return createPortal(
    <div
      aria-label={t("shell.activity.history")}
      aria-modal="true"
      className="activity-history"
      data-testid="activity-history"
      onKeyDown={onKeyDown}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      ref={dialogRef}
      role="dialog"
      tabIndex={-1}
    >
      <header className="activity-history__header">
        <h2>{t("shell.activity.history")}</h2>
        <label className="activity-history__toggle">
          <input
            checked={snapshot?.enabled ?? false}
            data-testid="activity-history-enabled"
            disabled={!snapshot || busy}
            type="checkbox"
            onChange={(event) => setEnabled(event.target.checked)}
          />
          {t("shell.record.finished.runs.on.this.computer")}
        </label>
        <button
          aria-label={t("shell.close.history")}
          className="activity-history__close"
          type="button"
          onClick={onClose}
        >
          ×
        </button>
      </header>
      <p className="activity-history__note">
        {t(
          "shell.local.only.time.thread.outcome.and.token.totals.no.prompts.files.screenshots.or.keystrokes",
        )}
      </p>
      {error ? (
        <p className="activity-history__error" role="alert">
          {error}
        </p>
      ) : null}
      {!snapshot ? (
        <p className="activity-history__empty">{t("shell.loading")}</p>
      ) : snapshot.entries.length === 0 ? (
        <p className="activity-history__empty" data-testid="activity-history-empty">
          {t(snapshot.enabled ? "activity.empty" : "activity.off")}
        </p>
      ) : (
        <ol className="activity-history__list">
          {snapshot.entries.map((entry) => (
            <li key={entry.id}>
              <button
                className="activity-history__entry"
                data-testid="activity-history-entry"
                type="button"
                onClick={() => {
                  onSelectSession({
                    workspaceId: entry.workspaceId,
                    sessionId: entry.sessionId,
                  });
                  onClose();
                }}
              >
                <span className="activity-history__title">{entry.title}</span>
                <span className="activity-history__meta">
                  {new Date(entry.at).toLocaleString(locale)} · {entry.outcome}
                  {entry.tokens ? ` · ${entry.tokens} tokens` : ""}
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
      <footer className="activity-history__footer">
        <span>
          {snapshot?.entries.length ?? 0} {t("shell.entries.kept.14.days")}
        </span>
        <button
          className="button"
          data-testid="activity-history-clear"
          disabled={!snapshot || snapshot.entries.length === 0 || busy}
          type="button"
          onClick={() => run(() => api.clearActivityHistory())}
        >
          <TrashIcon />
          {t("shell.clear.history")}
        </button>
      </footer>
    </div>,
    document.body,
  );
}
