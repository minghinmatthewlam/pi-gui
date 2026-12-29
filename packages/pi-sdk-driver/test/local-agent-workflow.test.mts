import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localToolGuidanceExtension } from "../dist/local-tool-guidance.js";
import { taskReadinessExtension } from "../dist/task-readiness.js";
import { projectNotesExtension } from "../dist/project-notes-extension.js";
import { limitRepeatedLocalTools } from "../dist/local-only.js";
import { isLoopbackModel, shellFailureClass } from "../dist/local-only.js";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

type Handler = (event: unknown, ctx: unknown) => unknown;
await test("local endpoints reject credentials and remote hosts while allowing IPv4 and IPv6 loopback", () => {
  for (const baseUrl of ["http://user:secret@localhost:1234/v1", "https://example.com/v1"])
    assert.equal(isLoopbackModel({ baseUrl }), false);
  for (const baseUrl of [
    "http://localhost:1234/v1",
    "http://127.0.0.1:8080/v1",
    "http://[::1]:8080/v1",
  ])
    assert.equal(isLoopbackModel({ baseUrl }), true);
});
async function hooksFor(factory: ExtensionFactory) {
  const hooks = new Map<string, Handler>();
  await factory({
    on(name: string, handler: unknown) {
      hooks.set(name, handler as unknown as Handler);
    },
    getAllTools: () =>
      [
        "read",
        "bash",
        "project_pointers",
        "grep",
        "tool_search",
        "transcript_output",
        "task_checklist",
        "project_verify",
        "project_notes",
      ].map((name) => ({ name })),
    registerTool() {},
    registerFlag() {},
    getFlag: () => undefined,
    registerMessageRenderer() {},
    appendEntry() {},
  } as unknown as Parameters<ExtensionFactory>[0]);
  return hooks;
}

await test("readiness and notes extend SDK sections without forcing away path rules", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-prompt-sections-"));
  const event = {
    messageType: "user",
    prompt: "Fix the build",
    systemPromptOptions: { appendSystemPrompt: "Existing rule" },
  };
  const ctx = {
    model: { baseUrl: "http://localhost:1234/v1" },
    sessionManager: { getBranch: () => [] },
  };
  for (const factory of [
    localToolGuidanceExtension,
    taskReadinessExtension,
    projectNotesExtension(root),
  ]) {
    const hooks = await hooksFor(factory);
    assert.equal(await hooks.get("before_agent_start")!(event, ctx), undefined);
  }
  assert.match(event.systemPromptOptions.appendSystemPrompt, /Existing rule/);
  assert.match(event.systemPromptOptions.appendSystemPrompt, /task_checklist/);
  assert.match(event.systemPromptOptions.appendSystemPrompt, /project_notes/);
});

await test("repeat limits reset only after successful file changes or a new request", async () => {
  const hooks = await hooksFor(limitRepeatedLocalTools);
  const command = { toolName: "bash", input: { command: "npm test" } };
  for (let i = 0; i < 3; i++) assert.equal(await hooks.get("tool_call")!(command, {}), undefined);
  assert.equal(((await hooks.get("tool_call")!(command, {})) as { block: boolean }).block, true);
  await hooks.get("tool_result")!({ toolName: "write", isError: true }, {});
  assert.equal(((await hooks.get("tool_call")!(command, {})) as { block: boolean }).block, true);
  await hooks.get("tool_result")!({ toolName: "write", isError: false }, {});
  assert.equal(await hooks.get("tool_call")!(command, {}), undefined);
  await hooks.get("before_agent_start")!({}, {});
  assert.equal(await hooks.get("tool_call")!(command, {}), undefined);
});

await test("stash creation and repeated verification intents are capped without blocking pop", async () => {
  const hooks = await hooksFor(limitRepeatedLocalTools);
  const call = (command: string) =>
    hooks.get("tool_call")!({ toolName: "bash", input: { command } }, {}) as {
      block?: boolean;
    };
  const push = (suffix = "") =>
    call(`Set-Location D:\\Projects\\PIGUI; git stash push -- apps/desktop/src/App.tsx ${suffix}`);
  assert.equal(push("")?.block, undefined);
  assert.equal(push("| Out-String")?.block, undefined);
  // Popping the existing stash must remain available: blocking it could strand changes.
  assert.equal(call("Set-Location D:\\Projects\\PIGUI; git stash pop")?.block, undefined);
  assert.equal(push("2>&1")?.block, true);

  const verify = (suffix = "") =>
    call(
      `Set-Location D:\\Projects\\PIGUI; pnpm exec playwright test -c apps/desktop/playwright.config.ts apps/desktop/tests/core/extension-cards.spec.ts ${suffix}`,
    );
  assert.equal(verify("")?.block, undefined);
  assert.equal(verify("--reporter=line")?.block, undefined);
  assert.equal(verify("--workers=1")?.block, undefined);
  assert.equal(verify("--max-failures=1")?.block, true);

  // A successful rebuild is progress and starts a fresh verification budget.
  assert.equal(
    call("cd D:\\Projects\\PIGUI\\packages\\pi-sdk-driver; pnpm build")?.block,
    undefined,
  );
  await hooks.get("tool_result")!(
    {
      toolName: "bash",
      isError: false,
      input: { command: "pnpm build" },
      content: [],
    },
    {},
  );
  assert.equal(verify("after-build")?.block, undefined);

  // A successful edit is real progress and resets both caps.
  await hooks.get("tool_result")!({ toolName: "edit", isError: false }, {});
  assert.equal(verify("after-edit")?.block, undefined);
});

