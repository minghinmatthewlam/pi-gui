import { useTranslation } from "../../i18n";
import {
  createContext,
  forwardRef,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MutableRefObject,
} from "react";
import { createPortal } from "react-dom";
import { AnimatedDisclosure } from "../../ui/animated-disclosure";
import {
  closestCenter,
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
import type {
  AppView,
  SessionRecord,
  ThreadGrouping,
  WorkspaceRecord,
  WorktreeRecord,
} from "../../../contracts/desktop-state";
import {
  ArchiveIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  CustomizeSidebarIcon,
  FolderIcon,
  PinIcon,
  PlusIcon,
  RestoreIcon,
  SearchIcon,
  SettingsIcon,
  WorktreeIcon,
} from "../../ui/icons";
import {
  getDesktopShortcutLabel,
  THREAD_SHORTCUT_SLOT_COUNT,
  type PiDesktopApi,
} from "../../../contracts/ipc";
import { formatRelativeTime } from "../../lib/string-utils";
import { StatusMark } from "../../ui/status-mark";
import type { ProjectRecord } from "../../../contracts/projects";
import { ProjectGroupsSection } from "./project-groups-view";
import { McpStatus } from "../conversation/mcp-status";
import { type SettingsSection } from "../settings/settings-sections";
import {
  PROJECT_HISTORY_PREVIEW_LIMIT,
  projectHistoryExpansionKey,
  projectHistoryFullKey,
  normalizePath,
} from "./thread-groups";
import { PaneResizeHandle, type PaneWidthBounds } from "../../ui/pane-resize-handle";
import { usePersistedPaneWidth } from "../../ui/use-persisted-pane-width";
import { sessionLastInteractedAt } from "../../../contracts/thread-recency";
import type { WorkspaceMenuState } from "./hooks/use-workspace-menu";
import type { ThreadMenuState } from "./hooks/use-thread-actions";
import { archiveThreadShortcut, ThreadActionsMenu } from "./thread-actions";
import {
  filterThreadSearchResults,
  recencyHistoryExpansionKey,
  flattenThreadTrees,
  sessionThreadKey,
  type ThreadSearchFilter,
  threadHistoryPreview,
  visibleThreadShortcutOrder,
  workspaceHistoryExpansionKey,
  type RecencyThreadSection,
  type ThreadSidebarModel,
  type ThreadListEntry,
  type WorkspaceThreadGroup,
} from "./thread-groups";
import { useThreadShortcutHintsVisible } from "./thread-shortcut-hints";
import type { Dispatch, SetStateAction } from "react";
import type { DesktopAppState } from "../../../contracts/desktop-state";
import { applySnapshotIfNewer } from "../../app/desktop-app-state";

interface SidebarProps {
  readonly closing?: boolean;
  readonly activeView: AppView;
  readonly selectedWorkspace: WorkspaceRecord | undefined;
  readonly selectedSession: SessionRecord | undefined;
  readonly visibleWorkspaces: readonly WorkspaceRecord[];
  readonly threadSidebarModel: ThreadSidebarModel;
  readonly threadGrouping: ThreadGrouping;
  readonly onNewProject?: () => void;
  readonly onNewProjectChat?: (project: ProjectRecord) => void;
  readonly expandedHistoryProp?: ReadonlySet<string>;
  readonly setExpandedHistoryProp?: (
    update: (current: ReadonlySet<string>) => ReadonlySet<string>,
  ) => void;
  readonly collapsedWorkspaceIds: readonly string[];
  readonly linkedWorktreeByWorkspaceId: ReadonlyMap<string, WorktreeRecord>;
  readonly wsMenu: WorkspaceMenuState;
  readonly threadMenu: ThreadMenuState;
  readonly api: PiDesktopApi;
  readonly setSnapshot: Dispatch<SetStateAction<DesktopAppState | null>>;
  readonly updateSnapshot: (
    setSnapshot: Dispatch<SetStateAction<DesktopAppState | null>>,
    action: () => Promise<DesktopAppState>,
  ) => Promise<DesktopAppState>;
  readonly onNewThread: (workspaceId?: string) => void;
  readonly onSetActiveView: (view: AppView) => void;
  readonly onOpenSettings: (workspaceId?: string, section?: SettingsSection) => void;
  readonly onArchiveSession: (target: { workspaceId: string; sessionId: string }) => void;
  readonly onSelectSession: (target: { workspaceId: string; sessionId: string }) => void;
  readonly onSetSessionPinned: (
    target: { workspaceId: string; sessionId: string },
    pinned: boolean,
  ) => void;
  readonly onUnarchiveSession: (target: { workspaceId: string; sessionId: string }) => void;
  readonly threadShortcutOrderRef: MutableRefObject<readonly ThreadListEntry[] | null>;
}

const SIDEBAR_WIDTH_RANGE = { min: 200, max: 520 } as const;

function sidebarWidthBounds(_sidebar: HTMLElement, shell: HTMLElement): PaneWidthBounds {
  return {
    min: SIDEBAR_WIDTH_RANGE.min,
    max: Math.floor(Math.min(SIDEBAR_WIDTH_RANGE.max, shell.clientWidth * 0.45)),
  };
}

const IS_MAC = typeof navigator !== "undefined" && /Mac/i.test(navigator.userAgent);

interface ThreadShortcutBadge {
  readonly slot: number;
  readonly label: string;
}

const ThreadListContext = createContext<
  | {
      readonly shortcuts: ReadonlyMap<string, ThreadShortcutBadge> | undefined;
      readonly props: SidebarProps;
      readonly collapsed: ReadonlySet<string>;
      readonly toggle: (key: string) => void;
    }
  | undefined
>(undefined);

export function Sidebar(props: SidebarProps) {
  const { t } = useTranslation();
  const {
    activeView,
    selectedWorkspace,
    selectedSession,
    visibleWorkspaces,
    threadSidebarModel,
    threadGrouping,
    onNewProject,
    expandedHistoryProp,
    setExpandedHistoryProp,
    onNewProjectChat,
    collapsedWorkspaceIds,
    linkedWorktreeByWorkspaceId,
    wsMenu,
    threadMenu,
    api,
    setSnapshot,
    updateSnapshot,
    onNewThread,
    onSetActiveView,
    onOpenSettings,
    onArchiveSession,
    onSelectSession,
    onSetSessionPinned,
    onUnarchiveSession,
    threadShortcutOrderRef,
  } = props;

  const [sidebarWidth, setSidebarWidth, rememberSidebarWidth] = usePersistedPaneWidth(
    "pi-gui.sidebar-width",
    SIDEBAR_WIDTH_RANGE,
  );
  const sidebarWidthStyle: (CSSProperties & { "--sidebar-width": string }) | undefined =
    sidebarWidth === undefined ? undefined : { "--sidebar-width": `${sidebarWidth}px` };
  const [activeId, setActiveId] = useState<string | null>(null);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [threadQuery, setThreadQuery] = useState("");
  const [threadFilter, setThreadFilter] = useState<ThreadSearchFilter>("all");
  const threadSearchActive = threadQuery.trim().length > 0 || threadFilter !== "all";
  const threadSearchResults = useMemo(
    () => filterThreadSearchResults(threadSidebarModel, threadQuery, threadFilter),
    [threadSidebarModel, threadQuery, threadFilter],
  );
  const resetThreadSearch = () => {
    setThreadQuery("");
    setThreadFilter("all");
  };
  // Expansion lives in App so a Sidebar unmount (view switches) keeps groups open.
  const expandedHistory = expandedHistoryProp ?? new Set<string>();
  const setExpandedHistory = setExpandedHistoryProp ?? (() => {});
  const [collapsedThreads, setCollapsedThreads] = useState<ReadonlySet<string>>(() => new Set());
  const toggleThread = (key: string) =>
    setCollapsedThreads((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const commandHeld = useThreadShortcutHintsVisible(api.platform);
  const collapsedFolderIds = new Set(collapsedWorkspaceIds);
  const listMotionRef = useRef<HTMLDivElement>(null);
  const setFolderCollapsed = (workspaceId: string, collapsed: boolean) => {
    void updateSnapshot(setSnapshot, () => api.setWorkspaceCollapsed(workspaceId, collapsed)).catch(
      (error: unknown) => {
        console.error("[renderer] setWorkspaceCollapsed failed", error);
      },
    );
  };
  const shortcutOrder = visibleThreadShortcutOrder({
    grouping: threadGrouping,
    model: threadSidebarModel,
    expandedHistory,
    archivedOpen,
    collapsedWorkspaceIds,
    collapsedThreadKeys: collapsedThreads,
  });
  threadShortcutOrderRef.current = shortcutOrder;
  const shortcutByKey = commandHeld
    ? new Map(
        shortcutOrder.slice(0, THREAD_SHORTCUT_SLOT_COUNT).map((thread, index) => {
          const slot = index + 1;
          return [
            sessionThreadKey(thread),
            { slot, label: getDesktopShortcutLabel(api.platform, String(slot)) },
          ] as const;
        }),
      )
    : undefined;

  useEffect(() => {
    return () => {
      threadShortcutOrderRef.current = null;
    };
  }, [threadShortcutOrderRef]);

  // Rename can start from the header, Cmd-K or its shortcut, so reveal the
  // row that holds the rename field when it sits in a collapsed group.
  const renameSessionId = threadMenu.renameSessionId;
  useEffect(() => {
    if (!renameSessionId) return;
    const holds = (threads: readonly ThreadListEntry[]) =>
      flattenThreadTrees(threads).some((thread) => thread.session.id === renameSessionId);
    if (holds(threadSidebarModel.archivedThreads)) {
      setArchivedOpen(true);
      return;
    }
    const keys = [
      ...threadSidebarModel.recencySections
        .filter((section) => holds(section.threads))
        .map((section) => recencyHistoryExpansionKey(section.bucket)),
      ...threadSidebarModel.workspaceGroups
        .filter((group) => holds(group.threads))
        .map((group) => workspaceHistoryExpansionKey(group.workspace.id)),
    ];
    setExpandedHistory((current) =>
      keys.every((key) => current.has(key)) ? current : new Set([...current, ...keys]),
    );
    // A folded folder hides the rename field; open it so the input is reachable.
    // Time grouping shows no folder threads, so leave the folded set alone there.
    for (const group of threadGrouping === "workspace" ? threadSidebarModel.workspaceGroups : []) {
      if (holds(group.threads) && collapsedFolderIds.has(group.workspace.id)) {
        setFolderCollapsed(group.workspace.id, false);
      }
    }
    // Reveal once per rename; later list changes should not reopen groups.
  }, [renameSessionId]);

  // Reveal ancestors when another surface selects or renames a nested thread. It runs
  // once per target and ancestor path, so a parent the user collapses stays collapsed
  // through later state pushes; a path that changes (links arriving late) reveals again.
  const revealedPathRef = useRef<{ select?: string; rename?: string }>({});
  useEffect(() => {
    const entries = new Map(
      threadSidebarModel.recencyOrder.map((entry) => [sessionThreadKey(entry), entry]),
    );
    let entry = renameSessionId
      ? threadSidebarModel.recencyOrder.find((item) => item.session.id === renameSessionId)
      : entries.get(`${selectedWorkspace?.id}:${selectedSession?.id}`);
    const target = entry ? sessionThreadKey(entry) : "";
    const ancestors = new Set<string>();
    while (entry?.parentKey && !ancestors.has(entry.parentKey)) {
      ancestors.add(entry.parentKey);
      entry = entries.get(entry.parentKey);
    }
    // Rename and selection reveal separately: renaming the selected thread needs its row
    // mounted, and ending a rename must not reopen what the user collapsed since.
    const path = [target, ...ancestors].join("\n");
    const kind = renameSessionId ? "rename" : "select";
    // Each rename is its own reveal, even of the same thread.
    if (!renameSessionId) revealedPathRef.current = { select: revealedPathRef.current.select };
    if (revealedPathRef.current[kind] === path) return;
    revealedPathRef.current = { ...revealedPathRef.current, [kind]: path };
    setCollapsedThreads((current) => {
      if (![...ancestors].some((key) => current.has(key))) return current;
      return new Set([...current].filter((key) => !ancestors.has(key)));
    });
    // Selecting a chat inside a project opens that project's group, so the chat
    // the user just jumped to (or created) is visible.
    setExpandedHistory((current) => {
      const projectGroup = threadSidebarModel.projectGroups.find((group) =>
        group.threads.some((entry) => sessionThreadKey(entry) === target),
      );
      const key = projectGroup ? projectHistoryExpansionKey(projectGroup.project.id) : undefined;
      if (!key || current.has(key)) return current;
      return new Set([...current, key]);
    });
  }, [
    selectedWorkspace?.id,
    selectedSession?.id,
    renameSessionId,
    threadSidebarModel.recencyOrder,
  ]);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const pinnedSortableId = (thread: ThreadListEntry) => `pinned:${sessionThreadKey(thread)}`;
  const pinnedSessionKeyFromSortableId = (id: string) =>
    id.startsWith("pinned:") ? id.slice("pinned:".length) : id;
  const projectSortableId = (projectId: string) => `project:${projectId}`;
  const projectIdFromSortableId = (id: string) =>
    id.startsWith("project:") ? id.slice("project:".length) : id;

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

  // recencyOrder holds every unarchived thread, including children nested under another folder's parent.
  const folderHasThreads = (folderId: string) =>
    threadSidebarModel.recencyOrder.some((thread) => thread.folderId === folderId) ||
    threadSidebarModel.archivedThreads.some((thread) => thread.folderId === folderId);
  const projectPaths = new Set(
    threadSidebarModel.projectGroups.flatMap((group) =>
      group.project.folderPaths.map(normalizePath),
    ),
  );
  const projectFolderIds = new Set(
    threadSidebarModel.folders
      .filter((folder) => projectPaths.has(normalizePath(folder.path)))
      .map((folder) => folder.id),
  );
  const showFolderRow = (group: WorkspaceThreadGroup) =>
    threadGrouping === "workspace" ||
    (!folderHasThreads(group.workspace.id) &&
      !(
        threadGrouping === "projects" &&
        (projectFolderIds.has(group.workspace.id) ||
          Boolean(
            group.workspace.rootWorkspaceId &&
            projectFolderIds.has(group.workspace.rootWorkspaceId),
          ))
      ));
  const rootGroups = threadSidebarModel.workspaceGroups.filter(
    (group) => group.workspace.kind === "primary" && showFolderRow(group),
  );
  const orphanGroups = threadSidebarModel.workspaceGroups.filter(
    (group) => group.workspace.kind !== "primary" && showFolderRow(group),
  );
  const pinnedThreads = threadSidebarModel.pinnedThreads;
  const pinnedSortableIds = pinnedThreads.map(pinnedSortableId);
  const rootGroupIds = rootGroups.map((group) => group.workspace.id);
  const projectSortableIds = threadSidebarModel.projectGroups.map((group) =>
    projectSortableId(group.project.id),
  );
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
      applyOptimisticReorder("pinnedSessionOrder", newOrder, () =>
        api.reorderPinnedSessions(newOrder),
      );
      return;
    }

    const oldIndex = rootGroupIds.indexOf(String(active.id));
    const newIndex = rootGroupIds.indexOf(String(over.id));
    if (oldIndex === -1 || newIndex === -1 || oldIndex === newIndex) return;

    const newOrder = arrayMove(rootGroupIds, oldIndex, newIndex);
    applyOptimisticReorder("workspaceOrder", newOrder, () => api.reorderWorkspaces(newOrder));
  }

  /** Drag order of project groups; reordering a project carries all of its chats. */
  function handleProjectDragEnd(activeId: string, overId: string) {
    if (activeId === overId) return;
    const oldIndex = projectSortableIds.indexOf(activeId);
    const newIndex = projectSortableIds.indexOf(overId);
    if (oldIndex === -1 || newIndex === -1 || oldIndex === newIndex) return;
    const newOrder = arrayMove(projectSortableIds, oldIndex, newIndex).map(projectIdFromSortableId);
    applyOptimisticReorder("projectOrder", newOrder, () => api.reorderProjects(newOrder));
  }

  // Optimistically update local state to avoid snap-back animation, then reconcile with the
  // authoritative state the IPC call returns; on rejection, put back only the previous order.
  // Neither path may restore an older whole snapshot: pushes only carry the model catalog when
  // it changes, so an older snapshot would leave an old catalog in the window.
  function applyOptimisticReorder(
    field: "workspaceOrder" | "pinnedSessionOrder" | "projectOrder",
    order: readonly string[],
    commit: () => Promise<DesktopAppState>,
  ) {
    let previousOrder: readonly string[] | undefined;
    setSnapshot((prev) => {
      previousOrder = prev?.[field];
      return prev ? { ...prev, [field]: order } : prev;
    });
    void commit().then(
      (state) => applySnapshotIfNewer(setSnapshot, state),
      () =>
        setSnapshot((current) =>
          current && previousOrder && current[field] === order
            ? { ...current, [field]: previousOrder }
            : current,
        ),
    );
  }

  const activeFolder = activeId
    ? rootGroups.find((group) => group.workspace.id === activeId)?.workspace
    : undefined;
  const activePinnedThread = activeId?.startsWith("pinned:")
    ? pinnedThreads.find((thread) => pinnedSortableId(thread) === activeId)
    : undefined;

  function toggleHistoryExpanded(key: string) {
    setExpandedHistory((current) => {
      const next = new Set(current);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }

  return (
    <aside
      className="sidebar"
      id="primary-sidebar"
      style={sidebarWidthStyle}
      data-closing={props.closing || undefined}
      inert={props.closing}
      aria-hidden={props.closing}
    >
      <PaneResizeHandle
        className="sidebar__resize-handle"
        label={t("shell.sidebar.width")}
        controls="primary-sidebar"
        edge="right"
        bounds={sidebarWidthBounds}
        onResize={setSidebarWidth}
        onPreviewResize={(width, pane) => {
          pane.style.setProperty("--sidebar-width", `${width}px`);
          rememberSidebarWidth(width);
        }}
        onReset={() => setSidebarWidth(undefined)}
      />
      <div className="sidebar__top">
        <button
          className="sidebar__new"
          type="button"
          disabled={!selectedWorkspace}
          onClick={() => onNewThread()}
        >
          <PlusIcon />
          <span>{t("settings.shortcuts.newThread")}</span>
        </button>
      </div>

      <div className="sidebar__section" ref={listMotionRef}>
        <div className="section__head">
          <span>{t("settings.shortcuts.groupThreads")}</span>
          <div className="section__tools">
            <ThreadGroupingControl
              grouping={threadGrouping}
              onChange={(grouping) => {
                void updateSnapshot(setSnapshot, () => api.setThreadGrouping(grouping)).catch(
                  (error: unknown) => {
                    console.error("[renderer] setThreadGrouping failed", error);
                  },
                );
              }}
            />
            <button
              aria-label={t("shell.new.project")}
              className="icon-button"
              type="button"
              onClick={() => onNewProject?.()}
            >
              <PlusIcon />
            </button>
          </div>
        </div>

        {visibleWorkspaces.length > 0 ? (
          <div className="sidebar-search" data-testid="sidebar-thread-search">
            <div className="sidebar-search__field">
              <SearchIcon />
              <input
                aria-label={t("shell.threadSearch.label")}
                className="sidebar-search__input"
                placeholder={t("shell.threadSearch.placeholder")}
                spellCheck={false}
                type="search"
                value={threadQuery}
                onChange={(event) => setThreadQuery(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && threadQuery) {
                    event.preventDefault();
                    setThreadQuery("");
                  }
                }}
              />
              {threadQuery ? (
                <button
                  aria-label={t("shell.threadSearch.clear")}
                  className="icon-button sidebar-search__clear"
                  type="button"
                  onClick={() => setThreadQuery("")}
                >
                  <CloseIcon />
                </button>
              ) : null}
            </div>
            <div
              aria-label={t("shell.threadSearch.filters")}
              className="sidebar-search__filters"
              role="group"
            >
              {(["all", "active", "pinned"] as const).map((filter) => (
                <button
                  aria-pressed={threadFilter === filter}
                  className={`sidebar-search__filter${threadFilter === filter ? " sidebar-search__filter--active" : ""}`}
                  data-testid={`sidebar-filter-${filter}`}
                  key={filter}
                  type="button"
                  onClick={() => setThreadFilter(filter)}
                >
                  {t(
                    filter === "all"
                      ? "shell.threadSearch.filterAll"
                      : filter === "active"
                        ? "shell.threadSearch.filterActive"
                        : "shell.threadSearch.filterPinned",
                  )}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {visibleWorkspaces.length === 0 ? (
          <div className="empty-state" data-testid="empty-state">
            <FolderIcon />
            <h2>{t("shell.no.folders.yet")}</h2>
            <p>{t("shell.open.a.project.folder.to.start.building.a.workspace.and.session.list")}</p>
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
              {t("shell.open.first.folder")}
            </button>
          </div>
        ) : threadSearchActive ? (
          <div className="sidebar-search-results" data-testid="sidebar-thread-search-results">
            {threadSearchResults.length === 0 ? (
              <div
                className="empty-state empty-state--compact"
                data-testid="sidebar-thread-search-empty"
              >
                <SearchIcon />
                <h2>{t("shell.threadSearch.emptyTitle")}</h2>
                <p>{t("shell.threadSearch.emptyDescription")}</p>
                <button className="button button--ghost" type="button" onClick={resetThreadSearch}>
                  {t("shell.threadSearch.reset")}
                </button>
              </div>
            ) : (
              <>
                <div className="sidebar-search-results__count" role="status">
                  {t("shell.threadSearch.count", { count: String(threadSearchResults.length) })}
                </div>
                <div className="session-list">
                  {threadSearchResults.map((thread) => (
                    <HistoryThreadRow
                      key={`${thread.workspaceId}:${thread.session.id}`}
                      showContext
                      thread={thread}
                      selectedWorkspace={selectedWorkspace}
                      selectedSession={selectedSession}
                      threadMenu={threadMenu}
                      onArchiveSession={onArchiveSession}
                      onSelectSession={onSelectSession}
                      onSetSessionPinned={onSetSessionPinned}
                    />
                  ))}
                </div>
              </>
            )}
          </div>
        ) : (
          <DndContext
            sensors={sensors}
            collisionDetection={headerCollision}
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
          >
            <ThreadListContext.Provider
              value={{
                shortcuts: shortcutByKey,
                props,
                collapsed: collapsedThreads,
                toggle: toggleThread,
              }}
            >
              <div className="workspace-list" data-testid="workspace-list">
                <SortableContext items={rootGroupIds} strategy={verticalListSortingStrategy}>
                  {rootGroups.map((group) => (
                    <SortableWorkspaceFolder
                      key={group.workspace.id}
                      workspace={group.workspace}
                      threads={threadGrouping === "workspace" ? group.threads : undefined}
                      historyExpanded={expandedHistory.has(
                        workspaceHistoryExpansionKey(group.workspace.id),
                      )}
                      onToggleHistory={() =>
                        toggleHistoryExpanded(workspaceHistoryExpansionKey(group.workspace.id))
                      }
                      collapsed={collapsedFolderIds.has(group.workspace.id)}
                      onToggleCollapsed={() =>
                        setFolderCollapsed(
                          group.workspace.id,
                          !collapsedFolderIds.has(group.workspace.id),
                        )
                      }
                      canDrag={canDrag}
                      selectedWorkspace={selectedWorkspace}
                      selectedSession={selectedSession}
                      linkedWorktreeByWorkspaceId={linkedWorktreeByWorkspaceId}
                      wsMenu={wsMenu}
                      api={api}
                      threadMenu={threadMenu}
                      onNewThread={onNewThread}
                      onArchiveSession={onArchiveSession}
                      onSelectSession={onSelectSession}
                      onSetSessionPinned={onSetSessionPinned}
                    />
                  ))}
                </SortableContext>
                {orphanGroups.map((group) => (
                  <section
                    key={group.workspace.id}
                    className="workspace-group"
                    data-workspace-id={group.workspace.id}
                  >
                    <WorkspaceFolderContent
                      workspace={group.workspace}
                      threads={threadGrouping === "workspace" ? group.threads : undefined}
                      historyExpanded={expandedHistory.has(
                        workspaceHistoryExpansionKey(group.workspace.id),
                      )}
                      onToggleHistory={() =>
                        toggleHistoryExpanded(workspaceHistoryExpansionKey(group.workspace.id))
                      }
                      collapsed={collapsedFolderIds.has(group.workspace.id)}
                      onToggleCollapsed={() =>
                        setFolderCollapsed(
                          group.workspace.id,
                          !collapsedFolderIds.has(group.workspace.id),
                        )
                      }
                      canDrag={false}
                      selectedWorkspace={selectedWorkspace}
                      selectedSession={selectedSession}
                      linkedWorktreeByWorkspaceId={linkedWorktreeByWorkspaceId}
                      wsMenu={wsMenu}
                      api={api}
                      threadMenu={threadMenu}
                      onNewThread={onNewThread}
                      onArchiveSession={onArchiveSession}
                      onSelectSession={onSelectSession}
                      onSetSessionPinned={onSetSessionPinned}
                    />
                  </section>
                ))}
                {threadGrouping === "projects" ? (
                  <DndContext
                    sensors={sensors}
                    collisionDetection={closestCenter}
                    onDragEnd={(event) => {
                      if (event.over)
                        handleProjectDragEnd(String(event.active.id), String(event.over.id));
                    }}
                  >
                    <SortableContext
                      items={projectSortableIds}
                      strategy={verticalListSortingStrategy}
                    >
                      {threadSidebarModel.projectGroups.map((group) => (
                        <ProjectGroupsSection
                          api={api}
                          workspaces={visibleWorkspaces}
                          key={group.project.id}
                          project={group.project}
                          threads={group.threads}
                          draggable={threadSidebarModel.projectGroups.length > 1}
                          sortableId={projectSortableId(group.project.id)}
                          historyExpanded={expandedHistory.has(
                            projectHistoryExpansionKey(group.project.id),
                          )}
                          historyFullyExpanded={expandedHistory.has(
                            projectHistoryFullKey(group.project.id),
                          )}
                          onToggleHistory={() =>
                            toggleHistoryExpanded(projectHistoryExpansionKey(group.project.id))
                          }
                          onToggleHistoryFull={() =>
                            toggleHistoryExpanded(projectHistoryFullKey(group.project.id))
                          }
                          onNewChat={onNewProjectChat}
                          selectedWorkspace={selectedWorkspace}
                          selectedSession={selectedSession}
                          threadMenu={threadMenu}
                          onArchiveSession={onArchiveSession}
                          onSelectSession={onSelectSession}
                          onSetSessionPinned={onSetSessionPinned}
                        />
                      ))}
                    </SortableContext>
                  </DndContext>
                ) : null}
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
                {threadGrouping === "time"
                  ? threadSidebarModel.recencySections.map((section) => (
                      <RecencyThreadSectionView
                        key={section.bucket}
                        section={section}
                        historyExpanded={expandedHistory.has(
                          recencyHistoryExpansionKey(section.bucket),
                        )}
                        onToggleHistory={() =>
                          toggleHistoryExpanded(recencyHistoryExpansionKey(section.bucket))
                        }
                        selectedWorkspace={selectedWorkspace}
                        selectedSession={selectedSession}
                        threadMenu={threadMenu}
                        onArchiveSession={onArchiveSession}
                        onSelectSession={onSelectSession}
                        onSetSessionPinned={onSetSessionPinned}
                      />
                    ))
                  : null}
                {threadSidebarModel.archivedThreads.length > 0 ? (
                  <ArchivedThreadsSection
                    archivedThreads={threadSidebarModel.archivedThreads}
                    open={archivedOpen}
                    onToggle={() => setArchivedOpen((current) => !current)}
                    selectedWorkspace={selectedWorkspace}
                    selectedSession={selectedSession}
                    threadMenu={threadMenu}
                    onUnarchiveSession={onUnarchiveSession}
                    onSelectSession={onSelectSession}
                    onSetSessionPinned={onSetSessionPinned}
                  />
                ) : null}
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
                ) : activeFolder ? (
                  <div className="workspace-group workspace-group--overlay">
                    <WorkspaceFolderContent
                      workspace={activeFolder}
                      canDrag={false}
                      selectedWorkspace={selectedWorkspace}
                      linkedWorktreeByWorkspaceId={linkedWorktreeByWorkspaceId}
                      wsMenu={wsMenu}
                      api={api}
                    />
                  </div>
                ) : null}
              </DragOverlay>
            </ThreadListContext.Provider>
          </DndContext>
        )}
      </div>
      <div className="sidebar__footer">
        <McpStatus workspaceId={selectedWorkspace?.id} onOpenSettings={onOpenSettings} />
        <button
          className="sidebar__nav-item sidebar__settings"
          type="button"
          onClick={() =>
            onOpenSettings(selectedWorkspace?.rootWorkspaceId ?? selectedWorkspace?.id)
          }
        >
          <SettingsIcon />
          <span>{t("settings.title")}</span>
        </button>
      </div>
    </aside>
  );
}

/* ── Sortable workspace folder ─────────────────────────── */

interface WorkspaceFolderProps {
  readonly workspace: WorkspaceRecord;
  readonly threads?: readonly ThreadListEntry[];
  readonly historyExpanded?: boolean;
  readonly onToggleHistory?: () => void;
  readonly collapsed?: boolean;
  readonly onToggleCollapsed?: () => void;
  readonly canDrag: boolean;
  readonly selectedWorkspace: WorkspaceRecord | undefined;
  readonly selectedSession?: SessionRecord;
  readonly linkedWorktreeByWorkspaceId: ReadonlyMap<string, WorktreeRecord>;
  readonly wsMenu: WorkspaceMenuState;
  readonly api: PiDesktopApi;
  readonly threadMenu?: ThreadMenuState;
  readonly onNewThread?: (workspaceId: string) => void;
  readonly onArchiveSession?: (target: { workspaceId: string; sessionId: string }) => void;
  readonly onSelectSession?: (target: { workspaceId: string; sessionId: string }) => void;
  readonly onSetSessionPinned?: (
    target: { workspaceId: string; sessionId: string },
    pinned: boolean,
  ) => void;
}

function SortableWorkspaceFolder(props: WorkspaceFolderProps) {
  const { workspace, wsMenu } = props;
  const isRenaming = wsMenu.workspaceRenameId === workspace.id;
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: workspace.id,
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
      data-workspace-id={workspace.id}
    >
      <WorkspaceFolderContent
        {...props}
        dragHandleProps={props.canDrag && !isRenaming ? { attributes, listeners } : undefined}
      />
    </section>
  );
}

interface DragHandleProps {
  readonly attributes: DraggableAttributes;
  readonly listeners: DraggableSyntheticListeners;
}

function WorkspaceFolderContent(
  props: WorkspaceFolderProps & { readonly dragHandleProps?: DragHandleProps },
) {
  const { t } = useTranslation();
  const {
    workspace,
    threads,
    historyExpanded = false,
    onToggleHistory,
    collapsed = false,
    onToggleCollapsed,
    selectedWorkspace,
    selectedSession,
    linkedWorktreeByWorkspaceId,
    wsMenu,
    api,
    threadMenu,
    onNewThread,
    onArchiveSession,
    onSelectSession,
    onSetSessionPinned,
    dragHandleProps,
  } = props;
  // Folder grouping lists threads under each folder, so the row folds them
  // like Codex; with no threads to fold, the row just selects the folder.
  const toggleCollapsed = threads?.length ? onToggleCollapsed : undefined;
  const collapsible = toggleCollapsed !== undefined;
  const history = threads ? threadHistoryPreview(threads, historyExpanded) : undefined;

  const workspaceActive =
    workspace.id === selectedWorkspace?.id || workspace.id === selectedWorkspace?.rootWorkspaceId;
  const linkedWorktree = linkedWorktreeByWorkspaceId.get(workspace.id);

  return (
    <>
      <div className={`workspace-row ${workspaceActive ? "workspace-row--active" : ""}`}>
        <button
          className={`workspace-row__select ${dragHandleProps ? "workspace-row__select--draggable" : ""}`}
          onClick={() => {
            if (toggleCollapsed) toggleCollapsed();
            else wsMenu.selectWorkspace(workspace.id);
          }}
          type="button"
          {...(dragHandleProps
            ? { ...dragHandleProps.attributes, ...dragHandleProps.listeners }
            : {})}
          aria-expanded={collapsible ? !collapsed : undefined}
        >
          <span
            className="workspace-row__icon"
            aria-hidden="true"
            data-state={collapsible ? (collapsed ? "collapsed" : "expanded") : undefined}
          >
            <span className="workspace-row__icon-folder">
              <FolderIcon />
            </span>
            {collapsible ? (
              <span className="workspace-row__icon-chevron">
                <ChevronDownIcon />
              </span>
            ) : null}
          </span>
          <span className="workspace-row__name">{workspace.name}</span>
        </button>
        <span className="workspace-row__actions">
          {onNewThread ? (
            <button
              aria-label={`New thread in ${workspace.name}`}
              className="icon-button workspace-row__action-button"
              title={t("settings.shortcuts.newThread")}
              type="button"
              onClick={() => {
                // The new thread lands in this folder, so open it to keep the row in view.
                // Gate on folder grouping, not on toggleCollapsed: a folder saved as
                // folded may be empty now, and its new thread would land hidden.
                if (collapsed && threads) onToggleCollapsed?.();
                onNewThread(workspace.id);
              }}
            >
              <PlusIcon />
            </button>
          ) : null}
          <span
            className="workspace-row__menu-wrap"
            ref={wsMenu.workspaceMenuId === workspace.id ? wsMenu.workspaceMenuWrapRef : undefined}
          >
            <button
              aria-label={`Workspace actions for ${workspace.name}`}
              aria-haspopup="menu"
              className="icon-button workspace-row__menu-button"
              aria-expanded={wsMenu.workspaceMenuId === workspace.id}
              type="button"
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                wsMenu.openWorkspaceMenu(workspace.id);
              }}
            >
              …
            </button>
            {wsMenu.workspaceMenuId === workspace.id ? (
              <div className="workspace-menu">
                <button
                  className="workspace-menu__item"
                  type="button"
                  onClick={(event) =>
                    wsMenu.runWorkspaceMenuAction(event, () => {
                      void api.openWorkspaceInFinder(workspace.id).catch((error: unknown) => {
                        console.error("[renderer] openWorkspaceInFinder failed", error);
                      });
                    })
                  }
                >
                  {t("shell.open.folder")}
                </button>
                {linkedWorktree ? (
                  <button
                    className="workspace-menu__item workspace-menu__item--danger"
                    type="button"
                    onClick={(event) =>
                      wsMenu.runWorkspaceMenuAction(event, () =>
                        wsMenu.removeWorktree(
                          linkedWorktree.rootWorkspaceId || workspace.id,
                          linkedWorktree,
                        ),
                      )
                    }
                  >
                    {t("shell.remove.worktree")}
                  </button>
                ) : (
                  <button
                    className="workspace-menu__item"
                    type="button"
                    onClick={(event) =>
                      wsMenu.runWorkspaceMenuAction(event, () =>
                        wsMenu.createWorktree(workspace.id),
                      )
                    }
                  >
                    {t("shell.create.permanent.worktree")}
                  </button>
                )}
                <button
                  className="workspace-menu__item"
                  type="button"
                  onClick={(event) =>
                    wsMenu.runWorkspaceMenuAction(event, () => wsMenu.startRename(workspace))
                  }
                >
                  {t("shell.edit.name")}
                </button>
                <button
                  className="workspace-menu__item workspace-menu__item--danger"
                  type="button"
                  onClick={(event) =>
                    wsMenu.runWorkspaceMenuAction(event, () => wsMenu.removeWorkspace(workspace))
                  }
                >
                  {t("settings.common.remove")}
                </button>
              </div>
            ) : null}
          </span>
        </span>
      </div>
      {wsMenu.workspaceRenameId === workspace.id ? (
        <form
          className="workspace-rename"
          ref={wsMenu.workspaceRenamePanelRef}
          onSubmit={(event) => {
            event.preventDefault();
            wsMenu.submitRename(workspace);
          }}
        >
          <input
            aria-label={`Rename ${workspace.name}`}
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
              {t("settings.common.cancel")}
            </button>
            <button
              className="workspace-rename__button workspace-rename__button--primary"
              type="submit"
            >
              {t("shell.save")}
            </button>
          </div>
        </form>
      ) : null}
      {history && onSelectSession && onArchiveSession && onSetSessionPinned ? (
        <AnimatedDisclosure open={!collapsed}>
          <div className="session-list session-list--history">
            {history.visible.map((thread) => (
              <HistoryThreadRow
                key={`${thread.workspaceId}:${thread.session.id}`}
                thread={thread}
                selectedWorkspace={selectedWorkspace}
                selectedSession={selectedSession}
                threadMenu={threadMenu}
                onArchiveSession={onArchiveSession}
                onSelectSession={onSelectSession}
                onSetSessionPinned={onSetSessionPinned}
              />
            ))}
          </div>
          {history.overflow && onToggleHistory ? (
            <HistoryToggle
              expanded={historyExpanded}
              label={workspace.name}
              onToggle={onToggleHistory}
            />
          ) : null}
        </AnimatedDisclosure>
      ) : null}
    </>
  );
}

function RecencyThreadSectionView({
  section,
  historyExpanded,
  onToggleHistory,
  selectedWorkspace,
  selectedSession,
  threadMenu,
  onArchiveSession,
  onSelectSession,
  onSetSessionPinned,
}: {
  readonly section: RecencyThreadSection;
  readonly historyExpanded: boolean;
  readonly onToggleHistory: () => void;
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
  const label = t(
    section.bucket === "today"
      ? "shell.today"
      : section.bucket === "last-7-days"
        ? "shell.last.7.days"
        : section.bucket === "last-30-days"
          ? "shell.last.30.days"
          : "shell.older",
  );
  const history = threadHistoryPreview(section.threads, historyExpanded);
  return (
    <section
      className="recency-thread-group"
      aria-label={label}
      data-recency-bucket={section.bucket}
    >
      <div className="recency-thread-group__head">{label}</div>
      <div className="session-list session-list--history">
        {history.visible.map((thread) => (
          <HistoryThreadRow
            key={`${thread.workspaceId}:${thread.session.id}`}
            showContext
            thread={thread}
            selectedWorkspace={selectedWorkspace}
            selectedSession={selectedSession}
            threadMenu={threadMenu}
            onArchiveSession={onArchiveSession}
            onSelectSession={onSelectSession}
            onSetSessionPinned={onSetSessionPinned}
          />
        ))}
      </div>
      {history.overflow ? (
        <HistoryToggle expanded={historyExpanded} label={label} onToggle={onToggleHistory} />
      ) : null}
    </section>
  );
}

function HistoryThreadRow({
  thread,
  showContext = false,
  selectedWorkspace,
  selectedSession,
  threadMenu,
  onArchiveSession,
  onSelectSession,
  onSetSessionPinned,
}: {
  readonly thread: ThreadListEntry;
  readonly showContext?: boolean;
  readonly selectedWorkspace: WorkspaceRecord | undefined;
  readonly selectedSession: SessionRecord | undefined;
  readonly threadMenu: ThreadMenuState | undefined;
  readonly onArchiveSession: (target: { workspaceId: string; sessionId: string }) => void;
  readonly onSelectSession: (target: { workspaceId: string; sessionId: string }) => void;
  readonly onSetSessionPinned: (
    target: { workspaceId: string; sessionId: string },
    pinned: boolean,
  ) => void;
}) {
  const active =
    thread.workspaceId === selectedWorkspace?.id && thread.session.id === selectedSession?.id;
  return (
    <ThreadSessionRow
      active={active}
      showContext={showContext}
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
}

function HistoryToggle({
  expanded,
  label,
  onToggle,
}: {
  readonly expanded: boolean;
  readonly label: string;
  readonly onToggle: () => void;
}) {
  const { t } = useTranslation();
  const text = t(expanded ? "shell.show.less" : "shell.show.more");
  return (
    <button
      aria-expanded={expanded}
      aria-label={`${text} ${label}`}
      className="thread-history-toggle"
      type="button"
      onClick={onToggle}
    >
      {text}
    </button>
  );
}

function ThreadGroupingControl({
  grouping,
  onChange,
}: {
  readonly grouping: ThreadGrouping;
  readonly onChange: (grouping: ThreadGrouping) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [submenuOpen, setSubmenuOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({});
  const [submenuStyle, setSubmenuStyle] = useState<CSSProperties>({});
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const groupingRef = useRef<HTMLButtonElement | null>(null);
  const submenuRef = useRef<HTMLDivElement | null>(null);
  const submenuTimer = useRef<number | null>(null);
  const submenuPinned = useRef(false);

  const closeSubmenuSoon = () => {
    // An explicitly opened submenu stays available to mouse and keyboard users.
    if (submenuPinned.current) return;
    if (submenuTimer.current !== null) {
      window.clearTimeout(submenuTimer.current);
    }
    submenuTimer.current = window.setTimeout(() => {
      submenuTimer.current = null;
      setSubmenuOpen(false);
    }, 140);
  };

  const keepSubmenu = () => {
    if (submenuTimer.current !== null) {
      window.clearTimeout(submenuTimer.current);
      submenuTimer.current = null;
    }
    setSubmenuOpen(true);
  };

  const closeMenu = () => {
    submenuPinned.current = false;
    if (submenuTimer.current !== null) {
      window.clearTimeout(submenuTimer.current);
      submenuTimer.current = null;
    }
    setSubmenuOpen(false);
    setOpen(false);
  };

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        wrapRef.current?.contains(target) ||
        menuRef.current?.contains(target) ||
        submenuRef.current?.contains(target)
      ) {
        return;
      }
      closeMenu();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeMenu();
      }
    };
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  useEffect(
    () => () => {
      if (submenuTimer.current !== null) {
        window.clearTimeout(submenuTimer.current);
      }
    },
    [],
  );

  useLayoutEffect(() => {
    if (!open || !buttonRef.current) {
      return;
    }
    const rect = buttonRef.current.getBoundingClientRect();
    setMenuStyle({
      top: rect.bottom + 6,
      left: rect.right,
      right: "auto",
      width: "max-content",
      transform: "translateX(-100%)",
    });
  }, [open]);

  useLayoutEffect(() => {
    if (!submenuOpen || !groupingRef.current) {
      return;
    }
    const rect = groupingRef.current.getBoundingClientRect();
    const gap = 6;
    const width = submenuRef.current?.offsetWidth ?? 0;
    const openRight = rect.right + gap;
    const left =
      width > 0 && openRight + width > window.innerWidth - 8
        ? Math.max(8, rect.left - gap - width)
        : openRight;
    setSubmenuStyle({
      top: rect.top - 6,
      left,
      right: "auto",
      width: "max-content",
    });
  }, [submenuOpen]);

  return (
    <span className="shortcut-tooltip-wrap thread-grouping" ref={wrapRef}>
      <button
        ref={buttonRef}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={t("shell.customize.sidebar")}
        className="icon-button"
        type="button"
        onClick={() => {
          if (open) {
            closeMenu();
            return;
          }
          setOpen(true);
        }}
      >
        <CustomizeSidebarIcon />
      </button>
      {open ? null : (
        <span className="shortcut-tooltip" role="tooltip">
          {t("shell.customize.sidebar")}
        </span>
      )}
      {open
        ? createPortal(
            <div ref={menuRef}>
              <div
                aria-label={t("shell.customize.sidebar")}
                className="workspace-menu thread-grouping__menu"
                role="menu"
                style={menuStyle}
              >
                <button
                  ref={groupingRef}
                  aria-expanded={submenuOpen}
                  aria-haspopup="menu"
                  className={`workspace-menu__item${submenuOpen ? " thread-grouping__parent--open" : ""}`}
                  role="menuitem"
                  type="button"
                  onClick={() => {
                    submenuPinned.current = true;
                    keepSubmenu();
                  }}
                  onMouseEnter={keepSubmenu}
                  onMouseLeave={closeSubmenuSoon}
                >
                  <span>{t("shell.grouping")}</span>
                  <ChevronRightIcon />
                </button>
              </div>
              {submenuOpen ? (
                <div
                  ref={submenuRef}
                  aria-label={t("shell.grouping")}
                  className="workspace-menu thread-grouping__submenu"
                  role="menu"
                  style={submenuStyle}
                  onMouseEnter={keepSubmenu}
                  onMouseLeave={closeSubmenuSoon}
                >
                  {(
                    [
                      ["projects", "shell.projects"],
                      ["time", "shell.time"],
                      ["workspace", "settings.workspace.label"],
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      aria-checked={grouping === value}
                      className="workspace-menu__item thread-grouping__option"
                      role="menuitemradio"
                      type="button"
                      onClick={() => {
                        closeMenu();
                        if (value !== grouping) {
                          onChange(value);
                        }
                      }}
                    >
                      <span aria-hidden="true" className="thread-grouping__check">
                        {grouping === value ? <CheckIcon /> : null}
                      </span>
                      {t(label)}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </span>
  );
}

function ArchivedThreadsSection({
  archivedThreads,
  open,
  onToggle,
  selectedWorkspace,
  selectedSession,
  threadMenu,
  onUnarchiveSession,
  onSelectSession,
  onSetSessionPinned,
}: {
  readonly archivedThreads: readonly ThreadListEntry[];
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly selectedWorkspace: WorkspaceRecord | undefined;
  readonly selectedSession: SessionRecord | undefined;
  readonly threadMenu: ThreadMenuState;
  readonly onUnarchiveSession: (target: { workspaceId: string; sessionId: string }) => void;
  readonly onSelectSession: (target: { workspaceId: string; sessionId: string }) => void;
  readonly onSetSessionPinned: (
    target: { workspaceId: string; sessionId: string },
    pinned: boolean,
  ) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="archived-thread-group">
      <button
        aria-expanded={open}
        className="archived-thread-group__toggle"
        type="button"
        onClick={onToggle}
      >
        <span
          aria-hidden="true"
          className={`archived-thread-group__chevron ${open ? "archived-thread-group__chevron--open" : ""}`}
        >
          <ChevronDownIcon />
        </span>
        <span>{t("shell.archived")}</span>
        <span className="archived-thread-group__count">{archivedThreads.length}</span>
      </button>
      <AnimatedDisclosure open={open}>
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
                showContext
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
      </AnimatedDisclosure>
    </div>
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
    <section className="pinned-thread-group" aria-label={t("shell.pinned.threads")}>
      <div className="pinned-thread-group__head">
        <PinIcon filled />
        <span>{t("shell.pinned")}</span>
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

export const ThreadSessionRow = forwardRef<HTMLDivElement, ThreadSessionRowProps>(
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
    const { t } = useTranslation();
    const indicatorVariant = sessionIndicatorVariant(thread);
    const attentionState = thread.needsPermission
      ? "waiting"
      : indicatorVariant === "running"
        ? "working"
        : indicatorVariant;
    const attentionLabel =
      attentionState === "waiting"
        ? t("threads.status.waiting")
        : attentionState === "working"
          ? t("threads.status.working")
          : attentionState === "failed"
            ? t("threads.status.failed")
            : attentionState === "unseen"
              ? t("threads.status.unseen")
              : undefined;
    const tree = useContext(ThreadListContext);
    const threadKey = sessionThreadKey(thread);
    const children = thread.children ?? [];
    const childrenOpen = !tree?.collapsed.has(threadKey);
    const pinned = Boolean(thread.session.pinnedAt);
    const actionContext = showContext ? ` in ${thread.contextLabel}` : "";
    const shortcut = tree?.shortcuts?.get(sessionThreadKey(thread));
    const shortcutBadge = overlay ? undefined : shortcut;
    const menuOpen =
      !overlay &&
      threadMenu?.openMenu?.surface === "sidebar" &&
      threadMenu.openMenu.sessionId === thread.session.id;
    const classes = [
      "session-row",
      children.length > 0 && !overlay ? "session-row--parent" : "",
      active ? "session-row--active" : "",
      pinned ? "session-row--pinned" : "",
      dragging ? "session-row--dragging" : "",
      overlay ? "session-row--overlay" : "",
      shortcutBadge ? "session-row--shortcut" : "",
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
          data-sidebar-state={attentionState}
          data-session-pinned={pinned ? "true" : "false"}
          data-session-id={thread.session.id}
          data-parent-thread={thread.parentKey}
          data-thread-shortcut={shortcutBadge ? String(shortcutBadge.slot) : undefined}
          aria-keyshortcuts={
            shortcutBadge ? `${IS_MAC ? "Meta" : "Control"}+${shortcutBadge.slot}` : undefined
          }
          onClick={() => {
            if (!dragging) onSelect();
          }}
          onContextMenu={(event) => {
            if (!threadMenu || overlay) return;
            event.preventDefault();
            event.stopPropagation();
            threadMenu.openSidebarMenu(thread.session.id);
          }}
        >
          {children.length > 0 && !overlay ? (
            <button
              type="button"
              className="session-row__tree-toggle"
              aria-label={`${childrenOpen ? "Collapse" : "Expand"} children of ${thread.session.title}`}
              aria-expanded={childrenOpen}
              onClick={(event) => {
                event.stopPropagation();
                tree?.toggle(threadKey);
              }}
            >
              <ChevronDownIcon />
            </button>
          ) : null}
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
              {attentionState === "waiting" ? (
                <span className="session-row__status session-row__status--waiting session-row__status--running">
                  <StatusMark kind="permission" />
                </span>
              ) : null}
              {attentionState === "working" ? (
                <span className="session-row__status session-row__status--running">
                  <StatusMark kind="running" />
                </span>
              ) : null}
              {attentionState === "failed" ? (
                <span className="session-row__status session-row__status--failed">
                  <StatusMark kind="error" />
                </span>
              ) : null}
              {attentionState === "unseen" ? (
                <span className="session-row__status session-row__status--unseen" />
              ) : null}
            </span>
            <span className="session-row__body">
              <span className="session-row__title-line">
                <span className="session-row__title">{thread.session.title}</span>
              </span>
              <span className="session-row__meta">
                {attentionLabel ? (
                  <span className={`session-row__state session-row__state--${attentionState}`}>
                    {attentionLabel}
                  </span>
                ) : null}
                <span className="session-row__context">{thread.contextLabel}</span>
              </span>
            </span>
          </button>
          <span className="session-row__trailing">
            {thread.environment.kind === "worktree" ? (
              <span
                className="session-row__workspace-icon"
                aria-hidden="true"
                title={t("shell.worktree")}
              >
                <WorktreeIcon />
              </span>
            ) : null}
            {shortcutBadge ? (
              <span className="session-row__shortcut" aria-hidden="true">
                {shortcutBadge.label}
              </span>
            ) : (
              <span className="session-row__time">
                {formatRelativeTime(sessionLastInteractedAt(thread.session))}
              </span>
            )}
            <span className="session-row__action-cluster">
              {!archived ? (
                <button
                  aria-label={`${pinned ? "Unpin" : "Pin"} ${thread.session.title}${actionContext}`}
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
              <span className="shortcut-tooltip-wrap session-row__tooltip-wrap">
                <button
                  aria-label={`${archived ? "Restore" : "Archive"} ${thread.session.title}${actionContext}`}
                  className="icon-button session-row__action"
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    onAction();
                  }}
                >
                  {archived ? <RestoreIcon /> : <ArchiveIcon />}
                </button>
                {threadMenu && !overlay && !menuOpen ? (
                  <span className="shortcut-tooltip session-row__tooltip" role="tooltip">
                    <span>{t(archived ? "shell.restore.thread" : "shell.archive.thread")}</span>
                    {archived ? null : <kbd>{archiveThreadShortcut(threadMenu.platform)}</kbd>}
                  </span>
                ) : null}
              </span>
            </span>
            {threadMenu && menuOpen ? (
              <div className="session-row__menu-wrap" ref={threadMenu.menuWrapRef}>
                <ThreadActionsMenu
                  actions={threadMenu.actionsFor(thread)}
                  className="session-row__menu"
                  withinViewport
                  notice={
                    threadMenu.copyNotice?.sessionId === thread.session.id
                      ? threadMenu.copyNotice.text
                      : undefined
                  }
                />
              </div>
            ) : null}
          </span>
        </div>
        {!overlay && threadMenu?.rowError?.key === `${thread.workspaceId}:${thread.session.id}` ? (
          <div className="session-row__error" role="alert">
            {threadMenu.rowError.text}
          </div>
        ) : null}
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
              aria-label={`Rename thread ${thread.session.title}`}
              className="workspace-rename__input"
              // Mounts when a rename starts, including after the sidebar or a
              // collapsed group opens to reveal the row.
              autoFocus
              onFocus={(event) => event.currentTarget.select()}
              value={threadMenu.renameDraft}
              onChange={(event) => threadMenu.setRenameDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  threadMenu.cancelRename();
                }
              }}
            />
            {threadMenu.renameError ? (
              <p className="session-rename__error" role="alert">
                {threadMenu.renameError}
              </p>
            ) : null}
            <div className="workspace-rename__actions">
              <button
                className="workspace-rename__button"
                type="button"
                disabled={threadMenu.renameSaving}
                onClick={threadMenu.cancelRename}
              >
                {t("settings.common.cancel")}
              </button>
              <button
                className="workspace-rename__button workspace-rename__button--primary"
                type="submit"
                disabled={threadMenu.renameSaving}
              >
                {t(threadMenu.renameSaving ? "settings.models.ram.saving" : "shell.save")}
              </button>
            </div>
          </form>
        ) : null}
        {tree && !overlay && children.length > 0 ? (
          <AnimatedDisclosure open={childrenOpen}>
            <div
              className="session-tree__children"
              data-parent-session-id={thread.session.id}
              role="group"
              aria-label={`Children of ${thread.session.title}`}
            >
              {children.map((child) => (
                <HistoryThreadRow
                  key={sessionThreadKey(child)}
                  thread={child}
                  showContext={showContext}
                  selectedWorkspace={tree.props.selectedWorkspace}
                  selectedSession={tree.props.selectedSession}
                  threadMenu={tree.props.threadMenu}
                  onArchiveSession={tree.props.onArchiveSession}
                  onSelectSession={tree.props.onSelectSession}
                  onSetSessionPinned={tree.props.onSetSessionPinned}
                />
              ))}
            </div>
          </AnimatedDisclosure>
        ) : null}
      </>
    );
  },
);
