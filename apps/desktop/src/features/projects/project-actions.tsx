import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PiDesktopApi } from "../../../contracts/ipc";
import type { ProjectRecord } from "../../../contracts/projects";
import type { WorkspaceRecord } from "../../../contracts/desktop-state";
import { trapDialogFocus } from "../../ui/dialog-focus";
import { FolderIcon, PencilIcon, PinIcon, TrashIcon } from "../../ui/icons";
import { dismissMenu, dismissOverlay } from "../../ui/overlay-motion";

export function ProjectActions({
  project,
  api,
  workspaces,
  anchor,
  onClose,
  restoreFocus,
}: {
  readonly project: ProjectRecord;
  readonly api: PiDesktopApi;
  readonly workspaces: readonly WorkspaceRecord[];
  readonly anchor: { readonly x: number; readonly y: number } | null;
  readonly onClose: () => void;
  readonly restoreFocus: () => void;
}) {
  const [dialog, setDialog] = useState<"rename" | "delete" | null>(null);
  const [name, setName] = useState(project.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const reportError = (cause: unknown) =>
    setError(cause instanceof Error ? cause.message : String(cause));
  const menuRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const closeDialog = () => {
    if (!busy) {
      dismissOverlay(backdropRef.current, () => {
        setDialog(null);
        setError("");
        restoreFocus();
      });
    }
  };
  useEffect(() => {
    if (dialog === "rename") {
      inputRef.current?.focus();
      inputRef.current?.select();
    } else if (dialog === "delete") cancelRef.current?.focus();
  }, [dialog]);
  useEffect(() => {
    if (!anchor) return;
    menuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target))
        dismissMenu(menuRef.current, onClose);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [anchor, onClose]);
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await action();
      setDialog(null);
      restoreFocus();
    } catch (cause) {
      reportError(cause);
    } finally {
      setBusy(false);
    }
  };
  const openDialog = (next: "rename" | "delete") => {
    dismissMenu(menuRef.current, () => {
      onClose();
      setError("");
      setName(project.name);
      setDialog(next);
    });
  };
  const openFolder = async () => {
    const normalize = (path: string) =>
      path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
    const workspace = workspaces.find(
      (entry) => normalize(entry.path) === normalize(project.folderPaths[0] ?? ""),
    );
    if (!workspace)
      throw new Error("The project folder is not available. Reopen the project first.");
    await api.openWorkspaceInFinder(workspace.id);
  };
  return (
    <>
      {anchor
        ? createPortal(
            <div
              ref={menuRef}
              className="workspace-menu project-actions-menu"
              role="menu"
              aria-label="Project actions"
              style={{
                position: "fixed",
                left: Math.min(anchor.x, window.innerWidth - 232),
                top: Math.min(anchor.y, window.innerHeight - 190),
                zIndex: 250,
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  dismissMenu(menuRef.current, () => {
                    onClose();
                    restoreFocus();
                  });
                }
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  const buttons = [
                    ...(menuRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? []),
                  ];
                  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
                  buttons[
                    (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length
                  ]?.focus();
                }
              }}
            >
              <button
                className="workspace-menu__item"
                role="menuitem"
                type="button"
                onClick={() => {
                  dismissMenu(menuRef.current, onClose);
                  void run(() => api.setProjectPinned(project.id, !project.pinnedAt)).catch(
                    reportError,
                  );
                }}
              >
                <span className="workspace-menu__label">
                  <span className="workspace-menu__icon">
                    <PinIcon filled={Boolean(project.pinnedAt)} />
                  </span>
                  <span>{project.pinnedAt ? "Unpin project" : "Pin project"}</span>
                </span>
              </button>
              <button
                className="workspace-menu__item"
                role="menuitem"
                type="button"
                onClick={() => openDialog("rename")}
              >
                <span className="workspace-menu__label">
                  <span className="workspace-menu__icon">
                    <PencilIcon />
                  </span>
                  <span>Rename project</span>
                </span>
              </button>
              <button
                className="workspace-menu__item"
                role="menuitem"
                type="button"
                onClick={() => {
                  dismissMenu(menuRef.current, onClose);
                  void run(openFolder).catch(reportError);
                }}
              >
                <span className="workspace-menu__label">
                  <span className="workspace-menu__icon">
                    <FolderIcon />
                  </span>
                  <span>
                    {api.platform === "win32" ? "Open in Explorer" : "Open in file manager"}
                  </span>
                </span>
              </button>
              <button
                className="workspace-menu__item workspace-menu__item--danger"
                role="menuitem"
                type="button"
                onClick={() => openDialog("delete")}
              >
                <span className="workspace-menu__label">
                  <span className="workspace-menu__icon">
                    <TrashIcon />
                  </span>
                  <span>Delete project and chats</span>
                </span>
              </button>
            </div>,
            document.body,
          )
        : null}
      {error && !dialog ? (
        <p className="project-actions-error" role="alert">
          {error}
        </p>
      ) : null}
      {dialog
        ? createPortal(
            <div className="modal-backdrop" role="presentation" ref={backdropRef}>
              <form
                className="create-project project-actions-dialog modal-card"
                role={dialog === "delete" ? "alertdialog" : "dialog"}
                aria-modal="true"
                aria-label={dialog === "rename" ? "Rename project" : "Delete project and chats"}
                onKeyDown={(event) => {
                  if (event.key === "Tab") trapDialogFocus(event, event.currentTarget);
                  if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    closeDialog();
                  }
                }}
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!busy && (dialog === "delete" || name.trim()))
                    void run(() =>
                      dialog === "rename"
                        ? api.renameProject({ projectId: project.id, name: name.trim() })
                        : api.deleteProject(project.id, true),
                    ).catch(reportError);
                }}
              >
                <h3 className="create-project__title">
                  {dialog === "rename" ? "Rename project" : `Delete ${project.name}?`}
                </h3>
                {dialog === "rename" ? (
                  <label className="create-project__label">
                    Project name
                    <input
                      className="create-project__input"
                      ref={inputRef}
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                      disabled={busy}
                    />
                  </label>
                ) : (
                  <p className="project-actions-description">
                    The project and its chats, including archived chats, will be removed from Pi.
                    Chat history will be moved to the Recycle Bin. Files in the project folder stay
                    on disk. Stop running chats first.
                  </p>
                )}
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
                    onClick={closeDialog}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className={`button ${dialog === "delete" ? "button--danger" : "button--primary"}`}
                    disabled={busy || (dialog === "rename" && !name.trim())}
                  >
                    {busy ? "Working…" : dialog === "rename" ? "Save" : "Delete project and chats"}
                  </button>
                </div>
              </form>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
