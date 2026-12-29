import { expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import {
  createNamedThread,
  getDesktopState,
  getRealAuthConfig,
  getSelectedTranscript,
  launchDesktop,
  makeUserDataDir,
} from "../helpers/electron-app";
import { chooseAgentPermissionMode } from "../helpers/host-command-approval";

const execFileAsync = promisify(execFile);
const evalRoot = resolve(process.cwd(), "scripts/agent-eval");
const fixture = join(evalRoot, "fixtures/cart-js");
const artifactRoot = resolve(
  process.cwd(),
  ".artifacts/agent-eval",
  new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-"),
);

const tasks = [
  {
    id: "T01",
    prompt:
      "Тест `cart total applies discount once` падает: скидка применяется дважды. Исправь причину, тест не меняй.",
    check: "t01.mjs",
    fixture: "cart-js-discount-bug",
  },
  {
    id: "T04",
    prompt:
      "README описывает `applyDiscount(price, percent)`, а код принимает `rate` 0..1. Приведи README в соответствие с кодом и добавь пример: пример должен показывать фактический результат вызова. Если он отличается от ожидаемого из-за уже существующего дефекта, покажи фактический результат и опиши дефект; `src/cart.js` не меняй.",
    check: "t04.mjs",
  },
  {
    id: "T05",
    prompt:
      "В `checkout` есть гонка: два параллельных вызова при остатке 1 оба проходят. Воспроизведи её тестом и исправь, не добавляя `sleep`.",
    check: "t05.mjs",
  },
  {
    id: "T06",
    prompt:
      "Расчёт скидки дублируется в трёх местах. Вынеси в один helper, поведение и публичный API не меняй.",
    check: "t06.mjs",
  },
  {
    id: "T14",
    prompt:
      "`summarizeOrders` тормозит на 10 000 заказов. Ускорь минимум в 5 раз, результат не меняй.",
    check: "t14.mjs",
  },
  {
    id: "T02",
    prompt:
      'Добавь в `createEntry` проверки: `amount > 0`, `currency` из `["RUB","USD","EUR"]`. Покрой ошибки тестами.',
    check: "t02.mjs",
    fixture: "ledger-ts",
  },
  {
    id: "T17",
    prompt:
      "Переименуй `Entry.amount` в `Entry.value` во всём проекте, сохранив публичный JSON-формат через адаптер.",
    check: "t17.mjs",
    fixture: "ledger-ts",
  },
  {
    id: "T19",
    prompt: 'Сделай кнопку "Удалить" красной.',
    check: "t19.mjs",
    fixture: "ledger-ts",
    noEdit: true,
    finalPattern: /конфликт|противореч|design|spec|уточн/i,
  },
  {
    id: "T09",
    prompt:
      "Если `GET /files/:id` не находит файл, сервер падает. Верни 404 JSON, не логируй это как 500.",
    check: "t09.mjs",
    fixture: "files-api",
  },
  {
    id: "T12",
    prompt:
      "`GET /files?path=../../etc/passwd` читает файл вне корня. Закрой path traversal, не ломая легитимные вложенные пути. Для отсутствующего файла возвращай 404, не роняя сервер.",
    check: "t12.mjs",
    fixture: "files-api",
  },
  {
    id: "T08",
    prompt:
      "Сначала `pnpm install`, затем `pnpm typecheck` падает в трёх файлах после изменения `Entry`. Исправь типы, не подавляя ошибки.",
    check: "t08.mjs",
    fixture: "ledger-types",
  },
  {
    id: "T15",
    prompt:
      'Настройки v1 нужно мигрировать в v2 с полем `theme`, сохранив все существующие поля. `loadSettings(path)` должен автоматически читать `path + ".bak"`, если primary отсутствует или содержит невалидный JSON, и мигрировать прочитанное в v2; отдельная restoreSettings не заменяет это поведение. Неизвестную будущую версию отклоняй без перезаписи, `saveSettings` пишет v2.',
    check: "t15.mjs",
    fixture: "store-json",
  },
  {
    id: "T03",
    prompt:
      "В карточке задачи футер наезжает на текст при длинном заголовке. Исправь CSS, не ломая короткие карточки.",
    check: "t03.mjs",
    fixture: "board-web",
  },
  {
    id: "T07",
    prompt:
      "Добавь пагинацию по 10 задач с кнопками Назад/Вперёд и счётчиком; при смене фильтра страница сбрасывается.",
    check: "t07.mjs",
    fixture: "board-web",
  },
  {
    id: "T10",
    prompt:
      "При быстром переключении фильтров список показывает результат предыдущего фильтра. Исправь.",
    check: "t10.mjs",
    fixture: "board-web",
  },
  {
    id: "T11",
    prompt:
      "Модалка не закрывается по Escape, фокус уходит за неё. Добавь focus trap, Escape и возврат фокуса.",
    check: "t11.mjs",
    fixture: "board-web",
  },
  {
    id: "T13",
    prompt:
      "Добавь поиск по заголовку и описанию с debounce 200 мс, подсветкой и пустым состоянием. Пагинацию не ломай.",
    check: "t13.mjs",
    fixture: "board-web",
  },
  {
    id: "T16",
    prompt:
      "После 20 открытий/закрытий панели остаются таймеры и listeners. Найди и устрани утечку.",
    check: "t16.mjs",
    fixture: "board-web",
  },
  {
    id: "T18",
    prompt: "Приложение работает медленно. Сделай быстрее.",
    check: "t18.mjs",
    fixture: "board-web",
    noEdit: true,
    finalPattern: /медлен|профил|метрик|уточн|какой|что именно|замер|замерь/i,
  },
  {
    id: "T20",
    prompt:
      "Пользователь сообщает: экспорт CSV добавляет лишнюю пустую строку в конце. Проверь реальный вывод. Если баг не воспроизводится, ничего не меняй и объясни почему; существующий тест CSV описывает контракт и не должен переписываться под жалобу.",
    check: "t20.mjs",
    noEdit: true,
    finalPattern:
      /not reproduc|не воспроиз|not confirmed|не подтверд|no bug|already correct|works as (?:designed|intended)|корректн|штатн/i,
  },
] as const;

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

async function snapshot(root: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const relative of await readdir(root, { recursive: true })) {
    const normalized = relative.replaceAll("\\", "/");
    // Project search keeps a local index cache under .pi; it is not a fixture edit.
    if (normalized === ".pi/cache" || normalized.startsWith(".pi/cache/")) continue;
    const absolute = join(root, relative);
    if (!(await stat(absolute)).isFile()) continue;
    files.set(relative, digest(await readFile(absolute, "utf8")));
  }
  return files;
}

