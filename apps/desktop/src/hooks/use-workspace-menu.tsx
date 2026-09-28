import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
  type SetStateAction,
} from "react";
import type { DesktopAppState, WorkspaceRecord, WorktreeRecord } from "../desktop-state";
import type { EditorDescriptor, PiDesktopApi } from "../ipc";
import { openFolderInTarget } from "../folder-open";
import { useDetectedEditors } from "./use-detected-editors";

interface UseWorkspaceMenuParams {
  readonly api: PiDesktopApi | undefined;
  readonly setSnapshot: Dispatch<SetStateAction<DesktopAppState | null>>;
  readonly updateSnapshot: (
    setSnapshot: Dispatch<SetStateAction<DesktopAppState | null>>,
    action: () => Promise<DesktopAppState>,
  ) => Promise<DesktopAppState>;
  /** Persisted per-group collapse overrides; a missing entry means collapsed. */
  readonly collapsedWorkspaces: Readonly<Record<string, boolean>> | undefined;
}

export interface WorkspaceMenuState {
  readonly workspaceMenuId: string | null;
  readonly workspaceRenameId: string | null;
  readonly workspaceRenameDraft: string;
  readonly setWorkspaceRenameDraft: Dispatch<SetStateAction<string>>;
  /** Editors detected on this machine; `undefined` until the first menu probe finishes. */
  readonly editors: readonly EditorDescriptor[] | undefined;
  /** Re-probes installed editors, so one installed mid-session shows up. */
  readonly refreshEditors: () => void;
  /** True while a probe is in flight, so the menu can say so. */
  readonly probingEditors: boolean;
  readonly expandedArchivedByWorkspace: Record<string, boolean>;
  readonly isWorkspaceCollapsed: (workspaceId: string) => boolean;
  readonly environmentMenuOpen: boolean;
  readonly setEnvironmentMenuOpen: Dispatch<SetStateAction<boolean>>;
  readonly workspaceMenuWrapRef: RefObject<HTMLSpanElement | null>;
  readonly workspaceMenuPanelRef: RefObject<HTMLDivElement | null>;
  /** Row or button the open menu hangs off; `null` until the first open. */
  readonly workspaceMenuAnchor: HTMLElement | null;
  readonly workspaceRenamePanelRef: RefObject<HTMLFormElement | null>;
  readonly workspaceRenameInputRef: RefObject<HTMLInputElement | null>;
  readonly environmentMenuRef: RefObject<HTMLDivElement | null>;
  readonly openWorkspaceMenu: (workspaceId: string, anchor: HTMLElement) => void;
  readonly closeWorkspaceMenu: () => void;
  readonly startRename: (workspace: WorkspaceRecord) => void;
  readonly submitRename: (workspace: WorkspaceRecord) => void;
  readonly cancelRename: () => void;
  readonly removeWorkspace: (workspace: WorkspaceRecord) => void;
  readonly toggleArchived: (workspaceId: string, open: boolean) => void;
  readonly toggleWorkspaceCollapsed: (workspaceId: string) => void;
  readonly expandWorkspace: (workspaceId: string) => void;
  readonly createWorktree: (
    workspaceId: string,
    fromSessionWorkspaceId?: string,
    fromSessionId?: string,
  ) => void;
  readonly removeWorktree: (workspaceId: string, worktree: WorktreeRecord) => void;
  readonly selectWorkspace: (workspaceId: string) => void;
  readonly openInEditor: (workspaceId: string, editorId: string) => void;
  readonly runWorkspaceMenuAction: (
    event: ReactMouseEvent<HTMLElement>,
    action: () => void,
  ) => void;
}

