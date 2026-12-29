import assert from "node:assert/strict";
import test from "node:test";
import {
  collectScopeConstraints,
  extractScopeConstraints,
  scopeViolation,
} from "../dist/scope-fidelity.js";
import { protectCompactionSummary } from "../dist/local-compaction-state.js";
import { createTaskReadinessExtension, taskReadinessExtension } from "../dist/task-readiness.js";

await test("scope constraints are extracted only from explicit user wording", () => {
  const mixed = extractScopeConstraints(
    "Только файлы `out/report.json` и `out/summary.json`; не трогай `package.json`.",
  );
  assert.deepEqual(mixed.allowed, ["out/report.json", "out/summary.json"]);
  assert.deepEqual(mixed.forbidden, ["package.json"]);

  const english = extractScopeConstraints(
    "Only edit `src/a.ts` and `src/b.ts`; do not touch `package.json`.",
  );
  assert.deepEqual(english.allowed, ["src/a.ts", "src/b.ts"]);
  assert.deepEqual(english.forbidden, ["package.json"]);

  assert.deepEqual(extractScopeConstraints("Fix the exporter and run tests."), {
    allowed: [],
    forbidden: [],
  });
  assert.deepEqual(extractScopeConstraints("Only mention the report.json format."), {
    allowed: [],
    forbidden: [],
  });
});

await test("additive permissions do not narrow scope and conversation approvals apply", () => {
  const additive = extractScopeConstraints("Разрешено менять Games/*");
  assert.deepEqual(additive.allowed, []);
  assert.deepEqual(additive.forbidden, []);
  assert.deepEqual(additive.approved, ["Games/"]);

  const approval = extractScopeConstraints(
    "Да, разрешить правку src/ui.rs, src/render.rs, src/app.rs",
  );
  assert.deepEqual(approval.allowed, []);
  assert.deepEqual(approval.forbidden, []);
  assert.deepEqual(approval.approved, ["src/ui.rs", "src/render.rs", "src/app.rs"]);

  const option = extractScopeConstraints(
    "Разрешить минимальное расширение движка (слот кастомного шрифта в src/ui.rs + render.rs)",
  );
  assert.ok(option.approved?.includes("src/ui.rs"));
  assert.ok(option.approved?.includes("render.rs"));

  const branch = [
    {
      type: "message",
      message: { role: "user", content: "разрешено менять Games/*" },
    },
    {
      type: "message",
      message: {
        role: "user",
        content: "Да, разрешить правку src/ui.rs, src/render.rs, src/app.rs",
      },
    },
  ];
  const constraints = collectScopeConstraints(branch);
  assert.deepEqual(constraints.allowed, []);
  assert.equal(scopeViolation(constraints, "src/ui.rs", "/work"), undefined);
  assert.equal(scopeViolation(constraints, "Games/a.rs", "/work"), undefined);

  const exclusive = collectScopeConstraints([
    { type: "message", message: { role: "user", content: "Only edit `src/a.ts`." } },
    {
      type: "message",
      message: { role: "user", content: "Да, разрешить правку src/ui.rs" },
    },
  ]);
  assert.deepEqual([...exclusive.allowed].sort(), ["src/a.ts", "src/ui.rs"]);
  assert.equal(scopeViolation(exclusive, "src/ui.rs", "/work"), undefined);
  assert.match(
    scopeViolation(exclusive, "src/b.ts", "/work") ?? "",
    /outside the explicit user scope/,
  );
});

await test("full permission mode skips edit scope restrictions for loopback and cloud models", async () => {
  const register = async (permissionMode?: () => "ask" | "auto" | "full") => {
    const hooks = new Map<string, (event: unknown, ctx: unknown) => unknown>();
    const factory = permissionMode
      ? createTaskReadinessExtension({ permissionMode })
      : taskReadinessExtension;
    await factory({
      on(name: string, handler: (event: unknown, ctx: unknown) => unknown) {
        hooks.set(name, handler);
      },
      registerTool() {},
      appendEntry() {},
      sendMessage() {},
      getActiveTools: () => [],
      getFlag: () => undefined,
    } as never);
    return hooks.get("tool_call")!;
  };
  const branch = [
    {
      type: "message",
      message: {
        role: "user",
        content: "Only edit `out/report.json`; do not touch `package.json`.",
      },
    },
  ];
  const models = [
    { baseUrl: "http://127.0.0.1:1234/v1" },
    { baseUrl: "https://api.example.com/v1" },
  ];
  const fullToolCall = await register(() => "full");
  const autoToolCall = await register(() => "auto");
  for (const model of models) {
    const ctx = {
      model,
      cwd: "/work",
      sessionManager: { getBranch: () => branch },
      ui: { notify() {} },
    };
    const fullEdit = fullToolCall(
      { toolName: "edit", input: { path: "out/other.txt", edits: [] } },
      ctx,
    ) as { block?: boolean } | undefined;
    assert.equal(fullEdit?.block, undefined, `full mode edit (${model.baseUrl})`);
    const fullForbidden = fullToolCall(
      { toolName: "write", input: { path: "package.json", content: "x" } },
      ctx,
    ) as { block?: boolean } | undefined;
    assert.equal(fullForbidden?.block, undefined, `full mode forbidden (${model.baseUrl})`);
    const autoEdit = autoToolCall(
      { toolName: "edit", input: { path: "out/other.txt", edits: [] } },
      ctx,
    ) as { block?: boolean; reason?: string } | undefined;
    assert.equal(autoEdit?.block, true, `auto mode still blocks (${model.baseUrl})`);
    assert.match(autoEdit?.reason ?? "", /outside the explicit user scope/);
  }
});

