import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ProjectRecord } from "../../contracts/projects";
import { isProjectFolderList } from "../../contracts/projects";

/**
 * Named projects grouping workspace folders. Stored in userData as JSON; the
 * catalog of chats stays untouched — projects only group folders, and chats
 * keep their workspace binding.
 */
export class ProjectStore {
  private projects: ProjectRecord[] = [];
  private loaded = false;
  private readonly filePath: string;

  constructor(userDataDir: string) {
    this.filePath = join(userDataDir, "projects.json");
  }

  async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = JSON.parse(await readFile(this.filePath, "utf8")) as unknown;
      const list = (raw as { projects?: unknown })?.projects;
      if (Array.isArray(list)) {
        this.projects = list.filter(isProjectRecord);
      }
    } catch {
      /* Missing or unreadable file: start empty. */
    }
  }

  all(): readonly ProjectRecord[] {
    return this.projects;
  }

  byId(id: string): ProjectRecord | undefined {
    return this.projects.find((project) => project.id === id);
  }

  /** The project whose folders contain the given workspace path, if any. */
  findByFolderPath(workspacePath: string): ProjectRecord | undefined {
    const normalized = normalizePath(workspacePath);
    return this.projects.find((project) =>
      project.folderPaths.some((folder) => normalizePath(folder) === normalized),
    );
  }

  async create(name: string, folderPaths: readonly string[]): Promise<ProjectRecord> {
    const project: ProjectRecord = {
      id: randomUUID(),
      name: name.trim() || defaultName(folderPaths[0] ?? ""),
      folderPaths: [...folderPaths],
      createdAt: new Date().toISOString(),
    };
    this.projects = [...this.projects, project];
    await this.persist();
    return project;
  }

  async rename(id: string, name: string): Promise<ProjectRecord | undefined> {
    const project = this.byId(id);
    if (!project) return undefined;
    const next: ProjectRecord = { ...project, name: name.trim() || project.name };
    this.projects = this.projects.map((entry) => (entry.id === id ? next : entry));
    await this.persist();
    return next;
  }

  async setFolders(id: string, folderPaths: readonly string[]): Promise<ProjectRecord | undefined> {
    const project = this.byId(id);
    if (!project || !isProjectFolderList(folderPaths)) return undefined;
    const next: ProjectRecord = { ...project, folderPaths: [...folderPaths] };
    this.projects = this.projects.map((entry) => (entry.id === id ? next : entry));
    await this.persist();
    return next;
  }

  async remove(id: string): Promise<void> {
    if (!this.byId(id)) return;
    this.projects = this.projects.filter((entry) => entry.id !== id);
    await this.persist();
  }

  async setPinned(id: string, pinned: boolean): Promise<void> {
    const project = this.byId(id);
    if (!project) throw new Error("Project not found.");
    const next = {
      ...project,
      pinnedAt: pinned ? (project.pinnedAt ?? new Date().toISOString()) : undefined,
    };
    this.projects = this.projects.map((entry) => (entry.id === id ? next : entry));
    await this.persist();
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const temp = `${this.filePath}.tmp`;
    await writeFile(temp, JSON.stringify({ projects: this.projects }, null, 2), "utf8");
    await rename(temp, this.filePath);
  }
}

function defaultName(folderPath: string): string {
  // Basename of the original path (case preserved); normalization is for matching only.
  const parts = folderPath.replaceAll("\\", "/").split("/").filter(Boolean);
  return parts[parts.length - 1] || "New project";
}

function normalizePath(path: string): string {
  return path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
}

function isProjectRecord(value: unknown): value is ProjectRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === "string" &&
    typeof record.name === "string" &&
    isProjectFolderList(record.folderPaths) &&
    typeof record.createdAt === "string" &&
    (record.pinnedAt === undefined || typeof record.pinnedAt === "string")
  );
}
