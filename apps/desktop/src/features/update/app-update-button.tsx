import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { AppUpdateState } from "../../../contracts/app-update";
import { trapDialogFocus } from "../../ui/dialog-focus";
import { RefreshIcon } from "../../ui/icons";

/**
 * Green sidebar action that appears only when a newer release is published:
 * click downloads it, then the same button restarts into the update.
 */
export function AppUpdateButton({
  state,
  runningChats,
  onDownload,
  onInstall,
}: {
  readonly state: AppUpdateState;
  readonly runningChats: number;
  readonly onDownload: () => void;
  readonly onInstall: () => void;
}) {
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (state.status !== "ready") setConfirming(false);
  }, [state.status]);

  if (state.status !== "available" && state.status !== "downloading" && state.status !== "ready") {
    return null;
  }

  const downloading = state.status === "downloading";
  const ready = state.status === "ready";
  const percent = Math.min(100, Math.max(0, state.percent ?? 0));
  const version = state.version ?? "the latest version";
  const label = downloading ? `${percent}%` : ready ? "Restart" : "Update";
  const title = downloading
    ? `Downloading update ${percent}%`
    : ready
      ? `Restart to install ${version}`
      : `Update to ${version}`;

  return (
    <>
      <button
        aria-label={title}
        className={`app-update${ready ? " app-update--ready" : ""}`}
        data-testid="app-update-button"
        disabled={downloading}
        title={title}
        type="button"
        onClick={() => {
          if (ready) {
            setConfirming(true);
            return;
          }
          if (!downloading) onDownload();
        }}
      >
        <span className={`app-update__icon${downloading ? " app-update__icon--spinning" : ""}`}>
          <RefreshIcon />
        </span>
        <span>{label}</span>
      </button>
      {confirming ? (
        <RestartConfirmDialog
          runningChats={runningChats}
          version={version}
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            onInstall();
          }}
        />
      ) : null}
    </>
  );
}

function RestartConfirmDialog({
  version,
  runningChats,
  onCancel,
  onConfirm,
}: {
  readonly version: string;
  readonly runningChats: number;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    dialogRef.current?.querySelector<HTMLButtonElement>(".app-update-dialog__cancel")?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") trapDialogFocus(event, dialogRef.current);
  };

  return createPortal(
    <div
      aria-label="Restart to update"
      aria-modal="true"
      className="app-update-dialog"
      data-testid="app-update-restart-dialog"
      role="dialog"
      tabIndex={-1}
      ref={dialogRef}
      onKeyDown={onKeyDown}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div className="app-update-dialog__card">
        <header className="app-update-dialog__header">
          <span aria-hidden="true" className="app-update-dialog__icon">
            <RefreshIcon />
          </span>
          <div>
            <h2>Restart to update?</h2>
            <p>
              pi-gui will restart to install <strong>{version}</strong>.
            </p>
            {runningChats > 0 ? (
              <p className="app-update-dialog__warning">
                {runningChats === 1
                  ? "1 chat is still running and will be interrupted."
                  : `${runningChats} chats are still running and will be interrupted.`}
              </p>
            ) : null}
          </div>
        </header>
        <footer className="app-update-dialog__actions">
          <button
            className="app-update-dialog__cancel"
            data-testid="app-update-restart-cancel"
            type="button"
            onClick={onCancel}
          >
            Cancel
          </button>
          <button
            className="app-update-dialog__confirm"
            data-testid="app-update-restart-confirm"
            type="button"
            onClick={onConfirm}
          >
            Restart and update
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
