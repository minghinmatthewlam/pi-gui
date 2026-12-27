import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import { dismissMenu } from "../../../ui/overlay-motion";
import { useTranslation } from "../../../i18n";
import type { DesktopAppState, WorkspaceSessionTarget } from "../../../../contracts/desktop-state";
import type { PiDesktopApi } from "../../../../contracts/ipc";
import {
  buildThreadActions,
  type ThreadAction,
  type ThreadActionHandlers,
  type ThreadActionSubject,
} from "../thread-actions";

interface UseThreadActionsParams {
  readonly api: PiDesktopApi | undefined;
  readonly setSnapshot: Dispatch<SetStateAction<DesktopAppState | null>>;
  readonly updateSnapshot: (
    setSnapshot: Dispatch<SetStateAction<DesktopAppState | null>>,
    action: () => Promise<DesktopAppState>,
  ) => Promise<DesktopAppState>;
  readonly sidebarCollapsed: boolean;
  /** Sends the open thread's debounced draft now, before an action can deselect that thread. */
  readonly flushComposerDraft: () => void;
}

/** Where a thread menu is open: a sidebar row's right-click menu, or the thread header. */
type OpenThreadMenu =
  { readonly surface: "sidebar"; readonly sessionId: string } | { readonly surface: "header" };

export interface ThreadMenuState {
  readonly platform: NodeJS.Platform;
  readonly openMenu: OpenThreadMenu | null;
  readonly renameSessionId: string | null;
  readonly renameDraft: string;
  readonly setRenameDraft: Dispatch<SetStateAction<string>>;
  readonly renameSaving: boolean;
  readonly renameError: string | null;
  readonly deleteSubject: ThreadActionSubject | null;
  readonly deleteSaving: boolean;
  readonly deleteError: string | null;
  readonly confirmDelete: () => void;
  readonly cancelDelete: () => void;
  readonly rowError: { key: string; text: string } | null;
  readonly copyNotice: { sessionId: string; text: string } | null;
  readonly menuWrapRef: RefObject<HTMLDivElement | null>;
  readonly renamePanelRef: RefObject<HTMLFormElement | null>;
  readonly openSidebarMenu: (sessionId: string) => void;
  readonly toggleHeaderMenu: () => void;
  readonly submitRename: (subject: ThreadActionSubject) => void;
  readonly cancelRename: () => void;
  /**
   * The shared action list every thread menu, shortcut and the command palette
   * use. Running an action closes any open thread menu first.
   */
  readonly actionsFor: (subject: ThreadActionSubject) => readonly ThreadAction[];
  readonly archive: (target: WorkspaceSessionTarget) => void;
  readonly restore: (target: WorkspaceSessionTarget) => void;
  readonly setPinned: (target: WorkspaceSessionTarget, pinned: boolean) => void;
}

