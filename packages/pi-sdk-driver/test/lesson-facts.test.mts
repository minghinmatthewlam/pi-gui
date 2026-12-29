import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { extractLessonFacts } from "../dist/lesson-facts.js";

type Entry = Record<string, unknown>;

const call = (id: string, command: string, tool = "bash"): Entry => ({
  type: "message",
  id: `call-${id}`,
  message: {
    role: "assistant",
    content: [{ type: "toolCall", id, name: tool, arguments: { command } }],
  },
});

const result = (id: string, text: string, isError: boolean, tool = "bash"): Entry => ({
  type: "message",
  id: `result-${id}`,
  message: {
    role: "toolResult",
    toolName: tool,
    toolCallId: id,
    isError,
    content: [{ type: "text", text }],
  },
});

await test("a failed command followed by a working variant becomes one lesson", () => {
  const branch = [
    call("a", "npm run build"),
    result("a", "npm : The term 'npm' is not recognized", true),
    call("b", 'cmd /c "npm run build"'),
    result("b", "build passed", false),
  ];
  const lessons = extractLessonFacts(branch);
  assert.equal(lessons.length, 1);
  const lesson = lessons[0]!;
  assert.match(lesson.id, /^lesson-[a-z0-9]{6,16}$/);
  assert.match(lesson.text, /npm run build/);
  assert.match(lesson.text, /cmd \/c/);
  assert.equal(lesson.evidenceCallId, "b");
  assert.deepEqual([...lesson.tags].sort(), ["bash", "lesson"]);
});

await test("a failure with no working variant teaches nothing", () => {
  const branch = [call("a", "npm run build"), result("a", "boom", true)];
  assert.deepEqual(extractLessonFacts(branch), []);
});

await test("an identical retry is not a lesson", () => {
  const branch = [
    call("a", "npm run build"),
    result("a", "boom", true),
    call("b", "npm run build"),
    result("b", "boom again", false),
  ];
  assert.deepEqual(extractLessonFacts(branch), []);
});

await test("an unrelated later command is not a lesson", () => {
  const branch = [
    call("a", "npm run build"),
    result("a", "boom", true),
    call("b", "git status"),
    result("b", "clean", false),
  ];
  assert.deepEqual(extractLessonFacts(branch), []);
});

await test("commands carrying credentials never become lessons", () => {
  const branch = [
    call("a", 'curl -H "Authorization: Bearer sk-live-abcdefghijklmnop" https://example.test'),
    result("a", "401", true),
    call("b", 'curl -H "Authorization: Bearer glue-abcdefghijklmnop" https://example.test'),
    result("b", "200", false),
  ];
  assert.deepEqual(extractLessonFacts(branch), []);
});

await test("a lesson is only produced after the success, and the same pair stays one lesson", () => {
  const branch = [
    call("a", "npm run build"),
    result("a", "boom", true),
    call("b", 'cmd /c "npm run build"'),
    result("b", "ok", false),
    call("c", "npm run build"),
    result("c", "boom", true),
    call("d", 'cmd /c "npm run build"'),
    result("d", "ok", false),
  ];
  const lessons = extractLessonFacts(branch);
  assert.equal(lessons.length, 1);
  assert.equal(lessons[0]?.evidenceCallId, "b");
});

await test("the extension saves a lesson as a project note and drops it when source changes", async () => {
  const { lessonFactsExtension } = await import("../dist/lesson-facts.js");
  const { ProjectNoteStore } = await import("../dist/project-notes.js");
  const root = await mkdtemp(join(tmpdir(), "pi-lessons-"));
  await writeFile(join(root, "source.ts"), "export const value = 1;");
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  await lessonFactsExtension(root)({
    on(name: string, handler: (event: unknown, ctx: unknown) => unknown) {
      handlers.set(name, handler);
    },
  } as never);
  const branch = [
    {
      type: "message",
      timestamp: "2026-12-13T10:00:00.000Z",
      message: { role: "user", content: [] },
    },
    call("a", "npm run build"),
    result("a", "npm : not recognized", true),
    call("b", 'cmd /c "npm run build"'),
    result("b", "build passed", false),
  ];
  const ctx = {
    model: { baseUrl: "http://127.0.0.1:47831/v1" },
    sessionManager: { getBranch: () => branch },
    ui: { notify() {} },
  };
  await handlers.get("agent_end")!({ messages: [] }, ctx);
  const saved = await new ProjectNoteStore(root).read();
  assert.equal(saved.length, 1);
  assert.match(saved[0]!.text, /cmd \/c/);
  assert.equal(saved[0]!.source.kind, "tool");
  assert.equal(saved[0]!.source.id, "b");
  assert.equal(saved[0]!.source.toolName, "bash");
  assert.equal(saved[0]!.source.fingerprintKind, "none");
  assert.equal(saved[0]!.source.workspaceFingerprint, undefined);

  // Learning is a local file write, so cloud models learn too. Only automatic injection is
  // policy-gated (no-egress), not recording.
  const remoteRoot = await mkdtemp(join(tmpdir(), "pi-lessons-remote-"));
  const remoteHandlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  await lessonFactsExtension(remoteRoot)({
    on(name: string, handler: (event: unknown, ctx: unknown) => unknown) {
      remoteHandlers.set(name, handler);
    },
  } as never);
  await remoteHandlers.get("agent_end")!(
    { messages: [] },
    { ...ctx, model: { baseUrl: "https://api.example.test/v1" } },
  );
  assert.equal((await new ProjectNoteStore(remoteRoot).read()).length, 1);

  // A command lesson without file references does not depend on unrelated source edits;
  // a lesson that names a file is scoped to that file (see the next test).
  await writeFile(join(root, "source.ts"), "export const value = 2;");
  assert.equal((await new ProjectNoteStore(root).readCurrent()).length, 1);
  assert.equal((await new ProjectNoteStore(root).read()).length, 1);
});

