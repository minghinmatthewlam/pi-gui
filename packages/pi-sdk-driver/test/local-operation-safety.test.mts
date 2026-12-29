import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localOperationSafetyExtension } from "../dist/local-operation-safety.js";
import { createLocalOperationSafetyExtension } from "../dist/local-operation-safety.js";
import { createAgentPermissionPolicy } from "../dist/agent-permissions.js";

await test("goal metadata needs no external-tool approval while external tools still do", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-goal-policy-"));
  const hooks = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  await createLocalOperationSafetyExtension(
    createAgentPermissionPolicy(root, { getMode: () => "ask" }),
    new Set(),
  )({
    on(name: string, handler: unknown) {
      hooks.set(name, handler as (event: unknown, ctx: unknown) => unknown);
    },
  } as never);
  let confirmations = 0;
  const ctx = {
    cwd: root,
    hasUI: true,
    ui: {
      confirm: async () => {
        confirmations++;
        return false;
      },
    },
  };
  assert.equal(
    (
      (await hooks.get("tool_call")!(
        { toolName: "foreign_action", toolCallId: "external", input: {} },
        ctx,
      )) as { block?: boolean }
    ).block,
    true,
  );
  assert.equal(confirmations, 1);
  for (const toolName of ["goal_status", "ask_user"]) {
    assert.equal(
      await hooks.get("tool_call")!(
        { toolName, toolCallId: "goal", input: { action: "complete" } },
        ctx,
      ),
      undefined,
    );
  }
  assert.equal(confirmations, 1);
});
import { TEST_COMMAND_TIMEOUT_SECONDS } from "../dist/verification-command.js";

await test("local-only operations deny outside paths and unapproved host commands", async () => {
  const prior = process.env.PI_GUI_LOCAL_ONLY;
  process.env.PI_GUI_LOCAL_ONLY = "1";
  try {
    const root = await mkdtemp(join(tmpdir(), "pi-operation-policy-"));
    const outside = await mkdtemp(join(tmpdir(), "pi-outside-policy-"));
    await mkdir(join(root, "src"));
    await symlink(outside, join(root, "linked"), process.platform === "win32" ? "junction" : "dir");
    const hooks = new Map<string, (event: unknown, ctx: unknown) => unknown>();
    await localOperationSafetyExtension({
      on(name: string, fn: unknown) {
        hooks.set(name, fn as never);
      },
    } as never);
    const ctx = {
      cwd: root,
      model: { baseUrl: "http://localhost:1234/v1" },
      hasUI: true,
      ui: { confirm: async () => false },
    };
    for (const path of ["../escape.txt", join(outside, "escape.txt"), "linked/escape.txt"]) {
      const result = await hooks.get("tool_call")!(
        { toolName: "write", toolCallId: path, input: { path } },
        ctx,
      );
      assert.equal((result as { block?: boolean })?.block, true);
    }
    assert.equal(
      await hooks.get("tool_call")!(
        { toolName: "write", toolCallId: "safe", input: { path: "src/new.txt" } },
        ctx,
      ),
      undefined,
    );
    const command = { toolName: "bash", toolCallId: "shell", input: { command: "node task.js" } };
    assert.equal(
      await hooks.get("tool_call")!(
        { toolName: "goal_status", toolCallId: "goal", input: { action: "complete" } },
        ctx,
      ),
      undefined,
      "native goal metadata does not execute external code or require host approval",
    );
    assert.equal(((await hooks.get("tool_call")!(command, ctx)) as { block: boolean }).block, true);
    assert.equal(
      await hooks.get("tool_call")!(command, { ...ctx, ui: { confirm: async () => true } }),
      undefined,
    );
    assert.equal(
      ((await hooks.get("tool_call")!(command, { ...ctx, hasUI: false })) as { block: boolean })
        .block,
      true,
    );
  } finally {
    if (prior === undefined) delete process.env.PI_GUI_LOCAL_ONLY;
    else process.env.PI_GUI_LOCAL_ONLY = prior;
  }
});