await test("a piped test command is blocked because the pipe hides its exit code", async () => {
  const hooks = await hooksFor(limitRepeatedLocalTools);
  const call = (command: string) =>
    hooks.get("tool_call")!({ toolName: "bash", input: { command } }, {}) as {
      block?: boolean;
      reason?: string;
    };
  const piped = call(
    "Set-Location D:\\Projects\\PIGUI; pnpm exec playwright test -c apps/desktop/playwright.config.ts apps/desktop/tests/core/extension-cards.spec.ts 2>&1 | Select-Object -First 45",
  );
  assert.equal(piped.block, true);
  assert.match(piped.reason ?? "", /hides its exit code/);
  assert.equal(
    call(
      "Set-Location D:\\Projects\\PIGUI; pnpm exec playwright test -c apps/desktop/playwright.config.ts apps/desktop/tests/core/extension-cards.spec.ts",
    )?.block,
    undefined,
  );
  // Typecheck is not a test runner; its piped output is allowed.
  assert.equal(
    call("Set-Location D:\\Projects\\PIGUI; pnpm typecheck | Select-Object -Last 5")?.block,
    undefined,
  );
});

await test("quoted pipe characters in test-name-pattern are not shell pipelines", async () => {
  const hooks = await hooksFor(limitRepeatedLocalTools);
  const call = (command: string) =>
    hooks.get("tool_call")!({ toolName: "bash", input: { command } }, {}) as {
      block?: boolean;
      reason?: string;
    };
  for (const command of [
    'node --test --test-isolation=none --test-name-pattern="symlink/junction|sibling-prefix|legitimate" test/server.test.js',
    "node --test --test-isolation=none --test-name-pattern='a|b' test/server.test.js",
  ])
    assert.equal(call(command)?.block, undefined, command);
  assert.equal(
    call("node --test test/server.test.js | Select-Object -First 1")?.block,
    true,
    "a real pipeline after a test runner is still blocked",
  );
});

await test("a passing node test starts a fresh verification budget for a later isolating run", async () => {
  // R6 T20.1: the passing csv test did not reset the counter, so the cart-only rerun was
  // denied as the fourth verification of a correct no-op.
  const hooks = await hooksFor(limitRepeatedLocalTools);
  const call = (command: string) =>
    hooks.get("tool_call")!({ toolName: "bash", input: { command } }, {}) as {
      block?: boolean;
    };
  const result = (command: string, isError: boolean, text: string) =>
    hooks.get("tool_result")!(
      { toolName: "bash", isError, input: { command }, content: [{ type: "text", text }] },
      {},
    );
  assert.equal(call("node --test test/")?.block, undefined);
  await result("node --test test/", true, "Cannot find module");
  assert.equal(call("node --test test/csv.test.js test/cart.test.js")?.block, undefined);
  await result("node --test test/csv.test.js test/cart.test.js", true, "80 !== 90");
  assert.equal(call("node --test test/csv.test.js")?.block, undefined);
  await result("node --test test/csv.test.js", false, "pass 1");
  assert.equal(
    call("node --test test/cart.test.js")?.block,
    undefined,
    "a passing check is progress and must not spend the budget of a later isolating run",
  );
});

await test("pipe advice stops recommending a rerun once the verification budget is spent", async () => {
  // R6 T20.1: the pipe denial said "rerun without |" and the rerun was then denied.
  const hooks = await hooksFor(limitRepeatedLocalTools);
  const call = (command: string) =>
    hooks.get("tool_call")!({ toolName: "bash", input: { command } }, {}) as {
      block?: boolean;
      reason?: string;
    };
  const failing = "node --test test/cart.test.js";
  for (let i = 0; i < 3; i++) {
    assert.equal(call(failing)?.block, undefined);
    await hooks.get("tool_result")!(
      {
        toolName: "bash",
        isError: true,
        input: { command: failing },
        content: [{ type: "text", text: `failure ${i}` }],
      },
      {},
    );
  }
  const piped = call("node --test test/cart.test.js 2>&1 | Select-String 'fail'");
  assert.equal(piped.block, true);
  assert.match(piped.reason ?? "", /hides its exit code/);
  assert.match(piped.reason ?? "", /budget is spent/);
  assert.doesNotMatch(piped.reason ?? "", /Rerun the same test without/);
});

