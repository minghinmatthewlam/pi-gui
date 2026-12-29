import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import type { AppView, WorkspaceRecord, WorktreeRecord } from "../../contracts/desktop-state";
import type { PiDesktopApi } from "../../contracts/ipc";
import { HeaderMemory } from "./header-memory";
import { HeaderTemperatures } from "./header-temperatures";
import { SidePanelIcon } from "../ui/icons";

interface TopbarProps {
  readonly activeView: AppView;
  readonly sessionTitle?: string;
  readonly children?: ReactNode;
  readonly rootWorkspace: WorkspaceRecord | undefined;
  readonly selectedWorkspace: WorkspaceRecord | undefined;
  readonly selectedWorktree: WorktreeRecord | undefined;
  readonly api: PiDesktopApi;
  readonly panelAvailable: boolean;
  readonly panelVisible: boolean;
  /** Rendered in the actions cluster, next to the side-panel toggle. */
  readonly editorControl?: ReactNode;
  readonly onTogglePanel: () => void;
}

export function Topbar({
  activeView,
  sessionTitle,
  children,
  rootWorkspace,
  selectedWorkspace,
  selectedWorktree,
  api,
  panelAvailable,
  panelVisible,
  editorControl,
  onTogglePanel,
}: TopbarProps) {
  const handleDoubleClick = (event: ReactMouseEvent<HTMLElement>) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || target.closest(".topbar__actions")) return;
    void api.toggleWindowMaximize().catch((error: unknown) => {
      console.error("[renderer] toggleWindowMaximize failed", error);
    });
  };
  const checkoutLabel =
    selectedWorkspace?.kind === "worktree"
      ? (selectedWorktree?.name ?? selectedWorkspace.branchName ?? selectedWorkspace.name)
      : selectedWorkspace?.branchName;

  return (
    <header className="topbar" data-testid="topbar" onDoubleClick={handleDoubleClick}>
      <div className="topbar__title">
        <span
          className="topbar__workspace"
          title={checkoutLabel ? `${rootWorkspace?.name ?? ""} · ${checkoutLabel}` : undefined}
        >
          {rootWorkspace ? rootWorkspace.name : "Open a folder to begin"}
        </span>
        {sessionTitle ? (
          <>
            <span className="topbar__separator">/</span>
            <h1 className="chat-header__title" title={sessionTitle}>
              {sessionTitle}
            </h1>
          </>
        ) : activeView === "threads" && checkoutLabel ? (
          <>
            <span className="topbar__separator">/</span>
            <span className="topbar__session">{checkoutLabel}</span>
          </>
        ) : activeView === "new-thread" && rootWorkspace ? (
          <>
            <span className="topbar__separator">/</span>
            <span className="topbar__session">New thread</span>
          </>
        ) : null}
      </div>
      <div className="topbar__health" data-testid="header-health">
        <HeaderMemory api={api} />
        <span className="topbar__health-divider" aria-hidden="true" />
        <HeaderTemperatures api={api} />
      </div>
      <div className="topbar__actions">
        {children}
        {editorControl}
        {!panelVisible ? (
          <button
            type="button"
            aria-label="Toggle side panel"
            aria-pressed={panelVisible}
            aria-controls="task-workbench"
            data-testid="toggle-side-panel"
            className={`icon-button topbar__icon${panelVisible ? " icon-button--active" : ""}`}
            disabled={!panelAvailable}
            onClick={onTogglePanel}
          >
            <SidePanelIcon />
          </button>
        ) : null}
      </div>
    </header>
  );
}
