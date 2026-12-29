import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { dismissMenu } from "../../ui/overlay-motion";
import { useTranslation } from "../../i18n";
import type { SessionRecord } from "../../../contracts/desktop-state";
import { formatShortcut } from "../../../contracts/ipc";
import {
  ArchiveIcon,
  CheckIcon,
  TrashIcon,
  CopyIcon,
  PencilIcon,
  PinIcon,
  RestoreIcon,
} from "../../ui/icons";

/**
 * The one list of things a thread can do. The thread header menu, the sidebar
 * row's right-click menu and the command palette all render this list, so they
 * cannot drift apart.
 */
export type ThreadActionId =
  | "rename-thread"
  | "pin-thread"
  | "delete-chat"
  | "archive-thread"
  | "restore-thread"
  | "mark-read"
  | "copy-session-id";

export interface ThreadAction {
  readonly id: ThreadActionId;
  readonly title: string;
  readonly icon: ReactNode;
  readonly hint?: string;
  readonly run: () => void;
}

/** The thread an action applies to. Sidebar entries and the open thread both fit. */
export interface ThreadActionSubject {
  readonly workspaceId: string;
  readonly session: SessionRecord;
}

export interface ThreadActionHandlers {
  readonly platform: NodeJS.Platform;
  readonly startRename: (subject: ThreadActionSubject) => void;
  readonly setPinned: (subject: ThreadActionSubject, pinned: boolean) => void;
  readonly trash: (subject: ThreadActionSubject) => void;
  readonly archive: (subject: ThreadActionSubject) => void;
  readonly restore: (subject: ThreadActionSubject) => void;
  readonly markRead: (subject: ThreadActionSubject) => void;
  readonly copySessionId: (subject: ThreadActionSubject) => void;
}

export function renameThreadShortcut(platform: NodeJS.Platform): string {
  return formatShortcut(platform, "R", { shift: true });
}

export function archiveThreadShortcut(platform: NodeJS.Platform): string {
  return formatShortcut(platform, "A", { shift: true });
}

export function buildThreadActions(
  subject: ThreadActionSubject,
  handlers: ThreadActionHandlers,
): readonly ThreadAction[] {
  const { session } = subject;
  const archived = Boolean(session.archivedAt);
  const pinned = Boolean(session.pinnedAt);
  const actions: ThreadAction[] = [
    {
      id: "rename-thread",
      title: "Rename thread",
      icon: <PencilIcon />,
      hint: renameThreadShortcut(handlers.platform),
      run: () => handlers.startRename(subject),
    },
  ];
  if (archived) {
    actions.push({
      id: "restore-thread",
      title: "Restore thread",
      icon: <RestoreIcon />,
      run: () => handlers.restore(subject),
    });
  } else {
    actions.push(
      {
        id: "pin-thread",
        title: pinned ? "Unpin thread" : "Pin thread",
        icon: <PinIcon filled={pinned} />,
        run: () => handlers.setPinned(subject, !pinned),
      },
      {
        id: "archive-thread",
        title: "Archive thread",
        icon: <ArchiveIcon />,
        hint: archiveThreadShortcut(handlers.platform),
        run: () => handlers.archive(subject),
      },
    );
  }
  if (session.hasUnseenUpdate) {
    actions.push({
      id: "mark-read",
      title: "Mark as read",
      icon: <CheckIcon />,
      run: () => handlers.markRead(subject),
    });
  }
  actions.push({
    id: "copy-session-id",
    title: "Copy session ID",
    icon: <CopyIcon />,
    run: () => handlers.copySessionId(subject),
  });
  if (session.status !== "running") {
    actions.push({
      id: "delete-chat",
      title: "Delete chat…",
      icon: <TrashIcon />,
      run: () => handlers.trash(subject),
    });
  }
  return actions;
}

interface ThreadActionsMenuProps {
  readonly actions: readonly ThreadAction[];
  readonly className: string;
  /** Transient confirmation shown on the copy item while the menu stays open. */
  readonly notice?: string;
  readonly withinViewport?: boolean;
}

export function ThreadActionsMenu({
  actions,
  className,
  notice,
  withinViewport = false,
}: ThreadActionsMenuProps) {
  const { t } = useTranslation();
  const anchorRef = useRef<HTMLSpanElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!withinViewport) return;
    const position = () => {
      const anchor = anchorRef.current?.getBoundingClientRect();
      const menu = menuRef.current;
      if (!anchor || !menu) return;
      const { width, height } = menu.getBoundingClientRect();
      const margin = 8;
      const left = Math.max(
        margin,
        Math.min(anchor.right - width + 6, window.innerWidth - width - margin),
      );
      const below = anchor.bottom + 4;
      const top = Math.max(
        margin,
        Math.min(
          below + height <= window.innerHeight - margin ? below : anchor.top - height - 4,
          window.innerHeight - height - margin,
        ),
      );
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
    };
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [withinViewport, actions, notice]);
  const menu = (
    <div
      ref={menuRef}
      className={`workspace-menu ${className}`}
      role="menu"
      style={
        withinViewport
          ? {
              position: "fixed",
              right: "auto",
              left: 8,
              top: 8,
              width: "max-content",
              maxWidth: "calc(100vw - 16px)",
              maxHeight: "calc(100vh - 16px)",
              overflow: "auto",
              zIndex: 250,
            }
          : undefined
      }
      onMouseDown={withinViewport ? (event) => event.stopPropagation() : undefined}
    >
      {actions.map((action) => (
        <button
          key={action.id}
          className={`workspace-menu__item${action.id === "delete-chat" ? " workspace-menu__item--danger" : ""}`}
          data-thread-action={action.id}
          role="menuitem"
          type="button"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (action.id === "copy-session-id") action.run();
            else dismissMenu(menuRef.current, action.run);
          }}
        >
          <span className="workspace-menu__label">
            <span className="workspace-menu__icon">
              {action.id === "copy-session-id" && notice === t("copy.copied") ? (
                <CheckIcon />
              ) : (
                action.icon
              )}
            </span>
            <span>{action.id === "copy-session-id" && notice ? notice : action.title}</span>
          </span>
          {action.hint ? (
            <span className="workspace-menu__shortcut" aria-hidden="true">
              {action.hint}
            </span>
          ) : null}
        </button>
      ))}
    </div>
  );
  return withinViewport ? (
    <>
      <span ref={anchorRef} style={{ display: "block" }} />
      {createPortal(menu, document.body)}
    </>
  ) : (
    menu
  );
}