await test("local shell commands get a default deadline while explicit deadlines are preserved", async () => {
  const hooks = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  await localOperationSafetyExtension({
    on(name: string, fn: unknown) {
      hooks.set(name, fn as unknown as (e: unknown, c: unknown) => unknown);
    },
  } as unknown as Parameters<typeof localOperationSafetyExtension>[0]);
  const ctx = { model: { baseUrl: "http://127.0.0.1:8080/v1" } };
  const command = { toolName: "bash", toolCallId: "one", input: { command: "npm test" } };
  assert.equal(hooks.get("tool_call")!(command, ctx), undefined);
  // R8 T12: a red test with an unbounded request hung through the whole default deadline
  // and left no budget to fix it. Tests stop earlier; other commands keep their deadline.
  assert.equal((command.input as { timeout?: number }).timeout, TEST_COMMAND_TIMEOUT_SECONDS);
  const chained = {
    toolName: "powershell",
    toolCallId: "chained",
    input: { command: "cd test && node --test a.test.js" },
  };
  hooks.get("tool_call")!(chained, ctx);
  assert.equal((chained.input as { timeout?: number }).timeout, TEST_COMMAND_TIMEOUT_SECONDS);
  const server = {
    toolName: "powershell",
    toolCallId: "server",
    input: { command: "node src/server.js" },
  };
  hooks.get("tool_call")!(server, ctx);
  assert.equal((server.input as { timeout?: number }).timeout, 300);
  const explicit = {
    toolName: "powershell",
    toolCallId: "two",
    input: { command: "cargo build", timeout: 900 },
  };
  hooks.get("tool_call")!(explicit, ctx);
  assert.equal(explicit.input.timeout, 900);
  assert.match(
    JSON.stringify(hooks.get("tool_call")!({ ...explicit, input: { timeout: -1 } }, ctx)),
    /timeout/,
  );
});

await test("workspace metadata distinguishes unknown coverage from confirmed changes", async () => {
  const prior = process.env.PI_GUI_LOCAL_ONLY;
  process.env.PI_GUI_LOCAL_ONLY = "1";
  try {
    const root = await mkdtemp(join(tmpdir(), "pi-workspace-confidence-"));
    const cwd = join(root, "project");
    const hooks = new Map<string, (event: unknown, ctx: unknown) => unknown>();
    await localOperationSafetyExtension({
      on(name: string, handler: never) {
        hooks.set(name, handler);
      },
    } as never);
    const ctx = {
      cwd,
      model: { baseUrl: "http://localhost:8080/v1" },
      hasUI: true,
      ui: { confirm: async () => true },
    };
    async function compare(id: string, mutate?: () => Promise<void>) {
      await hooks.get("tool_call")!(
        { toolName: "bash", toolCallId: id, input: { command: "Get-Date" } },
        ctx,
      );
      await mutate?.();
      const result = (await hooks.get("tool_result")!(
        { toolName: "bash", toolCallId: id, details: {} },
        ctx,
      )) as {
        details: {
          piGuiWorkspace: { changed: boolean; changeState: string; fingerprint?: string };
        };
      };
      return result.details.piGuiWorkspace;
    }
    assert.deepEqual(await compare("missing"), { changed: true, changeState: "unknown" });
    const created = await compare("created", async () => {
      await mkdir(cwd);
      await writeFile(join(cwd, "source.ts"), "export const value = 1;\n");
    });
    assert.equal(created.changeState, "unknown");
    assert.equal(created.changed, true);
    assert.ok(created.fingerprint);
    assert.equal((await compare("same")).changeState, "unchanged");
    assert.equal(
      (
        await compare("edit", () =>
          writeFile(join(cwd, "source.ts"), "export const value = 200;\n"),
        )
      ).changeState,
      "changed",
    );
  } finally {
    if (prior === undefined) delete process.env.PI_GUI_LOCAL_ONLY;
    else process.env.PI_GUI_LOCAL_ONLY = prior;
  }
});

