import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import type { AppView, WorkspaceRecord, WorktreeRecord } from "../../contracts/desktop-state";
import { getSidePanelToggleShortcutLabel, type PiDesktopApi } from "../../contracts/ipc";
import { FullWidthIcon, PromptRailIcon, SidePanelIcon } from "../ui/icons";
import { useTranscriptWidth } from "../features/conversation/use-transcript-width";
import { usePromptRailVisible } from "../features/conversation/prompt-rail";
import { setPromptRailVisible } from "../features/conversation/prompt-rail-store";
import { useTranslation } from "../i18n";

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
  const { wide: transcriptWide, toggle: toggleTranscriptWidth } = useTranscriptWidth();
  const promptRailVisible = usePromptRailVisible();
  const { t } = useTranslation();
  const promptRailLabel = promptRailVisible
    ? t("topbar.hidePromptNavigation")
    : t("topbar.showPromptNavigation");
  const transcriptWidthLabel = transcriptWide
    ? t("topbar.fitTranscript")
    : t("topbar.stretchTranscript");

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
      <div className="topbar__actions">
        {children}
        {editorControl}
        <div className="shortcut-tooltip-wrap topbar__tooltip-wrap">
          <button
            type="button"
            aria-label={promptRailLabel}
            aria-pressed={promptRailVisible}
            data-testid="prompt-rail-toggle"
            className={`icon-button topbar__icon${promptRailVisible ? " icon-button--active" : ""}`}
            onClick={() => setPromptRailVisible(!promptRailVisible)}
          >
            <PromptRailIcon />
          </button>
          <span className="shortcut-tooltip topbar__tooltip" role="tooltip">
            <span>{promptRailLabel}</span>
          </span>
        </div>
        <div className="shortcut-tooltip-wrap topbar__tooltip-wrap">
          <button
            type="button"
            aria-label={transcriptWidthLabel}
            aria-pressed={transcriptWide}
            data-testid="transcript-width-toggle"
            className={`icon-button topbar__icon${transcriptWide ? " icon-button--active" : ""}`}
            onClick={toggleTranscriptWidth}
          >
            <FullWidthIcon />
          </button>
          <span className="shortcut-tooltip topbar__tooltip" role="tooltip">
            <span>{transcriptWidthLabel}</span>
          </span>
        </div>
        {!panelVisible ? (
          <div className="shortcut-tooltip-wrap topbar__tooltip-wrap">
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
            <span className="shortcut-tooltip topbar__tooltip" role="tooltip">
              <span>{panelVisible ? "Hide side panel" : "Show side panel"}</span>
              <kbd>{getSidePanelToggleShortcutLabel(api.platform)}</kbd>
            </span>
          </div>
        ) : null}
      </div>
    </header>
  );
}