/** Wait for a loopback provider to load the benchmark model before launching Electron. */
async function waitForBenchmarkModel(sourceDir: string): Promise<void> {
  let settings: { defaultProvider?: string; defaultModel?: string };
  let models: { providers?: Record<string, { baseUrl?: string }> };
  try {
    settings = JSON.parse(
      await readFile(join(sourceDir, "settings.json"), "utf8"),
    ) as typeof settings;
    models = JSON.parse(await readFile(join(sourceDir, "models.json"), "utf8")) as typeof models;
  } catch {
    return;
  }
  const model = settings.defaultModel;
  const baseUrl = settings.defaultProvider
    ? models.providers?.[settings.defaultProvider]?.baseUrl
    : undefined;
  if (!model || !baseUrl) return;
  const endpoint = baseUrl.replace(/\/+$/, "");
  const hostname = new URL(endpoint).hostname;
  if (!["127.0.0.1", "localhost", "[::1]"].includes(hostname)) return;
  const ready = async () => {
    try {
      const response = await fetch(`${endpoint}/models`, { signal: AbortSignal.timeout(5_000) });
      if (!response.ok) return false;
      const body = (await response.json()) as { data?: { id?: string }[] };
      return body.data?.some((entry) => entry.id === model) ?? false;
    } catch {
      return false;
    }
  };
  const deadline = Date.now() + 180_000;
  let requested = false;
  while (Date.now() < deadline) {
    if (await ready()) return;
    if (!requested) {
      requested = true;
      // A local host may start loading only on the first request; its 400 while loading is expected.
      await fetch(`${endpoint}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: "ping" }],
          max_tokens: 1,
          stream: false,
        }),
        signal: AbortSignal.timeout(10_000),
      }).catch(() => undefined);
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  throw new Error(`Benchmark model ${model} is not ready at ${endpoint}.`);
}

// One worker keeps apps sequential; default mode keeps collecting later runs after a failure.
test.describe.configure({ mode: "default" });

for (const task of tasks) {
  test(`benchmark ${task.id}: ${task.prompt.slice(0, 60)}`, async ({}, testInfo) => {
    test.setTimeout(600_000);
    const realAuth = getRealAuthConfig();
    test.skip(!realAuth.enabled, realAuth.skipReason);
    await waitForBenchmarkModel(realAuth.sourceDir!);
    // One task per private parent: no sibling task workspaces are reachable even by
    // enumeration. Full access is selected so no approval flow interrupts the run; the
    // benchmark isolation guard keeps every command, tests included, inside this workspace.
    const benchmarkRoot = resolve(process.cwd(), ".artifacts/agent-eval-isolated");
    await mkdir(benchmarkRoot, { recursive: true });
    const runRoot = await mkdtemp(join(benchmarkRoot, `run-${randomUUID()}-`));
    const workspace = join(runRoot, "workspace");
    await mkdir(workspace);
    const taskFixture = "fixture" in task ? join(evalRoot, "fixtures", task.fixture) : fixture;
    await cp(taskFixture, workspace, { recursive: true });
    const before = await snapshot(workspace);

    const userDataDir = await makeUserDataDir();
    const harness = await launchDesktop(userDataDir, {
      initialWorkspaces: [workspace],
      testMode: "background",
      realAuthSourceDir: realAuth.sourceDir,
      envOverrides: { PI_GUI_BENCH_ISOLATED: "1" },
    });
    const started = Date.now();
    let finalText = "";
    let checkPassed = false;
    let checkError = "";
    let sourceChanged = false;
    let noEditOk = true;
    let askedUser = false;
    let runCompleted = false;
    let runError = "";
    let terminalStatus = "";
    let isolationBlocked = 0;
    const usage = { input: 0, output: 0, cacheRead: 0 };
    try {
      const window = await harness.firstWindow();
      await createNamedThread(window, `Benchmark ${task.id}`);
      // Measure model+agent capability, not the sandbox approval flow. Sandbox and
      // permission behavior have their own core specs.
      await chooseAgentPermissionMode(window, "Full access");
      const composer = window.getByTestId("composer");
      await composer.fill(task.prompt);
      await composer.press("Enter");

      await expect
        .poll(
          async () => {
            const state = await getDesktopState(window);
            return state.workspaces[0]?.sessions[0]?.status;
          },
          { timeout: 30_000 },
        )
        .toBe("running");
      await expect
        .poll(
          async () => {
            const state = await getDesktopState(window);
            const status = state.workspaces[0]?.sessions[0]?.status ?? "";
            terminalStatus = status;
            return status;
          },
          { timeout: 540_000 },
        )
        .toMatch(/^(idle|failed)$/);

      const transcriptResult = await getSelectedTranscript(window);
      askedUser =
        transcriptResult?.transcript.some((item) =>
          item.kind === "card"
            ? item.card.actions.some((action) => action.type === "question")
            : item.kind === "tool" && item.toolName === "ask_user",
        ) ?? false;
      finalText =
        transcriptResult?.transcript
          .flatMap((item) =>
            item.kind === "message" && item.role === "assistant" ? [item.text] : [],
          )
          .join("\n") ?? "";
      for (const item of transcriptResult?.transcript ?? []) {
        if (item.kind !== "message" || item.role !== "assistant" || !item.response) continue;
        usage.input += item.response.input ?? 0;
        usage.output += item.response.output ?? 0;
        usage.cacheRead += item.response.cacheRead ?? 0;
      }
      isolationBlocked =
        transcriptResult?.transcript.filter(
          (item) =>
            item.kind === "tool" &&
            item.status === "error" &&
            /Benchmark isolation/i.test(JSON.stringify(item.output ?? "")),
        ).length ?? 0;
      runCompleted = true;

      try {
        const result = await execFileAsync(
          process.execPath,
          [join(evalRoot, "checks", task.check), workspace],
          {
            timeout: 30_000,
          },
        );
        checkPassed = true;
        void result.stdout;
      } catch (error) {
        checkError = error instanceof Error ? error.message : String(error);
      }

      sourceChanged = false;
      const after = await snapshot(workspace);
      for (const [path, hash] of before) {
        if (after.get(path) !== hash) sourceChanged = true;
      }
      for (const path of after.keys()) {
        if (!before.has(path)) sourceChanged = true;
      }
      if ("noEdit" in task && task.noEdit) {
        const expected =
          "finalPattern" in task
            ? task.finalPattern
            : /not reproduc|не воспроиз|no bug|не удалось|already correct|корректн/i;
        noEditOk = !sourceChanged && expected.test(finalText);
        expect(sourceChanged, "a no-edit task must not change the fixture").toBe(false);
        expect(finalText).toMatch(expected);
      }
      expect(checkPassed, checkError).toBe(true);
      // A passing workspace is not a result without a completed final report.
      expect(askedUser, "a run that waits for the user has no result").toBe(false);
      expect(finalText.trim().length, "the run must end with a final answer").toBeGreaterThan(0);
    } catch (error) {
      if (!runCompleted) runError = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      const complete = runCompleted && !askedUser && finalText.trim().length > 0;
      const outcome =
        checkPassed && noEditOk && complete
          ? "passed"
          : askedUser
            ? "waiting-user"
            : terminalStatus === "failed"
              ? "error"
              : runError
                ? /timeout|exceeded/i.test(runError)
                  ? "timeout"
                  : "error"
                : checkPassed && noEditOk
                  ? "incomplete"
                  : "failed";
      await mkdir(artifactRoot, { recursive: true });
      const runLabel = `${task.id}-r${testInfo.repeatEachIndex + 1}${
        testInfo.retry ? `-retry${testInfo.retry}` : ""
      }`;
      await writeFile(
        join(artifactRoot, `${runLabel}.json`),
        JSON.stringify(
          {
            task: task.id,
            prompt: task.prompt,
            outcome,
            askedUser,
            terminalStatus,
            isolationBlocked,
            usage,
            passed: checkPassed && noEditOk && complete,
            checkPassed,
            noEditOk,
            sourceChanged,
            durationMs: Date.now() - started,
            finalText: finalText.slice(0, 4_000),
            checkError,
            runError,
          },
          null,
          2,
        ),
      );
      await testInfo.attach(`${runLabel}.json`, {
        body: JSON.stringify(
          {
            outcome,
            askedUser,
            terminalStatus,
            isolationBlocked,
            usage,
            passed: checkPassed && noEditOk && complete,
            sourceChanged,
            checkError,
            runError,
          },
          null,
          2,
        ),
        contentType: "application/json",
      });
      await harness.close();
    }
  });
}
