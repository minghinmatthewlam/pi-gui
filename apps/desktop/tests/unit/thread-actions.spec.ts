import { expect, test } from "@playwright/test";
import type { SessionRecord } from "../../contracts/desktop-state";
import {
  buildThreadActions,
  type ThreadActionHandlers,
} from "../../src/features/threads/thread-actions";

function session(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id: "session-1",
    title: "Thread",
    updatedAt: "2026-09-23T00:00:00.000Z",
    preview: "",
    status: "idle",
    hasUnseenUpdate: false,
    ...overrides,
  };
}

function handlers(
  platform: NodeJS.Platform,
  scheduled = false,
): ThreadActionHandlers & { readonly calls: string[] } {
  const calls: string[] = [];
  const record = (name: string) => () => {
    calls.push(name);
  };
  return {
    calls,
    platform,
    hasScheduledTask: () => scheduled,
    startRename: record("rename"),
    setPinned: (_subject, pinned) => calls.push(`pin:${pinned}`),
    archive: record("archive"),
    restore: record("restore"),
    delete: record("delete"),
    markRead: record("mark-read"),
    openScheduledTask: record("scheduled"),
    copySessionId: record("copy"),
  };
}

function titles(actions: readonly { readonly title: string }[]): string[] {
  return actions.map((action) => action.title);
}

test("an open thread lists rename, pin, archive, scheduled task, copy and delete with shortcut hints", () => {
  const actions = buildThreadActions({ workspaceId: "ws", session: session() }, handlers("darwin"));
  expect(titles(actions)).toEqual([
    "Rename thread",
    "Pin thread",
    "Archive thread",
    "Add scheduled task…",
    "Copy session ID",
    "Delete thread…",
  ]);
  expect(actions.find((action) => action.id === "rename-thread")?.hint).toBe("⇧⌘R");
  expect(actions.find((action) => action.id === "archive-thread")?.hint).toBe("⇧⌘A");
  const linux = buildThreadActions({ workspaceId: "ws", session: session() }, handlers("linux"));
  expect(linux.find((action) => action.id === "archive-thread")?.hint).toBe("Ctrl+Shift+A");
});

test("state changes the list: pinned, unseen, scheduled and archived threads", () => {
  const recorder = handlers("linux", true);
  const actions = buildThreadActions(
    { workspaceId: "ws", session: session({ pinnedAt: "x", hasUnseenUpdate: true }) },
    recorder,
  );
  expect(titles(actions)).toEqual([
    "Rename thread",
    "Unpin thread",
    "Archive thread",
    "Mark as read",
    "Edit scheduled task…",
    "Copy session ID",
    "Delete thread…",
  ]);
  actions.find((action) => action.id === "pin-thread")?.run();
  expect(recorder.calls).toEqual(["pin:false"]);

  const archived = buildThreadActions(
    { workspaceId: "ws", session: session({ archivedAt: "x" }) },
    handlers("linux"),
  );
  expect(titles(archived)).toEqual([
    "Rename thread",
    "Restore thread",
    "Add scheduled task…",
    "Copy session ID",
    "Delete thread…",
  ]);
  expect(archived.some((action) => action.id === "archive-thread")).toBe(false);
});

test("delete is offered last for open and archived threads, marked as destructive", () => {
  for (const archivedAt of [undefined, "x"]) {
    const recorder = handlers("darwin");
    const actions = buildThreadActions(
      { workspaceId: "ws", session: session({ archivedAt }) },
      recorder,
    );
    const last = actions.at(-1);
    expect(last?.id).toBe("delete-thread");
    expect(last?.danger).toBe(true);
    expect(actions.filter((action) => action.danger).map((action) => action.id)).toEqual([
      "delete-thread",
    ]);
    last?.run();
    expect(recorder.calls).toEqual(["delete"]);
  }
});
