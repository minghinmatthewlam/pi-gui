import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { expect, test } from "@playwright/test";
import { readSessionUsage } from "../../electron/usage-sessions";

const DAY = Date.parse("2026-12-05T12:00:00.000Z");

async function sessionFolder(name: string) {
  return mkdtemp(join(tmpdir(), `pi-gui-usage-${name}-`));
}

async function writeSession(root: string, cwd: string, lines: unknown[]) {
  const folder = join(root, "--project--");
  await mkdir(folder, { recursive: true });
  const path = join(folder, "session.jsonl");
  await writeFile(path, lines.map((line) => JSON.stringify(line)).join("\n") + "\n", "utf8");
  return path;
}

const usage = { input: 100, output: 10, cacheRead: 0, cacheWrite: 0 };

test("usage spent outside an assistant message belongs to the model the chat last used", async () => {
  const root = await sessionFolder("model");
  try {
    // Only the header's working folder matters; it needs not exist.
    const project = resolve(sep, "projects", "app");
    const path = await writeSession(root, project, [
      { type: "session", version: 3, id: "s1", timestamp: DAY, cwd: project },
      {
        type: "message",
        timestamp: new Date(DAY).toISOString(),
        message: { role: "assistant", model: "real-model", usage },
      },
      { type: "compaction", timestamp: new Date(DAY).toISOString(), usage },
      {
        type: "message",
        timestamp: new Date(DAY).toISOString(),
        message: { role: "toolResult", toolCallId: "c1", usage },
      },
    ]);
    const result = await readSessionUsage(path);

    expect(result?.days).toEqual({
      [localDay()]: {
        tokens: 330,
        byModel: { "real-model": 330 },
        weightedByModel: { "real-model": 420 },
        cacheReadByModel: { "real-model": 0 },
      },
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a chat an automated check ran in the OS temp folder is not user usage", async () => {
  const root = await sessionFolder("temp");
  try {
    const path = await writeSession(root, join(tmpdir(), "ats-private-workspace"), [
      { type: "session", version: 3, id: "s2", timestamp: DAY, cwd: join(tmpdir(), "x") },
      {
        type: "message",
        timestamp: new Date(DAY).toISOString(),
        message: { role: "assistant", model: "infrastructure-fixture", usage },
      },
    ]);
    const result = await readSessionUsage(path);

    expect(result?.id).toBe("s2");
    expect(result?.days).toEqual({});
    expect(result?.startAt).toBe(0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("usage buckets produce cache-weighted totals and keep legacy totals readable", async () => {
  const root = await sessionFolder("weighted");
  try {
    const project = resolve(sep, "projects", "weighted");
    const path = await writeSession(root, project, [
      { type: "session", version: 3, id: "s3", timestamp: DAY, cwd: project },
      {
        type: "message",
        timestamp: new Date(DAY).toISOString(),
        message: {
          role: "assistant",
          model: "real-model",
          usage: { input: 1000, output: 100, cacheRead: 2000, cacheWrite: 500 },
        },
      },
    ]);
    const result = await readSessionUsage(path);

    expect(result?.days).toEqual({
      [localDay()]: {
        tokens: 3600,
        byModel: { "real-model": 3600 },
        weightedByModel: { "real-model": 2300 },
        cacheReadByModel: { "real-model": 2000 },
      },
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/** The reader files usage under the local calendar day. */
function localDay() {
  const d = new Date(DAY);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;
}