await test("a test inside an input pipeline is allowed only with an explicit failure exit", async () => {
  const check = async (command: string) => {
    const hooks = await hooksFor(limitRepeatedLocalTools);
    return hooks.get("tool_call")!({ toolName: "bash", input: { command } }, {}) as {
      block?: boolean;
      reason?: string;
    };
  };
  const safeInputLoop =
    "$fail=0; 1..2 | ForEach-Object {node --test test/checkout.test.js > $null 2>&1; if($LASTEXITCODE -ne 0){$fail++}}; if($fail){exit 1}";
  assert.equal((await check(safeInputLoop))?.block, undefined);
  assert.equal(
    (
      await check(
        "$fail=0; foreach($i in 1..2){node --test test/checkout.test.js; if($LASTEXITCODE -ne 0){$fail++}}; if($fail){exit 1}",
      )
    )?.block,
    undefined,
  );
  const unsafeLoop = "1..2 | ForEach-Object {node --test test/checkout.test.js}";
  const unsafeLoopResult = await check(unsafeLoop);
  assert.equal(unsafeLoopResult.block, true);
  assert.match(unsafeLoopResult.reason ?? "", /hides its exit code/);
  assert.equal(
    (await check("node --test test/checkout.test.js | Select-Object -First 1"))?.block,
    true,
  );
  // Text `exit` is not proof that the exit runs.
  assert.equal(
    (await check("$fail=0; 1..2 | ForEach-Object {node --test test/checkout.test.js}; # exit 1"))
      ?.block,
    true,
  );
  assert.equal(
    (
      await check(
        "$fail=0; 1..2 | ForEach-Object {node --test test/checkout.test.js; if($false){exit 1}}; if($fail){exit 1}",
      )
    )?.block,
    true,
  );
  assert.equal(
    (
      await check(
        "$fail=0; 1..2 | ForEach-Object {node --test test/checkout.test.js; $m='exit 1'}; if($fail){exit 1}",
      )
    )?.block,
    true,
  );
  // A syntactically correct increment is not proof it is reachable or tied to a failure.
  assert.equal(
    (
      await check(
        "$fail=0; 1..2 | ForEach-Object {node --test test/checkout.test.js > $null 2>&1; if($false){if($LASTEXITCODE -ne 0){$fail++}}}; exit $fail",
      )
    )?.block,
    true,
  );
  assert.equal(
    (
      await check(
        "$fail=0; 1..2 | ForEach-Object {node --test test/checkout.test.js > $null 2>&1; if($LASTEXITCODE -eq 0){$fail++}}; exit $fail",
      )
    )?.block,
    true,
  );
  // A reset of the exit status or counter after a failure is the same false green.
  assert.equal(
    (
      await check(
        "$fail=0; 1..2 | ForEach-Object {node --test test/checkout.test.js > $null 2>&1; $LASTEXITCODE=0; if($LASTEXITCODE -ne 0){$fail++}}; exit $fail",
      )
    )?.block,
    true,
  );
  assert.equal(
    (
      await check(
        "$fail=0; 1..2 | ForEach-Object {node --test test/checkout.test.js > $null 2>&1; if($LASTEXITCODE -ne 0){$fail++}; $fail=0}; exit $fail",
      )
    )?.block,
    true,
  );
  // Dead wrappers around the pipeline and increments outside the loop are not proof.
  assert.equal(
    (
      await check(
        "$fail=0; if($false){1..2 | ForEach-Object {node --test test/checkout.test.js; if($LASTEXITCODE -ne 0){$fail++}}}; if($fail){exit 1}",
      )
    )?.block,
    true,
  );
  assert.equal(
    (
      await check(
        "$fail=0; 1..2 | ForEach-Object {node --test test/checkout.test.js}; if($LASTEXITCODE -ne 0){$fail++}; exit $fail",
      )
    )?.block,
    true,
  );
  assert.equal(
    (
      await check(
        "$fail=0; 1..2 | ForEach-Object {node --test test/a.test.js; node --test test/b.test.js; if($LASTEXITCODE -ne 0){$fail++}}; exit $fail",
      )
    )?.block,
    true,
  );
  // The canonical shape stays available with both final forms.
  assert.equal(
    (
      await check(
        "$fail=0; 1..2 | ForEach-Object {node --test test/checkout.test.js > $null 2>&1; if($LASTEXITCODE -ne 0){$fail++}}; exit $fail",
      )
    )?.block,
    undefined,
  );
});

await test("blocked variants need a decision at three and stop at five", async () => {
  const hooks = await hooksFor(limitRepeatedLocalTools);
  const call = (toolCallId: string) =>
    hooks.get("tool_call")!(
      {
        toolName: "bash",
        toolCallId,
        input: {
          command: "pnpm exec playwright test x.spec.ts 2>&1 | Select-Object -First 5",
        },
      },
      { ui: { notify() {} } },
    ) as { block?: boolean; terminate?: boolean; reason?: string };
  const first = call("a");
  assert.equal(first.block, true);
  assert.equal(first.terminate, undefined);
  const second = call("b");
  assert.equal(second.block, true);
  assert.equal(second.terminate, undefined);
  const third = call("c");
  assert.equal(third.block, true);
  assert.equal(third.terminate, undefined);
  assert.match(third.reason ?? "", /verified no-op report/);
  const fourth = call("d");
  assert.equal(fourth.terminate, undefined);
  const fifth = call("e");
  assert.equal(fifth.terminate, true);
  // A successful lookup that returns nothing is not progress: it must not reset the
  // consecutive count, or block/success alternation never reaches the decision threshold.
  const fresh = await hooksFor(limitRepeatedLocalTools);
  const blocked = (toolCallId: string) =>
    fresh.get("tool_call")!(
      {
        toolName: "bash",
        toolCallId,
        input: { command: "pnpm exec playwright test x.spec.ts | Select-Object -First 5" },
      },
      { ui: { notify() {} } },
    ) as { block?: boolean; terminate?: boolean };
  assert.equal(blocked("f").block, true);
  assert.equal(blocked("g").block, true);
  await fresh.get("tool_result")!(
    { toolName: "read", toolCallId: "ok", isError: false, content: [] },
    {},
  );
  assert.equal(blocked("h").terminate, undefined);
  assert.equal(blocked("i").terminate, undefined);
  assert.equal(blocked("j").terminate, true);
  // A real source change is progress and resets the count.
  await fresh.get("tool_result")!(
    { toolName: "edit", toolCallId: "edit", isError: false, content: [] },
    {},
  );
  assert.equal(blocked("k").terminate, undefined);
});

