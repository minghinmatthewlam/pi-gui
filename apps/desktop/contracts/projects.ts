/** A named project grouping folders and their chats (ZCode-style). */
export interface ProjectRecord {
  readonly id: string;
  readonly name: string;
  /** folders[0] is the primary folder: new chats run there. */
  readonly folderPaths: readonly string[];
  readonly createdAt: string;
  readonly pinnedAt?: string;
}

export interface CreateProjectInput {
  readonly name?: string;
  readonly folderPaths: readonly string[];
}

export interface RenameProjectInput {
  readonly projectId: string;
  readonly name: string;
}

export interface SetProjectFoldersInput {
  readonly projectId: string;
  readonly folderPaths: readonly string[];
}

export type ProjectResult =
  | { readonly state: "available"; readonly project: ProjectRecord }
  | { readonly state: "unavailable"; readonly code: string; readonly message: string };

export function isProjectFolderList(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((entry) => typeof entry === "string" && entry.length > 0)
  );
}
