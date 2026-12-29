import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { ActivityHistoryStore } from "../../electron/platform/activity-history";

test("activity history is opt-in, bounded and cleared when disabled", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-activity-history-"));
  const file = join(dir, "activity-history.json");
  const store = new ActivityHistoryStore(file);
  await store.load();
  expect(store.snapshot()).toEqual({ enabled: false, entries: [] });

  await store.record({
    workspaceId: "workspace",
    sessionId: "session",
    title: "Ignored while disabled",
    outcome: "completed",
  });
  expect(store.snapshot().entries).toHaveLength(0);

  await store.setEnabled(true);
  await store.record({
    workspaceId: "workspace",
    sessionId: "session",
    title: "Recorded run",
    outcome: "completed",
    tokens: 1200,
  });
  expect(store.snapshot().entries[0]?.title).toBe("Recorded run");

  const reloaded = new ActivityHistoryStore(file);
  await reloaded.load();
  expect(reloaded.snapshot().enabled).toBe(true);
  expect(reloaded.snapshot().entries).toHaveLength(1);

  await reloaded.setEnabled(false);
  const cleared = new ActivityHistoryStore(file);
  await cleared.load();
  expect(cleared.snapshot()).toEqual({ enabled: false, entries: [] });
});

test("activity history prunes old entries and keeps the newest 500", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-activity-history-prune-"));
  const file = join(dir, "activity-history.json");
  const entries = Array.from({ length: 610 }, (_, index) => ({
    id: `entry-${index}`,
    at: new Date(Date.now() - (index < 5 ? 30 : 0) * 86_400_000).toISOString(),
    workspaceId: "workspace",
    sessionId: `session-${index}`,
    title: `Run ${index}`,
    outcome: "completed" as const,
  }));
  await writeFile(file, JSON.stringify({ enabled: true, entries }), "utf8");

  const store = new ActivityHistoryStore(file);
  await store.load();
  const snapshot = store.snapshot();
  expect(snapshot.entries).toHaveLength(500);
  expect(snapshot.entries.some((entry) => entry.id === "entry-0")).toBe(false);
  // Persisting trims the file too.
  await store.clear();
  const raw = JSON.parse(await readFile(file, "utf8")) as { entries: unknown[] };
  expect(raw.entries).toHaveLength(0);
});
