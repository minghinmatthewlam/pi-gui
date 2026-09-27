import type { PiDesktopApi } from "./ipc";

/** Where the folder comes from: a sidebar workspace, or a pi-history entry. */
export type FolderOpenSource =
  | { readonly kind: "workspace"; readonly workspaceId: string }
  | { readonly kind: "pi-project"; readonly folderPath: string };

/**
 * Opens a repository folder in an editor (or in the file manager).
 *
 * Renderer and preload ship together, but a hot-reloaded renderer can briefly
 * outrun them, so a missing bridge method is logged instead of thrown inside a
 * menu click handler — that would take the whole menu down with it.
 */
export function openFolderInTarget(
  api: PiDesktopApi | undefined,
  source: FolderOpenSource,
  editorId: string,
): void {
  if (!api) {
    return;
  }

  const target = source.kind === "workspace" ? source.workspaceId : source.folderPath;
  const invoke =
    source.kind === "workspace" ? api.openWorkspaceInEditor : api.openPiProjectInEditor;
  if (typeof invoke !== "function") {
    console.warn("[renderer] folder-open bridge is unavailable; restart the app");
    return;
  }
  // These preload methods are arrow functions, so they carry no `this` binding.
  void invoke(target, editorId).catch((error: unknown) => {
    console.error("[renderer] opening the folder failed", error);
  });
}