export function useThreadActions({
  api,
  setSnapshot,
  updateSnapshot,
  sidebarCollapsed,
  flushComposerDraft,
}: UseThreadActionsParams): ThreadMenuState {
  const { t } = useTranslation();
  const [openMenu, setOpenMenu] = useState<OpenThreadMenu | null>(null);
  const [renameSessionId, setRenameSessionId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  // Rename stays open while saving (design.md matrix): close only on success.
  const [renameSaving, setRenameSaving] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [deleteSubject, setDeleteSubject] = useState<ThreadActionSubject | null>(null);
  const [deleteSaving, setDeleteSaving] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deleteReturnFocusRef = useRef<HTMLElement | null>(null);
  // Row-scoped action errors (archive/pin/trash) surface near the row.
  const [rowError, setRowError] = useState<{ key: string; text: string } | null>(null);
  const [copyNotice, setCopyNotice] = useState<{ sessionId: string; text: string } | null>(null);
  useEffect(() => {
    if (!copyNotice) return;
    const timer = window.setTimeout(() => setCopyNotice(null), 1600);
    return () => window.clearTimeout(timer);
  }, [copyNotice]);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);
  const renamePanelRef = useRef<HTMLFormElement | null>(null);

  useEffect(() => {
    const closeMenu = () =>
      dismissMenu(
        menuWrapRef.current?.querySelector<HTMLElement>('[role="menu"]') ??
          document.querySelector<HTMLElement>(".session-row__menu:not([data-motion-ghost])"),
        () => setOpenMenu(null),
      );
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (!menuWrapRef.current?.contains(target) && !renamePanelRef.current?.contains(target)) {
        closeMenu();
        setRenameSessionId(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeMenu();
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
  const mutate = (
    action: (desktopApi: PiDesktopApi) => Promise<DesktopAppState>,
    rowKey?: string,
  ) => {
    if (!api) return;
    void updateSnapshot(setSnapshot, () => action(api))
      .then(() => {
        if (rowKey) setRowError((current) => (current?.key === rowKey ? null : current));
      })
      .catch((error: unknown) => {
        console.error("[renderer] updateSnapshot failed", error);
        if (rowKey)
          setRowError({
            key: rowKey,
            text: error instanceof Error ? error.message : String(error),
          });
      });
  };
  // Archiving the open thread selects another one, which drops a draft still in its debounce.
  const rowKeyFor = (target: WorkspaceSessionTarget): string =>
    `${target.workspaceId}:${target.sessionId}`;
  const archive = (target: WorkspaceSessionTarget) => {
    flushComposerDraft();
    mutate((desktopApi) => desktopApi.archiveSession(target), rowKeyFor(target));
  };
  const restore = (target: WorkspaceSessionTarget) =>
    mutate((desktopApi) => desktopApi.unarchiveSession(target), rowKeyFor(target));
  const setPinned = (target: WorkspaceSessionTarget, pinned: boolean) =>
    mutate((desktopApi) => desktopApi.setSessionPinned(target, pinned), rowKeyFor(target));
  const closeDelete = () => {
    setDeleteSubject(null);
    setDeleteError(null);
    const previous = deleteReturnFocusRef.current;
    const fallback = document.querySelector<HTMLElement>('[data-testid="thread-header-menu"]');
    (previous?.isConnected ? previous : fallback)?.focus();
  };

  const platform = api?.platform ?? "linux";
  const handlers: ThreadActionHandlers = {
    platform,
    startRename: (subject) => {
      // The rename field lives in the sidebar row, so show the sidebar first.
      if (sidebarCollapsed) mutate((desktopApi) => desktopApi.setSidebarCollapsed(false));
      setRenameSessionId(subject.session.id);
      setRenameDraft(subject.session.title);
    },
    setPinned: (subject, pinned) => setPinned(targetFor(subject), pinned),
    archive: (subject) => archive(targetFor(subject)),
    trash: (subject) => {
      deleteReturnFocusRef.current =
        menuWrapRef.current
          ?.closest("[data-session-id]")
          ?.querySelector<HTMLElement>(".session-row__select") ??
        menuWrapRef.current?.querySelector<HTMLElement>('button[aria-haspopup="menu"]') ??
        document.querySelector<HTMLElement>('[data-testid="thread-header-menu"]');
      setDeleteError(null);
      setDeleteSubject(subject);
    },
    restore: (subject) => restore(targetFor(subject)),
    markRead: (subject) => mutate((desktopApi) => desktopApi.markSessionRead(targetFor(subject))),
    copySessionId: (subject) => {
      navigator.clipboard.writeText(subject.session.id).then(
        () => setCopyNotice({ sessionId: subject.session.id, text: t("copy.copied") }),
        () => setCopyNotice({ sessionId: subject.session.id, text: t("copy.failed") }),
      );
    },
  };

  return {
    platform,
    openMenu,
    renameSessionId,
    renameDraft,
    setRenameDraft,
    renameSaving,
    renameError,
    deleteSubject,
    deleteSaving,
    deleteError,
    cancelDelete: () => {
      if (!deleteSaving) closeDelete();
    },
    confirmDelete: () => {
      if (!api || !deleteSubject || deleteSaving) return;
      setDeleteSaving(true);
      setDeleteError(null);
      flushComposerDraft();
      void updateSnapshot(setSnapshot, () => api.trashSession(targetFor(deleteSubject)))
        .then((state) => {
          const remains = state.workspaces.some(
            (workspace) =>
              workspace.id === deleteSubject.workspaceId &&
              workspace.sessions.some((session) => session.id === deleteSubject.session.id),
          );
          if (remains) setDeleteError(state.lastError || "Could not delete the chat. Try again.");
          else closeDelete();
        })
        .catch((error: unknown) => {
          setDeleteError(error instanceof Error ? error.message : String(error));
        })
        .finally(() => setDeleteSaving(false));
    },
    rowError,
    copyNotice,
    menuWrapRef,
    renamePanelRef,
    openSidebarMenu: (sessionId) => {
      setRenameSessionId(null);
      setOpenMenu({ surface: "sidebar", sessionId });
    },
    toggleHeaderMenu: () => {
      setRenameSessionId(null);
      setOpenMenu((current) => (current?.surface === "header" ? null : { surface: "header" }));
    },
    submitRename: (subject) => {
      const nextTitle = renameDraft.trim();
      if (!nextTitle || nextTitle === subject.session.title) {
        setRenameSessionId(null);
        setRenameDraft("");
        return;
      }
      if (!api || renameSaving) return;
      // Keep the form open with the draft until the save lands (design.md matrix).
      setRenameSaving(true);
      setRenameError(null);
      void updateSnapshot(setSnapshot, () => api.renameSession(targetFor(subject), nextTitle))
        .then(() => {
          setRenameSessionId(null);
          setRenameDraft("");
        })
        .catch((error: unknown) => {
          setRenameError(error instanceof Error ? error.message : String(error));
        })
        .finally(() => setRenameSaving(false));
    },
    cancelRename: () => {
      setRenameSessionId(null);
      setRenameDraft("");
    },
    actionsFor: (subject) =>
      buildThreadActions(subject, handlers).map((action) => ({
        ...action,
        run: () => {
          // Copy keeps the menu open so its confirmation stays visible.
          if (action.id !== "copy-session-id") setOpenMenu(null);
          action.run();
        },
      })),
    archive,
    restore,
    setPinned,
  };
}
