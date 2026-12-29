import { useTranslation } from "../../i18n";
import { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { trapDialogFocus } from "../../ui/dialog-focus";
import type { ThreadMenuState } from "./hooks/use-thread-actions";
import { dismissOverlay } from "../../ui/overlay-motion";

export function DeleteChatDialog({ threadMenu }: { readonly threadMenu: ThreadMenuState }) {
  const { t } = useTranslation();
  const {
    deleteSubject: subject,
    deleteSaving: busy,
    deleteError: error,
    cancelDelete: onClose,
    confirmDelete: onConfirm,
    platform,
  } = threadMenu;
  const cancelRef = useRef<HTMLButtonElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const close = () => {
    if (!busy) dismissOverlay(backdropRef.current, onClose);
  };
  const descriptionId = useId();
  useEffect(() => {
    if (!busy) cancelRef.current?.focus();
  }, [busy, subject]);

  if (!subject) return null;

  return createPortal(
    <div className="modal-backdrop" role="presentation" ref={backdropRef}>
      <form
        className="create-project delete-chat-dialog modal-card"
        role="alertdialog"
        aria-modal="true"
        aria-label={t("shell.delete.chat")}
        aria-describedby={descriptionId}
        aria-busy={busy}
        onKeyDown={(event) => {
          if (event.key === "Tab") trapDialogFocus(event, event.currentTarget);
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close();
          }
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) onConfirm();
        }}
      >
        <h3 className="create-project__title">
          {t("shell.delete")}
          {subject.session.title}?
        </h3>
        <p className="project-actions-description" id={descriptionId}>
          {t("shell.this.chat.will.be.removed.from.pi.its.history.will.be.moved.to.the")}{" "}
          {platform === "win32" ? "Recycle Bin" : "system trash"}
          {t("shell.files.in.the.project.folder.stay.on.disk")}
        </p>
        {error ? (
          <p className="create-project__error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="create-project__actions">
          <button
            ref={cancelRef}
            type="button"
            className="button button--secondary"
            disabled={busy}
            onClick={close}
          >
            {t("settings.common.cancel")}
          </button>
          <button type="submit" className="button button--danger" disabled={busy}>
            {busy ? "Working…" : "Delete chat"}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