await test("test-runner failures get an on-demand package-script correction", async () => {
  const hooks = await hooksFor(taskReadinessExtension);
  const ctx = {
    model: { baseUrl: "http://127.0.0.1:1234/v1" },
    sessionManager: { getBranch: () => [] },
  };
  const hintFor = async (command: string, text: string) => {
    const result = (await hooks.get("tool_result")!(
      {
        toolName: "bash",
        isError: true,
        input: { command },
        content: [{ type: "text", text }],
      },
      ctx,
    )) as { content: { type: string; text?: string }[] } | undefined;
    return result?.content.at(-1)?.text ?? "";
  };
  const missingRunner = await hintFor(
    "node --test test/",
    "Error: Cannot find module 'C:\\tmp\\task\\test'\n    at Module._resolveFilename",
  );
  assert.match(missingRunner, /package\.json/);
  assert.match(missingRunner, /declared test script/i);
  const inlineJs = await hintFor(
    `node -e "import('./src/csv.js').then(m=>console.log('B, \\'))"`,
    "[eval]:1 Invalid string escape\nSyntaxError: Invalid or unexpected token",
  );
  assert.match(inlineJs, /temporary probe|write tool|declared test script/i);
  const baseline = await hintFor(
    "npm test",
    "✖ cart total applies discount once\nℹ tests 2\nℹ pass 1\nℹ fail 1",
  );
  assert.match(baseline, /pre-existing baseline/i);
  assert.match(baseline, /rerun only the failing test file or pattern/i);
  assert.match(baseline, /run the full suite once when it is green/i);
  // R8 T12: the red test never finished. The deadline must point at the cause, not at a
  // larger timeout.
  const hung = await hintFor(
    "node --test test/server.test.js",
    "Command timed out after 120 seconds",
  );
  assert.match(hung, /A test did not finish/);
  assert.match(hung, /before raising the timeout/);
  // A timed-out run can still print ✖ failures before its open servers/timers keep it alive.
  // The timeout guidance must win over the generic failure guidance so the model closes handles.
  const failedAndHung = await hintFor(
    "node --test test/server.test.js",
    "✖ serves a legitimate nested file\nℹ tests 2\nℹ fail 1\nCommand timed out after 90 seconds",
  );
  assert.match(failedAndHung, /A test did not finish/);
  assert.match(failedAndHung, /before raising the timeout/);
  assert.equal(
    await hintFor("node src/server.js", "Command timed out after 120 seconds"),
    "",
    "a server that is meant to keep running is not a hung test",
  );
});

const readinessCtx = {
  model: { baseUrl: "http://127.0.0.1:1234/v1" },
  sessionManager: { getBranch: () => [] },
};
type ToolResultHook = (event: unknown) => { content: { text?: string }[] } | undefined;
/** The appended hint, or "unchanged" when the hook left the tool result alone. */
async function lastHint(hook: ToolResultHook, event: unknown) {
  const result = hook(event);
  return result === undefined ? "unchanged" : (result.content.at(-1)?.text ?? "");
}
const editEvent = (path: string, newText: string, oldText = "old") => ({
  toolName: "edit",
  isError: false,
  input: { path, edits: [{ oldText, newText }] },
  content: [{ type: "text", text: `Edited ${path}` }],
});
const userRequest = (prompt: string) => ({
  messageType: "user",
  prompt,
  systemPrompt: "",
  systemPromptOptions: {},
});
/** The T12 benchmark prompt: a file server read request paths outside its root. */
const traversalPrompt =
  "`GET /files?path=../../etc/passwd` читает файл вне корня. Закрой path traversal, не ломая легитимные вложенные пути. Для отсутствующего файла возвращай 404, не роняя сервер.";

/** The hook's answer for one successful edit on a fresh extension instance. */
async function reviewEdit(path: string, newText: string, prompt?: string) {
  const hooks = await hooksFor(taskReadinessExtension);
  if (prompt !== undefined) hooks.get("before_agent_start")!(userRequest(prompt), readinessCtx);
  return lastHint(
    (event) => hooks.get("tool_result")!(event, readinessCtx) as never,
    editEvent(path, newText),
  );
}

