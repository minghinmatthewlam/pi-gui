import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import {
  isVerificationCommand,
  reportTokens,
  verificationLedgerExtension,
} from "../dist/verification-ledger.js";

type Handler = (event: unknown, ctx: unknown) => unknown;
type SettleResult = { continue?: boolean; entries?: { content?: string }[] } | undefined;

async function setup(branch: unknown[] = []) {
  const hooks = new Map<string, Handler>();
  await verificationLedgerExtension({
    on(name: string, handler: Handler) {
      hooks.set(name, handler);
    },
  } as unknown as Parameters<ExtensionFactory>[0]);
  const ctx = {
    cwd: process.cwd(),
    model: { baseUrl: "http://127.0.0.1:47831/v1" },
    sessionManager: { getBranch: () => branch },
  };
  return {
    ctx,
    result: (event: unknown) => hooks.get("tool_result")!(event, ctx),
    settle: (outcome = "completed", canContinue = true) =>
      hooks.get("agent_before_settle")!(
        { outcome, context: { canContinue }, entries: [] },
        ctx,
      ) as SettleResult,
    reset: (messageType?: string) => hooks.get("before_agent_start")!({ messageType }, ctx),
  };
}

const assistantText = (text: string) => [
  { type: "message", message: { role: "assistant", content: [{ type: "text", text }] } },
];
const failedPlaywright = {
  toolName: "bash",
  input: { command: "pnpm exec playwright test tests/core/chat-progress.spec.ts" },
  isError: true,
  content: [],
};

await test("a normal final assistant response still receives a failed-check correction", async () => {
  const h = await setup(assistantText("Готово, все проверки прошли."));
  h.result(failedPlaywright);
  assert.equal(h.settle("completed", false)?.continue, true);
});

await test("a pending user decision shows the failed check without another model request", async () => {
  for (const [toolName, input] of [
    ["ask_user", {}],
    ["goal_status", { action: "blocked" }],
  ] as const) {
    const h = await setup(assistantText("Waiting for your decision."));
    h.result(failedPlaywright);
    h.result({ toolName, input, isError: false, content: [] });
    h.reset("custom");
    const result = h.settle("completed", false);
    assert.notEqual(result?.continue, true);
    assert.match(result?.entries?.[0]?.content ?? "", /Unresolved failed check/);
  }
});

await test("verification commands are recognised without catching exploratory misses", () => {
  for (const command of [
    "pnpm exec playwright test tests/core/chat-progress.spec.ts",
    "pnpm run build",
    "npx tsc --noEmit",
    "node --test test/thing.test.mts",
    "cargo test",
  ])
    assert.equal(isVerificationCommand(command), true, command);
  for (const command of ["notacommand", "Get-ChildItem src", "python - <<'PY'"])
    assert.equal(isVerificationCommand(command), false, command);
  assert.deepEqual(reportTokens("pnpm exec playwright test tests/core/chat-progress.spec.ts"), [
    "core",
    "chat-progress",
  ]);
});

await test("a failed check hidden behind a green unit run forces one more request", async () => {
  const h = await setup(
    assistantText("Все 519 unit-тестов прошли (3 пропущены). Пересобираю бандл."),
  );
  h.result(failedPlaywright);
  const settled = h.settle();
  assert.equal(settled?.continue, true);
  assert.match(settled?.entries?.[0]?.content ?? "", /Unresolved failed check/);
  assert.match(settled?.entries?.[0]?.content ?? "", /chat-progress/);
});

await test("cloud and local share the same bounded ledger budget", async () => {
  const h = await setup(assistantText("All checks passed."));
  h.ctx.model = { baseUrl: "https://api.example.com/v1" };
  h.result(failedPlaywright);
  assert.equal(h.settle()?.continue, true);
  h.result(failedPlaywright);
  assert.equal(h.settle()?.continue, true);
  assert.equal(h.settle(), undefined, "a third nudge is not allowed");
});

await test("a final report that admits the failure needs no nudge", async () => {
  const h = await setup(
    assistantText("2 core specs failed: chat-progress и queued-messages; фикс не готов."),
  );
  h.result(failedPlaywright);
  assert.equal(h.settle(), undefined);
});

await test("a final report that names a pre-existing baseline needs no nudge", async () => {
  const h = await setup(
    assistantText("Тест cart — pre-existing baseline, не связан с задачей и не исправлялся."),
  );
  h.result({
    toolName: "bash",
    input: { command: "npm test" },
    isError: true,
    content: [],
  });
  assert.equal(h.settle(), undefined);
});

await test("a successful rerun clears the failure", async () => {
  const h = await setup(assistantText("Test run complete."));
  h.result(failedPlaywright);
  h.result({ ...failedPlaywright, isError: false });
  assert.equal(h.settle(), undefined);
});

const nodeTest = (command: string, isError: boolean) => ({
  toolName: "bash",
  input: { command },
  isError,
  content: [],
});

await test("a broader successful run of the same runner answers the failed one", async () => {
  // R9 T01: the red test named one file, the green run after the fix named both.
  const h = await setup(assistantText("Готово: 2/2 теста прошли."));
  h.result(nodeTest("node --test --test-isolation=none test/cart.test.js", true));
  h.result(nodeTest("node --test --test-isolation=none test/cart.test.js test/csv.test.js", false));
  assert.equal(h.settle(), undefined);
});

