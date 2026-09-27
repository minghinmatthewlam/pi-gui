import { forwardRef, useCallback, useEffect, useState, type CSSProperties } from "react";
import type { TFunction } from "i18next";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DraggableAttributes,
  type DraggableSyntheticListeners,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { AppView, SessionRecord, WorkspaceRecord, WorktreeRecord } from "./desktop-state";
import type { DiscoveredPiProject } from "@pi-gui/session-driver/types";
import {
  ArchiveIcon,
  ChevronDownIcon,
  ExtensionIcon,
  FolderIcon,
  PinIcon,
  PlusIcon,
  RefreshIcon,
  RestoreIcon,
  SettingsIcon,
  SkillIcon,
  WorktreeIcon,
} from "./icons";
import type { PiDesktopApi } from "./ipc";
import { RowResizer } from "./shell-resizer";
import {
  PI_HISTORY_HEIGHT_MIN,
  clampShellWidth,
  loadPiHistoryHeight,
  savePiHistoryHeight,
} from "./shell-layout-store";
import { useViewportHeight } from "./hooks/use-viewport-height";
import { formatRelativeTime } from "./string-utils";
import { useTranslation } from "./i18n";
import type { WorkspaceMenuState } from "./hooks/use-workspace-menu";
import { useThreadMenu, type ThreadMenuState } from "./hooks/use-thread-menu";
import { usePiHistoryMenu } from "./hooks/use-pi-history-menu";
import { EditorMenuItems, FileManagerMenuItem } from "./editor-menu-items";
import { AnchoredMenu } from "./anchored-menu";
import {
  comparePinnedThreads,
  sessionThreadKey,
  type ThreadGroup,
  type ThreadListEntry,
} from "./thread-groups";
import type { Dispatch, SetStateAction } from "react";
import type { DesktopAppState } from "./desktop-state";

interface SidebarProps {
  readonly activeView: AppView;
  readonly selectedWorkspace: WorkspaceRecord | undefined;
  readonly selectedSession: SessionRecord | undefined;
  readonly visibleWorkspaces: readonly WorkspaceRecord[];
  readonly threadGroups: readonly ThreadGroup[];
  readonly pinnedSessionOrder: readonly string[];
  readonly linkedWorktreeByWorkspaceId: ReadonlyMap<string, WorktreeRecord>;
  readonly wsMenu: WorkspaceMenuState;
  readonly api: PiDesktopApi;
  readonly setSnapshot: Dispatch<SetStateAction<DesktopAppState | null>>;
  readonly updateSnapshot: (
    setSnapshot: Dispatch<SetStateAction<DesktopAppState | null>>,
    action: () => Promise<DesktopAppState>,
  ) => Promise<DesktopAppState>;
  readonly onNewThread: () => void;
  readonly onSetActiveView: (view: AppView) => void;
  readonly onOpenSkills: (workspaceId?: string) => void;
  readonly onOpenExtensions: (workspaceId?: string) => void;
  readonly onOpenSettings: (workspaceId?: string) => void;
  readonly onArchiveSession: (target: { workspaceId: string; sessionId: string }) => void;
  readonly onSelectSession: (target: { workspaceId: string; sessionId: string }) => void;
  readonly onSetSessionPinned: (
    target: { workspaceId: string; sessionId: string },
    pinned: boolean,
  ) => void;
  readonly onUnarchiveSession: (target: { workspaceId: string; sessionId: string }) => void;
  /** Folders pi has been used in that are not in the sidebar yet. */
  readonly discoveredProjects: readonly DiscoveredPiProject[];
  readonly scanningPiHistory: boolean;
  readonly onRefreshPiHistory: () => void;
  readonly onAddDiscoveredProject: (project: DiscoveredPiProject) => void;
}

const IS_MAC = typeof navigator !== "undefined" && /Mac/i.test(navigator.userAgent);
const RENAME_THREAD_SHORTCUT_HINT = IS_MAC ? "⇧⌘R" : "Ctrl+Shift+R";

/**
 * Sidebar chrome above the pi-history list (header, nav, threads header) plus a
 * few thread rows. Resizing the list must leave that much of the column visible.
 */
const SIDEBAR_RESERVED_HEIGHT_PX = 320;

