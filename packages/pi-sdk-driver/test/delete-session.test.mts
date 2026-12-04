import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sessionKey } from "@pi-gui/session-driver";
import { SessionSupervisor } from "../dist/session-supervisor.js";
import { sessionLeasePath } from "../dist/session-lease.js";

async function fixture(options: { withRecord?: boolean } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "pi-gui-delete-"));
  const sessionFile = join(dir, "2026-12-04_thread.jsonl");
  await writeFile(sessionFile, '{"type":"session"}\n');
  const ref = { workspaceId: "ws", sessionId: "thread" };
  const deleted: string[] = [];
  const disposed: string[] = [];
  const supervisor = new SessionSupervisor({
    catalogStorage: {
      sessions: {
        getSession: async () => ({
          sessionRef: ref,
          workspaceId: ref.workspaceId,
          title: "Old thread",
          updatedAt: "2026-12-01T00:00:00Z",
          status: "idle",
          sessionFilePath: sessionFile,
        }),
        deleteSession: async (value: { workspaceId: string; sessionId: string }) => {
          deleted.push(sessionKey(value));
        },
      },
    } as never,
  });
  const record = {
    ref,
    workspace: { workspaceId: "ws", path: dir },
    status: "idle",
    runningRunId: undefined as string | undefined,
    promptStarting: false,
    extensionCommandsRunning: 0,
    queuedStartScheduled: false,
    sendsSettling: 0,
    queuedMessages: [] as unknown[],
    pendingHostUiRequests: new Map(),
    extensionUiState: { statuses: new Map(), widgets: new Map() },
    closed: false,
    listeners: new Set([() => undefined]),
    session: {
      isStreaming: false,
      isCompacting: false,
      dispose: () => {
        disposed.push("session");
      },
    },
  };
  const records = (supervisor as unknown as { records: Map<string, unknown> }).records;
  if (options.withRecord !== false) records.set(sessionKey(ref), record);
  return { dir, sessionFile, ref, supervisor, record, records, deleted, disposed };
}

await test("delete tears down the runtime, removes the file under its lease, then drops the catalog entry", async () => {
  const f = await fixture();
  const removed: string[] = [];
  try {
    await f.supervisor.deleteSession(f.ref, async (path) => {
      // The lease is held while the file is removed, so no other pi process can bind it.
      assert.ok((await readdir(f.dir)).includes("2026-12-04_thread.jsonl.lease"));
      assert.deepEqual(f.deleted, [], "catalog entry stays until the file is gone");
      removed.push(path);
      await rm(path);
    });
    assert.deepEqual(removed, [f.sessionFile]);
    assert.deepEqual(f.disposed, ["session"]);
    assert.equal(f.records.has(sessionKey(f.ref)), false);
    assert.equal(f.record.listeners.size, 0);
    assert.deepEqual(f.deleted, ["ws:thread"]);
    assert.deepEqual(await readdir(f.dir), [], "the lease is released afterwards");
  } finally {
    await rm(f.dir, { recursive: true, force: true });
  }
});

await test("delete works for a thread with no open runtime", async () => {
  const f = await fixture({ withRecord: false });
  try {
    await f.supervisor.deleteSession(f.ref, (path) => rm(path));
    assert.deepEqual(f.deleted, ["ws:thread"]);
    assert.deepEqual(await readdir(f.dir), []);
  } finally {
    await rm(f.dir, { recursive: true, force: true });
  }
});

const busyCases: Record<string, (record: Awaited<ReturnType<typeof fixture>>["record"]) => void> = {
  "running turn": (r) => {
    r.runningRunId = "run";
  },
  streaming: (r) => {
    r.session.isStreaming = true;
  },
  "queued follow-up": (r) => {
    r.queuedMessages = [{ text: "next" }];
  },
};
for (const [name, mutate] of Object.entries(busyCases)) {
  await test(`delete refuses a ${name} and changes nothing`, async () => {
    const f = await fixture();
    mutate(f.record);
    try {
      await assert.rejects(
        f.supervisor.deleteSession(f.ref, () => {
          throw new Error("must not remove the file");
        }),
        /stop it before deleting/,
      );
      assert.deepEqual(f.deleted, []);
      assert.deepEqual(f.disposed, []);
      assert.equal(f.records.has(sessionKey(f.ref)), true);
      assert.deepEqual(await readdir(f.dir), ["2026-12-04_thread.jsonl"]);
    } finally {
      await rm(f.dir, { recursive: true, force: true });
    }
  });
}

await test("delete refuses a session file another pi process holds, leaving the catalog alone", async () => {
  const f = await fixture({ withRecord: false });
  try {
    await writeFile(
      sessionLeasePath(f.sessionFile),
      JSON.stringify({
        pid: process.pid,
        hostname: "another-host",
        startedAt: new Date().toISOString(),
        surface: "pi",
        token: "someone-else",
      }),
    );
    await assert.rejects(
      f.supervisor.deleteSession(f.ref, () => {
        throw new Error("must not remove the file");
      }),
    );
    assert.deepEqual(f.deleted, []);
    assert.ok((await readdir(f.dir)).includes("2026-12-04_thread.jsonl"));
  } finally {
    await rm(f.dir, { recursive: true, force: true });
  }
});
