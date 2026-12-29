import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

await test("new requests drop old file scopes and reload edited project rules", async () => {
  const { createPathRulesExtension } = await import("../dist/path-rules.js");
  const root = await mkdtemp(join(tmpdir(), "pi-current-rules-"));
  await mkdir(join(root, ".pi", "rules"), { recursive: true });
  const path = join(root, ".pi", "rules", "source.md");
  await writeFile(path, "---\npaths: 'src/**'\n---\nOriginal rule.");
  type Factory = ReturnType<typeof createPathRulesExtension>;
  const hooks = new Map<string, (event: unknown) => unknown>();
  await createPathRulesExtension(root)({
    on(name: string, handler: (event: unknown) => unknown) {
      hooks.set(name, handler);
    },
  } as unknown as Parameters<Factory>[0]);
  const system = { role: "system", content: "Base" };
  const read = {
    role: "assistant",
    content: [{ type: "toolCall", name: "read", arguments: { path: "src/a.ts" } }],
  };
  assert.match(
    JSON.stringify(await hooks.get("context_with_system")!({ messages: [system, read] })),
    /Original rule/,
  );
  assert.equal(
    await hooks.get("context_with_system")!({
      messages: [system, read, { role: "user", content: "Another task" }],
    }),
    undefined,
  );
  await writeFile(path, "---\npaths: 'src/**'\n---\nUpdated rule.");
  hooks.get("before_agent_start")!({});
  assert.match(
    JSON.stringify(await hooks.get("context_with_system")!({ messages: [system, read] })),
    /Updated rule/,
  );
});

await test("finds only project rules that match a workspace-relative path", async () => {
  const { loadPathRules, matchPathRules } = await import("../dist/path-rules.js");
  const root = await mkdtemp(join(tmpdir(), "pi-path-rules-"));
  const directory = join(root, ".pi", "rules");
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "rust.md"),
    "---\npaths:\n  - src/**/*.rs\n---\nUse checked arithmetic.",
  );
  await writeFile(join(directory, "ui.md"), "---\npaths: 'ui/**'\n---\nFollow UI conventions.");
  await writeFile(join(directory, "misc.md"), "No path scope.");
  const rules = await loadPathRules(root);
  assert.deepEqual(
    matchPathRules(root, "src/sub/main.rs", rules).map((rule) => rule.body),
    ["Use checked arithmetic."],
  );
  assert.deepEqual(
    matchPathRules(root, join(root, "ui", "main.ts"), rules).map((rule) => rule.body),
    ["Follow UI conventions."],
  );
  assert.deepEqual(matchPathRules(root, "../src/sub/main.rs", rules), []);
  assert.deepEqual(matchPathRules(root, "README.md", rules), []);
});

await test("path rules are loaded before writes and appear once in the next model context", async () => {
  const { createPathRulesExtension } = await import("../dist/path-rules.js");
  const root = await mkdtemp(join(tmpdir(), "pi-path-hook-"));
  const directory = join(root, ".pi", "rules");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "rust.md"), "---\npaths: 'src/**'\n---\nUse checked arithmetic.");
  type Factory = ReturnType<typeof createPathRulesExtension>;
  const hooks = new Map<string, (event: unknown) => Promise<unknown>>();
  await createPathRulesExtension(root)({
    on(event: string, handler: (event: unknown) => Promise<unknown>) {
      hooks.set(event, handler);
    },
  } as unknown as Parameters<Factory>[0]);
  const context = hooks.get("context_with_system")!;
  const call = hooks.get("tool_call")!;
  const system = { role: "system", content: "Base instructions" };
  const edit = { toolName: "edit", input: { path: "src/main.rs" } };
  assert.equal(await context({ messages: [system] }), undefined);
  assert.deepEqual(await call(edit), {
    block: true,
    reason:
      "Project rules for this file were added to context. Review them before retrying the edit.",
  });
  const assistant = {
    role: "assistant",
    content: [{ type: "toolCall", name: "edit", arguments: edit.input }],
  };
  const projected = await context({ messages: [system, assistant, assistant] });
  const display = JSON.stringify(projected);
  assert.equal(display.match(/Use checked arithmetic/g)?.length, 1);
  assert.match(display, /Base instructions/);
  assert.equal(await call(edit), undefined);
  const nested = {
    role: "toolResult",
    nestedCalls: { calls: [{ name: "read", arguments: { path: "src/main.rs" } }] },
  };
  assert.match(
    JSON.stringify(await context({ messages: [system, nested] })),
    /Use checked arithmetic/,
  );
  assert.equal(await call(edit), undefined);
  assert.equal(await context({ messages: [system] }), undefined);
  assert.deepEqual(await call(edit), {
    block: true,
    reason:
      "Project rules for this file were added to context. Review them before retrying the edit.",
  });
});
