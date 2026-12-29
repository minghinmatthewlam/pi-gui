import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { UsageStatsStore } from "../../electron/usage-store";

/** Noon on a local calendar day, so the expected date key holds in any time zone. */
function localDay(year: number, month: number, day: number) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return {
    key: `${year}-${pad(month)}-${pad(day)}`,
    iso: (hours: number) => new Date(year, month - 1, day, hours).toISOString(),
  };
}

const nov20 = localDay(2026, 11, 20);
const nov22 = localDay(2026, 11, 22);
const nov25 = localDay(2026, 11, 25);

const usage = (input: number) => ({ input, output: 0, cacheRead: 0, cacheWrite: 0 });
const assistant = (id: string, time: string, input: number, model = "model-a") => ({
  type: "message",
  id,
  parentId: null,
  timestamp: time,
  message: {
    role: "assistant",
    content: [{ type: "text", text: "ok" }],
    api: "openai-completions",
    provider: "fixture",
    model,
    usage: { ...usage(input), output: 5 },
  },
});

const chatAEntries = [
  assistant("m1", nov20.iso(12), 1000),
  {
    type: "message",
    id: "u1",
    parentId: "m1",
    timestamp: nov20.iso(13),
    message: { role: "user", content: [{ type: "text", text: "hi" }] },
  },
  assistant("m2", nov22.iso(12), 300, "model-b"),
  { type: "compaction", id: "c1", parentId: "m2", timestamp: nov22.iso(13), usage: usage(50) },
];
const chatBEntries = [
  assistant("m3", nov25.iso(12), 7000),
  {
    type: "message",
    id: "t1",
    parentId: "m3",
    timestamp: nov25.iso(12),
    message: {
      role: "toolResult",
      toolCallId: "m3",
      toolName: "capture",
      content: [{ type: "text", text: "y" }],
      usage: usage(20),
    },
  },
];

