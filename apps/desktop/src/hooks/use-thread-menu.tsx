import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
  type SetStateAction,
} from "react";
import type { DesktopAppState, WorkspaceSessionTarget } from "../desktop-state";
import type { EditorDescriptor, PiDesktopApi } from "../ipc";
import type { ThreadListEntry } from "../thread-groups";
import { openFolderInTarget } from "../folder-open";
import { useDetectedEditors } from "./use-detected-editors";

interface UseThreadMenuParams {
  readonly api: PiDesktopApi;
  readonly setSnapshot: Dispatch<SetStateAction<DesktopAppState | null>>;
  readonly updateSnapshot: (
    setSnapshot: Dispatch<SetStateAction<DesktopAppState | null>>,
    action: () => Promise<DesktopAppState>,
  ) => Promise<DesktopAppState>;
}

export interface ThreadMenuState {
  readonly menuSessionId: string | null;
  readonly renameSessionId: string | null;
  readonly renameDraft: string;
  readonly setRenameDraft: Dispatch<SetStateAction<string>>;
  /** Editors detected on this machine; `undefined` until the first menu probe finishes. */
  readonly editors: readonly EditorDescriptor[] | undefined;
  /** Host platform, used to name the file manager in the last menu entry. */
  readonly platform: NodeJS.Platform;
  readonly menuWrapRef: RefObject<HTMLSpanElement | null>;
  readonly menuPanelRef: RefObject<HTMLDivElement | null>;
  /** Row or button the open menu hangs off; `null` until the first open. */
  readonly menuAnchor: HTMLElement | null;
  readonly renamePanelRef: RefObject<HTMLFormElement | null>;
  readonly renameInputRef: RefObject<HTMLInputElement | null>;
  readonly toggleMenu: (sessionId: string, anchor: HTMLElement) => void;
  readonly openMenu: (sessionId: string, anchor: HTMLElement) => void;
  readonly startRename: (thread: ThreadListEntry) => void;
  readonly submitRename: (thread: ThreadListEntry) => void;
  readonly cancelRename: () => void;
  readonly archiveOrRestore: (thread: ThreadListEntry) => void;
  readonly markRead: (thread: ThreadListEntry) => void;
  readonly copySessionId: (thread: ThreadListEntry) => void;
  readonly openInEditor: (thread: ThreadListEntry, editorId: string) => void;
  readonly runMenuAction: (event: ReactMouseEvent<HTMLElement>, action: () => void) => void;
}

export function useThreadMenu({
  api,
  setSnapshot,
  updateSnapshot,
}: UseThreadMenuParams): ThreadMenuState {
  const [menuSessionId, setMenuSessionId] = useState<string | null>(null);
  const [renameSessionId, setRenameSessionId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const menuWrapRef = useRef<HTMLSpanElement | null>(null);
  const menuPanelRef = useRef<HTMLDivElement | null>(null);
  const renamePanelRef = useRef<HTMLFormElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const { editors, loadEditors } = useDetectedEditors(api);

  useEffect(() => {
    if (renameSessionId) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [renameSessionId]);

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      // The menu lives in a portal, so the panel is not inside the row any more.
      const inside =
        (menuWrapRef.current?.contains(target) ?? false) ||
        (menuPanelRef.current?.contains(target) ?? false) ||
        (renamePanelRef.current?.contains(target) ?? false);
      if (!inside) {
        setMenuSessionId(null);
        setRenameSessionId(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuSessionId(null);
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

  const targetFor = (thread: ThreadListEntry): WorkspaceSessionTarget => ({
    workspaceId: thread.workspaceId,
    sessionId: thread.session.id,
  });
  const mutate = (action: () => Promise<DesktopAppState>) => {
    setMenuSessionId(null);
    void updateSnapshot(setSnapshot, action).catch((error: unknown) => {
      console.error("[renderer] updateSnapshot failed", error);
    });
  };

  return {
    menuSessionId,
    renameSessionId,
    renameDraft,
    setRenameDraft,
    editors,
    platform: api.platform,
    menuWrapRef,
    menuPanelRef,
    menuAnchor,
    renamePanelRef,
    renameInputRef,
    toggleMenu: (sessionId, anchor) => {
      loadEditors();
      setRenameSessionId(null);
      setMenuAnchor(anchor);
      setMenuSessionId((current) => (current === sessionId ? null : sessionId));
    },
    openMenu: (sessionId, anchor) => {
      loadEditors();
      setRenameSessionId(null);
      setMenuAnchor(anchor);
      setMenuSessionId(sessionId);
    },
    startRename: (thread) => {
      setMenuSessionId(null);
      setRenameSessionId(thread.session.id);
      setRenameDraft(thread.session.title);
    },
    submitRename: (thread) => {
      const nextTitle = renameDraft.trim();
      setMenuSessionId(null);
      setRenameSessionId(null);
      setRenameDraft("");
      if (!nextTitle || nextTitle === thread.session.title) return;
      mutate(() => api.renameSession(targetFor(thread), nextTitle));
    },
    cancelRename: () => {
      setRenameSessionId(null);
      setRenameDraft("");
    },
    archiveOrRestore: (thread) => {
      const target = targetFor(thread);
      mutate(() =>
        thread.session.archivedAt ? api.unarchiveSession(target) : api.archiveSession(target),
      );
    },
    markRead: (thread) => mutate(() => api.markSessionRead(targetFor(thread))),
    copySessionId: (thread) => {
      setMenuSessionId(null);
      void navigator.clipboard.writeText(thread.session.id).catch((error: unknown) => {
        console.error("[renderer] navigator.clipboard.writeText failed", error);
      });
    },
    openInEditor: (thread, editorId) => {
      setMenuSessionId(null);
      // The main process resolves the workspace path, so worktree threads open
      // their own checkout rather than the root folder.
      openFolderInTarget(api, { kind: "workspace", workspaceId: thread.workspaceId }, editorId);
    },
    runMenuAction: (event, action) => {
      event.preventDefault();
      event.stopPropagation();
      action();
    },
  };
}