await test("benchmark isolation keeps file and shell tools inside the workspace", async () => {
  const priorIsolation = process.env.PI_GUI_BENCH_ISOLATED;
  const priorLocalOnly = process.env.PI_GUI_LOCAL_ONLY;
  process.env.PI_GUI_BENCH_ISOLATED = "1";
  delete process.env.PI_GUI_LOCAL_ONLY;
  try {
    const root = await mkdtemp(join(tmpdir(), "pi-benchmark-workspace-"));
    const outside = await mkdtemp(join(tmpdir(), "pi-benchmark-outside-"));
    const sibling = `${root}-sibling`;
    await mkdir(join(root, "test"));
    await mkdir(sibling);
    const hooks = new Map<string, (event: unknown, ctx: unknown) => unknown>();
    await localOperationSafetyExtension({
      on(name: string, handler: never) {
        hooks.set(name, handler);
      },
    } as never);
    const ctx = {
      cwd: root,
      model: { baseUrl: "http://127.0.0.1:1/v1" },
      hasUI: false,
      ui: { confirm: async () => false },
    };
    const call = (toolName: string, input: Record<string, unknown>) =>
      hooks.get("tool_call")!({ toolName, toolCallId: `${toolName}-${Math.random()}`, input }, ctx);
    const blocked = async (toolName: string, input: Record<string, unknown>) =>
      ((await call(toolName, input)) as { block?: boolean } | undefined)?.block === true;

    assert.equal(await blocked("read", { path: join(outside, "secret.txt") }), true);
    assert.equal(await blocked("read", { path: "..\\secret.txt" }), true);
    assert.equal(await blocked("grep", { path: outside, pattern: "secret" }), true);
    assert.equal(await blocked("read", { path: join(sibling, "secret.txt") }), true);
    assert.equal(await blocked("read", { path: join(root, "test/checkout.test.js") }), false);
    assert.equal(await blocked("bash", { command: "node --test test/checkout.test.js" }), false);
    assert.equal(
      await blocked("powershell", { command: `Get-Content '${join(outside, "secret.txt")}'` }),
      true,
    );
    assert.equal(await blocked("powershell", { command: "Get-ChildItem .." }), true);
    assert.equal(
      await blocked("powershell", { command: "Get-Content $env:TEMP\\secret.txt" }),
      true,
    );
    assert.equal(
      await blocked("powershell", {
        command: `Get-Content '${join(root, "test/checkout.test.js")}'`,
      }),
      false,
    );
  } finally {
    if (priorIsolation === undefined) delete process.env.PI_GUI_BENCH_ISOLATED;
    else process.env.PI_GUI_BENCH_ISOLATED = priorIsolation;
    if (priorLocalOnly === undefined) delete process.env.PI_GUI_LOCAL_ONLY;
    else process.env.PI_GUI_LOCAL_ONLY = priorLocalOnly;
  }
});

await test("operation duration is persisted without changing text or structured output", async () => {
  const hooks = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  await localOperationSafetyExtension({
    on(name: string, fn: unknown) {
      hooks.set(name, fn as unknown as (e: unknown, c: unknown) => unknown);
    },
  } as unknown as Parameters<typeof localOperationSafetyExtension>[0]);
  const ctx = { model: { baseUrl: "http://localhost:8080/v1" } };
  hooks.get("tool_call")!({ toolName: "read", toolCallId: "r", input: {} }, ctx);
  const result = (await hooks.get("tool_result")!(
    {
      toolCallId: "r",
      details: { original: 1 },
      content: [{ type: "text", text: "original output" }],
      structuredContent: { original: true },
    },
    ctx,
  )) as { details: { original: number; piGuiOperation: { durationMs: number } } };
  assert.equal(result.details.original, 1);
  assert.ok(result.details.piGuiOperation.durationMs >= 0);
  assert.equal("content" in result, false);
});

await test("parallel batches share one workspace snapshot and finish without a second edit scan", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-batch-snapshot-"));
  await mkdir(join(root, "src"));
  const policy = createAgentPermissionPolicy(root, { getMode: () => "full" });
  const hooks = new Map<string, (event: unknown, ctx: unknown) => Promise<unknown>>();
  await createLocalOperationSafetyExtension(
    policy,
    new Set(),
  )({
    on(name: string, handler: unknown) {
      hooks.set(name, handler as never);
    },
  } as never);
  const ctx = {
    cwd: root,
    model: { baseUrl: "https://api.openai.com/v1" },
    hasUI: false,
    ui: { confirm: async () => false },
  };
  const shared = policy.captureBatchBeforeWorkspace(root);
  assert.equal(policy.captureBatchBeforeWorkspace(root), shared);
  await shared;
  policy.resetBatchBeforeWorkspace();
  assert.notEqual(policy.captureBatchBeforeWorkspace(root), shared);
  policy.clearWorkspaceSnapshots();

  const calls = [0, 1, 2, 3].map((index) => ({
    toolName: "edit",
    toolCallId: `parallel-edit-${index}`,
    input: { path: `src/file-${index}.ts`, edits: [] },
  }));
  for (const call of calls) assert.equal(await hooks.get("tool_call")!(call, ctx), undefined);
  const results = (await Promise.all(
    calls.map((call) => hooks.get("tool_result")!({ ...call, isError: false, details: {} }, ctx)),
  )) as Array<{ details: { piGuiWorkspace?: Record<string, unknown> } }>;
  for (const result of results) {
    assert.deepEqual(result.details.piGuiWorkspace, { changed: true, changeState: "changed" });
    assert.equal("fingerprint" in result.details.piGuiWorkspace!, false);
  }
});

