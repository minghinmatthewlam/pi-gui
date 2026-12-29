import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { extractRecipeFacts } from "../dist/recipe-facts.js";

type Entry = Record<string, unknown>;

const user = (text: string): Entry => ({
  type: "message",
  id: "user-1",
  timestamp: "2026-12-13T10:00:00.000Z",
  message: { role: "user", content: [{ type: "text", text }] },
});

const verifyCall = (id: string, check: string): Entry => ({
  type: "message",
  id: `call-${id}`,
  message: {
    role: "assistant",
    content: [{ type: "toolCall", id, name: "project_verify", arguments: { check } }],
  },
});

const verifyResult = (id: string, isError = false): Entry => ({
  type: "message",
  id: `result-${id}`,
  timestamp: "2026-12-13T10:01:00.000Z",
  message: {
    role: "toolResult",
    toolName: "project_verify",
    toolCallId: id,
    isError,
    content: [{ type: "text", text: isError ? "failed" : "passed" }],
  },
});

const finalReply = (stopReason = "stop"): Entry => ({
  type: "message",
  id: "reply",
  timestamp: "2026-12-13T10:02:00.000Z",
  message: {
    role: "assistant",
    stopReason,
    content: [{ type: "text", text: "Готово." }],
  },
});

await test("a completed request closed by a verification becomes one recipe", () => {
  const branch = [
    user("Почини кнопку в карточке проверки"),
    verifyCall("v1", "typecheck"),
    verifyResult("v1"),
    finalReply(),
  ];
  const recipes = extractRecipeFacts(branch);
  assert.equal(recipes.length, 1);
  const recipe = recipes[0]!;
  assert.match(recipe.id, /^recipe-[a-z0-9]{6,16}$/);
  assert.match(recipe.text, /Почини кнопку/);
  assert.match(recipe.text, /project_verify typecheck/);
  assert.deepEqual([...recipe.tags].sort(), ["recipe", "verification"]);
  assert.equal(recipe.evidenceCallId, "v1");
});

await test("a run that ended in an error teaches no recipe", () => {
  const branch = [
    user("Почини кнопку"),
    verifyCall("v1", "typecheck"),
    verifyResult("v1"),
    finalReply("error"),
  ];
  assert.deepEqual(extractRecipeFacts(branch), []);
});

await test("a shell check counts, a plain listing does not", () => {
  const shellCall = (id: string, command: string): Entry => ({
    type: "message",
    message: {
      role: "assistant",
      content: [{ type: "toolCall", id, name: "bash", arguments: { command } }],
    },
  });
  const shellResult = (id: string): Entry => ({
    type: "message",
    timestamp: "2026-12-13T10:01:00.000Z",
    message: { role: "toolResult", toolName: "bash", toolCallId: id, isError: false, content: [] },
  });
  const withCheck = extractRecipeFacts([
    user("Прогони проверки"),
    shellCall("b1", "pnpm --filter @pi-gui/desktop typecheck"),
    shellResult("b1"),
    finalReply(),
  ]);
  assert.equal(withCheck.length, 1);
  assert.match(withCheck[0]!.text, /typecheck/);

  const listing = extractRecipeFacts([
    user("Посмотри файлы"),
    shellCall("b2", "ls -la"),
    shellResult("b2"),
    finalReply(),
  ]);
  assert.deepEqual(listing, []);
});

await test("a shell verification with non-zero exit details does not become a recipe", () => {
  const branch = [
    user("Прогони тесты"),
    {
      type: "message",
      message: {
        role: "assistant",
        content: [
          { type: "toolCall", id: "s1", name: "bash", arguments: { command: "pnpm test" } },
        ],
      },
    },
    {
      type: "message",
      timestamp: "2026-12-13T10:01:00.000Z",
      message: {
        role: "toolResult",
        toolName: "bash",
        toolCallId: "s1",
        isError: false,
        details: { piGuiShell: { exitCode: 1 } },
        content: [{ type: "text", text: "tests failed" }],
      },
    },
    finalReply(),
  ];
  assert.deepEqual(extractRecipeFacts(branch), []);
});

await test("a prompt carrying a credential is not copied into a recipe", () => {
  const branch = [
    user("Запусти с Authorization: Bearer sk-live-abcdefghijklmnop"),
    verifyCall("v1", "typecheck"),
    verifyResult("v1"),
    finalReply(),
  ];
  assert.deepEqual(extractRecipeFacts(branch), []);
});

