import {
  createEmptyState,
  parseState,
  cloneWorkspaceEntry,
  cloneSessionEntry,
  entryWithoutStoppedReply,
  cloneWorktreeEntry,
  type CatalogFileState,
} from "./catalog-codec.js";
import { isMissingFileError } from "./file-errors.js";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { writeJsonFileAtomic } from "./atomic-write.js";
import type {
  SessionFileCatalogStorage,
  SessionCatalogEntry,
  SessionCatalogSnapshot,
  SessionRef,
  WorkspaceCatalogEntry,
  WorkspaceCatalogSnapshot,
  WorkspaceId,
  WorktreeCatalogEntry,
  WorktreeCatalogSnapshot,
  WorktreeId,
} from "../index.js";
import { sessionKey } from "@pi-gui/session-driver";

interface CatalogFileCoordinator {
  mutationQueue: Promise<void>;
  generation: number;
}

const coordinatorsByPath = new Map<string, CatalogFileCoordinator>();

export interface JsonCatalogStoreOptions {
  readonly catalogFilePath?: string;
}

export class JsonCatalogStore implements SessionFileCatalogStorage {
  private readonly filePath: string;
  private readonly coordinator: CatalogFileCoordinator;
  private state: CatalogFileState | undefined;
  private stateGeneration = -1;
  private loadPromise: Promise<CatalogFileState> | undefined;
  private loadGeneration = -1;

  constructor(options: JsonCatalogStoreOptions = {}) {
    this.filePath = options.catalogFilePath
      ? resolve(options.catalogFilePath)
      : defaultCatalogFilePath();
    this.coordinator = coordinatorForPath(this.filePath);
  }

  readonly workspaces = {
    listWorkspaces: async (): Promise<WorkspaceCatalogSnapshot> => {
      const state = await this.getState();
      return {
        workspaces: [...state.workspaces].sort(compareWorkspaceEntries).map(cloneWorkspaceEntry),
      };
    },
    getWorkspace: async (workspaceId: WorkspaceId): Promise<WorkspaceCatalogEntry | undefined> => {
      const state = await this.getState();
      const entry = state.workspaces.find((workspace) => workspace.workspaceId === workspaceId);
      return entry ? cloneWorkspaceEntry(entry) : undefined;
    },
    upsertWorkspace: async (entry: WorkspaceCatalogEntry): Promise<void> => {
      await this.mutateState((state) => {
        const index = state.workspaces.findIndex(
          (workspace) => workspace.workspaceId === entry.workspaceId,
        );
        const next = cloneWorkspaceEntry(entry);
        if (index >= 0) {
          state.workspaces[index] = next;
        } else {
          state.workspaces.push(next);
        }
      });
    },
    deleteWorkspace: async (workspaceId: WorkspaceId): Promise<void> => {
      await this.mutateState((state) => {
        state.workspaces = state.workspaces.filter(
          (workspace) => workspace.workspaceId !== workspaceId,
        );
        state.sessions = state.sessions.filter((session) => session.workspaceId !== workspaceId);
        state.worktrees = state.worktrees.filter(
          (worktree) => !(worktree.workspaceId === workspaceId && worktree.kind === "primary"),
        );
        for (const key of Object.keys(state.sessionFiles)) {
          if (key.startsWith(`${workspaceId}:`)) {
            delete state.sessionFiles[key];
          }
        }
        for (const key of Object.keys(state.stoppedReplies)) {
          if (key.startsWith(`${workspaceId}:`)) {
            delete state.stoppedReplies[key];
          }
        }
      });
    },
  };