await test("learning can be switched off without touching saved notes", async () => {
  const { lessonFactsExtension } = await import("../dist/lesson-facts.js");
  const { ProjectNoteStore } = await import("../dist/project-notes.js");
  const root = await mkdtemp(join(tmpdir(), "pi-lessons-off-"));
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  await lessonFactsExtension(root)({
    on(name: string, handler: (event: unknown, ctx: unknown) => unknown) {
      handlers.set(name, handler);
    },
  } as never);
  const branch = [
    call("a", "npm run build"),
    result("a", "npm : not recognized", true),
    call("b", 'cmd /c "npm run build"'),
    result("b", "build passed", false),
  ];
  const previous = process.env.PI_GUI_LESSON_FACTS;
  process.env.PI_GUI_LESSON_FACTS = "0";
  try {
    await handlers.get("agent_end")!(
      { messages: [] },
      {
        model: { baseUrl: "http://127.0.0.1:1234/v1" },
        sessionManager: { getBranch: () => branch },
        ui: { notify() {} },
      },
    );
  } finally {
    if (previous === undefined) delete process.env.PI_GUI_LESSON_FACTS;
    else process.env.PI_GUI_LESSON_FACTS = previous;
  }
  assert.deepEqual(await new ProjectNoteStore(root).read(), []);
});

await test("the settings switch disables learning without a restart", async () => {
  const { lessonFactsExtension } = await import("../dist/lesson-facts.js");
  const { ProjectNoteStore } = await import("../dist/project-notes.js");
  const root = await mkdtemp(join(tmpdir(), "pi-lessons-toggle-"));
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  let enabled = false;
  await lessonFactsExtension(
    root,
    () => enabled,
  )({
    on(name: string, handler: (event: unknown, ctx: unknown) => unknown) {
      handlers.set(name, handler);
    },
  } as never);
  const branch = [
    call("a", "npm run build"),
    result("a", "npm : not recognized", true),
    call("b", 'cmd /c "npm run build"'),
    result("b", "build passed", false),
  ];
  const ctx = {
    model: { baseUrl: "http://127.0.0.1:1234/v1" },
    sessionManager: { getBranch: () => branch },
    ui: { notify() {} },
  };
  await handlers.get("agent_end")!({ messages: [] }, ctx);
  assert.deepEqual(await new ProjectNoteStore(root).read(), []);
  enabled = true;
  await handlers.get("agent_end")!({ messages: [] }, ctx);
  assert.equal((await new ProjectNoteStore(root).read()).length, 1);
});

await test("a lesson about a file is scoped to that file, not the whole project", async () => {
  const { lessonFactsExtension } = await import("../dist/lesson-facts.js");
  const { ProjectNoteStore } = await import("../dist/project-notes.js");
  const root = await mkdtemp(join(tmpdir(), "pi-lessons-scope-"));
  await writeFile(join(root, "verify.mjs"), "export const ok = false;\n");
  await writeFile(join(root, "unrelated.mjs"), "export const x = 1;\n");
  const branch = [
    call("a", "node verify.mjs"),
    result("a", "guard failed", true),
    call("b", "ALLOW=1 node verify.mjs"),
    result("b", "checks passed", false),
  ];
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  await lessonFactsExtension(root)({
    on(name: string, handler: (event: unknown, ctx: unknown) => unknown) {
      handlers.set(name, handler);
    },
  } as never);
  await handlers.get("agent_end")!(
    { messages: [] },
    {
      model: { baseUrl: "http://127.0.0.1:47831/v1" },
      sessionManager: { getBranch: () => branch },
      ui: { notify() {} },
    },
  );
  const saved = await new ProjectNoteStore(root).read();
  assert.equal(saved.length, 1);
  assert.equal(saved[0]!.source.fingerprintKind, "paths");
  assert.deepEqual(saved[0]!.source.paths, ["verify.mjs"]);

  await writeFile(join(root, "unrelated.mjs"), "export const x = 2;\n");
  assert.equal((await new ProjectNoteStore(root).readCurrent()).length, 1);

  await writeFile(join(root, "verify.mjs"), "export const ok = true;\n");
  assert.equal((await new ProjectNoteStore(root).readCurrent()).length, 0);
});

