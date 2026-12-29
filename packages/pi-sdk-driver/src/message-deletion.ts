import type { SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";

const DELETED_MESSAGES = "pi-gui.deleted-messages.v1";

/** Display deletion is explicit native history metadata, independent of recovery context edits. */
export function deletedMessageIds(entries: readonly SessionEntry[]): Set<string> {
  const ids = new Set<string>();
  for (const entry of entries) {
    if (entry.type !== "custom" || entry.customType !== DELETED_MESSAGES) continue;
    const data = entry.data as { ids?: unknown } | null;
    if (data && Array.isArray(data.ids))
      for (const id of data.ids) if (typeof id === "string") ids.add(id);
  }
  return ids;
}

export function withoutDeletedMessages(entries: readonly SessionEntry[]): SessionEntry[] {
  const deleted = deletedMessageIds(entries);
  return entries.filter((entry) => !deleted.has(entry.id));
}

/** Removes a message and its following response/tool entries up to the next user message. */
export function deleteSavedMessage(manager: SessionManager, targetId: string): void {
  const branch = manager.getBranch();
  const start = branch.findIndex((entry) => entry.id === targetId);
  const target = branch[start];
  if (
    !target ||
    target.type !== "message" ||
    (target.message.role !== "user" && target.message.role !== "assistant") ||
    deletedMessageIds(branch).has(targetId)
  )
    throw new Error("This message is not available in the active branch.");
  if (
    branch
      .slice(start + 1)
      .some((entry) => entry.type === "compaction" || entry.type === "branch_summary")
  )
    throw new Error(
      "This message is included in a saved summary. Fork before it to remove it from context safely.",
    );
  const next = branch.findIndex(
    (entry, index) => index > start && entry.type === "message" && entry.message.role === "user",
  );
  const ids = branch
    .slice(start, next < 0 ? undefined : next)
    .filter(
      (entry) =>
        entry.type === "message" &&
        ["user", "assistant", "toolResult"].includes(entry.message.role),
    )
    .map((entry) => entry.id);
  for (const id of ids) manager.appendContextEdit(id, null);
  manager.appendCustomEntry(DELETED_MESSAGES, { ids });
}
