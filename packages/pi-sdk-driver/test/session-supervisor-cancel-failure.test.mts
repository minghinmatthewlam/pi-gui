import assert from "node:assert/strict";
import test from "node:test";
import { sessionKey } from "@pi-gui/session-driver";
import { SessionSupervisor } from "../dist/index.js";

await test("a failed abort keeps the run state, queue and a visible error card", async () => {
  let cleared = false;
  let appended: { type: string; data: { title?: string; tone?: string } } | undefined;
  const record = {
    ref: { workspaceId: "workspace", sessionId: "session" },
    workspace: { workspaceId: "workspace", path: "/synthetic/workspace", name: "Workspace" },
    title: "Stop failure",
    status: "running",
    runState: "running",
    updatedAt: new Date().toISOString(),
    runningRunId: "run",
    cancellationRequested: false,
    stopBeforeSettle: true,
    abortOnRunStart: true,
    preview: "",
    queuedMessages: [{ id: "queued-1" }],
    session: {
      isStreaming: true,
      messages: [],
      abort: async () => {
        throw new Error("runtime refused to abort");
      },
      clearQueue: () => {
        cleared = true;
      },
      sessionManager: {
        getBranch: () => [],
        appendCustomEntry: (type: string, data: { title?: string; tone?: string }) => {
          appended = { type, data };
          return "entry-1";
        },
      },
    },
  };
  const supervisor = new SessionSupervisor() as unknown as {
    records: Map<string, typeof record>;
    cancelCurrentRun(ref: typeof record.ref): Promise<void>;
    persistSnapshot(record: typeof record): Promise<void>;
    emit(record: typeof record, event: unknown): Promise<void>;
    queueDriverEvents(record: typeof record, events: unknown[]): void;
  };
  supervisor.records = new Map([[sessionKey(record.ref), record]]);
  let persisted = 0;
  let emitted = 0;
  const events: { type?: string }[] = [];
  supervisor.persistSnapshot = async () => {
    persisted += 1;
  };
  supervisor.emit = async () => {
    emitted += 1;
  };
  supervisor.queueDriverEvents = (_record, next) => {
    events.push(...(next as { type?: string }[]));
  };

  await assert.rejects(supervisor.cancelCurrentRun(record.ref), /runtime refused to abort/);

  assert.equal(record.status, "running");
  assert.equal(record.runState, "running");
  assert.equal(record.cancellationRequested, false);
  assert.equal(record.stopBeforeSettle, false);
  assert.equal(record.abortOnRunStart, false);
  assert.deepEqual(record.queuedMessages, [{ id: "queued-1" }]);
  assert.equal(cleared, false, "a failed stop must not discard queued messages");
  assert.equal(persisted, 1);
  assert.equal(emitted, 1);
  assert.equal(events[0]?.type, "transcriptItemAppended");
  assert.equal(appended?.type, "pi-gui.card");
  assert.equal(appended?.data.title, "Stop failed");
  assert.equal(appended?.data.tone, "error");
});
