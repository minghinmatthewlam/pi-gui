import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import type { DesktopAppState, WorkspaceSessionTarget } from "../../../../contracts/desktop-state";
import type { PiDesktopApi, ThreadMenuItem } from "../../../../contracts/ipc";
import {
  nonCompletedBindingForSession,
  type ScheduledTaskRecord,
} from "../../../../contracts/scheduled-tasks";
import type { ScheduledEditorState } from "../../scheduled-tasks/scheduled-task-editor";
import {
  buildThreadActions,
  extensionThreadActions,
  type ThreadAction,
  type ThreadActionHandlers,
  type ThreadActionSubject,
} from "../thread-actions";

interface UseThreadActionsParams {
  readonly api: PiDesktopApi | undefined;
  readonly snapshot: DesktopAppState | null;
  readonly setSnapshot: Dispatch<SetStateAction<DesktopAppState | null>>;
  readonly updateSnapshot: (
    setSnapshot: Dispatch<SetStateAction<DesktopAppState | null>>,
    action: () => Promise<DesktopAppState>,
  ) => Promise<DesktopAppState>;
  readonly scheduledTasks: readonly ScheduledTaskRecord[];
  readonly openScheduledEditor: (editor: ScheduledEditorState) => void;
  /** Sends the open thread's debounced draft now, before an action can deselect that thread. */
  readonly flushComposerDraft: () => void;
}

/** Where a thread menu is open: a sidebar row's right-click menu, or the thread header. */
type OpenThreadMenu =
  | { readonly surface: "sidebar"; readonly workspaceId: string; readonly sessionId: string }
  | { readonly surface: "header" };

export interface ThreadMenuState {
  readonly platform: NodeJS.Platform;
  readonly openMenu: OpenThreadMenu | null;
  readonly renameSessionId: string | null;
  readonly renameDraft: string;
  readonly setRenameDraft: Dispatch<SetStateAction<string>>;
  readonly menuWrapRef: RefObject<HTMLDivElement | null>;
  readonly renamePanelRef: RefObject<HTMLFormElement | null>;
  readonly openSidebarMenu: (target: WorkspaceSessionTarget) => void;
  readonly toggleHeaderMenu: () => void;
  readonly submitRename: (subject: ThreadActionSubject) => void;
  readonly cancelRename: () => void;
  /**
   * Built-in actions are shared with shortcuts and the command palette. An open
   * menu also includes its target's extension actions. Running one closes the menu.
   */
  readonly actionsFor: (subject: ThreadActionSubject) => readonly ThreadAction[];
  readonly archive: (target: WorkspaceSessionTarget) => void;
  readonly restore: (target: WorkspaceSessionTarget) => void;
  readonly setPinned: (target: WorkspaceSessionTarget, pinned: boolean) => void;
}

