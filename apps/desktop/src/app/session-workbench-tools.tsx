import { lazy, Suspense, type ComponentProps, type Dispatch, type SetStateAction } from "react";
import { DiffPanel } from "../features/workbench/diff-panel";
import type { DiffPanelFileRequest } from "../features/workbench/diff-panel-types";
import { FileWorkbench } from "../features/workbench/file-workbench";
import { BrowserPanel } from "../features/workbench/browser-panel";
import type { TerminalPanelProps } from "../features/workbench/terminal-panel";

// xterm and its addons are only needed once the user opens the terminal tool.
const LazyTerminalPanel = lazy(() =>
  import("../features/workbench/terminal-panel").then((module) => ({
    default: module.TerminalPanel,
  })),
);
import { renderBuiltinToolPanel } from "../features/workbench/builtin-tools";
import type { useWorkbench } from "../features/workbench/use-workbench";

interface SessionWorkbenchToolsProps {
  readonly kind: Parameters<typeof renderBuiltinToolPanel>[0];
  readonly selectedSessionKey: string;
  readonly selectedWorkspace: TerminalPanelProps["workspace"];
  readonly selectedSession: { readonly id: string; readonly status: string | undefined };
  readonly api: ComponentProps<typeof DiffPanel>["api"];
  readonly workbench: ReturnType<typeof useWorkbench>;
  readonly diffFileRequest: {
    readonly sessionKey: string;
    readonly request: DiffPanelFileRequest;
  } | null;
  readonly fileWorkbenchContexts: ComponentProps<typeof DiffPanel>["contexts"];
  readonly filesWorkspace: ComponentProps<typeof FileWorkbench>["workspace"] | undefined;
  readonly filesWorktree: ComponentProps<typeof FileWorkbench>["worktree"];
  readonly setComposerDraft: Dispatch<SetStateAction<string>>;
  readonly focusComposer: () => void;
}

/** Keeps the existing panel keys and renderer tree while keeping App a composition root. */
export function renderSessionWorkbenchTools({
  kind,
  selectedSessionKey,
  selectedWorkspace,
  selectedSession,
  api,
  workbench,
  diffFileRequest,
  fileWorkbenchContexts,
  filesWorkspace,
  filesWorktree,
  setComposerDraft,
  focusComposer,
}: SessionWorkbenchToolsProps) {
  return renderBuiltinToolPanel(kind, {
    changes: () => (
      <DiffPanel
        key={selectedSessionKey}
        workspaceId={selectedWorkspace.id}
        sessionId={selectedSession.id}
        api={api}
        sessionStatus={selectedSession.status}
        selection={workbench.view.changes}
        onSelectionChange={workbench.setChanges}
        onOpenFile={workbench.openFile}
        onAddToChat={(text) => {
          setComposerDraft((current) =>
            current.trim() ? `${current.trimEnd()}\n\n${text}` : text,
          );
          focusComposer();
        }}
        fileRequest={
          diffFileRequest?.sessionKey === selectedSessionKey ? diffFileRequest.request : null
        }
        contexts={fileWorkbenchContexts}
      />
    ),
    files: () =>
      filesWorkspace ? (
        <FileWorkbench
          navigation={workbench.fileNavigation}
          key={selectedSessionKey}
          api={api}
          onTabsChange={workbench.setFiles}
          sessionStatus={selectedSession.status}
          tabs={workbench.view.files.tabs}
          worktree={filesWorktree}
          workspace={filesWorkspace}
        />
      ) : (
        <p className="workbench__unavailable" role="status">
          This file checkout is unavailable.
        </p>
      ),
    terminal: () => (
      <Suspense
        fallback={
          <p className="workbench__unavailable" role="status">
            Loading terminal...
          </p>
        }
      >
        <LazyTerminalPanel
          key={selectedSessionKey}
          workspace={selectedWorkspace}
          sessionId={selectedSession.id}
          onHide={() => workbench.closeTool("terminal")}
        />
      </Suspense>
    ),
    browser: () => (
      <BrowserPanel
        key={selectedSessionKey}
        api={api}
        onPickElement={(element) => {
          const context = `Browser element: ${element.selector} (${element.tag})${
            element.text ? ` — "${element.text}"` : ""
          }\nURL: ${element.url}`;
          setComposerDraft((current) =>
            current.trim() ? `${current.trimEnd()}\n\n${context}` : context,
          );
          focusComposer();
        }}
      />
    ),
  });
}