await test("a documentation edit that states a result gets an on-demand execution hint", async () => {
  // R7 T04: the README promised a "10% discount" while the code returned 80, and a
  // system-prompt rule alone did not change that.
  const stated = await reviewEdit(
    "README.md",
    "Pass `rate` as a fraction between 0 and 1, for example `applyDiscount(100, 0.1)` returns the price after a 10% discount.",
  );
  assert.match(stated, /^Hint: Documentation edited\. Run each example/);
  assert.match(stated, /percent claim/);
  assert.match(stated, /name the defect/);
  assert.match(
    await reviewEdit("docs/api.md", "```js\napplyDiscount(100, 0.1); // 90\n```"),
    /^Hint: Documentation edited/,
  );
  // Install instructions, plain prose and source files state nothing to execute.
  assert.equal(await reviewEdit("README.md", "```sh\nnpm install example\n```"), "unchanged");
  assert.equal(await reviewEdit("README.md", "Run `npm start` to launch the app."), "unchanged");
  assert.equal(await reviewEdit("src/cart.js", "export const rate = 10; // 100%"), "unchanged");

  // Once per turn: a second documentation edit is not reminded again.
  const hooks = await hooksFor(taskReadinessExtension);
  const hook = (event: unknown) =>
    hooks.get("tool_result")!(event, readinessCtx) as { content: { text?: string }[] } | undefined;
  assert.match(await lastHint(hook, editEvent("README.md", "`f(1)` returns 2.")), /^Hint: /);
  assert.equal(await lastHint(hook, editEvent("README.md", "`g(1)` returns 3.")), "unchanged");
  hooks.get("before_agent_start")!({}, readinessCtx);
  assert.match(await lastHint(hook, editEvent("README.md", "`g(1)` returns 3.")), /^Hint: /);
});

await test("an edit that serves a request-supplied file path is told what it leaves open", async () => {
  const edit = reviewEdit;
  const request = 'const requested = url.searchParams.get("path") ?? "";\n';
  const lexical = await edit(
    "src/server.js",
    `${request}const rootResolved = resolve(root);
const target = resolve(rootResolved, requested);
const rel = relative(rootResolved, target);
if (rel.startsWith("..") || isAbsolute(rel)) return json(404, {});
const content = await readFile(target, "utf8");`,
  );
  assert.match(lexical, /do not follow links/);
  assert.match(lexical, /realpath/);
  assert.match(lexical, /missing file/);
  assert.match(lexical, /regression tests/);

  // R7 T12.2: realpath is there, but a missing file still rejects the handler unhandled.
  const uncaughtSource = `${request}const rootReal = await realpath(root);
const target = resolve(rootReal, requested);
try { real = await realpath(target); } catch { return null; }
const content = await readFile(real, "utf8");`;
  const uncaught = await edit("src/server.js", uncaughtSource);
  assert.match(uncaught, /missing file/);
  assert.match(uncaught, /error status/);
  assert.doesNotMatch(uncaught, /do not follow links/);

  // Contained and caught, a settings file read from a function argument, or a test file:
  // nothing to add.
  assert.equal(
    await edit(
      "src/server.js",
      `${request}const rootReal = await realpath(root);
try { content = await readFile(resolve(rootReal, requested), "utf8"); } catch { return json(404, {}); }`,
    ),
    "unchanged",
  );
  assert.equal(
    await edit(
      "src/store.js",
      "export async function loadSettings(path) {\n  try { return JSON.parse(await readFile(path, 'utf8')); } catch { return null; }\n}",
    ),
    "unchanged",
  );
  assert.equal(
    await edit(
      "test/server.test.js",
      `${request}const content = await readFile(resolve(root, requested), "utf8");`,
    ),
    "unchanged",
  );

  // Only a request about file paths opens this review. An unrelated edit in the same
  // server keeps its scope: no hint, and so no nudge afterwards.
  const traversal = traversalPrompt;
  for (const prompt of [
    traversal,
    "Fix path traversal in the file server.",
    "Сервер отдаёт чужие файлы",
    "Можно прочитать ../.env",
  ])
    assert.match((await edit("src/server.js", uncaughtSource, prompt)) ?? "", /missing file/);
  for (const prompt of [
    "Поменяй порт на 8081",
    "Добавь логирование запросов",
    "Исправь опечатку в комментарии",
    "Add a health check endpoint",
    "Если `GET /files/:id` не находит файл, сервер падает. Верни 404 JSON, не логируй это как 500.",
  ])
    assert.equal(await edit("src/server.js", uncaughtSource, prompt), "unchanged");
});

await test("a failing test after a documentation edit points back at the documented result", async () => {
  // R7 T04: the model named the failing test a pre-existing baseline and kept "10%" in
  // the README, although the failure had just shown that the code returns 80.
  const hooks = await hooksFor(taskReadinessExtension);
  const hook = (event: unknown) =>
    hooks.get("tool_result")!(event, readinessCtx) as { content: { text?: string }[] } | undefined;
  const failing = {
    toolName: "bash",
    isError: true,
    input: { command: "node --test test/cart.test.js test/csv.test.js" },
    content: [
      {
        type: "text",
        text: "✖ cart total applies discount once\nℹ fail 1\nactual: 80, expected: 90",
      },
    ],
  };
  const plain = await lastHint(hook, failing);
  assert.match(plain, /pre-existing baseline/);
  assert.doesNotMatch(plain, /Documentation edited/);
  await hook(
    editEvent("README.md", "`applyDiscount(100, 0.1)` returns the price after a 10% discount."),
  );
  const afterDocumentation = await lastHint(hook, failing);
  assert.match(afterDocumentation, /pre-existing baseline/);
  assert.match(afterDocumentation, /Documentation edited this turn/);
  assert.match(afterDocumentation, /not the intended one/);
});