export function useThreadActions({
  api,
  snapshot,
  setSnapshot,
  updateSnapshot,
  scheduledTasks,
  openScheduledEditor,
  flushComposerDraft,
}: UseThreadActionsParams): ThreadMenuState {
  const [openMenu, setOpenMenu] = useState<OpenThreadMenu | null>(null);
  const [renameSessionId, setRenameSessionId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const menuWrapRef = useRef<HTMLDivElement | null>(null);
  const renamePanelRef = useRef<HTMLFormElement | null>(null);
  const runningExtensionActions = useRef(new Set<string>());
  const [extensionItems, setExtensionItems] = useState<{
    readonly workspaceId: string;
    readonly sessionId: string;
    readonly items: readonly ThreadMenuItem[];
  } | null>(null);
  const menuWorkspaceId =
    openMenu?.surface === "sidebar" ? openMenu.workspaceId : snapshot?.selectedWorkspaceId;
  const menuSessionId =
    openMenu?.surface === "sidebar" ? openMenu.sessionId : snapshot?.selectedSessionId;

  useEffect(() => {
    setExtensionItems(null);
    if (!api || !openMenu || !menuWorkspaceId || !menuSessionId) return;
    let cancelled = false;
    void api
      .listThreadMenuItems({ workspaceId: menuWorkspaceId, sessionId: menuSessionId })
      .then((items) => {
        if (!cancelled)
          setExtensionItems({ workspaceId: menuWorkspaceId, sessionId: menuSessionId, items });
      })
      .catch((error: unknown) => console.error("[renderer] thread menu discovery failed", error));
    return () => {
      cancelled = true;
    };
  }, [api, openMenu, menuWorkspaceId, menuSessionId]);

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (!menuWrapRef.current?.contains(target) && !renamePanelRef.current?.contains(target)) {
        setOpenMenu(null);
        setRenameSessionId(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpenMenu(null);
        setRenameSessionId(null);
      }
    };
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  const targetFor = (subject: ThreadActionSubject): WorkspaceSessionTarget => ({
    workspaceId: subject.workspaceId,
    sessionId: subject.session.id,
  });
  const mutate = (action: (desktopApi: PiDesktopApi) => Promise<DesktopAppState>) => {
    if (!api) return;
    void updateSnapshot(setSnapshot, () => action(api)).catch((error: unknown) => {
      console.error("[renderer] updateSnapshot failed", error);
    });
  };
  // Archiving the open thread selects another one, which drops a draft still in its debounce.
  const archive = (target: WorkspaceSessionTarget) => {
    flushComposerDraft();
    mutate((desktopApi) => desktopApi.archiveSession(target));
  };
  const restore = (target: WorkspaceSessionTarget) =>
    mutate((desktopApi) => desktopApi.unarchiveSession(target));
  const setPinned = (target: WorkspaceSessionTarget, pinned: boolean) =>
    mutate((desktopApi) => desktopApi.setSessionPinned(target, pinned));

  const platform = api?.platform ?? "linux";
  const handlers: ThreadActionHandlers = {
    platform,
    hasScheduledTask: (subject) =>
      Boolean(nonCompletedBindingForSession(scheduledTasks, subject.session.id)),
    startRename: (subject) => {
      // The rename field lives in the sidebar row, so show the sidebar first.
      if (snapshot?.sidebarCollapsed) mutate((desktopApi) => desktopApi.setSidebarCollapsed(false));
      setRenameSessionId(subject.session.id);
      setRenameDraft(subject.session.title);
    },
    setPinned: (subject, pinned) => setPinned(targetFor(subject), pinned),
    archive: (subject) => archive(targetFor(subject)),
    restore: (subject) => restore(targetFor(subject)),
    markRead: (subject) => mutate((desktopApi) => desktopApi.markSessionRead(targetFor(subject))),
    openScheduledTask: (subject) => {
      const binding = nonCompletedBindingForSession(scheduledTasks, subject.session.id);
      openScheduledEditor(
        binding
          ? { mode: "edit", taskId: binding.id }
          : {
              mode: "create",
              prefill: {
                target: {
                  kind: "existing-thread",
                  workspaceId: subject.workspaceId,
                  sessionId: subject.session.id,
                },
              },
            },
      );
    },
    copySessionId: (subject) => {
      void navigator.clipboard.writeText(subject.session.id).catch((error: unknown) => {
        console.error("[renderer] navigator.clipboard.writeText failed", error);
      });
    },
  };

  return {
    platform,
    openMenu,
    renameSessionId,
    renameDraft,
    setRenameDraft,
    menuWrapRef,
    renamePanelRef,
    openSidebarMenu: (target) => {
      setRenameSessionId(null);
      setOpenMenu({ surface: "sidebar", ...target });
    },
    toggleHeaderMenu: () => {
      setRenameSessionId(null);
      setOpenMenu((current) => (current?.surface === "header" ? null : { surface: "header" }));
    },
    submitRename: (subject) => {
      const nextTitle = renameDraft.trim();
      setRenameSessionId(null);
      setRenameDraft("");
      if (!nextTitle || nextTitle === subject.session.title) return;
      mutate((desktopApi) => desktopApi.renameSession(targetFor(subject), nextTitle));
    },
    cancelRename: () => {
      setRenameSessionId(null);
      setRenameDraft("");
    },
    actionsFor: (subject) => {
      const target = targetFor(subject);
      const items =
        openMenu &&
        target.workspaceId === menuWorkspaceId &&
        target.sessionId === menuSessionId &&
        extensionItems?.workspaceId === target.workspaceId &&
        extensionItems.sessionId === target.sessionId
          ? extensionItems.items
          : [];
      const contributed = extensionThreadActions(items, (id) => {
        if (!api) return;
        const key = JSON.stringify([target.workspaceId, target.sessionId, id]);
        if (runningExtensionActions.current.has(key)) return;
        runningExtensionActions.current.add(key);
        void updateSnapshot(setSnapshot, () => api.runThreadMenuItem(target, id))
          .catch((error: unknown) => console.error("[renderer] thread action failed", error))
          .finally(() => runningExtensionActions.current.delete(key));
      });
      return [...buildThreadActions(subject, handlers), ...contributed].map((action) => ({
        ...action,
        run: () => {
          setOpenMenu(null);
          action.run();
        },
      }));
    },
    archive,
    restore,
    setPinned,
  };
}
