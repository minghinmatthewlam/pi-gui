import type { PiDesktopApi } from "../../contracts/ipc";
import type { ProjectRecord } from "../../contracts/projects";

export function reportProjectNavigationError(error: unknown): void {
  console.error("[renderer] project navigation failed", error);
}

export function createProjectNavigation(api: PiDesktopApi | undefined) {
  const pending = new Map<string, Promise<void>>();
  // "+ New chat" on a project header: ensure the primary folder's workspace
  // exists, create the session there and select it.
  const createProjectChat = async (project: ProjectRecord): Promise<void> => {
    if (!api) return;
    const folder = project.folderPaths[0] ?? "";
    if (!folder) return;
    const normalize = (p: string) =>
      p
        .replaceAll("\\", "/")
        .replace(/[\\/]+$/, "")
        .toLowerCase();
    let snap = await api.getState();
    let workspace = snap.workspaces.find((w) => normalize(w.path) === normalize(folder));
    if (!workspace) {
      snap = await api.addWorkspacePath(folder);
      workspace = snap.workspaces.find((w) => normalize(w.path) === normalize(folder));
    }
    if (!workspace) return;
    const knownIds = new Set(
      snap.workspaces.find((w) => w.id === workspace!.id)?.sessions.map((s) => s.id) ?? [],
    );
    const created = await api.createSession({ workspaceId: workspace.id });
    const next = created.workspaces.find((w) => w.id === workspace!.id);
    // Sessions sort newest-first; pick the one this call actually added.
    const session = next?.sessions.find((s) => !knownIds.has(s.id)) ?? next?.sessions[0];
    if (session) {
      await api.selectSession({ workspaceId: workspace.id, sessionId: session.id });
    }
    await api.setActiveView("threads");
  };
  const openCreatedProject = async (folderPath: string): Promise<void> => {
    if (!api) return;
    const snap = await api.getState();
    const normalize = (p: string) => p.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
    const ws = snap.workspaces.find((w) => normalize(w.path) === normalize(folderPath));
    if (ws) await api.selectWorkspace(ws.id);
  };
  const openProjectChat = (project: ProjectRecord): Promise<void> => {
    const existing = pending.get(project.id);
    if (existing) return existing;
    const work = createProjectChat(project).finally(() => pending.delete(project.id));
    pending.set(project.id, work);
    return work;
  };
  return { openProjectChat, openCreatedProject };
}