await test("an unaddressed review note gets one bounded nudge before the run settles", async () => {
  // A note can be ignored: R7 T12 runs never revisited the server after its first edit,
  // and T04 runs never revised the README after the failing test.
  const hooks = await hooksFor(taskReadinessExtension);
  const hook = (event: unknown) =>
    hooks.get("tool_result")!(event, readinessCtx) as { content: { text?: string }[] } | undefined;
  const settle = () =>
    hooks.get("agent_before_settle")!(
      { outcome: "completed", context: { canContinue: false } },
      readinessCtx,
    ) as { continue?: boolean; entries?: { content?: string }[] } | undefined;
  const server = `const requested = url.searchParams.get("path") ?? "";
const target = resolve(root, requested);
const content = await readFile(target, "utf8");`;
  const failing = {
    toolName: "bash",
    isError: true,
    input: { command: "node --test test/cart.test.js" },
    content: [{ type: "text", text: "✖ cart total applies discount once\nℹ fail 1" }],
  };
  const readme = "`applyDiscount(100, 0.1)` returns the price after a 10% discount.";

  // Nothing was flagged: no nudge at all.
  assert.equal(settle(), undefined);

  // T12: the server is reviewed and never touched again.
  await hook(editEvent("src/server.js", server));
  await hook(editEvent("test/server.test.js", 'test("rejects traversal", () => {});'));
  const pathNudge = settle();
  assert.equal(pathNudge?.continue, true);
  assert.match(pathNudge?.entries?.[0]?.content ?? "", /src\/server\.js was not revised/);
  assert.match(pathNudge?.entries?.[0]?.content ?? "", /realpath/);
  assert.match(pathNudge?.entries?.[0]?.content ?? "", /missing file/);
  assert.equal(settle(), undefined, "the nudge is bounded to one per request");

  // T09: a missing-file 404 request is not a containment review and cannot nudge.
  hooks.get("before_agent_start")!(
    userRequest(
      "Если `GET /files/:id` не находит файл, сервер падает. Верни 404 JSON, не логируй это как 500.",
    ),
    readinessCtx,
  );
  assert.equal(await lastHint(hook, editEvent("src/server.js", server)), "unchanged");
  assert.equal(settle(), undefined);

  // A request that is not about file paths never opens the review, so it cannot nudge.
  hooks.get("before_agent_start")!(userRequest("Поменяй порт на 8081"), readinessCtx);
  assert.equal(await lastHint(hook, editEvent("src/server.js", server)), "unchanged");
  assert.equal(settle(), undefined);
  // A run started by an extension keeps the intent of the request before it.
  const customStart = () =>
    hooks.get("before_agent_start")!(
      { messageType: "custom", message: { customType: "pi-gui.review-gate", content: "" } },
      readinessCtx,
    );
  customStart();
  assert.equal(await lastHint(hook, editEvent("src/server.js", server)), "unchanged");
  hooks.get("before_agent_start")!(userRequest(traversalPrompt), readinessCtx);
  customStart();
  assert.match((await lastHint(hook, editEvent("src/server.js", server))) ?? "", /realpath/);

  // T04: the README is edited, a test fails and the README is not revised.
  hooks.get("before_agent_start")!({}, readinessCtx);
  await hook(editEvent("README.md", readme));
  await hook(failing);
  assert.match(settle()?.entries?.[0]?.content ?? "", /Documentation edited this turn/);
  assert.equal(settle(), undefined);

  hooks.get("before_agent_start")!({}, readinessCtx);
  // Addressed notes do not nudge: the server is revised, the README is corrected.
  await hook(editEvent("src/server.js", server));
  await hook(editEvent("src/server.js", "const rootReal = await realpath(root);"));
  await hook(editEvent("README.md", readme));
  await hook(failing);
  await hook(editEvent("README.md", "`applyDiscount(100, 0.1)` returns 80 today.", readme));
  assert.equal(settle(), undefined);

  // R8 T04: the README was corrected before the unrelated baseline test failed. That is
  // not an unrevised contradiction and must not cost an extra request.
  hooks.get("before_agent_start")!({}, readinessCtx);
  await hook(editEvent("README.md", readme));
  await hook(editEvent("README.md", "`applyDiscount(100, 0.1)` returns 80 today.", readme));
  assert.doesNotMatch(await lastHint(hook, failing), /Documentation edited this turn/);
  assert.equal(settle(), undefined);
});

