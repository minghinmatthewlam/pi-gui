import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
  type MouseEvent,
} from "react";
import type { WorkspaceRecord, WorktreeRecord } from "../../../contracts/desktop-state";
import type { PiDesktopApi } from "../../../contracts/ipc";
import { FileEditorPane } from "./file-editor-pane";
import { FileExplorer } from "./file-explorer";
import { FileIcon, FolderIcon } from "../../ui/icons";
import { FileContextMenu, type FileMenuTarget } from "./file-context-menu";
import { usePanePresence } from "../../ui/use-pane-presence";
import {
  activateFile,
  closeFile,
  openFile,
  type FileWorkbenchTabs,
  type FileNavigation,
} from "./file-workbench-state";

interface FileWorkbenchProps {
  readonly navigation?: FileNavigation;
  readonly api: PiDesktopApi;
  readonly workspace: WorkspaceRecord;
  readonly worktree: WorktreeRecord | undefined;
  readonly sessionStatus: string | undefined;
  readonly tabs: FileWorkbenchTabs;
  readonly onTabsChange: Dispatch<SetStateAction<FileWorkbenchTabs>>;
}

export function FileWorkbench({
  navigation,
  api,
  workspace,
  worktree,
  sessionStatus,
  tabs,
  onTabsChange,
}: FileWorkbenchProps) {
  const [files, setFiles] = useState<readonly string[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const requestIdRef = useRef(0);
  const [layout, setLayout] = useState<"split" | "tree" | "code">("split");
  const [menu, setMenu] = useState<FileMenuTarget | null>(null);
  const [revealError, setRevealError] = useState<string | null>(null);
  const treeVisible = layout !== "code";
  const codeVisible = layout !== "tree";
  const treePresent = usePanePresence(treeVisible);
  const codePresent = usePanePresence(codeVisible);
  const presentLayout = treePresent && codePresent ? "split" : treePresent ? "tree" : "code";
  const directoryPath =
    navigation?.workspaceId === workspace.id && navigation.directory ? navigation.path : undefined;
  useEffect(() => {
    if (!navigation || navigation.workspaceId !== workspace.id) return;
    setLayout((current) =>
      (navigation.directory ? current === "code" : current === "tree") ? "split" : current,
    );
  }, [navigation, workspace.id]);
  const openMenu = (event: MouseEvent<HTMLElement>) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>("[data-file-path]");
    if (!target?.dataset.filePath) return;
    event.preventDefault();
    setMenu({ path: target.dataset.filePath, x: event.clientX, y: event.clientY, trigger: target });
  };

  useEffect(() => {
    setMenu(null);
    setRevealError(null);
  }, [workspace.id]);

  const refresh = useCallback(
    (options: { readonly force?: boolean } = {}) => {
      const requestId = ++requestIdRef.current;
      setLoading(true);
      setListError(null);
      void api
        .listWorkspaceFiles(workspace.id, { force: options.force ?? false })
        .then((listed) => {
          if (requestIdRef.current !== requestId) {
            return;
          }
          setFiles(listed);
        })
        .catch((error: unknown) => {
          if (requestIdRef.current !== requestId) {
            return;
          }
          console.error("[renderer] listWorkspaceFiles failed", error);
          setListError("Couldn't load files");
        })
        .finally(() => {
          if (requestIdRef.current !== requestId) {
            return;
          }
          setLoading(false);
        });
    },
    [api, workspace.id],
  );

  const prevStatusRef = useRef(sessionStatus);
  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = sessionStatus;
    if (prev === "running" && sessionStatus !== "running") {
      refresh({ force: true });
    }
  }, [refresh, sessionStatus]);

  useEffect(() => {
    setFiles(null);
    setListError(null);
    refresh();
    return () => {
      requestIdRef.current += 1;
    };
  }, [refresh]);

  return (
    <section
      className="side-panel file-workbench"
      data-testid="file-workbench"
      onContextMenu={openMenu}
      onKeyDown={(event) => {
        if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
        const target = (event.target as HTMLElement).closest<HTMLElement>("[data-file-path]");
        if (!target?.dataset.filePath) return;
        event.preventDefault();
        const rect = target.getBoundingClientRect();
        setMenu({ path: target.dataset.filePath, x: rect.left, y: rect.bottom, trigger: target });
      }}
    >
      <div className="file-workbench__toolbar">
        <span className="file-workbench__toolbar-label">Workspace files</span>
        <div className="file-workbench__pane-controls" role="group" aria-label="Visible file panes">
          <button
            type="button"
            className="icon-button"
            aria-label={treeVisible ? "Hide file tree" : "Show file tree"}
            title={treeVisible ? "Hide file tree" : "Show file tree"}
            aria-pressed={treeVisible}
            aria-controls="file-tree-pane"
            disabled={layout === "tree"}
            onClick={() => setLayout(treeVisible ? "code" : "split")}
          >
            <FolderIcon />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label={codeVisible ? "Hide code" : "Show code"}
            title={codeVisible ? "Hide code" : "Show code"}
            aria-pressed={codeVisible}
            aria-controls="file-code-pane"
            disabled={layout === "code"}
            onClick={() => setLayout(codeVisible ? "tree" : "split")}
          >
            <FileIcon />
          </button>
        </div>
      </div>
      {revealError ? (
        <div className="file-workbench__error" role="alert">
          {revealError}
        </div>
      ) : null}
      <div className="file-workbench--split" data-layout={presentLayout}>
        <div
          id="file-tree-pane"
          className="file-workbench__pane file-workbench__pane--tree"
          inert={!treeVisible}
          aria-hidden={!treeVisible}
        >
          <FileExplorer
            directoryPath={directoryPath}
            navigationNonce={navigation?.nonce}
            error={listError}
            files={files}
            loading={loading}
            selectedPath={tabs.active}
            onRefresh={() => refresh({ force: true })}
            onSelect={(path) => {
              setLayout((current) => (current === "tree" ? "split" : current));
              onTabsChange((current) => openFile(current, path));
            }}
          />
        </div>
        <div
          id="file-code-pane"
          className="file-workbench__pane file-workbench__pane--code"
          inert={!codeVisible}
          aria-hidden={!codeVisible}
        >
          <FileEditorPane
            api={api}
            tabs={tabs}
            worktree={worktree}
            workspace={workspace}
            onActivate={(path) => onTabsChange((current) => activateFile(current, path))}
            onClose={(path) => onTabsChange((current) => closeFile(current, path))}
          />
        </div>
      </div>
      {menu ? (
        <FileContextMenu
          target={menu}
          onClose={() => setMenu(null)}
          onReveal={() => {
            setRevealError(null);
            void api.revealWorkspaceFile(workspace.id, menu.path).catch((error: unknown) => {
              setRevealError(error instanceof Error ? error.message : String(error));
            });
          }}
        />
      ) : null}
    </section>
  );
}
