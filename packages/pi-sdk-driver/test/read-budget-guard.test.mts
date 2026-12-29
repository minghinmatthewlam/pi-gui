import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

type ToolCallEvent = {
  toolName: string;
  input: Record<string, unknown>;
};

async function installGuard(): Promise<(event: ToolCallEvent) => Promise<unknown>> {
  const { readBudgetGuardExtension } = await import("../dist/read-budget-guard.js");
  let handler: ((event: ToolCallEvent) => Promise<unknown>) | undefined;
  await readBudgetGuardExtension({
    on(name: string, candidate: unknown) {
      if (name === "tool_call") handler = candidate as typeof handler;
      return () => {};
    },
  } as never);
  assert.ok(handler, "extension must register a tool_call handler");
  return handler;
}

await test("large whole-file read calls get a bounded line limit before execution", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-gui-read-guard-"));
  try {
    const path = join(cwd, "large.txt");
    await writeFile(
      path,
      Array.from({ length: 400 }, (_, i) => `line ${i + 1} ${"x".repeat(40)}`).join("\n"),
    );
    const handler = await installGuard();
    const event: ToolCallEvent = { toolName: "read", input: { path } };
    await handler(event);
    assert.equal(event.input.limit, 400);
    assert.equal(event.input.offset, undefined);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

await test("explicit ranges, small files, images and missing paths are left unchanged", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-gui-read-guard-"));
  try {
    const large = join(cwd, "large.txt");
    await writeFile(large, "y".repeat(30_000));
    const small = join(cwd, "small.txt");
    await writeFile(small, "small");
    const image = join(cwd, "picture.png");
    await writeFile(image, Buffer.alloc(30_000, 1));
    const handler = await installGuard();
    const cases: ToolCallEvent[] = [
      { toolName: "read", input: { path: large, offset: 10, limit: 20 } },
      { toolName: "read", input: { path: large, limit: 50 } },
      { toolName: "read", input: { path: small } },
      { toolName: "read", input: { path: image } },
      { toolName: "read", input: { path: join(cwd, "missing.txt") } },
      { toolName: "read", input: { path: cwd } },
      { toolName: "bash", input: { command: "cat large.txt" } },
    ];
    for (const event of cases) {
      const before = JSON.stringify(event.input);
      await handler(event);
      assert.equal(JSON.stringify(event.input), before);
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