await test("a test request without a timeout is told to fail fast instead of hanging", async () => {
  // R8 T12: the red missing-file test awaited an unbounded fetch while the server never
  // answered; that one command spent the whole run budget.
  const unbounded = await reviewEdit(
    "test/server.test.js",
    [
      'test("returns a clean 404 for a missing file", async (t) => {',
      "  await withServer(t, async (base) => {",
      "    const response = await fetch(`${base}/files?path=no-such-file.txt`);",
      "    assert.equal(response.status, 404);",
      "  });",
      "});",
    ].join("\n"),
  );
  assert.match(unbounded, /^Hint: A test request without a timeout/);
  assert.match(unbounded, /AbortSignal\.timeout/);
  assert.match(unbounded, /consume\/cancel response bodies/);
  assert.match(unbounded, /close connections before `server\.close`/);
  assert.equal(
    await reviewEdit(
      "test/server.test.js",
      "const response = await fetch(url, { signal: AbortSignal.timeout(2000) });",
    ),
    "unchanged",
  );
  // Once per turn, and never for production code that merely uses the network.
  const hooks = await hooksFor(taskReadinessExtension);
  const hook = (event: unknown) =>
    hooks.get("tool_result")!(event, readinessCtx) as { content: { text?: string }[] } | undefined;
  assert.match(await lastHint(hook, editEvent("test/a.test.js", "await fetch(x);")), /^Hint: /);
  assert.equal(await lastHint(hook, editEvent("test/b.test.js", "await fetch(y);")), "unchanged");
  assert.equal(
    await reviewEdit("src/client.js", "export const ping = () => fetch(url);"),
    "unchanged",
  );
  // A reviewed server handler does not protect a test fetch: a failed assertion before
  // reading the body leaves a keep-alive socket open and server.close() hangs (r3 T12).
  const reviewed = await hooksFor(taskReadinessExtension);
  const reviewedHook = (event: unknown) =>
    reviewed.get("tool_result")!(event, readinessCtx) as
      { content: { text?: string }[] } | undefined;
  await reviewedHook(
    editEvent(
      "src/server.js",
      'const requested = url.searchParams.get("path") ?? "";\nconst rootReal = await realpath(root);\ntry { content = await readFile(resolve(rootReal, requested), "utf8"); } catch { return json(404, {}); }',
    ),
  );
  const stillUnbounded = await lastHint(
    reviewedHook,
    editEvent("test/a.test.js", "await fetch(x);"),
  );
  assert.match(stillUnbounded, /^Hint: A test request without a timeout/);
  assert.match(stillUnbounded, /AbortSignal\.timeout/);
  assert.match(stillUnbounded, /close connections before `server\.close`/);
});

await test("a loader written next to a backup it never reads is asked where recovery belongs", async () => {
  // R8 T15: `restoreSettings` read the .bak while `loadSettings` still rejected on a
  // missing or corrupt primary.
  const separate = [
    "export async function loadSettings(path) {",
    '  const raw = await readFile(path, "utf8");',
    "  const data = JSON.parse(raw);",
    '  await writeFile(`${path}.bak`, raw, "utf8");',
    "  return data;",
    "}",
    "",
    "export async function restoreSettings(path) {",
    '  return decode(await readFile(`${path}.bak`, "utf8"));',
    "}",
  ].join("\n");
  const hint = await reviewEdit("src/store.js", separate);
  assert.match(hint, /^Hint: .*loader never reads the backup/);
  assert.match(hint, /missing and corrupt primary/);
  const recovering = separate.replace(
    '  const raw = await readFile(path, "utf8");',
    '  let raw;\n  try {\n    raw = await readFile(path, "utf8");\n  } catch {\n    raw = await readFile(`${path}.bak`, "utf8");\n  }',
  );
  assert.equal(await reviewEdit("src/store.js", recovering), "unchanged");
  // Without a backup concept there is nothing to ask.
  assert.equal(
    await reviewEdit(
      "src/store.js",
      'export async function loadSettings(path) {\n  return JSON.parse(await readFile(path, "utf8"));\n}',
    ),
    "unchanged",
  );
});

await test("shell failure kinds are classified by cause, not by exact message", () => {
  // Text from the 2026-12-05 session: same cause, different command, line and column.
  assert.equal(
    shellFailureClass(
      'Select-String : Не удается найти параметр, соответствующий имени параметра "Recurse". строка:2 знак:38',
      false,
    ),
    "unknown-parameter",
  );
  assert.equal(
    shellFailureClass(
      'ParserError: Отсутствует закрывающая скобка "}" в выражении или операторе. TerminatorExpectedAtEndOfString',
      false,
    ),
    "parse",
  );
  assert.equal(
    shellFailureClass('Не удается найти путь "C:\\Users\\Idel\\.pi\\agent\\sessions\\x".', false),
    "missing-path",
  );
  assert.equal(
    shellFailureClass(
      "Строка \\ не является допустимым регулярным выражением: Недопустимая обратная косая черта.",
      false,
    ),
    "regex",
  );
  assert.equal(shellFailureClass("cp866: зашифрованный текст", false), "distinct");
  assert.equal(shellFailureClass("sandbox is unavailable", true), "infrastructure");
});

await test("three shell failures of one kind block the tool even when the text differs", async () => {
  const hooks = await hooksFor(limitRepeatedLocalTools);
  for (const line of ["строка:2 знак:38", "строка:3 знак:70", "строка:1 знак:9"])
    await hooks.get("tool_result")!(
      {
        toolName: "bash",
        isError: true,
        content: [
          {
            type: "text",
            text: `Select-String : Не удается найти параметр, соответствующий имени параметра "Recurse". ${line}`,
          },
        ],
      },
      {},
    );
  const blocked = await hooks.get("tool_call")!({ toolName: "bash", input: { command: "x" } }, {});
  assert.equal((blocked as { block: boolean }).block, true);
});

await test("unrelated shell failures do not block the tool", async () => {
  const hooks = await hooksFor(limitRepeatedLocalTools);
  for (const text of [
    'generic failure one: Не удается найти параметр "Recurse".',
    'generic failure two: Не удается найти путь "C:\\missing".',
    "generic failure three: строка \\ не является допустимым регулярным выражением.",
  ])
    await hooks.get("tool_result")!(
      { toolName: "bash", isError: true, content: [{ type: "text", text }] },
      {},
    );
  const allowed = await hooks.get("tool_call")!({ toolName: "bash", input: { command: "y" } }, {});
  assert.equal(allowed, undefined);
});

