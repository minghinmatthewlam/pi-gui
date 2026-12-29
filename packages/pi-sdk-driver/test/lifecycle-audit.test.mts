import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createLifecycleAudit, hashForAudit } from "../dist/lifecycle-audit.js";
import { createSkillUsageTracker } from "../dist/skill-usage.js";

await test("lifecycle audit appends JSONL with timestamps and rotates past the cap", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-audit-"));
  const filePath = join(dir, "audit", "lifecycle.jsonl");
  const audit = createLifecycleAudit(filePath, { maxBytes: 200 });
  audit.record({ event: "approval", decision: "granted" });
  audit.record({ event: "approval", decision: "denied" });
  const lines = (await readFile(filePath, "utf8")).trim().split("\n");
  assert.equal(lines.length, 2);
  const first = JSON.parse(lines[0] ?? "{}") as {
    ts: string;
    event: string;
    decision: string;
  };
  assert.equal(first.event, "approval");
  assert.equal(first.decision, "granted");
  assert.match(first.ts, /^\d{4}-\d{2}-\d{2}T/);
  // Rotation: the pre-append size check pushes the oversized file to .1, then
  // the next record starts a fresh file.
  audit.record({ event: "shell-exec", decision: "sandbox", note: "x".repeat(300) });
  assert.ok(!existsSync(`${filePath}.1`), "no rotation before the cap is exceeded");
  audit.record({ event: "shell-exec", decision: "sandbox" });
  assert.ok(existsSync(`${filePath}.1`), "oversized file rotates to .1");
  const current = JSON.parse(await readFile(filePath, "utf8")) as { event: string };
  assert.equal(current.event, "shell-exec");
});

await test("lifecycle audit swallows unusable sinks instead of failing the session", () => {
  const audit = createLifecycleAudit(
    process.platform === "win32" ? "Z:\\no\\such\\dir\\a.jsonl" : "/proc/no/such/dir/a.jsonl",
  );
  assert.doesNotThrow(() => audit.record({ event: "approval" }));
});

await test("hashForAudit correlates commands without storing their text", () => {
  const command = "npm test -- --seed 42 && export TOKEN=super-secret";
  const hash = hashForAudit(command);
  assert.match(hash, /^[0-9a-f]{12}$/);
  assert.equal(hash, hashForAudit(command));
  assert.notEqual(hash, hashForAudit(`${command} `));
  assert.ok(!hash.includes("super-secret"));
});

await test("skill usage tracker counts, persists and survives a corrupt sidecar", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-skills-"));
  const filePath = join(dir, "skills-usage.json");
  const tracker = createSkillUsageTracker(filePath);
  tracker.recordUse("review");
  tracker.recordUse("review");
  tracker.recordUse("notes");
  const snapshot = tracker.snapshot();
  assert.equal(snapshot.skills["review"]?.count, 2);
  assert.equal(snapshot.skills["notes"]?.count, 1);
  const persisted = JSON.parse(await readFile(filePath, "utf8")) as {
    version: number;
    skills: Record<string, { count: number; lastUsedAt: string }>;
  };
  assert.equal(persisted.version, 1);
  assert.equal(persisted.skills["review"]?.count, 2);
  // A fresh tracker instance reads the persisted file.
  const reloaded = createSkillUsageTracker(filePath);
  assert.equal(reloaded.snapshot().skills["review"]?.count, 2);
  reloaded.recordUse("review");
  assert.equal(reloaded.snapshot().skills["review"]?.count, 3);
  assert.ok(!existsSync(`${filePath}.tmp`));
  // Corrupt file resets instead of throwing.
  await writeFile(filePath, "{broken", "utf8");
  const healed = createSkillUsageTracker(filePath);
  assert.deepEqual(healed.snapshot().skills, {});
  healed.recordUse("fresh");
  assert.equal(healed.snapshot().skills["fresh"]?.count, 1);
});
