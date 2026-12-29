import { expect, test } from "@playwright/test";
import type { SessionCatalogEntry, WorkspaceCatalogEntry } from "@pi-gui/catalogs";
import { sessionKey, type SessionRunOutcome } from "@pi-gui/session-driver";
import { buildWorkspaceRecords } from "../../electron/application/app-store-utils";

test("workspace records keep the last run outcome from the session state", () => {
  const workspace = {
    workspaceId: "workspace",
    displayName: "Workspace",
    path: "/workspace",
    lastOpenedAt: "2026-12-10T00:00:00.000Z",
  } as WorkspaceCatalogEntry;
  const session = {
    sessionRef: { workspaceId: "workspace", sessionId: "session" },
    workspaceId: "workspace",
    title: "Interrupted thread",
    updatedAt: "2026-12-10T00:00:00.000Z",
    status: "idle" as const,
    queuedMessages: [],
  } as SessionCatalogEntry;
  const lastRunOutcomeBySession = new Map<string, SessionRunOutcome>([
    [sessionKey(session.sessionRef), "incomplete"],
  ]);

  const records = buildWorkspaceRecords(
    [workspace],
    [],
    [session],
    new Map(),
    new Map(),
    new Map(),
    new Map(),
    new Map(),
    new Map(),
    lastRunOutcomeBySession,
    new Map([[sessionKey(session.sessionRef), "retrying" as const]]),
  );

  expect(records[0]?.sessions[0]?.lastRunOutcome).toBe("incomplete");
  expect(records[0]?.sessions[0]?.activityPhase).toBe("retrying");
});

test("workspace records keep the structured reconnect status from the session state", () => {
  const workspace = {
    workspaceId: "workspace",
    displayName: "Workspace",
    path: "/workspace",
    lastOpenedAt: "2026-12-10T00:00:00.000Z",
  } as WorkspaceCatalogEntry;
  const session = {
    sessionRef: { workspaceId: "workspace", sessionId: "session" },
    workspaceId: "workspace",
    title: "Reconnecting thread",
    updatedAt: "2026-12-10T00:00:00.000Z",
    status: "running" as const,
    queuedMessages: [],
  } as SessionCatalogEntry;
  const retry = {
    attempt: 2,
    maxAttempts: 5,
    delayMs: 2000,
    reason: "stream" as const,
    scheduledAt: "2026-12-10T00:00:00.000Z",
  };
  const records = buildWorkspaceRecords(
    [workspace],
    [],
    [session],
    new Map(),
    new Map(),
    new Map(),
    new Map(),
    new Map(),
    new Map(),
    new Map(),
    new Map(),
    new Map([[sessionKey(session.sessionRef), retry]]),
  );

  expect(records[0]?.sessions[0]?.retry).toEqual(retry);
});
