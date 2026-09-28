import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { DiscoveredPiProject } from "@pi-gui/session-driver/types";
import type { EditorDescriptor, PiDesktopApi } from "../ipc";
import { openFolderInTarget } from "../folder-open";
import { useDetectedEditors } from "./use-detected-editors";

interface OpenProjectMenu {
  readonly path: string;
  /** The row the menu was opened from, used as the popup anchor. */
  readonly anchor: HTMLElement;
}

export interface PiHistoryMenuState {
  readonly editors: readonly EditorDescriptor[] | undefined;
  /** Host platform, used to name the file manager in the last menu entry. */
  readonly platform: NodeJS.Platform;
  /** Re-probes installed editors, so one installed mid-session shows up. */
  readonly refreshEditors: () => void;
  /** True while a probe is in flight, so the menu can say so. */
  readonly probingEditors: boolean;
  /** Path of the history folder whose menu is open, if any. */
  readonly openProjectPath: string | null;
  /** Row the open menu hangs off; `null` until the first open. */
  readonly menuAnchor: HTMLElement | null;
  readonly panelRef: RefObject<HTMLDivElement | null>;
  readonly toggleProjectMenu: (project: DiscoveredPiProject, anchor: HTMLElement) => void;
  readonly openInEditor: (project: DiscoveredPiProject, editorId: string) => void;
}

/** Right-click menu for pi-history folders, rendered as a popup like the others. */
export function usePiHistoryMenu(api: PiDesktopApi): PiHistoryMenuState {
  const [openMenu, setOpenMenu] = useState<OpenProjectMenu | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const { editors, loadEditors, refreshEditors, probing } = useDetectedEditors(api);

  useEffect(() => {
    if (!openMenu) {
      return undefined;
    }
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }
      // The menu is portalled, so "inside" means the panel or the anchor row.
      if (panelRef.current?.contains(target) || openMenu.anchor.contains(target)) {
        return;
      }
      setOpenMenu(null);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpenMenu(null);
      }
    };
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [openMenu]);

  const toggleProjectMenu = useCallback(
    (project: DiscoveredPiProject, anchor: HTMLElement) => {
      loadEditors();
      setOpenMenu((current) =>
        current?.path === project.path ? null : { path: project.path, anchor },
      );
    },
    [loadEditors],
  );

  const openInEditor = useCallback(
    (project: DiscoveredPiProject, editorId: string) => {
      setOpenMenu(null);
      openFolderInTarget(api, { kind: "pi-project", folderPath: project.path }, editorId);
    },
    [api],
  );

  return {
    editors,
    platform: api.platform,
    refreshEditors,
    probingEditors: probing,
    openProjectPath: openMenu?.path ?? null,
    menuAnchor: openMenu?.anchor ?? null,
    panelRef,
    toggleProjectMenu,
    openInEditor,
  };
}
