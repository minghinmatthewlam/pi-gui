import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

await test("recovery is bounded, reports real git state and does not invent a passing check", async () => {
  const { buildTaskRecovery } = await import("../dist/task-recovery.js");
  const root = await mkdtemp(join(tmpdir(), "pi-recovery-"));
  const { execFileSync } = await import("node:child_process");
  execFileSync("git", ["init", "-q", root], { windowsHide: true });
  await writeFile(join(root, "new.txt"), "new");
  const branch = [
    {
      type: "message",
      message: {
        role: "assistant",
        content: [
          { type: "toolCall", id: "w", name: "write", arguments: { path: "new.txt" } },
          { type: "toolCall", id: "c", name: "bash", arguments: { command: "npm test" } },
        ],
      },
    },
    {
      type: "message",
      message: { role: "toolResult", toolName: "write", toolCallId: "w", isError: false },
    },
    {
      type: "message",
      message: { role: "toolResult", toolName: "bash", toolCallId: "c", isError: true },
    },
  ];
  const result = await buildTaskRecovery(root, branch);
  assert.match(result, /new.txt/);
  assert.match(result, /npm test: failed/);
  assert.match(result, /uncommitted/);
  assert.ok(result.length <= 1200);
  assert.match(await buildTaskRecovery(join(root, "missing"), branch), /unavailable/);
});