await test("unknown shell effects do not erase already-read content", async () => {
  const hooks = await hooksFor(limitRepeatedLocalTools);
  const lines = Array.from(
    { length: 28 },
    (_, i) => `source line ${i}: ${"known content ".repeat(4)}`,
  );
  for (const text of [lines.join("\n"), ...lines])
    await hooks.get("tool_result")!(
      {
        toolName: "bash",
        isError: false,
        details: { piGuiWorkspace: { changed: true } },
        content: [{ type: "text", text }],
      },
      {},
    );
  const result = await hooks.get("tool_call")!(
    { toolName: "bash", input: { command: "another read" } },
    {},
  );
  assert.equal((result as { block?: boolean } | undefined)?.block, true);
});

await test("varying tool arguments cannot hide repeated results without progress", async () => {
  const hooks = await hooksFor(limitRepeatedLocalTools);
  let blocked = false;
  for (let i = 0; i < 150; i++) {
    const result = await hooks.get("tool_call")!(
      { toolName: "read", input: { path: `file-${i}.ts` } },
      {},
    );
    if ((result as { block?: boolean } | undefined)?.block) {
      blocked = true;
      break;
    }
    await hooks.get("tool_result")!({ toolName: "write", isError: false }, {});
  }
  assert.equal(blocked, true);
  await hooks.get("before_agent_start")!({}, {});
  assert.equal(
    await hooks.get("tool_call")!({ toolName: "read", input: { path: "fresh.ts" } }, {}),
    undefined,
  );
});
await test("docs revisions cannot hide a retained percent claim after a failed check", async () => {
  const hooks = await hooksFor(taskReadinessExtension);
  const hook = (event: unknown) => hooks.get("tool_result")!(event, readinessCtx) as never;
  const settle = () =>
    hooks.get("agent_before_settle")!(
      { outcome: "completed", context: { canContinue: false } },
      readinessCtx,
    ) as { continue?: boolean } | undefined;
  const original = "`applyDiscount(100, 0.1)` returns 90 for a 10% discount.";
  const revision = "`applyDiscount(100, 0.1)` for a 10% discount.";
  const failing = {
    toolName: "bash",
    isError: true,
    input: { command: "node --test test/cart.test.js" },
    content: [{ type: "text", text: "tests failed; actual: 80, expected: 90" }],
  };
  await hook(editEvent("README.md", original));
  await hook(editEvent("README.md", revision, original));
  assert.match(await lastHint(hook, failing), /Documentation edited this turn/);
  assert.equal(settle()?.continue, true);
  assert.equal(settle(), undefined, "only one nudge for the same request");
  hooks.get("before_agent_start")!(
    { messageType: "custom", message: { customType: "pi-gui.review-gate", content: "" } },
    readinessCtx,
  );
  await hook(editEvent("README.md", original));
  await hook(failing);
  assert.equal(settle(), undefined, "a custom continuation cannot reset the user's nudge budget");
  hooks.get("before_agent_start")!({}, readinessCtx);
  await hook(editEvent("README.md", original));
  await hook(failing);
  await hook(editEvent("README.md", revision, original));
  assert.equal(settle()?.continue, true, "revision after failure must not waive the claim");
  hooks.get("before_agent_start")!({}, readinessCtx);
  await hook(editEvent("README.md", original));
  await hook(
    editEvent("README.md", revision + " The implementation applies the rate twice.", original),
  );
  assert.doesNotMatch(await lastHint(hook, failing), /Documentation edited this turn/);
  assert.equal(settle(), undefined);
});

await test("unrelated documentation edits do not waive a pending result claim", async () => {
  const hooks = await hooksFor(taskReadinessExtension);
  const hook = (event: unknown) => hooks.get("tool_result")!(event, readinessCtx) as never;
  const settle = () =>
    hooks.get("agent_before_settle")!(
      { outcome: "completed", context: { canContinue: false } },
      readinessCtx,
    ) as { continue?: boolean } | undefined;
  const original = "`calculate(1)` returns 90.";
  const failing = {
    toolName: "bash",
    isError: true,
    input: { command: "node --test test/calculation.test.js" },
    content: [{ type: "text", text: "tests failed; actual: 80, expected: 90" }],
  };
  await hook(editEvent("README.md", original));
  await hook(failing);
  await hook(editEvent("docs/install.md", "Run npm install."));
  await hook(editEvent("README.md", "New title", "Old title"));
  await hook(editEvent("README.md", "Report a bug on issues.", "Old contact link"));
  assert.equal(settle()?.continue, true);
  hooks.get("before_agent_start")!({}, readinessCtx);
  await hook(editEvent("README.md", original));
  await hook(editEvent("./README.md", "`calculate(1)` returns 80.", original));
  assert.doesNotMatch(await lastHint(hook, failing), /Documentation edited this turn/);
  assert.equal(settle(), undefined);
});

await test("path-test advice keeps byte-exact fixtures temporary and within scope", async () => {
  const hint = await reviewEdit(
    "src/server.js",
    [
      'const requested = url.searchParams.get("path") ?? "";',
      "const target = resolve(root, requested);",
      'const content = await readFile(target, "utf8");',
    ].join("\n"),
    traversalPrompt,
  );
  assert.match(hint, /test-owned temporary/i);
  assert.match(hint, /scope/i);
  assert.match(hint, /UTF-8/);
  assert.match(hint, /newline/);
  assert.match(hint, /unless.*requested/);
});
