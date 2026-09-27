import { readdir, readFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import type {
  DiscoveredPiProject,
  DiscoverPiProjectsResult,
} from "@pi-gui/session-driver/types";

/** The subset of pi's session listing that project discovery needs. */
export interface PiSessionListing {
  readonly cwd: string;
  readonly modified: Date;
}

/** A directory recorded by the optional `pi-workspace-history` extension. */
export interface PiWorkspaceHistoryEntry {
  readonly path: string;
  readonly lastUsedAt: string | undefined;
}

interface AccumulatedProject {
  path: string;
  sessionCount: number;
  lastUsedAt: string | undefined;
}

/**
 * Windows and macOS treat the same folder as one project whatever the casing pi
 * happened to record, so keys collapse there while Linux stays exact.
 */
const CASE_INSENSITIVE_PATHS = process.platform === "win32" || process.platform === "darwin";

/** Stable "same project folder" key, for de-duplication and known-workspace lookups. */
export function normalizeProjectKey(path: string): string {
  const withoutTrailingSeparators = path.trim().replace(/[\\/]+$/, "");
  const resolved = resolve(withoutTrailingSeparators);
  return CASE_INSENSITIVE_PATHS ? resolved.toLowerCase() : resolved;
}

/**
 * Fold pi's session listings and the optional workspace-history index into one
 * de-duplicated project list. Directories only known to the history extension are
 * kept with a zero session count so they still show up in the sidebar.
 */
export function aggregateDiscoveredProjects(
  sessions: readonly PiSessionListing[],
  history: readonly PiWorkspaceHistoryEntry[] = [],
): DiscoverPiProjectsResult {
  const byKey = new Map<string, AccumulatedProject>();

  for (const session of sessions) {
    const path = session.cwd.trim();
    if (!path) {
      continue;
    }
    const lastUsedAt = toIsoTimestamp(session.modified);
    const key = normalizeProjectKey(path);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { path, sessionCount: 1, lastUsedAt });
      continue;
    }
    existing.sessionCount += 1;
    if (lastUsedAt && lastUsedAt > (existing.lastUsedAt ?? "")) {
      existing.lastUsedAt = lastUsedAt;
    }
  }

  for (const entry of history) {
    const path = entry.path.trim();
    if (!path) {
      continue;
    }
    const key = normalizeProjectKey(path);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { path, sessionCount: 0, lastUsedAt: entry.lastUsedAt });
      continue;
    }
    if (entry.lastUsedAt && entry.lastUsedAt > (existing.lastUsedAt ?? "")) {
      existing.lastUsedAt = entry.lastUsedAt;
    }
  }

  const projects = [...byKey.values()].map((entry) => ({
    path: entry.path,
    name: basename(entry.path) || entry.path,
    sessionCount: entry.sessionCount,
    lastUsedAt: entry.lastUsedAt,
  }));
  projects.sort(compareDiscoveredProjects);

  return { projects, scannedAt: new Date().toISOString() };
}

/**
 * Read the `meta.json` files written by the optional `pi-workspace-history`
 * extension. The extension is third-party, so every entry is optional: a missing
 * directory or a malformed file yields no projects instead of an error.
 */
export async function readWorkspaceHistoryProjects(
  agentDir: string,
): Promise<readonly PiWorkspaceHistoryEntry[]> {
  const root = join(agentDir, "state", "workspace-history", "workspaces");
  const entries = await readDirectory(root);
  const projects: PiWorkspaceHistoryEntry[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const meta = await readJsonFile(join(root, entry.name, "meta.json"));
    if (!meta || typeof meta !== "object") {
      continue;
    }

    const record = meta as { cwd?: unknown; lastUsedAt?: unknown; createdAt?: unknown };
    const path = typeof record.cwd === "string" ? record.cwd.trim() : "";
    if (!path) {
      continue;
    }
    projects.push({ path, lastUsedAt: firstIsoTimestamp(record.lastUsedAt, record.createdAt) });
  }

  return projects;
}

function compareDiscoveredProjects(left: DiscoveredPiProject, right: DiscoveredPiProject): number {
  const leftTime = left.lastUsedAt ?? "";
  const rightTime = right.lastUsedAt ?? "";
  if (leftTime !== rightTime) {
    return rightTime.localeCompare(leftTime);
  }
  return left.path.localeCompare(right.path);
}

function toIsoTimestamp(value: Date): string | undefined {
  const time = value instanceof Date ? value.getTime() : Number.NaN;
  return Number.isNaN(time) ? undefined : new Date(time).toISOString();
}

function firstIsoTimestamp(...candidates: readonly unknown[]): string | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate;
    }
  }
  return undefined;
}

async function readDirectory(path: string) {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch {
    return [];
  }
}

async function readJsonFile(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch {
    return undefined;
  }
}