export function useWorkspaceMenu(params: UseWorkspaceMenuParams): WorkspaceMenuState {
  const { api, setSnapshot, updateSnapshot, collapsedWorkspaces } = params;

  const [workspaceMenuId, setWorkspaceMenuId] = useState<string | null>(null);
  const [workspaceRenameId, setWorkspaceRenameId] = useState<string | null>(null);
  const [workspaceRenameDraft, setWorkspaceRenameDraft] = useState("");
  const [expandedArchivedByWorkspace, setExpandedArchivedByWorkspace] = useState<
    Record<string, boolean>
  >({});
  const [environmentMenuOpen, setEnvironmentMenuOpen] = useState(false);
  const { editors, loadEditors, refreshEditors, probing } = useDetectedEditors(api);

  const workspaceMenuWrapRef = useRef<HTMLSpanElement | null>(null);
  const workspaceMenuPanelRef = useRef<HTMLDivElement | null>(null);
  const workspaceRenamePanelRef = useRef<HTMLFormElement | null>(null);
  const workspaceRenameInputRef = useRef<HTMLInputElement | null>(null);
  const environmentMenuRef = useRef<HTMLDivElement | null>(null);
  const [workspaceMenuAnchor, setWorkspaceMenuAnchor] = useState<HTMLElement | null>(null);

  // Focus/select rename input when rename starts
  useEffect(() => {
    if (!workspaceRenameId) {
      return undefined;
    }

    workspaceRenameInputRef.current?.focus();
    workspaceRenameInputRef.current?.select();
    return undefined;
  }, [workspaceRenameId]);

  // Click-outside / Escape handler for workspace menu, rename panel, and environment menu
  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }
      const menuContains =
        (workspaceMenuWrapRef.current?.contains(target) ?? false) ||
        (workspaceMenuPanelRef.current?.contains(target) ?? false);
      const renamePanelContains = workspaceRenamePanelRef.current?.contains(target) ?? false;
      const environmentMenuContains = environmentMenuRef.current?.contains(target) ?? false;
      if (!menuContains && !renamePanelContains && !environmentMenuContains) {
        setWorkspaceMenuId(null);
        setWorkspaceRenameId(null);
        setEnvironmentMenuOpen(false);
      }
    };

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setWorkspaceMenuId(null);
        setWorkspaceRenameId(null);
        setEnvironmentMenuOpen(false);
      }
    };

    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  const openWorkspaceMenu = (workspaceId: string, anchor: HTMLElement) => {
    loadEditors();
    setWorkspaceMenuAnchor(anchor);
    setWorkspaceMenuId((current) => (current === workspaceId ? null : workspaceId));
  };

  const closeWorkspaceMenu = () => {
    setWorkspaceMenuId(null);
  };

  const startRename = (workspace: WorkspaceRecord) => {
    setWorkspaceMenuId(null);
    setWorkspaceRenameId(workspace.id);
    setWorkspaceRenameDraft(workspace.name);
  };

  const submitRename = (workspace: WorkspaceRecord) => {
    const nextName = workspaceRenameDraft.trim();
    setWorkspaceMenuId(null);
    setWorkspaceRenameId(null);
    if (!nextName || nextName === workspace.name) {
      setWorkspaceRenameDraft("");
      return;
    }
    setWorkspaceRenameDraft("");
    if (!api) {
      return;
    }
    void updateSnapshot(setSnapshot, () => api.renameWorkspace(workspace.id, nextName)).catch(
      (error: unknown) => {
        console.error("[renderer] renameWorkspace failed", error);
      },
    );
  };

  const cancelRename = () => {
    setWorkspaceRenameId(null);
    setWorkspaceRenameDraft("");
  };

  const removeWorkspace = (workspace: WorkspaceRecord) => {
    const confirmed = window.confirm(
      `Remove ${workspace.name} from pi-gui? This will not delete any files.`,
    );
    setWorkspaceMenuId(null);
    setWorkspaceRenameId(null);
    if (!confirmed || !api) {
      return;
    }
    void updateSnapshot(setSnapshot, () => api.removeWorkspace(workspace.id)).catch(
      (error: unknown) => {
        console.error("[renderer] removeWorkspace failed", error);
      },
    );
  };

  const toggleArchived = (workspaceId: string, open: boolean) => {
    setExpandedArchivedByWorkspace((current) => ({ ...current, [workspaceId]: open }));
  };

  const isWorkspaceCollapsed = useCallback(
    (workspaceId: string) => collapsedWorkspaces?.[workspaceId] ?? true,
    [collapsedWorkspaces],
  );

  const setWorkspaceCollapsed = useCallback(
    (workspaceId: string, collapsed: boolean) => {
      if (!api) {
        return;
      }
      void updateSnapshot(setSnapshot, () =>
        api.setWorkspaceCollapsed(workspaceId, collapsed),
      ).catch((error: unknown) => {
        console.error("[renderer] setWorkspaceCollapsed failed", error);
      });
    },
    [api, setSnapshot, updateSnapshot],
  );

  const toggleWorkspaceCollapsed = useCallback(
    (workspaceId: string) => {
      setWorkspaceCollapsed(workspaceId, !isWorkspaceCollapsed(workspaceId));
    },
    [isWorkspaceCollapsed, setWorkspaceCollapsed],
  );

  const expandWorkspace = useCallback(
    (workspaceId: string) => {
      // Idempotent on purpose: the store skips the write (and the disk persist)
      // when the group is already expanded, so this stays a stable callback.
      setWorkspaceCollapsed(workspaceId, false);
    },
    [setWorkspaceCollapsed],
  );

  const createWorktree = (
    workspaceId: string,
    fromSessionWorkspaceId?: string,
    fromSessionId?: string,
  ) => {
    setWorkspaceMenuId(null);
    setEnvironmentMenuOpen(false);
    if (!api) {
      return;
    }
    void updateSnapshot(setSnapshot, () =>
      api.createWorktree({ workspaceId, fromSessionWorkspaceId, fromSessionId }),
    ).catch((error: unknown) => {
      console.error("[renderer] updateSnapshot failed", error);
    });
  };

  const removeWorktree = (workspaceId: string, worktree: WorktreeRecord) => {
    const confirmed = window.confirm(
      `Remove worktree ${worktree.name}? This removes the git worktree from disk.`,
    );
    setEnvironmentMenuOpen(false);
    if (!confirmed || !api) {
      return;
    }
    void updateSnapshot(setSnapshot, () =>
      api.removeWorktree({ workspaceId, worktreeId: worktree.id }),
    ).catch((error: unknown) => {
      console.error("[renderer] updateSnapshot failed", error);
    });
  };

  const selectWorkspace = (workspaceId: string) => {
    setEnvironmentMenuOpen(false);
    if (!api) {
      return;
    }
    void updateSnapshot(setSnapshot, () => api.selectWorkspace(workspaceId)).catch(
      (error: unknown) => {
        console.error("[renderer] selectWorkspace failed", error);
      },
    );
  };

  const openInEditor = (workspaceId: string, editorId: string) => {
    setWorkspaceMenuId(null);
    openFolderInTarget(api, { kind: "workspace", workspaceId }, editorId);
  };

  const runWorkspaceMenuAction = (event: ReactMouseEvent<HTMLElement>, action: () => void) => {
    event.preventDefault();
    event.stopPropagation();
    setWorkspaceMenuId(null);
    action();
  };

  return {
    workspaceMenuId,
    workspaceRenameId,
    workspaceRenameDraft,
    setWorkspaceRenameDraft,
    editors,
    refreshEditors,
    probingEditors: probing,
    expandedArchivedByWorkspace,
    isWorkspaceCollapsed,
    environmentMenuOpen,
    setEnvironmentMenuOpen,
    workspaceMenuWrapRef,
    workspaceMenuPanelRef,
    workspaceMenuAnchor,
    workspaceRenamePanelRef,
    workspaceRenameInputRef,
    environmentMenuRef,
    openWorkspaceMenu,
    closeWorkspaceMenu,
    startRename,
    submitRename,
    cancelRename,
    removeWorkspace,
    toggleArchived,
    toggleWorkspaceCollapsed,
    expandWorkspace,
    createWorktree,
    removeWorktree,
    selectWorkspace,
    openInEditor,
    runWorkspaceMenuAction,
  };
}