await test("edit and write intents bump the verification cache generation", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-mutation-generation-"));
  const policy = createAgentPermissionPolicy(root, { getMode: () => "full" });
  const hooks = new Map<string, (event: unknown, ctx: unknown) => Promise<unknown>>();
  await createLocalOperationSafetyExtension(
    policy,
    new Set(),
  )({
    on(name: string, handler: unknown) {
      hooks.set(name, handler as never);
    },
  } as never);
  const ctx = {
    cwd: root,
    model: { baseUrl: "https://api.openai.com/v1" },
    hasUI: false,
    ui: { confirm: async () => false },
  };
  assert.equal(policy.sourceMutationGeneration, 0);
  await hooks.get("tool_call")!(
    { toolName: "read", toolCallId: "read-1", input: { path: "a.ts" } },
    ctx,
  );
  assert.equal(policy.sourceMutationGeneration, 0);
  await hooks.get("tool_call")!(
    { toolName: "edit", toolCallId: "edit-1", input: { path: "a.ts", edits: [] } },
    ctx,
  );
  assert.equal(policy.sourceMutationGeneration, 1);
  await hooks.get("tool_call")!(
    { toolName: "write", toolCallId: "write-1", input: { path: "b.ts", content: "x" } },
    ctx,
  );
  assert.equal(policy.sourceMutationGeneration, 2);
});

await test("cached verification results keep the workspace unchanged without a second scan", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-cache-hit-"));
  const hooks = new Map<string, (event: unknown, ctx: unknown) => Promise<unknown>>();
  await createLocalOperationSafetyExtension(
    createAgentPermissionPolicy(root, { getMode: () => "full" }),
    new Set(),
  )({
    on(name: string, handler: unknown) {
      hooks.set(name, handler as never);
    },
  } as never);
  const ctx = {
    cwd: root,
    model: { baseUrl: "https://api.openai.com/v1" },
    hasUI: false,
    ui: { confirm: async () => false },
  };
  await hooks.get("tool_call")!(
    { toolName: "bash", toolCallId: "cached-check", input: { command: "node --test" } },
    ctx,
  );
  const result = (await hooks.get("tool_result")!(
    {
      toolName: "bash",
      toolCallId: "cached-check",
      isError: false,
      details: { piGuiVerificationCache: { hit: true } },
    },
    ctx,
  )) as { details: { piGuiWorkspace?: Record<string, unknown> } };
  assert.equal(result.details.piGuiWorkspace?.changed, false);
  assert.equal(result.details.piGuiWorkspace?.changeState, "unchanged");
});

await test("nested codemode calls cannot record checklist or goal evidence", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-nested-guidance-"));
  const hooks = new Map<string, (event: unknown, ctx: unknown) => Promise<unknown>>();
  await localOperationSafetyExtension({
    on(name: string, handler: unknown) {
      hooks.set(name, handler as never);
    },
  } as never);
  const ctx = {
    cwd: root,
    model: { baseUrl: "https://api.openai.com/v1" },
    hasUI: false,
    ui: { confirm: async () => false },
  };
  for (const toolName of ["task_checklist", "goal_status"]) {
    const blocked = (await hooks.get("tool_call")!(
      {
        toolName,
        toolCallId: `nested-${toolName}`,
        parentToolCallId: "codemode-1",
        input: {},
      },
      ctx,
    )) as { block?: boolean; reason?: string };
    assert.equal(blocked.block, true);
    assert.match(blocked.reason ?? "", /top-level tool/);
  }
});