await test("scope guard blocks out-of-scope edits for loopback and non-loopback models", async () => {
  const hooks = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const pi = {
    on(name: string, handler: (event: unknown, ctx: unknown) => unknown) {
      hooks.set(name, handler);
    },
    registerTool() {},
    appendEntry() {},
    sendMessage() {},
    getActiveTools: () => [],
    getFlag: () => undefined,
  };
  await taskReadinessExtension(pi as never);
  const toolCall = hooks.get("tool_call");
  assert.ok(toolCall, "task_checklist must register a tool_call guard");
  const branch = [
    {
      id: "scope-req",
      type: "message",
      message: {
        role: "user",
        content: "Только файлы `out/report.json` и `out/summary.json`; не трогай `package.json`.",
      },
    },
  ];
  for (const model of [
    { provider: "strata", id: "qwen4" },
    { provider: "openai", id: "gpt-5" },
  ]) {
    const ctx = {
      model,
      cwd: "/work",
      sessionManager: { getBranch: () => branch },
      ui: { notify() {} },
    };
    assert.equal(
      toolCall({ toolName: "edit", input: { path: "out/report.json", edits: [] } }, ctx),
      undefined,
    );
    const outside = toolCall(
      { toolName: "write", input: { path: "out/other.txt", content: "x" } },
      ctx,
    ) as { block?: boolean; reason?: string } | undefined;
    assert.equal(outside?.block, true);
    assert.match(outside?.reason ?? "", /outside the explicit user scope/);
    assert.match(outside?.reason ?? "", /out\/report\.json/);
    const forbidden = toolCall(
      { toolName: "edit", input: { path: "package.json", edits: [] } },
      ctx,
    ) as { block?: boolean; reason?: string } | undefined;
    assert.equal(forbidden?.block, true);
    assert.match(forbidden?.reason ?? "", /must not be changed/);
    // Read-only access is not limited by an edit-scope instruction.
    assert.equal(toolCall({ toolName: "read", input: { path: "package.json" } }, ctx), undefined);
  }
});

await test("latest allowed list wins while explicit restrictions accumulate", () => {
  const branch = [
    {
      type: "message",
      message: { role: "user", content: "Only edit `src/a.ts`." },
    },
    {
      type: "message",
      message: { role: "user", content: "Теперь можно менять только `src/b.ts`." },
    },
  ];
  const constraints = collectScopeConstraints(branch);
  assert.deepEqual(constraints.allowed, ["src/b.ts"]);
  assert.match(
    scopeViolation(constraints, "src/a.ts", "/work") ?? "",
    /outside the explicit user scope/,
  );
  assert.equal(scopeViolation(constraints, "src/b.ts", "/work"), undefined);
});

await test("compaction preserves explicit scope constraints across follow-ups", () => {
  const branch: Record<string, unknown>[] = [
    {
      id: "scope-1",
      type: "message",
      message: {
        role: "user",
        content: "Только файлы `out/report.json` и `out/summary.json`; не трогай `package.json`.",
      },
    },
  ];
  for (let index = 0; index < 8; index += 1)
    branch.push({ type: "message", message: { role: "user", content: `Продолжай шаг ${index}` } });
  branch.push({ type: "compaction", summary: "Working on the report." });
  const summary = protectCompactionSummary("Working on the report.", branch, 8192);
  assert.match(summary, /Explicit scope constraints/);
  assert.match(summary, /entry scope-1/);
  assert.match(summary, /out\/report\.json/);
  assert.match(summary, /out\/summary\.json/);
  assert.match(summary, /package\.json/);
  assert.ok(summary.length < 3200);
  assert.equal(protectCompactionSummary(summary, branch, 8192), summary);
});
