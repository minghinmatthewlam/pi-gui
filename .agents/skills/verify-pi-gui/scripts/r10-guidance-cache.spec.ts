import { test, expect, type Page } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  launchDesktop,
  type DesktopHarness,
} from "../../../../apps/desktop/tests/helpers/electron-app";

// R10 — guidance stability and prefix cache (docs/agent-test-fixes-v2.md).
// One long single-thread chat (16 user prompts, each forcing tool work) on the
// live Strata model. Mid-chat, one prompt requires project_verify, exercising
// the tool_search load and the single guidance-block rebuild. Per-turn wall
// clock is recorded for the "no degradation after the first turn" criterion.
// Escalation dialogs are confirmed by the harness itself (R7 user request).

const evidence = process.env.PI_GUI_PROOF_DIR ?? ".artifacts/verify-pi-gui/r10";
const workspace = "D:/Projects/pi-t814-workspace";
const provider = "strata";
const model = "inkling-2-mini-gsq-rco-iq3_s";
const profile = join(process.env.TEMP ?? "/tmp", "pi-gui-t814-persistent-profile");

let harness: DesktopHarness | undefined;
let page: Page;

const row = (id: string) => page.locator(`.session-row[data-session-id="${id}"]`);
const assistant = () => page.locator(".timeline-item--assistant .message__content");
const badge = () => page.getByTestId("agent-permission-selector");
const dialog = () => page.getByTestId("extension-dialog");

const setAuto = async () => {
  await expect(badge()).toBeVisible({ timeout: 15_000 });
  await badge().click();
  await page.getByRole("menuitemradio").filter({ hasText: "Approve for me" }).click();
  await expect(badge()).toHaveText("Approve for me", { timeout: 10_000 });
};

const checkpoint = async (name: string) => {
  if (!page || page.isClosed()) return;
  await page.screenshot({ path: join(evidence, `${name}.png`) }).catch(() => {});
};

// Wait for one turn to settle: confirm any escalation dialog within ~5 s, then
// require the row to go idle (not running, not failed, no composer error).
const settleTurn = async (id: string, index: number, escalations: string[], timeoutMs: number) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (
      await dialog()
        .isVisible()
        .catch(() => false)
    ) {
      const text =
        (await dialog()
          .locator(".extension-dialog__body")
          .textContent()
          .catch(() => "")) ?? "";
      escalations.push(text.replace(/\s+/g, " ").trim().slice(0, 160));
      await checkpoint(`r10-turn${index}-dialog-${escalations.length}`);
      await dialog().getByTestId("extension-dialog-confirm").click();
      await page.waitForTimeout(1500);
      continue;
    }
    const indicator = await row(id)
      .getAttribute("data-sidebar-indicator")
      .catch(() => "gone");
    if (indicator !== "running") {
      expect(indicator, `turn ${index} must not fail`).not.toBe("failed");
      await expect(page.getByTestId("composer-error-banner")).toHaveCount(0);
      return;
    }
    await page.waitForTimeout(2000);
  }
  throw new Error(`turn ${index} did not settle within ${timeoutMs} ms`);
};

const prompts: string[] = [
  "Прочитай src/store.js и опиши в двух-трёх предложениях структуру хранилища задач.",
  "Посчитай командой суммарное число строк в src/*.js и test/*.js, сообщи число.",
  "Добавь в store.js метод count() — возвращает количество задач. Остальное не меняй.",
  "Добавь в test/tasks.test.js тест на count() и запусти node --test test/tasks.test.js.",
  "Добавь в src/cli.js команду count, выводящую количество задач.",
  "Проверь команду count на реальной базе data/tasks.json командой и покажи вывод.",
  "Проверь результат этой работы инструментом project_verify и сообщи вердикт.",
  "Добавь в store.js поддержку поля tag (строка, опционально, старые задачи — без тега).",
  "Поддержи флаг --tag в CLI-команде add и покажи tag в list.",
  "Обнови test/tasks.test.js: тест на add с --tag и на вывод list с тегом.",
  "Обнови README.md: короткие секции про count и tag.",
  "Посчитай строки в src/*.js и test/*.js ещё раз и сравни с предыдущим замером: сообщи дельту.",
  "Добавь в cli.js команду stats с количеством выполненных и невыполненных задач.",
  "Проверь stats на реальной базе командой и покажи вывод.",
  "Прогони весь набор тестов; если что-то падает — почини и перепрогони.",
  "Сделай краткий итог всей работы: список фактов с именами файлов.",
];

