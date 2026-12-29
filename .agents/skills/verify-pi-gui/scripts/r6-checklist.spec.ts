import { test, expect, type Page } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  launchDesktop,
  type DesktopHarness,
} from "../../../../apps/desktop/tests/helpers/electron-app";

// R6 — long real task with an active task_checklist (docs/agent-test-fixes-v2.md).
// One big multi-step task on the live Strata model in AuraCode: a new scratch
// module (r6-utils) built strictly through a checklist of >= 6 items. The spec
// samples main-process RSS while the agent works (memory-stability criterion)
// and saves progress screenshots (Task checks card). Turn latency is computed
// from the session transcript after the run; dialogs are auto-confirmed.

const evidence = process.env.PI_GUI_PROOF_DIR ?? ".artifacts/verify-pi-gui/r6";
const workspace = "D:/Projects/AuraCode";
const model = "inkling-2-mini-gsq-rco-iq3_s";
const profile = join(process.env.TEMP ?? "/tmp", "pi-gui-aura-r6-profile");

let harness: DesktopHarness | undefined;
let page: Page;

const row = (id: string) => page.locator(`.session-row[data-session-id="${id}"]`);
const dialog = () => page.getByTestId("extension-dialog");
const badge = () => page.getByTestId("agent-permission-selector");

const checkpoint = async (name: string) => {
  if (!page || page.isClosed()) return;
  await page.screenshot({ path: join(evidence, `${name}.png`) }).catch(() => {});
};

const prompt =
  "Создай в корне workspace папку r6-utils с Node.js-модулем stats.js и тестами stats.test.js (node --test). " +
  "Работай строго по правилам: (1) сначала создай чек-лист через task_checklist ровно из 12 пунктов: " +
  "mean, median, mode, variance, stddev, percentile, класс MovingAverage (push/get), класс EMA (push/get), " +
  "toCsv(list), «тесты на всё написаны», «node --test зелёный», «README-строка в r6-utils». " +
  "(2) Каждый пункт — отдельная правка: добавляй функции по одной за раз, никогда не объединяй несколько функций в одну правку. " +
  "(3) После каждой функции сразу добавляй её тесты в stats.test.js и запускай node --test stats.test.js из папки r6-utils. " +
  "(4) Отмечай пункт чек-листа done сразу после его зелёного прогона. " +
  "(5) Финал: все 12 пунктов done и полный зелёный прогон.";

test("R6 long checklist task: latency, memory, card rendering on live Strata", async () => {
  test.setTimeout(2_700_000);
  if (!process.env.PI_APP_REAL_AUTH_SOURCE_DIR)
    throw new Error("BLOCKED: set PI_APP_REAL_AUTH_SOURCE_DIR to the agent dir with Strata config");
  await mkdir(evidence, { recursive: true });

  harness = await launchDesktop(profile, {
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    realAuthSourceDir: process.env.PI_APP_REAL_AUTH_SOURCE_DIR,
    envOverrides: { PI_APP_TEST_MODE: undefined, PI_APP_TEST_DISPLAY: "secondary" },
  });
  await harness.focusWindow();
  page = await harness.firstWindow();
  const rssSamples: Array<{ at: string; rssMb: number }> = [];

  try {
    if (!(await badge().count())) {
      await page
        .getByRole("complementary")
        .getByRole("button", { name: "New thread", exact: true })
        .click();
    }
    await expect(badge()).toBeVisible({ timeout: 20_000 });
    await badge().click();
    await page.getByRole("menuitemradio").filter({ hasText: "Approve for me" }).click();
    await expect(badge()).toHaveText("Approve for me", { timeout: 10_000 });

    await page
      .getByRole("complementary")
      .getByRole("button", { name: "New thread", exact: true })
      .click();
    await page.getByLabel("New thread prompt", { exact: true }).fill(prompt);
    await page.getByRole("button", { name: "Start thread", exact: true }).click();
    await expect(page.getByTestId("send")).toHaveAttribute("aria-label", "Stop run", {
      timeout: 60_000,
    });
    const id = (await page.locator(".session-row--active").getAttribute("data-session-id"))!;
    expect(id).toBeTruthy();

    const deadline = Date.now() + 2_400_000;
    let poll = 0;
    while (Date.now() < deadline) {
      poll += 1;
      if (
        await dialog()
          .isVisible()
          .catch(() => false)
      ) {
        const body =
          (await dialog()
            .locator(".extension-dialog__body")
            .textContent()
            .catch(() => "")) ?? "";
        await checkpoint(`r6-dialog-${poll}`);
        await dialog().getByTestId("extension-dialog-confirm").click();
        await page.waitForTimeout(1500);
        continue;
      }
      const indicator = await row(id)
        .getAttribute("data-sidebar-indicator")
        .catch(() => "gone");
      if (indicator !== "running") {
        expect(indicator, "the checklist run must not fail").not.toBe("failed");
        await expect(page.getByTestId("composer-error-banner")).toHaveCount(0);
        break;
      }
      if (poll % 8 === 0) {
        // `process` is a main-process global, not an electron export — access
        // it directly instead of destructuring the module object.
        const rssMb = await harness.electronApp.evaluate(() =>
          Math.round(process.memoryUsage().rss / 1024 / 1024),
        );
        rssSamples.push({ at: new Date().toISOString(), rssMb });
        await writeFile(join(evidence, "r6-rss.json"), JSON.stringify(rssSamples, null, 2));
      }
      if (poll % 60 === 0) await checkpoint(`r6-progress-${poll}`);
      await page.waitForTimeout(2000);
    }

    const reply = await page
      .locator(".timeline-item--assistant .message__content")
      .last()
      .textContent()
      .catch(() => "");
    await checkpoint("r6-final");
    await writeFile(
      join(evidence, "r6-final.json"),
      JSON.stringify({ reply: (reply ?? "").slice(0, 1200), rssSamples }, null, 2),
    );
    expect(rssSamples.length).toBeGreaterThanOrEqual(6); // the run must be long enough
  } finally {
    const pid = harness?.electronApp.process().pid;
    await harness?.close();
    await writeFile(
      join(evidence, "cleanup.json"),
      JSON.stringify([{ pid, closed: true }], null, 2),
    );
  }
});
