import { useTranslation } from "../../i18n";
import type { ProjectRecord } from "../../../contracts/projects";
import { useCallback, useRef, useState } from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { PiDesktopApi } from "../../../contracts/ipc";
import { ProjectActions } from "../projects/project-actions";
import { AnimatedDisclosure } from "../../ui/animated-disclosure";
import type { SessionRecord, WorkspaceRecord } from "../../../contracts/desktop-state";
import type { ThreadListEntry } from "./thread-groups";
import { ThreadSessionRow } from "./sidebar";
import type { ThreadMenuState } from "./hooks/use-thread-actions";
import { ChatIcon, ChevronDownIcon, FolderIcon, PlusIcon, PinIcon } from "../../ui/icons";
import {
  PROJECT_HISTORY_PREVIEW_LIMIT,
  countRunningThreads,
  projectHistoryExpansionKey,
  threadHistoryPreview,
} from "./thread-groups";
import { formatRelativeTime } from "../../lib/string-utils";
import { sessionLastInteractedAt } from "../../../contracts/thread-recency";

/**
 * One project's group in the sidebar "Projects" grouping: header with the
 * project name, newest-thread time, a "+" that starts another chat in the
 * project's primary folder, nested chat rows, "Show N more".
 */
export function ProjectGroupsSection({
  api,
  workspaces,
  project,
  threads,
  historyExpanded,
  historyFullyExpanded,
  onToggleHistory,
  onToggleHistoryFull,
  onNewChat,
  selectedWorkspace,
  selectedSession,
  threadMenu,
  onArchiveSession,
  onSelectSession,
  onSetSessionPinned,
  sortableId,
  draggable,
}: {
  readonly api: PiDesktopApi;
  readonly workspaces: readonly WorkspaceRecord[];
  readonly project: ProjectRecord;
  readonly threads: readonly ThreadListEntry[];
  readonly historyExpanded: boolean;
  readonly historyFullyExpanded: boolean;
  readonly onToggleHistory: () => void;
  readonly onToggleHistoryFull: () => void;
  readonly onNewChat?: (project: ProjectRecord) => void;
  readonly selectedWorkspace: WorkspaceRecord | undefined;
  readonly selectedSession: SessionRecord | undefined;
  readonly threadMenu: ThreadMenuState;
  readonly onArchiveSession: (target: { workspaceId: string; sessionId: string }) => void;
  readonly onSelectSession: (target: { workspaceId: string; sessionId: string }) => void;
  readonly onSetSessionPinned: (
    target: { workspaceId: string; sessionId: string },
    pinned: boolean,
  ) => void;
  /** Sortable id used by the Projects drag context (`project:<id>`). */
  readonly sortableId?: string;
  readonly draggable?: boolean;
}) {
  const { t } = useTranslation();
  const sortable = useSortable({ id: sortableId ?? project.id, disabled: !draggable });
  const style = {
    transform: CSS.Transform.toString(sortable.transform),
    transition: sortable.transition,
  };
  const [menuAnchor, setMenuAnchor] = useState<{ x: number; y: number } | null>(null);
  const headerRef = useRef<HTMLButtonElement>(null);
  const closeMenu = useCallback(() => setMenuAnchor(null), []);
  const restoreHeaderFocus = useCallback(() => headerRef.current?.focus(), []);
  // ZCode-style collapse: folded shows only the header; expanded shows up to the
  // preview limit with a "Show N more" expander for the rest.
  const preview = threadHistoryPreview(
    threads,
    historyFullyExpanded,
    PROJECT_HISTORY_PREVIEW_LIMIT,
  );
  const newest = threads[0]?.session;
  const runningCount = countRunningThreads(threads);
  return (
    <section
      className={`project-group${sortable.isDragging ? " project-group--dragging" : ""}`}
      data-project-id={project.id}
      ref={sortable.setNodeRef}
      style={style}
    >
      <div
        className="project-group__head"
        {...(draggable ? sortable.attributes : {})}
        {...(draggable ? sortable.listeners : {})}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setMenuAnchor({ x: event.clientX, y: event.clientY });
        }}
      >
        <button
          ref={headerRef}
          type="button"
          className="project-group__head-main"
          aria-expanded={historyExpanded}
          onClick={onToggleHistory}
          onKeyDown={(event) => {
            if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
              event.preventDefault();
              const bounds = event.currentTarget.getBoundingClientRect();
              setMenuAnchor({ x: bounds.left, y: bounds.bottom });
            }
          }}
        >
          <FolderIcon />
          <span className="project-group__name">{project.name}</span>
          {runningCount > 0 ? (
            <span
              className="project-group__running"
              data-testid="project-group-running-badge"
              title={`${runningCount} chat${runningCount === 1 ? "" : "s"} running`}
            >
              <span className="project-group__running-dot" aria-hidden="true" />
              {runningCount}
            </span>
          ) : null}
          {project.pinnedAt ? (
            <span className="project-group__pin" aria-label={t("shell.pinned.project")}>
              <PinIcon filled />
            </span>
          ) : null}
          {newest ? (
            <span className="project-group__time">
              {formatRelativeTime(sessionLastInteractedAt(newest))}
            </span>
          ) : null}
          <ChevronDownIcon />
        </button>
        <button
          type="button"
          className="project-group__new"
          aria-label={`New chat in ${project.name}`}
          title={t("shell.new.chat")}
          onClick={() => onNewChat?.(project)}
        >
          <PlusIcon />
        </button>
      </div>
      <ProjectActions
        project={project}
        api={api}
        workspaces={workspaces}
        anchor={menuAnchor}
        onClose={closeMenu}
        restoreFocus={restoreHeaderFocus}
      />
      <AnimatedDisclosure open={historyExpanded}>
        <ul className="project-group__threads">
          {threads.length === 0 ? (
            <li className="project-group__empty">
              <ChatIcon />
              <span>{t("shell.no.chats.yet")}</span>
              {onNewChat ? (
                <button
                  type="button"
                  className="button button--secondary"
                  onClick={() => onNewChat(project)}
                >
                  {t("shell.new.chat")}
                </button>
              ) : null}
            </li>
          ) : null}
          {preview.visible.map((thread) => (
            <li key={sessionThreadKeyLocal(thread)}>
              <ThreadSessionRow
                active={
                  thread.workspaceId === selectedWorkspace?.id &&
                  thread.session.id === selectedSession?.id
                }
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
            </li>
          ))}
          {preview.overflow ? (
            <li>
              <button type="button" className="project-group__more" onClick={onToggleHistoryFull}>
                {historyFullyExpanded
                  ? t("shell.show.less")
                  : t("shell.show.count.more", {
                      count: threads.length - PROJECT_HISTORY_PREVIEW_LIMIT,
                    })}
              </button>
            </li>
          ) : null}
        </ul>
      </AnimatedDisclosure>
    </section>
  );
}

function sessionThreadKeyLocal(thread: ThreadListEntry): string {
  return `${thread.workspaceId}:${thread.session.id}`;
}