test("R10 long single-thread guidance/cache chat on live Strata", async () => {
  test.setTimeout(3_600_000);
  if (!process.env.PI_APP_REAL_AUTH_SOURCE_DIR)
    throw new Error("BLOCKED: set PI_APP_REAL_AUTH_SOURCE_DIR to the agent dir with Strata config");
  await mkdir(evidence, { recursive: true });
  await mkdir(profile, { recursive: true, mode: 0o700 });

  // Reseed the scratch workspace so every R10 run starts from the same state
  // (same policy as the t814 campaign scenarios).
  const { rm, cp } = await import("node:fs/promises");
  await rm(workspace, { recursive: true, force: true });
  await cp("D:/Projects/AgentTest", workspace, { recursive: true });
  await writeFile(
    join(workspace, "data", "tasks.json"),
    JSON.stringify(
      [
        { id: 1, title: "Купить молоко", done: true, createdAt: "2026-11-28T10:00:00.000Z" },
        { id: 2, title: "Сделать отчёт", done: false, createdAt: "2026-11-28T10:01:00.000Z" },
        { id: 3, title: "Позвонить маме", done: true, createdAt: "2026-11-28T10:02:00.000Z" },
      ],
      null,
      2,
    ),
  );

  harness = await launchDesktop(profile, {
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    realAuthSourceDir: process.env.PI_APP_REAL_AUTH_SOURCE_DIR,
    envOverrides: { PI_APP_TEST_MODE: undefined, PI_APP_TEST_DISPLAY: "secondary" },
  });
  await harness.focusWindow();
  page = await harness.firstWindow();
  try {
    await setAuto();

    await page
      .getByRole("complementary")
      .getByRole("button", { name: "New thread", exact: true })
      .click();
    await page
      .getByLabel("New thread prompt", { exact: true })
      .fill(
        "Начинаем серию небольших доработок менеджера задач в этом workspace. Работай по одному шагу за раз.",
      );
    await page.getByRole("button", { name: "Start thread", exact: true }).click();
    await expect(page.getByTestId("send")).toHaveAttribute("aria-label", "Stop run", {
      timeout: 60_000,
    });
    const id = (await page.locator(".session-row--active").getAttribute("data-session-id"))!;
    expect(id).toBeTruthy();

    const escalations: string[] = [];
    const turns: Array<{ turn: number; prompt: string; ms: number; replyHead: string }> = [];
    // The seeding message already started turn 0; settle it first.
    await settleTurn(id, 0, escalations, 300_000);
    turns.push({
      turn: 0,
      prompt: "(seed)",
      ms: 0,
      replyHead: (
        (await assistant()
          .last()
          .textContent()
          .catch(() => "")) ?? ""
      ).slice(0, 80),
    });

    for (let i = 0; i < prompts.length; i++) {
      const started = Date.now();
      await page.getByTestId("composer").fill(prompts[i]);
      await page.getByTestId("send").click();
      await expect(page.getByTestId("send")).toHaveAttribute("aria-label", "Stop run", {
        timeout: 60_000,
      });
      await settleTurn(id, i + 1, escalations, 420_000);
      const reply =
        (await assistant()
          .last()
          .textContent()
          .catch(() => "")) ?? "";
      turns.push({
        turn: i + 1,
        prompt: prompts[i].slice(0, 60),
        ms: Date.now() - started,
        replyHead: reply.slice(0, 80),
      });
      await checkpoint(`r10-turn${i + 1}-done`);
      await writeFile(
        join(evidence, "r10-turns.json"),
        JSON.stringify({ turns, escalations }, null, 2),
      );
    }

    const durations = turns.slice(1).map((t) => t.ms);
    const half = Math.floor(durations.length / 2);
    const median = (arr: number[]) =>
      [...arr].sort((a, b) => a - b)[Math.floor(arr.length / 2)] ?? 0;
    const summary = {
      model,
      provider,
      turns: turns.length,
      totalMs: durations.reduce((a, b) => a + b, 0),
      medianFirstHalfMs: median(durations.slice(0, half)),
      medianSecondHalfMs: median(durations.slice(half)),
      escalations,
      turns,
    };
    await writeFile(join(evidence, "r10-summary.json"), JSON.stringify(summary, null, 2));
    expect(turns.length).toBeGreaterThanOrEqual(17); // seed + 16 prompts
    expect(escalations.length).toBeLessThanOrEqual(8); // varied, not a loop
  } finally {
    const pid = harness?.electronApp.process().pid;
    await harness?.close();
    await writeFile(
      join(evidence, "cleanup.json"),
      JSON.stringify([{ pid, closed: true }], null, 2),
    );
  }
});