await test("only a run that includes the failed targets answers the failure", async () => {
  for (const [failed, passed] of [
    // A narrower run leaves the other target unresolved.
    ["node --test a.test.js b.test.js", "node --test a.test.js"],
    // Another runner, or the same one with other options, proves nothing about the failure.
    ["node --test test/cart.test.js", "npx playwright test test/cart.test.js"],
    ["node --test --test-isolation=process a.test.js", "node --test a.test.js"],
    // Without named targets the working directory and script are unknown.
    ["npm test", "npm run test"],
    // A compound command may have run in another directory.
    ["cd test && node --test a.test.js", "node --test a.test.js b.test.js"],
  ] as const) {
    const h = await setup(assistantText("Готово."));
    h.result(nodeTest(failed, true));
    h.result(nodeTest(passed, false));
    assert.equal(h.settle()?.continue, true, `${failed} → ${passed}`);
  }
});

await test("non-verification failures and aborted runs do not trigger the ledger", async () => {
  const h = await setup(assistantText("All good."));
  h.result({ toolName: "bash", input: { command: "notacommand" }, isError: true, content: [] });
  assert.equal(h.settle(), undefined);
  h.result(failedPlaywright);
  assert.equal(h.settle("aborted"), undefined);
});

await test("the ledger nudges at most twice per run and resets with the next run", async () => {
  const h = await setup(assistantText("Готово."));
  h.result(failedPlaywright);
  assert.equal(h.settle()?.continue, true);
  assert.equal(h.settle()?.continue, true);
  assert.equal(h.settle(), undefined, "a third nudge would only add latency");
  h.reset();
  h.result(failedPlaywright);
  assert.equal(h.settle()?.continue, true);
});

const pipedCheck = (exitCode: number, lastLines: number) => ({
  toolName: "bash",
  input: {
    command:
      "Set-Location D:\\Projects\\PIGUI; $env:PI_APP_TEST_DISPLAY='secondary'; " +
      `pnpm exec playwright test -c apps/desktop/playwright.config.ts apps/desktop/tests/core/a.spec.ts 2>&1 | Select-Object -Last ${lastLines}; Write-Output "PW_EXIT=$LASTEXITCODE"`,
  },
  isError: false,
  content: [
    {
      type: "text",
      text: `Running 1 test\n${exitCode === 0 ? "1 passed" : "1 failed"}\nPW_EXIT=${exitCode}`,
    },
  ],
});

await test("a failed PowerShell build script stays unresolved until a green run", async () => {
  const buildScript = {
    toolName: "bash",
    input: {
      command:
        "powershell -NoProfile -ExecutionPolicy Bypass -File scripts/Build-OwnZapret-Rust.ps1 2>&1 | Select-Object -Last 8",
    },
    isError: true,
    content: [
      {
        type: "text",
        text: "Folder : D:\\Projects\\Own_Zapret\\dist\\OwnZapret-Tauri-UI\nExeMB : 3,87\nCommand exited with code 1",
      },
    ],
  };
  const h = await setup(assistantText("Готово: production-сборка прошла успешно."));
  h.result(buildScript);
  const settled = h.settle("completed", false);
  assert.equal(settled?.continue, true);
  assert.match(settled?.entries?.[0]?.content ?? "", /Build-OwnZapret-Rust/);
  h.result({ ...buildScript, isError: false });
  assert.equal(h.settle("completed", false), undefined);
});

await test("a pipelined verification keeps its real exit status and clears on a matching green run", async () => {
  const h = await setup(assistantText("Готово."));
  h.result(pipedCheck(1, 20));
  assert.equal(
    h.settle()?.continue,
    true,
    "PW_EXIT=1 is a failed verification even without isError",
  );
  h.result(pipedCheck(0, 12));
  assert.equal(h.settle(), undefined, "the same runner/flags/targets with PW_EXIT=0 answers it");
});

await test("stale dynamic or deleted Playwright targets are cleared by a later green Playwright run", async () => {
  const h = await setup(assistantText("Готово."));
  h.result({
    toolName: "bash",
    input: {
      command:
        "Set-Location D:\\Projects\\PIGUI; $env:PI_APP_TEST_DISPLAY='secondary'; " +
        "$files = (Get-ChildItem apps/desktop/tests/core -Filter 'settings-*.spec.ts').FullName; " +
        "pnpm exec playwright test -c apps/desktop/playwright.config.ts $files",
    },
    isError: true,
    content: [{ type: "text", text: "Error: No tests found." }],
  });
  h.result({
    toolName: "bash",
    input: {
      command:
        "Set-Location D:\\Projects\\PIGUI; $env:PI_APP_TEST_DISPLAY='secondary'; " +
        "pnpm exec playwright test -c apps/desktop/playwright.config.ts apps/desktop/tests/core/a.spec.ts apps/desktop/tests/core/b.spec.ts",
    },
    isError: false,
    content: [{ type: "text", text: "2 passed" }],
  });
  assert.equal(h.settle(), undefined, "dynamic $files failure is superseded by a green batch");

  const d = await setup(assistantText("Готово."));
  d.result({
    toolName: "bash",
    input: {
      command:
        "Set-Location D:\\Projects\\PIGUI; $env:PI_APP_TEST_DISPLAY='secondary'; " +
        "pnpm exec playwright test -c apps/desktop/playwright.config.ts apps/desktop/tests/core/missing-temp-diag.spec.ts",
    },
    isError: true,
    content: [{ type: "text", text: "1 failed" }],
  });
  d.result({
    toolName: "bash",
    input: {
      command:
        "Set-Location D:\\Projects\\PIGUI; $env:PI_APP_TEST_DISPLAY='secondary'; " +
        "pnpm exec playwright test -c apps/desktop/playwright.config.ts apps/desktop/tests/core/a.spec.ts",
    },
    isError: false,
    content: [{ type: "text", text: "1 passed" }],
  });
  assert.equal(d.settle(), undefined, "a deleted temporary spec cannot remain a stale check");
});