  readonly worktrees = {
    listWorktrees: async (workspaceId?: WorkspaceId): Promise<WorktreeCatalogSnapshot> => {
      const state = await this.getState();
      return {
        worktrees: [...state.worktrees]
          .filter((entry) => (workspaceId ? entry.workspaceId === workspaceId : true))
          .sort(compareWorktreeEntries)
          .map(cloneWorktreeEntry),
      };
    },
    getWorktree: async (worktreeId: WorktreeId): Promise<WorktreeCatalogEntry | undefined> => {
      const state = await this.getState();
      const entry = state.worktrees.find((worktree) => worktree.worktreeId === worktreeId);
      return entry ? cloneWorktreeEntry(entry) : undefined;
    },
    upsertWorktree: async (entry: WorktreeCatalogEntry): Promise<void> => {
      await this.mutateState((state) => {
        const index = state.worktrees.findIndex(
          (worktree) => worktree.worktreeId === entry.worktreeId,
        );
        const next = cloneWorktreeEntry(entry);
        if (index >= 0) {
          state.worktrees[index] = next;
        } else {
          state.worktrees.push(next);
        }
      });
    },
    deleteWorktree: async (worktreeId: WorktreeId): Promise<void> => {
      await this.mutateState((state) => {
        state.worktrees = state.worktrees.filter((worktree) => worktree.worktreeId !== worktreeId);
      });
    },
    replaceWorkspaceWorktrees: async (
      workspaceId: WorkspaceId,
      entries: readonly WorktreeCatalogEntry[],
    ): Promise<void> => {
      await this.mutateState((state) => {
        const nextEntries = entries.map(cloneWorktreeEntry);
        const existingEntries = state.worktrees
          .filter((worktree) => worktree.workspaceId === workspaceId)
          .sort(compareWorktreeEntries);
        if (areWorktreeListsEqual(existingEntries, nextEntries)) {
          return false;
        }

        state.worktrees = [
          ...state.worktrees.filter((worktree) => worktree.workspaceId !== workspaceId),
          ...nextEntries,
        ];
      });
    },
  };

  readonly sessions = {
    listSessions: async (workspaceId?: WorkspaceId): Promise<SessionCatalogSnapshot> => {
      const state = await this.getState();
      const sessions = state.sessions
        .filter((entry) => (workspaceId ? entry.workspaceId === workspaceId : true))
        .sort(compareSessionEntries)
        .map((entry) => withStoppedReply(entry, state));
      return { sessions };
    },
    getSession: async (sessionRef: SessionRef): Promise<SessionCatalogEntry | undefined> => {
      const state = await this.getState();
      const entry = state.sessions.find(
        (session) => sessionKey(session.sessionRef) === sessionKey(sessionRef),
      );
      return entry ? withStoppedReply(entry, state) : undefined;
    },
    upsertSession: async (entry: SessionCatalogEntry): Promise<void> => {
      await this.mutateState((state) => {
        const index = state.sessions.findIndex(
          (session) => sessionKey(session.sessionRef) === sessionKey(entry.sessionRef),
        );
        // The driver persists a session on every agent event, mostly with nothing changed;
        // skipping those writes keeps fsyncs from delaying the events behind them.
        const next = entryWithoutStoppedReply(entry);
        if (index >= 0 && areSessionEntriesEqual(state.sessions[index]!, next)) {
          return false;
        }
        if (index >= 0) {
          state.sessions[index] = next;
        } else {
          state.sessions.push(next);
        }
      });
    },
    setStoppedReplyId: async (
      sessionRef: SessionRef,
      replyId: string | undefined,
    ): Promise<void> => {
      await this.mutateState((state) => {
        const key = sessionKey(sessionRef);
        if (state.stoppedReplies[key] === replyId) return false;
        if (replyId === undefined) delete state.stoppedReplies[key];
        else state.stoppedReplies[key] = replyId;
      });
    },
    archiveSessionUnlessStopped: async (
      sessionRef: SessionRef,
      archivedAt: string,
      newestReplyId: string | undefined,
    ): Promise<boolean> => {
      let archived = false;
      await this.mutateState((state) => {
        const key = sessionKey(sessionRef);
        const entry = state.sessions.find((session) => sessionKey(session.sessionRef) === key);
        const mark = state.stoppedReplies[key];
        if (!entry || (newestReplyId !== undefined && mark === newestReplyId)) return false;
        archived = true;
        if (entry.archivedAt === archivedAt) return false;
        entry.archivedAt = archivedAt;
      });
      return archived;
    },
    deleteSession: async (sessionRef: SessionRef): Promise<void> => {
      await this.mutateState((state) => {
        const key = sessionKey(sessionRef);
        state.sessions = state.sessions.filter((session) => sessionKey(session.sessionRef) !== key);
        delete state.sessionFiles[key];
        delete state.stoppedReplies[key];
      });
    },
  };

