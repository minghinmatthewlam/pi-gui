import assert from "node:assert/strict";
import test from "node:test";
import { SessionSupervisor } from "../dist/session-supervisor.js";

function record(title: string, extra: Record<string, unknown> = {}) {
  return {
    title,
    listeners: new Set<unknown>(),
    pendingHostUiRequests: new Map<string, unknown>(),
    queuedMessages: [],
    closed: false,
    ...extra,
  };
}

await test("eviction keeps busy, visible and pending records while dropping idle ones", async () => {
  const supervisor = new SessionSupervisor() as unknown as {
    records: Map<string, ReturnType<typeof record>>;
    accessOrder: Map<string, number>;
    maxResidentSessions: number;
    evictIdleRecords(): Promise<void>;
    disposeRecordRuntimeSafely(record: ReturnType<typeof record>): Promise<void>;
  };
  const idle = record("idle");
  const busy = record("busy", { runningRunId: "run-1" });
  const visible = record("visible");
  visible.listeners.add(() => undefined);
  const pending = record("pending");
  pending.pendingHostUiRequests.set("dialog", {});
  const closed = record("closed", { closed: true });
  supervisor.records = new Map([
    ["idle", idle],
    ["busy", busy],
    ["visible", visible],
    ["pending", pending],
    ["closed", closed],
  ]);
  supervisor.accessOrder = new Map([
    ["idle", 1],
    ["busy", 2],
    ["visible", 3],
    ["pending", 4],
    ["closed", 5],
  ]);
  supervisor.maxResidentSessions = 2;
  const disposed: string[] = [];
  supervisor.disposeRecordRuntimeSafely = async (value: { title: string }) => {
    disposed.push(value.title);
  };

  await supervisor.evictIdleRecords();

  assert.deepEqual([...supervisor.records.keys()].sort(), ["busy", "pending", "visible"]);
  assert.deepEqual(disposed.sort(), ["idle"], "an already closed record is not disposed twice");
});