await test("the same verification sequence maps to one recipe id", () => {
  const first = extractRecipeFacts([
    user("Первая задача"),
    verifyCall("v1", "typecheck"),
    verifyResult("v1"),
    finalReply(),
  ])[0];
  const second = extractRecipeFacts([
    user("Другая задача"),
    verifyCall("v9", "typecheck"),
    verifyResult("v9"),
    finalReply(),
  ])[0];
  assert.equal(first?.id, second?.id);
});

await test("the extension saves one recipe and keeps at most eight", async () => {
  const { recipeFactsExtension } = await import("../dist/recipe-facts.js");
  const { ProjectNoteStore } = await import("../dist/project-notes.js");
  const root = await mkdtemp(join(tmpdir(), "pi-recipes-"));
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  await recipeFactsExtension(root)({
    on(name: string, handler: (event: unknown, ctx: unknown) => unknown) {
      handlers.set(name, handler);
    },
  } as never);
  const ctxFor = (check: string) => ({
    model: { baseUrl: "http://127.0.0.1:1234/v1" },
    sessionManager: {
      getBranch: () => [
        user(`Задача ${check}`),
        verifyCall("v1", check),
        verifyResult("v1"),
        finalReply(),
      ],
    },
    ui: { notify() {} },
  });
  await handlers.get("agent_end")!({ messages: [] }, ctxFor("build"));
  const saved = await new ProjectNoteStore(root).read();
  assert.equal(saved.length, 1);
  assert.match(saved[0]!.text, /project_verify build/);
  assert.equal(saved[0]!.source.fingerprintKind, "none");
  assert.equal(saved[0]!.source.workspaceFingerprint, undefined);
  const raw = JSON.parse(await readFile(join(root, ".pi", "project-notes.json"), "utf8")) as {
    notes: { id: string }[];
  };
  assert.equal(raw.notes.length, 1);

  // Nine distinct recipes leave eight: the oldest one is evicted, not the newest.
  for (let index = 0; index < 9; index += 1)
    await handlers.get("agent_end")!({ messages: [] }, ctxFor(`check-${index}`));
  const after = await new ProjectNoteStore(root).read();
  assert.equal(after.length, 8);
  assert.ok(after.some((note) => note.text.includes("check-8")));
});

await test("recipe freshness follows manifests and referenced files", async () => {
  const { recipeFactsExtension } = await import("../dist/recipe-facts.js");
  const { ProjectNoteStore } = await import("../dist/project-notes.js");
  const root = await mkdtemp(join(tmpdir(), "pi-recipes-fresh-"));
  await writeFile(join(root, "package.json"), '{"name":"fixture"}\n');
  await writeFile(join(root, "tsconfig.json"), "{}\n");
  await writeFile(join(root, "unrelated.txt"), "one\n");
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  await recipeFactsExtension(root)({
    on(name: string, handler: (event: unknown, ctx: unknown) => unknown) {
      handlers.set(name, handler);
    },
  } as never);
  const branch = [
    user("Проверь сборку"),
    verifyCall("v1", "build"),
    verifyResult("v1"),
    finalReply(),
  ];
  const ctx = {
    model: { baseUrl: "http://127.0.0.1:47831/v1" },
    sessionManager: { getBranch: () => branch },
    ui: { notify() {} },
  };
  await handlers.get("agent_end")!({ messages: [] }, ctx);
  const store = new ProjectNoteStore(root);
  const saved = (await store.read())[0]!;
  assert.equal(saved.source.fingerprintKind, "paths");
  assert.ok(saved.source.paths?.includes("package.json"));
  assert.deepEqual(saved.source.workingCommands, ["project_verify build"]);
  assert.equal((await store.readCurrent()).length, 1);

  await writeFile(join(root, "unrelated.txt"), "two\n");
  assert.equal((await store.readCurrent()).length, 1);
  await writeFile(join(root, "package.json"), '{"name":"changed"}\n');
  assert.equal((await store.readCurrent()).length, 0);
  assert.equal((await store.read()).length, 1, "stale recipe stays in history until forgotten");
});

