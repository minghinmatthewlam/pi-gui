import test from "node:test";
import assert from "node:assert/strict";
import { SessionSupervisor } from "../dist/session-supervisor.js";

/**
 * Guards the call site, not the predicate: these drive the real
 * handleAgentEvent -> queueDriverEvents -> persistSnapshot path with a counting
 * catalog, so deleting the shouldPersistSnapshotForAgentEvent call in
 * handleAgentEvent fails them.
 */

function makeCountingCatalog() {
  const calls: string[] = [];
  return {
    calls,
    sessions: {
      upsertSession: async (entry: { title: string }) => {
        calls.push(entry.title);
      },
    },
    setSessionFile: async () => undefined,
  };
}

function makeRecord() {
  const emitted: Array<{ type: string }> = [];
  const record = {
    ref: { workspaceId: "ws-1", sessionId: "sess-1" },
    workspace: { workspaceId: "ws-1", path: "/tmp/ws-1", displayName: "ws-1" },
    title: "persist probe",
    runtime: undefined,
    session: undefined,
    sessionFile: undefined,
    status: "running",
    updatedAt: new Date().toISOString(),
    archivedAt: undefined,
    preview: undefined,
    config: undefined,
    runningRunId: "run-1",
    queuedMessages: [],
    closed: false,
    listeners: new Set([
      (event: { type: string }) => {
        emitted.push(event);
      },
    ]),
    eventQueue: Promise.resolve(),
    unsubscribeAgent: undefined,
    pendingHostUiRequests: new Map(),
    extensionUiState: { dialogs: [], notices: [] },
    bindingExtensions: false,
    sessionCommands: [],
    leasePath: undefined,
    transcriptDiskMtimeMs: undefined,
  };
  return { record, emitted };
}

async function drive(event: unknown) {
  const catalog = makeCountingCatalog();
  const supervisor = new SessionSupervisor({
    catalogStorage: catalog as never,
  }) as unknown as {
    handleAgentEvent: (record: unknown, event: unknown) => void;
  };
  const { record, emitted } = makeRecord();
  supervisor.handleAgentEvent(record, event);
  await record.eventQueue;
  return { catalogWrites: catalog.calls.length, emitted };
}

const assistantDelta = {
  type: "message_update",
  message: { role: "assistant", content: [{ type: "text", text: "hello" }] },
  assistantMessageEvent: { type: "text_delta", delta: "hello" },
};

await test("a streaming partial emits its driver events without writing the catalog", async () => {
  const { catalogWrites, emitted } = await drive(assistantDelta);

  // The event still reaches the UI...
  assert.ok(
    emitted.some((event) => event.type === "assistantDelta"),
    `expected an assistantDelta, got ${JSON.stringify(emitted.map((e) => e.type))}`,
  );
  // ...but costs no durable catalog write. This is the whole fix: without it
  // every streamed token queues an fsync ahead of every other session
  // operation.
  assert.equal(catalogWrites, 0);
});

await test("a discrete agent event still writes the catalog", async () => {
  const { catalogWrites, emitted } = await drive({
    type: "message_end",
    message: { role: "assistant", content: [{ type: "text", text: "done" }] },
  });

  assert.ok(emitted.length > 0, "expected the discrete event to emit");
  assert.equal(catalogWrites, 1);
});

const chunkTimes = (emitted: Array<{ type: string }>) =>
  emitted.flatMap((event) =>
    "response" in event &&
    event.response &&
    typeof event.response === "object" &&
    "firstChunkMs" in event.response
      ? [event.response.firstChunkMs]
      : [],
  );

await test("first-chunk time is measured per assistant message, not once per run", async () => {
  // Session 01a245df: every message of a run carried the run's first text delay.
  const catalog = makeCountingCatalog();
  const supervisor = new SessionSupervisor({
    catalogStorage: catalog as never,
  }) as unknown as {
    handleAgentEvent: (record: unknown, event: unknown) => void;
  };
  const { record, emitted } = makeRecord();
  const handle = (event: unknown) => {
    supervisor.handleAgentEvent(record, event);
    return record.eventQueue.then(() => chunkTimes(emitted));
  };
  record.responseStartedMs = Date.now() - 5000;

  const firstChunk = await handle({
    type: "message_update",
    message: { role: "assistant", content: [] },
    assistantMessageEvent: { type: "toolcall_start" },
  });
  const firstEnded = await handle({
    type: "message_end",
    message: { role: "assistant", content: [{ type: "toolCall", id: "call-1" }] },
  });
  await handle({
    type: "message_start",
    message: { role: "assistant", content: [] },
  });
  const secondChunk = await handle({
    type: "message_update",
    message: { role: "assistant", content: [{ type: "text", text: "ok" }] },
    assistantMessageEvent: { type: "text_delta", delta: "ok" },
  });
  const secondEnded = await handle({
    type: "message_end",
    message: { role: "assistant", content: [{ type: "text", text: "ok" }] },
  });

  assert.deepEqual(firstChunk, [], "a partial emits no measurement of its own");
  assert.equal(secondChunk.length, 1, "a partial emits no measurement of its own");
  assert.equal(firstEnded.length, 1, "a tool-call-only message reports a first chunk");
  assert.ok(firstEnded[0]! > 4000, `first message keeps the request as its origin: ${firstEnded}`);
  assert.equal(secondEnded.length, 2);
  assert.ok(secondEnded[1]! < 1000, `second message is timed from its own start: ${secondEnded}`);
  // Pi persists the timing entry at turn_end, after the per-message field is cleared.
  assert.equal(record.lastResponseChunkMs, secondEnded[1]);
});

await test("persistSnapshot stores the composer queue in the catalog", async () => {
  const entries: Array<{ queuedMessages?: unknown }> = [];
  const catalog = {
    sessions: {
      upsertSession: async (entry: { queuedMessages?: unknown }) => {
        entries.push(structuredClone(entry));
      },
    },
    setSessionFile: async () => undefined,
  };
  const supervisor = new SessionSupervisor({
    catalogStorage: catalog as never,
  }) as unknown as {
    persistSnapshot(record: unknown): Promise<void>;
  };
  const { record } = makeRecord();
  const queued = {
    id: "queued-1",
    mode: "followUp" as const,
    text: "Run the tests after this",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  record.queuedMessages = [queued];
  await supervisor.persistSnapshot(record);
  assert.deepEqual(entries.at(-1)?.queuedMessages, [queued]);
});
