import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

await test("auto Code Mode recognizes multi-file operations and leaves single-file work alone", async () => {
  const { needsCodeMode } = await import("../dist/code-mode-routing.js");
  assert.equal(
    needsCodeMode("Найди и исправь ошибку в src/main.rs и src/lib.rs, затем прогони тесты"),
    true,
  );
  assert.equal(
    needsCodeMode("Compare src/main.rs and src/lib.rs and report the differences"),
    true,
  );
  assert.equal(needsCodeMode("Fix a typo in src/main.rs and run tests"), false);
  assert.equal(needsCodeMode("Объясни, как работают src/main.rs и src/lib.rs"), false);
  assert.equal(needsCodeMode("Раздели обработку ошибок во всех файлах и прогони тесты"), true);
});

await test("auto Code Mode changes the loadout for any model on an applicable turn", async () => {
  const { installCodeModeRouting } = await import("../dist/code-mode-routing.js");
  const cwd = await mkdtemp(join(tmpdir(), "pi-code-mode-routing-"));
  const directory = join(cwd, ".pi");
  await mkdir(directory);
  await writeFile(join(directory, "code-mode.json"), '{"mode":"auto"}');
  const handlers = new Map<string, (event: unknown, ctx: unknown) => void | Promise<void>>();
  let active = ["read", "edit", "tool_search"];
  installCodeModeRouting({
    on(event: string, handler: (event: unknown, ctx: unknown) => void | Promise<void>) {
      handlers.set(event, handler);
    },
    getActiveTools: () => active,
    getAllTools: () => [{ name: "codemode" }],
    setActiveTools: (names: string[]) => {
      active = names;
    },
  } as unknown as Parameters<typeof installCodeModeRouting>[0]);
  const start = handlers.get("before_agent_start")!;
  const end = handlers.get("agent_end")!;
  const context = {
    cwd,
    model: { api: "openai-completions", baseUrl: "http://127.0.0.1:1235/v1" },
  };
  const event = { messageType: "user", prompt: "Read src/a.ts and src/b.ts" };
  await start(event, {
    ...context,
    model: { ...context.model, baseUrl: "https://example.com/v1" },
  });
  assert.deepEqual(active, ["read", "edit", "tool_search", "codemode"]);
  await end({}, context);
  assert.deepEqual(active, ["read", "edit", "tool_search"]);
  await start(event, context);
  assert.deepEqual(active, ["read", "edit", "tool_search", "codemode"]);
  active.push("grep");
  await end({}, context);
  assert.deepEqual(active, ["read", "edit", "tool_search", "grep"]);
});

await test("local Code Mode schema explains the read result without replacing standard capabilities", async () => {
  const { compactLocalToolSchemas } = await import("../dist/local-context-budget.js");
  const description =
    "Run JavaScript that calls other tools. The input is raw JavaScript (not JSON, no code fence), run as an async function body in a QuickJS sandbox.\nGlobals: store(key, value)";
  const tool = { type: "function", function: { name: "codemode", description, parameters: {} } };
  const result = compactLocalToolSchemas({ tools: [tool] }) as { tools: (typeof tool)[] };
  assert.match(
    result.tools[0]?.function.description ?? "",
    /tools\.read.*returns a string.*Promise\.all/,
  );
  assert.match(result.tools[0]?.function.description ?? "", /Globals: store/);
  assert.equal(tool.function.description, description);
});
