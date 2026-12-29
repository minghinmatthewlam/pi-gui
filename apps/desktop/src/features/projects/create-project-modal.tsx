import { useRef, useState } from "react";
import { dismissOverlay } from "../../ui/overlay-motion";
import type { PiDesktopApi } from "../../../contracts/ipc";
import type { ProjectRecord } from "../../../contracts/projects";
import { CloseIcon, FolderIcon } from "../../ui/icons";

/**
 * ZCode-style project creation: name + source folders (picked one at a time via
 * the native dialog). Create stays disabled until at least one folder is chosen;
 * an empty name is auto-filled from the first folder's basename.
 */
export function CreateProjectModal({
  api,
  onClose,
  onCreated,
}: {
  readonly api: PiDesktopApi;
  readonly onClose: () => void;
  readonly onCreated: (project: ProjectRecord) => void;
}) {
  const [name, setName] = useState("");
  const [folders, setFolders] = useState<string[]>([]);
  const [picking, setPicking] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const backdropRef = useRef<HTMLDivElement>(null);
  const close = () => {
    if (!creating) dismissOverlay(backdropRef.current, onClose);
  };
  const run = (action: () => Promise<void>): void => {
    void action().catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };

  const pickFolder = async () => {
    setPicking(true);
    try {
      const picked = await api.pickFolder();
      if (picked && !folders.includes(picked)) setFolders((current) => [...current, picked]);
    } catch (pickerError) {
      setError(pickerError instanceof Error ? pickerError.message : String(pickerError));
    } finally {
      setPicking(false);
    }
  };

  const create = async () => {
    if (!folders.length) return;
    setCreating(true);
    setError(undefined);
    try {
      await api.createProject({ name, folderPaths: folders });
      onCreated({ id: "", name: name || folders[0]!, folderPaths: folders, createdAt: "" });
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : String(createError));
      setCreating(false);
    }
  };

  const primaryName = folders[0] ? basename(folders[0]) : "";
  const effectiveName = name.trim() || primaryName;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      ref={backdropRef}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
    >
      <div
        className="create-project modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="Create project"
      >
        <div className="create-project__head">
          <h3 className="create-project__title">Create project</h3>
          <button
            type="button"
            aria-label="Close"
            className="icon-button create-project__close"
            onClick={close}
          >
            <CloseIcon />
          </button>
        </div>
        <label className="create-project__label" htmlFor="create-project-name">
          Project name
        </label>
        <input
          id="create-project-name"
          className="create-project__input"
          type="text"
          placeholder={primaryName ? `New project (${primaryName})` : "New project"}
          value={name}
          onChange={(event) => setName(event.target.value)}
          autoFocus
        />
        <div className="create-project__folders-label">Source folders</div>
        {folders.length ? (
          <ul className="create-project__folders">
            {folders.map((folder) => (
              <li key={folder} className="create-project__folder">
                <span className="create-project__folder-path">{folder}</span>
                <button
                  type="button"
                  aria-label={`Remove ${folder}`}
                  className="icon-button create-project__remove"
                  onClick={() => setFolders((current) => current.filter((f) => f !== folder))}
                >
                  <CloseIcon />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <button type="button" className="create-project__drop" onClick={() => run(pickFolder)}>
            <span className="create-project__drop-glyph" aria-hidden="true">
              <FolderIcon />
            </span>
            <span className="create-project__drop-title">Choose folder</span>
            <span className="create-project__drop-note">
              pi-gui can read and edit these folders
            </span>
          </button>
        )}
        {folders.length ? (
          <button
            type="button"
            className="create-project__add"
            onClick={() => run(pickFolder)}
            disabled={picking}
          >
            {picking ? "Choosing…" : "Add folder…"}
          </button>
        ) : null}
        {error ? (
          <p className="create-project__error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="create-project__actions">
          <button
            type="button"
            className="button button--secondary"
            onClick={close}
            disabled={creating}
          >
            Cancel
          </button>
          <button
            type="button"
            className="button button--primary"
            disabled={folders.length === 0 || creating}
            onClick={() => run(create)}
          >
            {creating ? "Creating…" : "Create project"}
          </button>
        </div>
      </div>
    </div>
  );
}

function basename(folderPath: string): string {
  const normalized = folderPath.replaceAll("\\", "/");
  const parts = normalized.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? normalized;
}