await test("a recipe with the same verification intent replaces the old package-manager command", async () => {
  const { recipeFactsExtension } = await import("../dist/recipe-facts.js");
  const { ProjectNoteStore } = await import("../dist/project-notes.js");
  const root = await mkdtemp(join(tmpdir(), "pi-recipes-intent-"));
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  await recipeFactsExtension(root)({
    on(name: string, handler: (event: unknown, ctx: unknown) => unknown) {
      handlers.set(name, handler);
    },
  } as never);
  const shellBranch = (command: string) => [
    user("Собери проект"),
    {
      type: "message",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: "s1", name: "bash", arguments: { command } }],
      },
    },
    {
      type: "message",
      timestamp: "2026-12-13T10:01:00.000Z",
      message: {
        role: "toolResult",
        toolName: "bash",
        toolCallId: "s1",
        isError: false,
        content: [{ type: "text", text: "built" }],
      },
    },
    finalReply(),
  ];
  const ctxFor = (command: string) => ({
    model: { baseUrl: "http://127.0.0.1:47831/v1" },
    sessionManager: { getBranch: () => shellBranch(command) },
    ui: { notify() {} },
  });
  await handlers.get("agent_end")!({ messages: [] }, ctxFor("npm run build"));
  await handlers.get("agent_end")!({ messages: [] }, ctxFor("pnpm run build"));
  const recipes = (await new ProjectNoteStore(root).read()).filter((note) =>
    note.tags.includes("recipe"),
  );
  assert.equal(recipes.length, 1);
  assert.match(recipes[0]!.text, /pnpm run build/);
  assert.equal(recipes[0]!.source.intentKey, "recipe:sh:build");
  assert.deepEqual(recipes[0]!.source.workingCommands, ["pnpm run build"]);
});

await test("a new recipe replaces a legacy recipe with the same verification intent", async () => {
  const { recipeFactsExtension } = await import("../dist/recipe-facts.js");
  const { ProjectNoteStore } = await import("../dist/project-notes.js");
  const root = await mkdtemp(join(tmpdir(), "pi-recipes-legacy-"));
  const store = new ProjectNoteStore(root);
  await store.put({
    id: "recipe-legacy-old",
    text: 'For "сборка" these checks worked: npm run build',
    tags: ["recipe", "verification"],
    checkedAt: "2026-12-01T10:00:00.000Z",
    source: {
      kind: "tool",
      id: "old",
      toolName: "bash",
      excerpt: "npm run build",
      fingerprintKind: "none",
    },
  });
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  await recipeFactsExtension(root)({
    on(name: string, handler: (event: unknown, ctx: unknown) => unknown) {
      handlers.set(name, handler);
    },
  } as never);
  await handlers.get("agent_end")!(
    { messages: [] },
    {
      model: { baseUrl: "http://127.0.0.1:47831/v1" },
      sessionManager: {
        getBranch: () => [
          user("Собери проект"),
          {
            type: "message",
            message: {
              role: "assistant",
              content: [
                {
                  type: "toolCall",
                  id: "s1",
                  name: "bash",
                  arguments: { command: "pnpm run build" },
                },
              ],
            },
          },
          {
            type: "message",
            timestamp: "2026-12-13T10:01:00.000Z",
            message: {
              role: "toolResult",
              toolName: "bash",
              toolCallId: "s1",
              isError: false,
              content: [{ type: "text", text: "built" }],
            },
          },
          finalReply(),
        ],
      },
      ui: { notify() {} },
    },
  );
  const recipes = (await store.read()).filter((note) => note.tags.includes("recipe"));
  assert.equal(recipes.length, 1);
  assert.match(recipes[0]!.text, /pnpm run build/);
});

await test("a run that executed a recipe's verification check counts as helped", async () => {
  const { recipeFactsExtension } = await import("../dist/recipe-facts.js");
  const { ProjectNoteStore } = await import("../dist/project-notes.js");
  const root = await mkdtemp(join(tmpdir(), "pi-recipes-helped-"));
  const store = new ProjectNoteStore(root);
  await store.put({
    id: "recipe-help",
    text: 'For "Проверь типы" these checks worked: project_verify typecheck; project_verify files',
    tags: ["recipe", "verification"],
    checkedAt: "2026-12-13T10:00:00.000Z",
    source: {
      kind: "tool",
      id: "call-a",
      toolName: "project_verify",
      excerpt: "project_verify typecheck; project_verify files",
      intentKey: "recipe:pv:typecheck,pv:files",
      workingCommands: ["project_verify typecheck", "project_verify files"],
      fingerprintKind: "none",
    },
  });
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  await recipeFactsExtension(root)({
    on(name: string, handler: (event: unknown, ctx: unknown) => unknown) {
      handlers.set(name, handler);
    },
  } as never);
  const branch = [
    user("Проверь типы в проекте"),
    {
      type: "message",
      message: {
        role: "assistant",
        content: [
          { type: "toolCall", id: "v1", name: "project_verify", arguments: { check: "typecheck" } },
        ],
      },
    },
  ];
  await handlers.get("agent_end")!(
    { messages: [] },
    {
      model: { baseUrl: "http://127.0.0.1:47831/v1" },
      sessionManager: { getBranch: () => branch },
      ui: { notify() {} },
    },
  );
  const saved = (await store.read()).find((item) => item.id === "recipe-help")!;
  assert.equal(saved.usage?.applied, 1);
  assert.equal(saved.usage?.helped, 1);
});