  async getSessionFile(sessionRef: SessionRef): Promise<string | undefined> {
    const state = await this.getState();
    return state.sessionFiles[sessionKey(sessionRef)];
  }

  async setSessionFile(sessionRef: SessionRef, sessionFile: string): Promise<void> {
    await this.mutateState((state) => {
      const key = sessionKey(sessionRef);
      if (state.sessionFiles[key] === sessionFile) return false;
      state.sessionFiles[key] = sessionFile;
    });
  }

  async deleteSessionFile(sessionRef: SessionRef): Promise<void> {
    await this.mutateState((state) => {
      delete state.sessionFiles[sessionKey(sessionRef)];
    });
  }

  async replaceWorkspaceSessions(
    workspaceId: WorkspaceId,
    entries: readonly SessionCatalogEntry[],
    sessionFiles: Readonly<Record<string, string>>,
  ): Promise<void> {
    await this.mutateState((state) => {
      // Marks stay in state.stoppedReplies: a sync never sets, clears, or drops them.
      // A workspace scan does not know the in-memory composer queue, so keep the
      // last persisted one instead of clearing it on every sync.
      const prior = new Map(
        state.sessions
          .filter((session) => session.workspaceId === workspaceId)
          .map((session) => [sessionKey(session.sessionRef), session.queuedMessages]),
      );
      const nextEntries = entries.map((entry) => {
        const next = entryWithoutStoppedReply(entry);
        const queued = entry.queuedMessages ?? prior.get(sessionKey(entry.sessionRef));
        return queued ? { ...next, queuedMessages: queued } : next;
      });
      const nextKeys = new Set(nextEntries.map((entry) => sessionKey(entry.sessionRef)));

      state.sessions = [
        ...state.sessions.filter((session) => session.workspaceId !== workspaceId),
        ...nextEntries,
      ];

      for (const key of Object.keys(state.sessionFiles)) {
        if (key.startsWith(`${workspaceId}:`) && !nextKeys.has(key)) {
          delete state.sessionFiles[key];
        }
      }

      for (const [key, filePath] of Object.entries(sessionFiles)) {
        state.sessionFiles[key] = filePath;
      }
    });
  }

  private async getState(): Promise<CatalogFileState> {
    const generation = this.coordinator.generation;
    if (this.state && this.stateGeneration === generation) {
      return this.state;
    }
    if (!this.loadPromise || this.loadGeneration !== generation) {
      this.loadPromise = this.loadState();
      this.loadGeneration = generation;
    }
    const loadPromise = this.loadPromise;
    try {
      const state = await loadPromise;
      if (this.loadPromise === loadPromise && this.coordinator.generation === generation) {
        this.cacheState(state, generation);
      }
      return state;
    } catch (error) {
      if (this.loadPromise === loadPromise) {
        this.clearStateCache();
      }
      throw error;
    }
  }

  private async loadState(): Promise<CatalogFileState> {
    try {
      const raw = await readFile(this.filePath, "utf8");
      return parseState(raw, this.filePath);
    } catch (error) {
      if (isMissingFileError(error)) {
        return createEmptyState();
      }
      throw error;
    }
  }

  private async mutateState(mutator: (state: CatalogFileState) => void | false): Promise<void> {
    const operation = this.coordinator.mutationQueue.then(async () => {
      this.clearStateCache();
      const nextState = await this.loadState();
      if (mutator(nextState) === false) {
        this.cacheState(nextState, this.coordinator.generation);
        return;
      }
      await writeJsonFileAtomic(this.filePath, nextState);
      this.coordinator.generation += 1;
      this.cacheState(nextState, this.coordinator.generation);
    });

    this.coordinator.mutationQueue = operation.then(
      () => undefined,
      () => undefined,
    );

    await operation;
  }

  private cacheState(state: CatalogFileState, generation: number): void {
    this.state = state;
    this.stateGeneration = generation;
    this.loadPromise = undefined;
    this.loadGeneration = -1;
  }

  private clearStateCache(): void {
    this.state = undefined;
    this.stateGeneration = -1;
    this.loadPromise = undefined;
    this.loadGeneration = -1;
  }
}