export function Sidebar(props: SidebarProps) {
  const { t } = useTranslation();
  const {
    activeView,
    selectedWorkspace,
    selectedSession,
    visibleWorkspaces,
    threadGroups,
    pinnedSessionOrder,
    linkedWorktreeByWorkspaceId,
    wsMenu,
    api,
    setSnapshot,
    updateSnapshot,
    onNewThread,
    onSetActiveView,
    onOpenSkills,
    onOpenExtensions,
    onOpenSettings,
    onArchiveSession,
    onSelectSession,
    onSetSessionPinned,
    onUnarchiveSession,
    discoveredProjects,
    scanningPiHistory,
    onRefreshPiHistory,
    onAddDiscoveredProject,
  } = props;

  const [activeId, setActiveId] = useState<string | null>(null);
  const [piHistoryOpen, setPiHistoryOpen] = useState(false);
  const [piHistoryHeight, setPiHistoryHeight] = useState(loadPiHistoryHeight);
  const viewportHeight = useViewportHeight();

  const commitPiHistoryHeight = useCallback((height: number) => {
    setPiHistoryHeight(height);
    savePiHistoryHeight(height);
  }, []);
  const threadMenu = useThreadMenu({ api, setSnapshot, updateSnapshot });
  const piHistoryMenu = usePiHistoryMenu(api);

  // Cmd+Shift+R renames the currently selected thread (same flow as the
  // "Rename thread" context-menu item).
  useEffect(() => {
    const handleRenameShortcut = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey) return;
      if (event.key.toLowerCase() !== "r" && event.code !== "KeyR") return;
      if (activeView !== "threads" || !selectedWorkspace || !selectedSession) return;
      const entry = threadGroups
        .flatMap((group) => [...group.pinnedThreads, ...group.threads, ...group.archivedThreads])
        .find((t) => t.workspaceId === selectedWorkspace.id && t.session.id === selectedSession.id);
      if (!entry) return;
      event.preventDefault();
      threadMenu.startRename(entry);
    };
    window.addEventListener("keydown", handleRenameShortcut);
    return () => window.removeEventListener("keydown", handleRenameShortcut);
  }, [activeView, selectedWorkspace, selectedSession, threadGroups, threadMenu]);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const pinnedSortableId = (thread: ThreadListEntry) => `pinned:${sessionThreadKey(thread)}`;
  const pinnedSessionKeyFromSortableId = (id: string) =>
    id.startsWith("pinned:") ? id.slice("pinned:".length) : id;

  // Collision detection based on workspace row headers only (~30px top of each group),
  // not the full group height including all sessions.
  const headerCollision: CollisionDetection = (args) => {
    if (String(args.active.id).startsWith("pinned:")) {
      const pointerY = args.pointerCoordinates?.y;
      if (pointerY == null) return [];
      let closest: { id: string; distance: number } | null = null;
      for (const container of args.droppableContainers) {
        const containerId = String(container.id);
        if (!containerId.startsWith("pinned:") || containerId === String(args.active.id)) {
          continue;
        }
        const rect = container.rect.current;
        if (!rect) continue;
        const rowCenter = rect.top + rect.height / 2;
        const distance = Math.abs(pointerY - rowCenter);
        if (!closest || distance < closest.distance) {
          closest = { id: containerId, distance };
        }
      }
      return closest
        ? [
            {
              id: closest.id,
              data: {
                droppableContainer: args.droppableContainers.find(
                  (c) => String(c.id) === closest!.id,
                )!,
              },
            },
          ]
        : [];
    }
    const pointerY = args.pointerCoordinates?.y;
    if (pointerY == null) return [];

    let closest: { id: string; distance: number } | null = null;
    for (const container of args.droppableContainers) {
      if (String(container.id).startsWith("pinned:")) {
        continue;
      }
      const rect = container.rect.current;
      if (!rect) continue;
      const headerCenter = rect.top + 15; // center of the ~30px workspace row header
      const distance = Math.abs(pointerY - headerCenter);
      if (!closest || distance < closest.distance) {
        closest = { id: String(container.id), distance };
      }
    }
    return closest
      ? [
          {
            id: closest.id,
            data: {
              droppableContainer: args.droppableContainers.find(
                (c) => String(c.id) === closest!.id,
              )!,
            },
          },
        ]
      : [];
  };

  const rootGroups = threadGroups.filter((g) => g.rootWorkspace.kind === "primary");
  const orphanGroups = threadGroups.filter((g) => g.rootWorkspace.kind !== "primary");
  const pinnedThreads = threadGroups
    .flatMap((group) => group.pinnedThreads)
    .sort((left, right) => comparePinnedThreads(left, right, pinnedSessionOrder));
  const pinnedSortableIds = pinnedThreads.map(pinnedSortableId);
  const rootGroupIds = rootGroups.map((g) => g.rootWorkspace.id);
  const canDrag = rootGroups.length > 1;

  function handleDragStart(event: DragStartEvent) {
    setActiveId(String(event.active.id));
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveId(null);
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    if (String(active.id).startsWith("pinned:")) {
      const oldIndex = pinnedSortableIds.indexOf(String(active.id));
      const newIndex = pinnedSortableIds.indexOf(String(over.id));
      if (oldIndex === -1 || newIndex === -1 || oldIndex === newIndex) return;

      const newOrder = arrayMove(pinnedSortableIds, oldIndex, newIndex).map(
        pinnedSessionKeyFromSortableId,
      );
      applyOptimisticReorder(
        (prev) => ({ ...prev, pinnedSessionOrder: newOrder }),
        () => api.reorderPinnedSessions(newOrder),
      );
      return;
    }

    const oldIndex = rootGroupIds.indexOf(String(active.id));
    const newIndex = rootGroupIds.indexOf(String(over.id));
    if (oldIndex === -1 || newIndex === -1 || oldIndex === newIndex) return;

    const newOrder = arrayMove(rootGroupIds, oldIndex, newIndex);
    applyOptimisticReorder(
      (prev) => ({ ...prev, workspaceOrder: newOrder }),
      () => api.reorderWorkspaces(newOrder),
    );
  }

  // Optimistically update local state to avoid snap-back animation, then reconcile with the
  // authoritative state the IPC call returns; roll back to the pre-reorder snapshot on rejection.
  function applyOptimisticReorder(
    optimistic: (prev: DesktopAppState) => DesktopAppState,
    commit: () => Promise<DesktopAppState>,
  ) {
    let previousSnapshot: DesktopAppState | null = null;
    setSnapshot((prev) => {
      previousSnapshot = prev;
      return prev ? optimistic(prev) : prev;
    });
    void commit().then(
      (state) => setSnapshot(state),
      () => setSnapshot(previousSnapshot),
    );
  }

  const activeGroup = activeId
    ? rootGroups.find((g) => g.rootWorkspace.id === activeId)
    : undefined;
  const activePinnedThread = activeId?.startsWith("pinned:")
    ? pinnedThreads.find((thread) => pinnedSortableId(thread) === activeId)
    : undefined;

  // A stored height can outgrow a smaller window, so clamp it for the current
  // viewport and let the splitter work from the clamped value.
  const maxPiHistoryHeight = Math.max(
    PI_HISTORY_HEIGHT_MIN,
    viewportHeight - SIDEBAR_RESERVED_HEIGHT_PX,
  );
  const effectivePiHistoryHeight = clampShellWidth(
    piHistoryHeight,
    PI_HISTORY_HEIGHT_MIN,
    maxPiHistoryHeight,
  );

  return (
    <aside className="sidebar">
      <div className="sidebar__top">
        <button
          className="sidebar__new"
          type="button"
          disabled={!selectedWorkspace}
          onClick={onNewThread}
        >
          <PlusIcon />
          <span>{t("sidebar.nav.newThread")}</span>
        </button>

        <div className="sidebar__nav">
          <button
            className={`sidebar__nav-item ${activeView === "threads" ? "sidebar__nav-item--active" : ""}`}
            type="button"
            onClick={() => onSetActiveView("threads")}
          >
            <FolderIcon />
            <span>{t("sidebar.nav.threads")}</span>
          </button>
          <button
            className="sidebar__nav-item"
            type="button"
            onClick={() =>
              onOpenSkills(selectedWorkspace?.rootWorkspaceId ?? selectedWorkspace?.id)
            }
          >
            <SkillIcon />
            <span>{t("sidebar.nav.skills")}</span>
          </button>
          <button
            className="sidebar__nav-item"
            type="button"
            onClick={() =>
              onOpenExtensions(selectedWorkspace?.rootWorkspaceId ?? selectedWorkspace?.id)
            }
          >
            <ExtensionIcon />
            <span>{t("sidebar.nav.extensions")}</span>
          </button>
          <button
            className="sidebar__nav-item"
            type="button"
            onClick={() =>
              onOpenSettings(selectedWorkspace?.rootWorkspaceId ?? selectedWorkspace?.id)
            }
          >
            <SettingsIcon />
            <span>{t("sidebar.nav.settings")}</span>
          </button>
        </div>
      </div>

      <div className="sidebar__section">
        <div className="section__head">
          <span>{t("sidebar.threads.section")}</span>
          <div className="section__tools">
            <button
              aria-label={t("sidebar.threads.openFolder")}
              className="icon-button"
              type="button"
              onClick={() => {
                void updateSnapshot(setSnapshot, () => api.pickWorkspace()).catch(
                  (error: unknown) => {
                    console.error("[renderer] pickWorkspace failed", error);
                  },
                );
              }}
            >
              <FolderIcon />
            </button>
          </div>
        </div>

        {visibleWorkspaces.length === 0 ? (
          <div className="empty-state" data-testid="empty-state">
            <h2>{t("sidebar.threads.emptyTitle")}</h2>
            <p>{t("sidebar.threads.emptyBody")}</p>
            <button
              className="button button--primary"
              type="button"
              onClick={() => {
                void updateSnapshot(setSnapshot, () => api.pickWorkspace()).catch(
                  (error: unknown) => {
                    console.error("[renderer] pickWorkspace failed", error);
                  },
                );
              }}
            >
              {t("sidebar.threads.openFirstFolder")}
            </button>
          </div>
        ) : (
          <DndContext
            sensors={sensors}
            collisionDetection={headerCollision}
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
          >
            <div className="workspace-list" data-testid="workspace-list">
              {pinnedThreads.length > 0 ? (
                <PinnedThreadsSection
                  pinnedThreads={pinnedThreads}
                  sortableIds={pinnedSortableIds}
                  sortableIdForThread={pinnedSortableId}
                  selectedWorkspace={selectedWorkspace}
                  selectedSession={selectedSession}
                  threadMenu={threadMenu}
                  onArchiveSession={onArchiveSession}
                  onSelectSession={onSelectSession}
                  onSetSessionPinned={onSetSessionPinned}
                />
              ) : null}
              <SortableContext items={rootGroupIds} strategy={verticalListSortingStrategy}>
                {rootGroups.map((group) => (
                  <SortableWorkspaceGroup
                    key={group.rootWorkspace.id}
                    group={group}
                    canDrag={canDrag}
                    selectedWorkspace={selectedWorkspace}
                    selectedSession={selectedSession}
                    linkedWorktreeByWorkspaceId={linkedWorktreeByWorkspaceId}
                    wsMenu={wsMenu}
                    api={api}
                    threadMenu={threadMenu}
                    onArchiveSession={onArchiveSession}
                    onSelectSession={onSelectSession}
                    onSetSessionPinned={onSetSessionPinned}
                    onUnarchiveSession={onUnarchiveSession}
                  />
                ))}
              </SortableContext>
              {orphanGroups.map((group) => (
                <WorkspaceGroupContent
                  key={group.rootWorkspace.id}
                  group={group}
                  canDrag={false}
                  selectedWorkspace={selectedWorkspace}
                  selectedSession={selectedSession}
                  linkedWorktreeByWorkspaceId={linkedWorktreeByWorkspaceId}
                  wsMenu={wsMenu}
                  api={api}
                  threadMenu={threadMenu}
                  onArchiveSession={onArchiveSession}
                  onSelectSession={onSelectSession}
                  onSetSessionPinned={onSetSessionPinned}
                  onUnarchiveSession={onUnarchiveSession}
                />
              ))}
            </div>
            <DragOverlay>
              {activePinnedThread ? (
                <ThreadSessionRow
                  active={
                    activePinnedThread.workspaceId === selectedWorkspace?.id &&
                    activePinnedThread.session.id === selectedSession?.id
                  }
                  thread={activePinnedThread}
                  showContext
                  overlay
                  onAction={() => undefined}
                  onSelect={() => undefined}
                  onTogglePinned={() => undefined}
                />
              ) : activeGroup ? (
                <div className="workspace-group workspace-group--overlay">
                  <WorkspaceGroupContent
                    group={activeGroup}
                    canDrag={false}
                    selectedWorkspace={selectedWorkspace}
                    selectedSession={selectedSession}
                    linkedWorktreeByWorkspaceId={linkedWorktreeByWorkspaceId}
                    wsMenu={wsMenu}
                    api={api}
                    threadMenu={threadMenu}
                    onArchiveSession={onArchiveSession}
                    onSelectSession={onSelectSession}
                    onSetSessionPinned={onSetSessionPinned}
                    onUnarchiveSession={onUnarchiveSession}
                  />
                </div>
              ) : null}
            </DragOverlay>
          </DndContext>
        )}
      </div>

      <div className="sidebar__footer">
        {piHistoryOpen ? (
          <RowResizer
            height={effectivePiHistoryHeight}
            label={t("sidebar.history.resize")}
            max={maxPiHistoryHeight}
            min={PI_HISTORY_HEIGHT_MIN}
            onCommit={commitPiHistoryHeight}
            onResize={setPiHistoryHeight}
            testId="pi-history-resizer"
          />
        ) : null}
        <div className="pi-history" data-testid="pi-history">
          <div className="pi-history__head">
            <button
              aria-expanded={piHistoryOpen}
              className="pi-history__toggle"
              type="button"
              onClick={() => setPiHistoryOpen((current) => !current)}
            >
              <span className="pi-history__chevron">
                <ChevronDownIcon />
              </span>
              <span className="pi-history__title">{t("sidebar.history.title")}</span>
              <span className="pi-history__count">{discoveredProjects.length}</span>
            </button>
            <button
              aria-label={t("sidebar.history.rescan")}
              className="icon-button pi-history__refresh"
              type="button"
              onClick={onRefreshPiHistory}
            >
              <RefreshIcon />
            </button>
          </div>
          {piHistoryOpen ? (
            <div
              className="pi-history__list"
              data-testid="pi-history-list"
              style={{ height: `${effectivePiHistoryHeight}px` }}
            >
              {scanningPiHistory ? (
                <p className="pi-history__status">{t("sidebar.history.scanning")}</p>
              ) : null}
              {!scanningPiHistory && discoveredProjects.length === 0 ? (
                <p className="pi-history__status">{t("sidebar.history.empty")}</p>
              ) : null}
              {discoveredProjects.map((project) => (
                <div
                  className="pi-history__row"
                  key={project.path}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    piHistoryMenu.toggleProjectMenu(project, event.currentTarget);
                  }}
                >
                  <button
                    className="pi-history__item"
                    onClick={() => onAddDiscoveredProject(project)}
                    title={project.path}
                    type="button"
                  >
                    <span className="pi-history__item-name">{project.name}</span>
                    <span className="pi-history__item-meta">{projectMetaLabel(project, t)}</span>
                  </button>
                  {piHistoryMenu.openProjectPath === project.path ? (
                    <AnchoredMenu
                      anchor={piHistoryMenu.menuAnchor}
                      ariaLabel={t("sidebar.history.actionsFor", { name: project.name })}
                      className="workspace-menu"
                      panelRef={piHistoryMenu.panelRef}
                    >
                      <EditorMenuItems
                        editors={piHistoryMenu.editors}
                        onOpen={(editorId) => piHistoryMenu.openInEditor(project, editorId)}
                      />
                      <FileManagerMenuItem
                        platform={piHistoryMenu.platform}
                        onOpen={(editorId) => piHistoryMenu.openInEditor(project, editorId)}
                      />
                    </AnchoredMenu>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </aside>
  );
}

function projectMetaLabel(project: DiscoveredPiProject, t: TFunction): string {
  const parts: string[] = [];
  if (project.sessionCount > 0) {
    parts.push(t("sidebar.history.sessionCount", { count: project.sessionCount }));
  }
  if (project.lastUsedAt) {
    const relative = formatRelativeTime(project.lastUsedAt, t);
    if (relative) {
      parts.push(relative);
    }
  }
  return parts.join(" · ");
}

/* ── Sortable workspace group wrapper ──────────────────── */

interface WorkspaceGroupProps {
  readonly group: ThreadGroup;
  readonly canDrag: boolean;
  readonly selectedWorkspace: WorkspaceRecord | undefined;
  readonly selectedSession: SessionRecord | undefined;
  readonly linkedWorktreeByWorkspaceId: ReadonlyMap<string, WorktreeRecord>;
  readonly wsMenu: WorkspaceMenuState;
  readonly api: PiDesktopApi;
  readonly threadMenu: ThreadMenuState;
  readonly onArchiveSession: (target: { workspaceId: string; sessionId: string }) => void;
  readonly onSelectSession: (target: { workspaceId: string; sessionId: string }) => void;
  readonly onSetSessionPinned: (
    target: { workspaceId: string; sessionId: string },
    pinned: boolean,
  ) => void;
  readonly onUnarchiveSession: (target: { workspaceId: string; sessionId: string }) => void;
}

function SortableWorkspaceGroup(props: WorkspaceGroupProps) {
  const { group, wsMenu } = props;
  const isRenaming = wsMenu.workspaceRenameId === group.rootWorkspace.id;
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: group.rootWorkspace.id,
    disabled: isRenaming,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.3 : undefined,
  };

  return (
    <section
      ref={setNodeRef}
      style={style}
      className={`workspace-group ${isDragging ? "workspace-group--dragging" : ""}`}
    >
      <WorkspaceGroupContent
        {...props}
        dragHandleProps={props.canDrag && !isRenaming ? { attributes, listeners } : undefined}
      />
    </section>
  );
}

/* ── Workspace group content (used both inline and in overlay) ──── */

interface DragHandleProps {
  readonly attributes: DraggableAttributes;
  readonly listeners: DraggableSyntheticListeners;
}

function WorkspaceGroupContent(
  props: WorkspaceGroupProps & { readonly dragHandleProps?: DragHandleProps },
) {
  const {
    group: { rootWorkspace, threads, archivedThreads },
    selectedWorkspace,
    selectedSession,
    linkedWorktreeByWorkspaceId,
    wsMenu,
    api,
    threadMenu,
    onArchiveSession,
    onSelectSession,
    onSetSessionPinned,
    onUnarchiveSession,
    dragHandleProps,
  } = props;
  const { t } = useTranslation();

  const workspaceActive =
    rootWorkspace.id === selectedWorkspace?.id ||
    rootWorkspace.id === selectedWorkspace?.rootWorkspaceId;
  const linkedWorktree = linkedWorktreeByWorkspaceId.get(rootWorkspace.id);
  const archivedSectionOpen = wsMenu.expandedArchivedByWorkspace[rootWorkspace.id] ?? false;
  const isCollapsed = wsMenu.isWorkspaceCollapsed(rootWorkspace.id);

  return (
    <>
      <div
        className={`workspace-row ${workspaceActive ? "workspace-row--active" : ""}`}
        onContextMenu={(event) => {
          // The repo row itself is a right-click target, not just its "…" button.
          event.preventDefault();
          event.stopPropagation();
          wsMenu.openWorkspaceMenu(rootWorkspace.id, event.currentTarget);
        }}
      >
        <button
          className={`workspace-row__select ${dragHandleProps ? "workspace-row__select--draggable" : ""}`}
          onClick={() => {
            // Browsing is detached from navigation: folding or unfolding a group
            // only shows/hides its threads and never moves the main area.
            wsMenu.toggleWorkspaceCollapsed(rootWorkspace.id);
          }}
          type="button"
          {...(dragHandleProps
            ? { ...dragHandleProps.attributes, ...dragHandleProps.listeners }
            : {})}
        >
          <span
            className="workspace-row__icon"
            aria-hidden="true"
            data-collapsed={isCollapsed || undefined}
          >
            <span className="workspace-row__icon-folder">
              <FolderIcon />
            </span>
            <span className="workspace-row__icon-chevron">
              <ChevronDownIcon />
            </span>
          </span>
          <span className="workspace-row__name">{rootWorkspace.name}</span>
        </button>
        <span
          className="workspace-row__menu-wrap"
          ref={
            wsMenu.workspaceMenuId === rootWorkspace.id ? wsMenu.workspaceMenuWrapRef : undefined
          }
        >
          <button
            aria-label={t("sidebar.workspace.actionsFor", { name: rootWorkspace.name })}
            aria-haspopup="menu"
            className="icon-button workspace-row__menu-button"
            aria-expanded={wsMenu.workspaceMenuId === rootWorkspace.id}
            type="button"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              wsMenu.openWorkspaceMenu(rootWorkspace.id, event.currentTarget);
            }}
          >
            …
          </button>
          {wsMenu.workspaceMenuId === rootWorkspace.id ? (
            <AnchoredMenu
              anchor={wsMenu.workspaceMenuAnchor}
              ariaLabel={t("sidebar.workspace.actionsFor", { name: rootWorkspace.name })}
              className="workspace-menu"
              panelRef={wsMenu.workspaceMenuPanelRef}
            >
              <button
                className="workspace-menu__item"
                type="button"
                onClick={(event) =>
                  wsMenu.runWorkspaceMenuAction(event, () => {
                    void api.openWorkspaceInFinder(rootWorkspace.id).catch((error: unknown) => {
                      console.error("[renderer] openWorkspaceInFinder failed", error);
                    });
                  })
                }
              >
                {t("sidebar.workspace.openFolder")}
              </button>
              <div className="workspace-menu__divider" role="separator" />
              <EditorMenuItems
                editors={wsMenu.editors}
                onOpen={(editorId) => wsMenu.openInEditor(rootWorkspace.id, editorId)}
              />
              {wsMenu.editors && wsMenu.editors.length > 0 ? (
                <div className="workspace-menu__divider" role="separator" />
              ) : null}
              {linkedWorktree ? (
                <button
                  className="workspace-menu__item workspace-menu__item--danger"
                  type="button"
                  onClick={(event) =>
                    wsMenu.runWorkspaceMenuAction(event, () =>
                      wsMenu.removeWorktree(
                        linkedWorktree.rootWorkspaceId || rootWorkspace.id,
                        linkedWorktree,
                      ),
                    )
                  }
                >
                  {t("sidebar.workspace.removeWorktree")}
                </button>
              ) : (
                <button
                  className="workspace-menu__item"
                  type="button"
                  onClick={(event) =>
                    wsMenu.runWorkspaceMenuAction(event, () =>
                      wsMenu.createWorktree(rootWorkspace.id),
                    )
                  }
                >
                  {t("sidebar.workspace.createWorktree")}
                </button>
              )}
              <button
                className="workspace-menu__item"
                type="button"
                onClick={(event) =>
                  wsMenu.runWorkspaceMenuAction(event, () => wsMenu.startRename(rootWorkspace))
                }
              >
                {t("sidebar.workspace.editName")}
              </button>
              <button
                className="workspace-menu__item workspace-menu__item--danger"
                type="button"
                onClick={(event) =>
                  wsMenu.runWorkspaceMenuAction(event, () => wsMenu.removeWorkspace(rootWorkspace))
                }
              >
                {t("sidebar.workspace.remove")}
              </button>
            </AnchoredMenu>
          ) : null}
        </span>
      </div>
      {wsMenu.workspaceRenameId === rootWorkspace.id ? (
        <form
          className="workspace-rename"
          ref={wsMenu.workspaceRenamePanelRef}
          onSubmit={(event) => {
            event.preventDefault();
            wsMenu.submitRename(rootWorkspace);
          }}
        >
          <input
            aria-label={t("sidebar.workspace.renameFor", { name: rootWorkspace.name })}
            className="workspace-rename__input"
            ref={wsMenu.workspaceRenameInputRef}
            value={wsMenu.workspaceRenameDraft}
            onChange={(event) => {
              wsMenu.setWorkspaceRenameDraft(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                wsMenu.cancelRename();
              }
            }}
          />
          <div className="workspace-rename__actions">
            <button
              className="workspace-rename__button"
              type="button"
              onClick={wsMenu.cancelRename}
            >
              {t("common.cancel")}
            </button>
            <button
              className="workspace-rename__button workspace-rename__button--primary"
              type="submit"
            >
              {t("common.save")}
            </button>
          </div>
        </form>
      ) : null}
      {!isCollapsed ? (
        <>
          <div className="session-list">
            {threads.map((thread) => {
              const active =
                thread.workspaceId === selectedWorkspace?.id &&
                thread.session.id === selectedSession?.id;
              return (
                <ThreadSessionRow
                  key={`${thread.workspaceId}:${thread.session.id}`}
                  active={active}
                  thread={thread}
                  threadMenu={threadMenu}
                  onAction={() =>
                    onArchiveSession({
                      workspaceId: thread.workspaceId,
                      sessionId: thread.session.id,
                    })
                  }
                  onSelect={() =>
                    onSelectSession({
                      workspaceId: thread.workspaceId,
                      sessionId: thread.session.id,
                    })
                  }
                  onTogglePinned={() =>
                    onSetSessionPinned(
                      { workspaceId: thread.workspaceId, sessionId: thread.session.id },
                      !thread.session.pinnedAt,
                    )
                  }
                />
              );
            })}
          </div>
          {archivedThreads.length > 0 ? (
            <div className="archived-thread-group">
              <button
                aria-expanded={archivedSectionOpen}
                className="archived-thread-group__toggle"
                type="button"
                onClick={() => wsMenu.toggleArchived(rootWorkspace.id, !archivedSectionOpen)}
              >
                <span
                  aria-hidden="true"
                  className={`archived-thread-group__chevron ${archivedSectionOpen ? "archived-thread-group__chevron--open" : ""}`}
                >
                  <ChevronDownIcon />
                </span>
                <span>{t("sidebar.thread.archived")}</span>
                <span className="archived-thread-group__count">{archivedThreads.length}</span>
              </button>
              {archivedSectionOpen ? (
                <div className="session-list session-list--archived">
                  {archivedThreads.map((thread) => {
                    const active =
                      thread.workspaceId === selectedWorkspace?.id &&
                      thread.session.id === selectedSession?.id;
                    return (
                      <ThreadSessionRow
                        key={`${thread.workspaceId}:${thread.session.id}`}
                        active={active}
                        archived
                        thread={thread}
                        threadMenu={threadMenu}
                        onAction={() =>
                          onUnarchiveSession({
                            workspaceId: thread.workspaceId,
                            sessionId: thread.session.id,
                          })
                        }
                        onSelect={() =>
                          onSelectSession({
                            workspaceId: thread.workspaceId,
                            sessionId: thread.session.id,
                          })
                        }
                        onTogglePinned={() =>
                          onSetSessionPinned(
                            { workspaceId: thread.workspaceId, sessionId: thread.session.id },
                            !thread.session.pinnedAt,
                          )
                        }
                      />
                    );
                  })}
                </div>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}
    </>
  );
}

function PinnedThreadsSection({
  pinnedThreads,
  sortableIds,
  sortableIdForThread,
  selectedWorkspace,
  selectedSession,
  threadMenu,
  onArchiveSession,
  onSelectSession,
  onSetSessionPinned,
}: {
  readonly pinnedThreads: readonly ThreadListEntry[];
  readonly sortableIds: readonly string[];
  readonly sortableIdForThread: (thread: ThreadListEntry) => string;
  readonly selectedWorkspace: WorkspaceRecord | undefined;
  readonly selectedSession: SessionRecord | undefined;
  readonly threadMenu: ThreadMenuState;
  readonly onArchiveSession: (target: { workspaceId: string; sessionId: string }) => void;
  readonly onSelectSession: (target: { workspaceId: string; sessionId: string }) => void;
  readonly onSetSessionPinned: (
    target: { workspaceId: string; sessionId: string },
    pinned: boolean,
  ) => void;
}) {
  const { t } = useTranslation();
  return (
    <section className="pinned-thread-group" aria-label={t("sidebar.thread.pinnedSectionLabel")}>
      <div className="pinned-thread-group__head">
        <PinIcon filled />
        <span>{t("sidebar.thread.pinnedSection")}</span>
      </div>
      <SortableContext items={[...sortableIds]} strategy={verticalListSortingStrategy}>
        <div className="session-list session-list--pinned">
          {pinnedThreads.map((thread) => {
            const active =
              thread.workspaceId === selectedWorkspace?.id &&
              thread.session.id === selectedSession?.id;
            return (
              <SortablePinnedThreadRow
                key={`${thread.workspaceId}:${thread.session.id}`}
                id={sortableIdForThread(thread)}
                active={active}
                thread={thread}
                threadMenu={threadMenu}
                onAction={() =>
                  onArchiveSession({
                    workspaceId: thread.workspaceId,
                    sessionId: thread.session.id,
                  })
                }
                onSelect={() =>
                  onSelectSession({ workspaceId: thread.workspaceId, sessionId: thread.session.id })
                }
                onTogglePinned={() =>
                  onSetSessionPinned(
                    { workspaceId: thread.workspaceId, sessionId: thread.session.id },
                    !thread.session.pinnedAt,
                  )
                }
              />
            );
          })}
        </div>
      </SortableContext>
    </section>
  );
}

/* ── Thread session row ────────────────────────────────── */

function SortablePinnedThreadRow({
  id,
  active,
  thread,
  threadMenu,
  onAction,
  onSelect,
  onTogglePinned,
}: {
  readonly id: string;
  readonly active: boolean;
  readonly thread: ThreadListEntry;
  readonly threadMenu: ThreadMenuState;
  readonly onAction: () => void;
  readonly onSelect: () => void;
  readonly onTogglePinned: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
  });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.3 : undefined,
  };
  return (
    <ThreadSessionRow
      ref={setNodeRef}
      style={style}
      active={active}
      thread={thread}
      threadMenu={threadMenu}
      showContext
      dragging={isDragging}
      dragAttributes={attributes}
      dragListeners={listeners}
      onAction={onAction}
      onSelect={onSelect}
      onTogglePinned={onTogglePinned}
    />
  );
}

function sessionIndicatorVariant(
  thread: ThreadListEntry,
): "running" | "failed" | "unseen" | "none" {
  if (thread.session.status === "running") {
    return "running";
  }
  if (thread.session.status === "failed") {
    return "failed";
  }
  if (thread.session.hasUnseenUpdate) {
    return "unseen";
  }
  return "none";
}

interface ThreadSessionRowProps {
  readonly active: boolean;
  readonly archived?: boolean;
  readonly showContext?: boolean;
  readonly overlay?: boolean;
  readonly dragging?: boolean;
  readonly style?: CSSProperties;
  readonly dragAttributes?: DraggableAttributes;
  readonly dragListeners?: DraggableSyntheticListeners;
  readonly thread: ThreadListEntry;
  readonly threadMenu?: ThreadMenuState;
  readonly onAction: () => void;
  readonly onSelect: () => void;
  readonly onTogglePinned: () => void;
}

const ThreadSessionRow = forwardRef<HTMLDivElement, ThreadSessionRowProps>(
  function ThreadSessionRow(
    {
      active,
      archived = false,
      showContext = false,
      overlay = false,
      dragging = false,
      style,
      dragAttributes,
      dragListeners,
      thread,
      threadMenu,
      onAction,
      onSelect,
      onTogglePinned,
    },
    ref,
  ) {
    const indicatorVariant = sessionIndicatorVariant(thread);
    const { t } = useTranslation();
    const pinned = Boolean(thread.session.pinnedAt);
    const menuOpen = threadMenu?.menuSessionId === thread.session.id;
    const actionContext = showContext
      ? t("sidebar.thread.inContext", { label: thread.contextLabel })
      : "";
    const classes = [
      "session-row",
      active ? "session-row--active" : "",
      pinned ? "session-row--pinned" : "",
      dragging ? "session-row--dragging" : "",
      overlay ? "session-row--overlay" : "",
    ]
      .filter(Boolean)
      .join(" ");
    return (
      <>
        <div
          ref={ref}
          style={style}
          className={classes}
          data-sidebar-indicator={indicatorVariant}
          data-session-pinned={pinned ? "true" : "false"}
          data-session-id={thread.session.id}
          data-menu-open={menuOpen ? "true" : undefined}
          onClick={() => {
            if (!dragging) onSelect();
          }}
          onContextMenu={(event) => {
            if (!threadMenu || overlay) return;
            event.preventDefault();
            event.stopPropagation();
            threadMenu.openMenu(thread.session.id, event.currentTarget);
          }}
        >
          <button
            className="session-row__select"
            onClick={(event) => {
              event.stopPropagation();
              onSelect();
            }}
            type="button"
            {...dragAttributes}
            {...dragListeners}
          >
            <span className="session-row__leading" aria-hidden="true">
              {indicatorVariant === "running" ? (
                <span className="session-row__status session-row__status--running" />
              ) : null}
              {indicatorVariant === "failed" ? (
                <span className="session-row__status session-row__status--failed" />
              ) : null}
              {indicatorVariant === "unseen" ? (
                <span className="session-row__status session-row__status--unseen" />
              ) : null}
            </span>
            <span className="session-row__body">
              <span className="session-row__title-line">
                <span className="session-row__title">{thread.session.title}</span>
              </span>
              {showContext ? (
                <span className="session-row__context">{thread.contextLabel}</span>
              ) : null}
              {thread.session.preview ? (
                <span className="session-row__preview">{thread.session.preview}</span>
              ) : null}
            </span>
          </button>
          <span className="session-row__trailing">
            {thread.environment.kind === "worktree" ? (
              <span
                className="session-row__workspace-icon"
                aria-hidden="true"
                title={t("sidebar.thread.worktreeBadge")}
              >
                <WorktreeIcon />
              </span>
            ) : null}
            <span className="session-row__time">
              {formatRelativeTime(thread.session.updatedAt, t)}
            </span>
            <span className="session-row__action-cluster">
              {!archived ? (
                <button
                  aria-label={
                    pinned
                      ? t("sidebar.thread.unpin", {
                          title: thread.session.title,
                          context: actionContext,
                        })
                      : t("sidebar.thread.pin", {
                          title: thread.session.title,
                          context: actionContext,
                        })
                  }
                  aria-pressed={pinned}
                  className="icon-button session-row__action session-row__pin-action"
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    onTogglePinned();
                  }}
                >
                  <PinIcon filled={pinned} />
                </button>
              ) : null}
              <button
                aria-label={
                  archived
                    ? t("sidebar.thread.restore", {
                        title: thread.session.title,
                        context: actionContext,
                      })
                    : t("sidebar.thread.archive", {
                        title: thread.session.title,
                        context: actionContext,
                      })
                }
                className="icon-button session-row__action"
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  onAction();
                }}
              >
                {archived ? <RestoreIcon /> : <ArchiveIcon />}
              </button>
              {threadMenu && !overlay ? (
                <span
                  className="session-row__menu-wrap"
                  ref={
                    threadMenu.menuSessionId === thread.session.id
                      ? threadMenu.menuWrapRef
                      : undefined
                  }
                >
                  <button
                    aria-label={t("sidebar.thread.actionsFor", {
                      title: thread.session.title,
                      context: actionContext,
                    })}
                    aria-haspopup="menu"
                    aria-expanded={threadMenu.menuSessionId === thread.session.id}
                    className="icon-button session-row__action session-row__menu-button"
                    type="button"
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      threadMenu.toggleMenu(thread.session.id, event.currentTarget);
                    }}
                  >
                    …
                  </button>
                  {threadMenu.menuSessionId === thread.session.id ? (
                    <AnchoredMenu
                      anchor={threadMenu.menuAnchor}
                      ariaLabel={t("sidebar.thread.actionsFor", {
                        title: thread.session.title,
                        context: actionContext,
                      })}
                      className="workspace-menu"
                      panelRef={threadMenu.menuPanelRef}
                    >
                      <button
                        className="workspace-menu__item"
                        type="button"
                        onClick={(event) =>
                          threadMenu.runMenuAction(event, () => threadMenu.startRename(thread))
                        }
                      >
                        <span>{t("sidebar.thread.renameThread")}</span>
                        <span className="workspace-menu__shortcut" aria-hidden="true">
                          {RENAME_THREAD_SHORTCUT_HINT}
                        </span>
                      </button>
                      <button
                        className="workspace-menu__item"
                        type="button"
                        onClick={(event) =>
                          threadMenu.runMenuAction(event, () => threadMenu.archiveOrRestore(thread))
                        }
                      >
                        {archived
                          ? t("sidebar.thread.restoreAction")
                          : t("sidebar.thread.archiveAction")}
                      </button>
                      {thread.session.hasUnseenUpdate ? (
                        <button
                          className="workspace-menu__item"
                          type="button"
                          onClick={(event) =>
                            threadMenu.runMenuAction(event, () => threadMenu.markRead(thread))
                          }
                        >
                          {t("sidebar.thread.markAsRead")}
                        </button>
                      ) : null}
                      <button
                        className="workspace-menu__item"
                        type="button"
                        onClick={(event) =>
                          threadMenu.runMenuAction(event, () => threadMenu.copySessionId(thread))
                        }
                      >
                        {t("sidebar.thread.copySessionId")}
                      </button>
                      <div className="workspace-menu__divider" role="separator" />
                      <EditorMenuItems
                        editors={threadMenu.editors}
                        onOpen={(editorId) => threadMenu.openInEditor(thread, editorId)}
                      />
                      <FileManagerMenuItem
                        platform={threadMenu.platform}
                        onOpen={(editorId) => threadMenu.openInEditor(thread, editorId)}
                      />
                    </AnchoredMenu>
                  ) : null}
                </span>
              ) : null}
            </span>
          </span>
        </div>
        {threadMenu?.renameSessionId === thread.session.id ? (
          <form
            className="workspace-rename session-rename"
            ref={threadMenu.renamePanelRef}
            onSubmit={(event) => {
              event.preventDefault();
              threadMenu.submitRename(thread);
            }}
          >
            <input
              aria-label={t("sidebar.thread.renameThreadFor", { title: thread.session.title })}
              className="workspace-rename__input"
              ref={threadMenu.renameInputRef}
              value={threadMenu.renameDraft}
              onChange={(event) => threadMenu.setRenameDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  threadMenu.cancelRename();
                }
              }}
            />
            <div className="workspace-rename__actions">
              <button
                className="workspace-rename__button"
                type="button"
                onClick={threadMenu.cancelRename}
              >
                {t("common.cancel")}
              </button>
              <button
                className="workspace-rename__button workspace-rename__button--primary"
                type="submit"
              >
                {t("common.save")}
              </button>
            </div>
          </form>
        ) : null}
      </>
    );
  },
);