await test("a run that reused a lesson's working command is counted as helped", async () => {
  const { lessonFactsExtension } = await import("../dist/lesson-facts.js");
  const { ProjectNoteStore } = await import("../dist/project-notes.js");
  const root = await mkdtemp(join(tmpdir(), "pi-lessons-helped-"));
  const store = new ProjectNoteStore(root);
  await store.put({
    id: "lesson-help",
    text: '"node verify.mjs" failed; "ALLOW=1 node verify.mjs" worked',
    tags: ["lesson", "bash"],
    checkedAt: "2026-12-13T10:00:00.000Z",
    source: {
      kind: "tool",
      id: "call-a",
      toolName: "bash",
      excerpt: "failed then worked",
      fingerprintKind: "none",
      workingCommand: "ALLOW=1 node verify.mjs",
    },
  });
  await store.recordUsage(["lesson-help"], [], "2026-12-13T10:01:00.000Z");

  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  await lessonFactsExtension(root)({
    on(name: string, handler: (event: unknown, ctx: unknown) => unknown) {
      handlers.set(name, handler);
    },
  } as never);
  const branch = [
    {
      type: "message",
      timestamp: "2026-12-13T10:02:00.000Z",
      message: {
        role: "user",
        content: [{ type: "text", text: "Запусти node verify.mjs и добейся успеха" }],
      },
    },
    call("b", "ALLOW=1 node verify.mjs"),
    result("b", "checks passed", false),
  ];
  await handlers.get("agent_end")!(
    { messages: [] },
    {
      model: { baseUrl: "http://127.0.0.1:47831/v1" },
      sessionManager: { getBranch: () => branch },
      ui: { notify() {} },
    },
  );
  const saved = (await store.read()).find((item) => item.id === "lesson-help")!;
  assert.equal(saved.usage?.applied, 2, "the help also counts as an application");
  assert.equal(saved.usage?.helped, 1);
});

await test("a shell result with a non-zero exit code and isError=false is still a failure", () => {
  const branch = [
    call("a", "node verify.mjs"),
    {
      type: "message",
      id: "result-a",
      message: {
        role: "toolResult",
        toolName: "bash",
        toolCallId: "a",
        isError: false,
        details: { piGuiShell: { exitCode: 1 } },
        content: [{ type: "text", text: "(no output)" }],
      },
    },
    call("b", "ALLOW=1 node verify.mjs"),
    result("b", "checks passed", false),
  ];
  const lessons = extractLessonFacts(branch);
  assert.equal(lessons.length, 1);
  assert.match(lessons[0]!.text, /ALLOW=1/);
});

await test("the same tool running a different script is not a lesson", () => {
  const branch = [
    call("a", "npm run build"),
    result("a", "build failed", true),
    call("b", "npm run test"),
    result("b", "tests passed", false),
  ];
  assert.deepEqual(extractLessonFacts(branch), []);
});

await test("one failed command consumes one success and does not spawn two lessons", () => {
  const branch = [
    call("a", "npm run build"),
    result("a", "build failed", true),
    call("b", 'cmd /c "npm run build"'),
    result("b", "ok", false),
    call("c", "pnpm run build"),
    result("c", "ok", false),
  ];
  const lessons = extractLessonFacts(branch);
  assert.equal(lessons.length, 1);
  assert.equal(lessons[0]?.evidenceCallId, "b");
});

await test("a newer fix for the same failed command replaces the conflicting lesson", async () => {
  const { lessonFactsExtension } = await import("../dist/lesson-facts.js");
  const { ProjectNoteStore } = await import("../dist/project-notes.js");
  const root = await mkdtemp(join(tmpdir(), "pi-lessons-conflict-"));
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  await lessonFactsExtension(root)({
    on(name: string, handler: (event: unknown, ctx: unknown) => unknown) {
      handlers.set(name, handler);
    },
  } as never);
  const branchFor = (worked: string) => [
    call("a", "node verify.mjs"),
    result("a", "guard failed", true),
    call("b", worked),
    result("b", "checks passed", false),
  ];
  const ctx = (worked: string) => ({
    model: { baseUrl: "http://127.0.0.1:47831/v1" },
    sessionManager: { getBranch: () => branchFor(worked) },
    ui: { notify() {} },
  });
  await handlers.get("agent_end")!({ messages: [] }, ctx("ALLOW=1 node verify.mjs"));
  await handlers.get("agent_end")!({ messages: [] }, ctx("ALLOW=2 node verify.mjs"));
  const lessons = (await new ProjectNoteStore(root).read()).filter((note) =>
    note.tags.includes("lesson"),
  );
  assert.equal(lessons.length, 1);
  assert.match(lessons[0]!.text, /ALLOW=2/);
  assert.match(lessons[0]!.source.intentKey ?? "", /^lesson:bash:[a-f0-9]{12}$/);
  assert.deepEqual(lessons[0]!.source.workingCommands, ["ALLOW=2 node verify.mjs"]);
});
