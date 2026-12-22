import { useCallback, useEffect, useState } from "react";
import type { DiscoveredPiProject } from "@pi-gui/session-driver/types";
import type { PiDesktopApi } from "../../../contracts/ipc";
import { ChevronDownIcon, RefreshIcon } from "../../ui/icons";
import { RowResizeHandle } from "../../ui/row-resize-handle";
import { usePersistedPaneWidth } from "../../ui/use-persisted-pane-width";
import { ProjectEditorActions } from "./project-editor-actions";

/** Let the session catalog settle before pi's store is read. */
const SCAN_DELAY_MS = 1_200;

/**
 * Folders pi has been used in but this window has not opened. They come from pi's
 * own session store, so the list also shows folders that no longer exist — that is
 * useful when a project was moved or deleted.
 */
export function PiHistorySection({
  api,
  onOpenProject,
}: {
  readonly api: PiDesktopApi;
  readonly onOpenProject: (path: string) => void;
}) {
  const [projects, setProjects] = useState<readonly DiscoveredPiProject[]>([]);
  const [scanning, setScanning] = useState(false);
  const [open, setOpen] = useState(true);
  const [error, setError] = useState<string>();
  const [height, setHeight] = usePersistedPaneWidth("pi-gui.pi-history-height", {
    min: 120,
    max: 520,
  });

  const scan = useCallback(() => {
    setScanning(true);
    setError(undefined);
    void api
      .discoverPiProjects()
      .then((result) => setProjects(result.projects))
      .catch((failure: unknown) => {
        console.error("[renderer] discoverPiProjects failed", failure);
        setError(failure instanceof Error ? failure.message : String(failure));
      })
      .finally(() => setScanning(false));
  }, [api]);

  // The first scan waits so it does not compete with the session catalog load.
  useEffect(() => {
    const timer = setTimeout(scan, SCAN_DELAY_MS);
    return () => clearTimeout(timer);
  }, [scan]);

  return (
    <div className="pi-history" data-testid="pi-history">
      <div className="pi-history__head">
        <button
          aria-expanded={open}
          className="pi-history__toggle"
          type="button"
          onClick={() => setOpen((current) => !current)}
        >
          <span className={`pi-history__chevron${open ? " pi-history__chevron--open" : ""}`}>
            <ChevronDownIcon />
          </span>
          <span className="pi-history__title">Pi history</span>
          {projects.length > 0 ? (
            <span className="pi-history__count">{projects.length}</span>
          ) : null}
        </button>
        <button
          aria-label="Rescan pi history"
          className="icon-button pi-history__refresh"
          type="button"
          onClick={scan}
        >
          <RefreshIcon />
        </button>
      </div>
      {open ? (
        <>
          <RowResizeHandle
            label="Resize pi history"
            height={height ?? 220}
            min={120}
            max={520}
            onResize={setHeight}
            onReset={() => setHeight(undefined)}
          />
          <div
            className="pi-history__list"
            data-testid="pi-history-list"
            style={{ height: `${height ?? 220}px` }}
          >
            {scanning ? <p className="pi-history__status">Scanning pi&apos;s projects…</p> : null}
            {!scanning && error ? <p className="pi-history__status">{error}</p> : null}
            {!scanning && !error && projects.length === 0 ? (
              <p className="pi-history__status">No other projects yet.</p>
            ) : null}
            {projects.map((project) => (
              <div className="pi-history__row" key={project.path}>
                <ProjectEditorActions
                  api={api}
                  open={(editorId) => api.openDiscoveredProject(project.path, editorId)}
                />
                <button
                  className="pi-history__item"
                  title={project.path}
                  type="button"
                  onClick={() => onOpenProject(project.path)}
                >
                  <span className="pi-history__item-name">{project.name}</span>
                  <span className="pi-history__item-meta">{projectMeta(project)}</span>
                </button>
              </div>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}

function projectMeta(project: DiscoveredPiProject): string {
  const parts: string[] = [];
  if (project.sessionCount > 0) {
    parts.push(`${project.sessionCount} session${project.sessionCount === 1 ? "" : "s"}`);
  }
  const lastUsed = project.lastUsedAt ? new Date(project.lastUsedAt) : undefined;
  if (lastUsed && !Number.isNaN(lastUsed.getTime())) {
    parts.push(lastUsed.toLocaleDateString());
  }
  return parts.join(" · ");
}