async function writeSession(root: string, cwd: string, id: string, entries: readonly unknown[]) {
  const dir = join(root, cwd);
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${id}.jsonl`);
  await writeFile(path, lines(id, entries).join("\n") + "\n");
  return path;
}

function lines(id: string, entries: readonly unknown[]) {
  return [{ type: "session", version: 3, id, timestamp: "", cwd: "D:\\proj" }, ...entries].map(
    (entry) => JSON.stringify(entry),
  );
}

async function seed(root: string) {
  return {
    chatA: await writeSession(root, "--proj-a--", "chat-a", chatAEntries),
    chatB: await writeSession(root, "--proj-b--", "chat-b", chatBEntries),
  };
}

const expectedDays = [
  {
    date: nov20.key,
    tokens: 1005,
    byModel: { "model-a": 1005 },
    weightedTokens: 1020,
    cacheReadTokens: 0,
  },
  {
    date: nov22.key,
    tokens: 355,
    byModel: { "model-b": 355 },
    weightedTokens: 370,
    cacheReadTokens: 0,
  },
  {
    date: nov25.key,
    tokens: 7025,
    byModel: { "model-a": 7025 },
    weightedTokens: 7040,
    cacheReadTokens: 0,
  },
];

test("usage lands on the days it happened for every saved chat, split by model", async () => {
  const dir = await mkdtemp(join(tmpdir(), "usage-stats-"));
  const root = join(dir, "sessions");
  await seed(root);
  const store = new UsageStatsStore(join(dir, "usage-stats.json"), root);
  await store.sync();
  const snapshot = await store.getSnapshot();
  expect(snapshot.days).toEqual(expectedDays);
  expect(snapshot.totalTokens).toBe(8385);
  expect(snapshot.totalWeightedTokens).toBe(8430);
  expect(snapshot.cacheReadTokens).toBe(0);
  expect(snapshot.cacheBreakdownAvailable).toBe(true);
  expect(snapshot.sessionCount).toBe(2);
  expect(snapshot.modelTotals).toEqual({ "model-a": 8030, "model-b": 355 });
  expect(snapshot.peakDailyDate).toBe(nov25.key);
});

test("fixture and unattributed usage never reaches the snapshot totals", async () => {
  const dir = await mkdtemp(join(tmpdir(), "usage-stats-"));
  const root = join(dir, "sessions");
  try {
    await writeSession(root, "--proj-a--", "real", [
      assistant("r1", nov20.iso(12), 1000, "model-a"),
    ]);
    await writeSession(root, "--proj-t--", "fixture", [
      assistant("f1", nov20.iso(13), 720, "infrastructure-fixture"),
      assistant("f2", nov20.iso(14), 30, "unknown"),
      assistant("f3", nov20.iso(15), 50, "probe"),
    ]);
    const store = new UsageStatsStore(join(dir, "usage-stats.json"), root);
    await store.sync();
    const snapshot = await store.getSnapshot();
    expect(snapshot.totalTokens).toBe(1005);
    expect(snapshot.totalWeightedTokens).toBe(1020);
    expect(snapshot.sessionCount).toBe(1);
    expect(snapshot.modelTotals).toEqual({ "model-a": 1005 });
    expect(snapshot.days).toEqual([
      {
        date: nov20.key,
        tokens: 1005,
        byModel: { "model-a": 1005 },
        weightedTokens: 1020,
        cacheReadTokens: 0,
      },
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a repeated sync changes nothing and re-reads only files that changed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "usage-stats-"));
  const root = join(dir, "sessions");
  const { chatA, chatB } = await seed(root);
  const store = new UsageStatsStore(join(dir, "usage-stats.json"), root);
  await store.sync();
  const before = (await store.getSnapshot()).days;
  await store.sync();
  expect((await store.getSnapshot()).days).toEqual(before);

  // Rewritten to the same size with its mtime put back: treated as unchanged.
  const { mtimeMs } = await stat(chatB);
  await writeFile(chatB, (await readFile(chatB, "utf8")).replace('"input":7000', '"input":9000'));
  await utimes(chatB, Math.floor(mtimeMs) / 1000, Math.floor(mtimeMs) / 1000);
  await writeFile(
    chatA,
    (await readFile(chatA, "utf8")) + JSON.stringify(assistant("m4", nov20.iso(14), 100)) + "\n",
  );
  await store.sync();
  expect((await store.getSnapshot()).days).toEqual([
    {
      date: nov20.key,
      tokens: 1110,
      byModel: { "model-a": 1110 },
      weightedTokens: 1140,
      cacheReadTokens: 0,
    },
    ...expectedDays.slice(1),
  ]);
});

test("deleting a chat keeps its usage, and restoring the file does not count it twice", async () => {
  const dir = await mkdtemp(join(tmpdir(), "usage-stats-"));
  const root = join(dir, "sessions");
  const { chatA } = await seed(root);
  const store = new UsageStatsStore(join(dir, "usage-stats.json"), root);
  await store.sync();
  const before = (await store.getSnapshot()).days;
  const contents = await readFile(chatA, "utf8");

  await rm(chatA);
  await store.sync();
  expect((await store.getSnapshot()).days).toEqual(before);
  expect((await store.getSnapshot()).sessionCount).toBe(2);

  await writeFile(chatA, contents);
  await store.sync();
  expect((await store.getSnapshot()).days).toEqual(before);
});

test("saved usage survives a restart, including the usage of deleted chats", async () => {
  const dir = await mkdtemp(join(tmpdir(), "usage-stats-"));
  const root = join(dir, "sessions");
  const { chatA } = await seed(root);
  const statsPath = join(dir, "usage-stats.json");
  const store = new UsageStatsStore(statsPath, root);
  await store.sync();
  const before = (await store.getSnapshot()).days;
  await rm(chatA);
  await store.sync();

  const reopened = new UsageStatsStore(statsPath, root);
  expect((await reopened.getSnapshot()).days).toEqual(before);
});

test("a missing session folder, foreign files and a truncated last line are tolerated", async () => {
  const dir = await mkdtemp(join(tmpdir(), "usage-stats-"));
  const statsPath = join(dir, "usage-stats.json");
  const root = join(dir, "sessions");
  const empty = new UsageStatsStore(statsPath, root);
  await empty.sync();
  expect(await empty.getSnapshot()).toMatchObject({ totalTokens: 0, days: [], sessionCount: 0 });

  await mkdir(join(root, "--x--"), { recursive: true });
  await writeFile(
    join(root, "--x--", "notes.jsonl"),
    JSON.stringify({ type: "note", text: "talks about usage: {" }) + "\n",
  );
  const complete = lines("chat-c", [
    assistant("m1", nov20.iso(12), 1000),
    assistant("m2", nov22.iso(12), 2000),
  ]);
  await writeFile(
    join(root, "--x--", "chat-c.jsonl"),
    [...complete.slice(0, 2).map((line) => line + "\n"), complete[2]!.slice(0, 40)].join(""),
  );
  const store = new UsageStatsStore(statsPath, root);
  await store.sync();
  expect((await store.getSnapshot()).days).toEqual([
    {
      date: nov20.key,
      tokens: 1005,
      byModel: { "model-a": 1005 },
      weightedTokens: 1020,
      cacheReadTokens: 0,
    },
  ]);
});

test("a store saved in the former delta format is rebuilt from session files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "usage-stats-"));
  const root = join(dir, "sessions");
  await seed(root);
  const statsPath = join(dir, "usage-stats.json");
  await writeFile(
    statsPath,
    JSON.stringify({
      version: 1,
      days: { "2026-12-04": { tokens: 999_999, byModel: { "model-a": 999_999 } } },
      sessions: {},
    }),
  );
  const store = new UsageStatsStore(statsPath, root);
  await store.sync();
  expect((await store.getSnapshot()).days).toEqual(expectedDays);
  expect((JSON.parse(await readFile(statsPath, "utf8")) as { version: number }).version).toBe(4);
});

test("a store saved before automated chats were excluded is read again, keeping deleted chats", async () => {
  const dir = await mkdtemp(join(tmpdir(), "usage-stats-"));
  const root = join(dir, "sessions");
  await seed(root);
  const statsPath = join(dir, "usage-stats.json");
  const stale = { mtimeMs: 0, size: 0, sessionId: "chat-a" };
  await writeFile(
    statsPath,
    JSON.stringify({
      version: 2,
      files: {
        [join(root, "--proj-a--", "chat-a.jsonl")]: stale,
        [join(root, "--proj-b--", "chat-b.jsonl")]: stale,
      },
      sessions: {
        "chat-a": { id: "chat-a", days: {}, startAt: 0, endAt: 0 },
        "chat-b": { id: "chat-b", days: {}, startAt: 0, endAt: 0 },
      },
      retired: {
        deleted: {
          id: "deleted",
          days: { [nov22.key]: { tokens: 5, byModel: { "model-b": 5 } } },
          startAt: 1,
          endAt: 2,
        },
      },
    }),
  );
  const store = new UsageStatsStore(statsPath, root);
  await store.sync();
  const snapshot = await store.getSnapshot();
  expect(snapshot.days).toEqual([
    expectedDays[0],
    {
      date: nov22.key,
      tokens: 360,
      byModel: { "model-b": 360 },
      weightedTokens: 375,
      cacheReadTokens: 0,
    },
    expectedDays[2],
  ]);
  expect(snapshot.sessionCount).toBe(3);
  expect(snapshot.cacheBreakdownAvailable).toBe(false);
  expect((JSON.parse(await readFile(statsPath, "utf8")) as { version: number }).version).toBe(4);
});

test("usage statistics snapshot exposes cache-weighted totals and cache-read share", async () => {
  const dir = await mkdtemp(join(tmpdir(), "usage-stats-"));
  const root = join(dir, "sessions");
  try {
    await writeSession(root, "--proj-w--", "weighted", [
      {
        type: "message",
        id: "w1",
        parentId: null,
        timestamp: nov20.iso(12),
        message: {
          role: "assistant",
          model: "model-a",
          api: "openai-completions",
          provider: "fixture",
          content: [{ type: "text", text: "ok" }],
          usage: { input: 1000, output: 100, cacheRead: 2000, cacheWrite: 500 },
        },
      },
    ]);
    const store = new UsageStatsStore(join(dir, "usage-stats.json"), root);
    await store.sync();
    const snapshot = await store.getSnapshot();
    expect(snapshot.days).toEqual([
      {
        date: nov20.key,
        tokens: 3600,
        byModel: { "model-a": 3600 },
        weightedTokens: 2300,
        cacheReadTokens: 2000,
      },
    ]);
    expect(snapshot.totalTokens).toBe(3600);
    expect(snapshot.totalWeightedTokens).toBe(2300);
    expect(snapshot.cacheReadTokens).toBe(2000);
    expect(snapshot.cacheBreakdownAvailable).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
