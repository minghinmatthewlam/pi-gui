import { useCallback, useEffect, useState } from "react";
import type { DiscoveredPiProject } from "@pi-gui/session-driver/types";
import type { PiDesktopApi } from "../../../contracts/ipc";
import { ChevronDownIcon, RefreshIcon } from "../../ui/icons";
import { RowResizeHandle } from "../../ui/row-resize-handle";
import { usePersistedPaneWidth } from "../../ui/use-persisted-pane-width";
import { useTranslation, type Translate } from "../../i18n";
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
  const { t } = useTranslation();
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
        setError(t("sidebar.history.editorScanFailed"));
      })
      .finally(() => setScanning(false));
  }, [api, t]);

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
          <span className="pi-history__title">{t("sidebar.history.title")}</span>
          {projects.length > 0 ? (
            <span className="pi-history__count">{projects.length}</span>
          ) : null}
        </button>
        <button
          aria-label={t("sidebar.history.rescan")}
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
            label={t("sidebar.history.resize")}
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
            {scanning ? (
              <p className="pi-history__status">{t("sidebar.history.scanning")}</p>
            ) : null}
            {!scanning && error ? <p className="pi-history__status">{error}</p> : null}
            {!scanning && !error && projects.length === 0 ? (
              <p className="pi-history__status">{t("sidebar.history.empty")}</p>
            ) : null}
            {projects.map((project) => (
              <ProjectEditorActions
                key={project.path}
                api={api}
                label={t("sidebar.history.actionsFor", { name: project.name })}
                menuItemPrefix="sidebar.history.openInEditor"
                openFolderLabel="sidebar.history.openFolder"
                refreshLabel="sidebar.workspace.refreshEditors"
                refreshingLabel="sidebar.workspace.refreshingEditors"
                open={(editorId) => api.openDiscoveredProject(project.path, editorId)}
                onOpenFolder={() => api.openDiscoveredProject(project.path)}
              >
                <button
                  className="pi-history__item"
                  title={project.path}
                  type="button"
                  onClick={() => onOpenProject(project.path)}
                >
                  <span className="pi-history__item-name">{project.name}</span>
                  <span className="pi-history__item-meta">{projectMeta(project, t)}</span>
                </button>
              </ProjectEditorActions>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}

function projectMeta(project: DiscoveredPiProject, t: Translate): string {
  const parts: string[] = [];
  if (project.sessionCount > 0) {
    parts.push(t("sidebar.history.sessionCount", { count: project.sessionCount }));
  }
  const lastUsed = project.lastUsedAt ? new Date(project.lastUsedAt) : undefined;
  if (lastUsed && !Number.isNaN(lastUsed.getTime())) {
    parts.push(lastUsed.toLocaleDateString());
  }
  return parts.join(" · ");
}