function coordinatorForPath(filePath: string): CatalogFileCoordinator {
  const existing = coordinatorsByPath.get(filePath);
  if (existing) {
    return existing;
  }
  const coordinator: CatalogFileCoordinator = {
    mutationQueue: Promise.resolve(),
    generation: 0,
  };
  coordinatorsByPath.set(filePath, coordinator);
  return coordinator;
}

function defaultCatalogFilePath(): string {
  return join(homedir(), ".pi-gui", "catalogs.json");
}

function compareWorkspaceEntries(
  left: WorkspaceCatalogEntry,
  right: WorkspaceCatalogEntry,
): number {
  if (left.pinned && !right.pinned) return -1;
  if (!left.pinned && right.pinned) return 1;
  if (left.sortOrder !== right.sortOrder) return left.sortOrder - right.sortOrder;
  return right.lastOpenedAt.localeCompare(left.lastOpenedAt);
}

function compareSessionEntries(left: SessionCatalogEntry, right: SessionCatalogEntry): number {
  const archiveRank = rankSessionArchiveState(left) - rankSessionArchiveState(right);
  if (archiveRank !== 0) return archiveRank;
  const statusRank = rankSessionStatus(left.status) - rankSessionStatus(right.status);
  if (statusRank !== 0) return statusRank;
  return right.updatedAt.localeCompare(left.updatedAt);
}

function compareWorktreeEntries(left: WorktreeCatalogEntry, right: WorktreeCatalogEntry): number {
  if (left.kind !== right.kind) {
    return left.kind === "primary" ? -1 : 1;
  }
  if (left.pinned && !right.pinned) return -1;
  if (!left.pinned && right.pinned) return 1;
  if (left.updatedAt !== right.updatedAt) return right.updatedAt.localeCompare(left.updatedAt);
  return left.displayName.localeCompare(right.displayName);
}

function areWorktreeListsEqual(
  left: readonly WorktreeCatalogEntry[],
  right: readonly WorktreeCatalogEntry[],
): boolean {
  if (left.length !== right.length) {
    return false;
  }

  const sortedRight = [...right].sort(compareWorktreeEntries);
  return left.every((entry, index) => areWorktreeEntriesEqual(entry, sortedRight[index]));
}

/** A copy of a stored entry with its stoppedReplyId, which is kept outside the entries. */
function withStoppedReply(
  entry: SessionCatalogEntry,
  state: CatalogFileState,
): SessionCatalogEntry {
  const next = cloneSessionEntry(entry);
  const replyId = state.stoppedReplies[sessionKey(entry.sessionRef)];
  if (replyId !== undefined) next.stoppedReplyId = replyId;
  return next;
}

function areSessionEntriesEqual(left: SessionCatalogEntry, right: SessionCatalogEntry): boolean {
  return (
    left.sessionRef.workspaceId === right.sessionRef.workspaceId &&
    left.sessionRef.sessionId === right.sessionRef.sessionId &&
    left.workspaceId === right.workspaceId &&
    left.title === right.title &&
    left.updatedAt === right.updatedAt &&
    left.archivedAt === right.archivedAt &&
    left.previewSnippet === right.previewSnippet &&
    left.sessionFilePath === right.sessionFilePath &&
    left.status === right.status &&
    JSON.stringify(left.queuedMessages ?? []) === JSON.stringify(right.queuedMessages ?? [])
  );
}

function areWorktreeEntriesEqual(
  left: WorktreeCatalogEntry,
  right: WorktreeCatalogEntry | undefined,
): boolean {
  if (!right) {
    return false;
  }

  return (
    left.worktreeId === right.worktreeId &&
    left.workspaceId === right.workspaceId &&
    left.path === right.path &&
    left.displayName === right.displayName &&
    left.kind === right.kind &&
    left.status === right.status &&
    left.branchName === right.branchName &&
    left.headSha === right.headSha &&
    left.pinned === right.pinned &&
    left.createdAt === right.createdAt &&
    left.updatedAt === right.updatedAt
  );
}

function rankSessionStatus(status: SessionCatalogEntry["status"]): number {
  if (status === "running") return 0;
  if (status === "idle") return 1;
  return 2;
}

function rankSessionArchiveState(session: SessionCatalogEntry): number {
  return session.archivedAt ? 1 : 0;
}
