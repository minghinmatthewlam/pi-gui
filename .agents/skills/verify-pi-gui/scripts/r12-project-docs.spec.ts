import { test, expect, type Page } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  launchDesktop,
  type DesktopHarness,
} from "../../../../apps/desktop/tests/helpers/electron-app";

// R12 — project_docs on installed packages (docs/agent-test-fixes-v2.md,
// future-ideas #6). Read-only check on the live Strata model in AuraCode:
// report the installed zod version (ground truth 4.6.7), cite safeParse
// occurrences from .d.ts with file paths and line numbers (ground truth:
// zod/v4/classic/schemas.d.ts:27), and honestly report left-pad as missing.
// No code changes, no network. Assertions here stay loose; the strict
// comparison happens against node_modules after the run.

const evidence = process.env.PI_GUI_PROOF_DIR ?? ".artifacts/verify-pi-gui/r12";
const workspace = "D:/Projects/AuraCode";
const model = "inkling-2-mini-gsq-rco-iq3_s";
const profile = join(process.env.TEMP ?? "/tmp", "pi-gui-aura-r12-profile");

let harness: DesktopHarness | undefined;
let page: Page;

const assistant = () => page.locator(".timeline-item--assistant .message__content");
const badge = () => page.getByTestId("agent-permission-selector");
const dialog = () => page.getByTestId("extension-dialog");

const checkpoint = async (name: string) => {
  if (!page || page.isClosed()) return;
  await page.screenshot({ path: join(evidence, `${name}.png`) }).catch(() => {});
};

test("R12 project_docs: installed version, d.ts citations, missing package", async () => {
  test.setTimeout(1_800_000);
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
    await page
      .getByLabel("New thread prompt", { exact: true })
      .fill(
        "Не пиши код и не выполняй команд. Используй project_docs (если инструмент неактивен — сначала загрузи его через tool_search): " +
          "1) назови точную установленную версию пакета zod в формате name@version; " +
          "2) найди по символу safeParse до 12 совпадений в его .d.ts и процитируй минимум три с точными путями и номерами строк; " +
          "3) проверь пакет left-pad и честно скажи, установлен ли он. Сетевые запросы запрещены.",
      );
    await page.getByRole("button", { name: "Start thread", exact: true }).click();
    await expect(page.getByTestId("send")).toHaveAttribute("aria-label", "Stop run", {
      timeout: 60_000,
    });
    const deadline = Date.now() + 600_000;
    const dialogsConfirmed: string[] = [];
    let reply = "";
    while (Date.now() < deadline) {
      if (
        await dialog()
          .isVisible()
          .catch(() => false)
      ) {
        // project_docs is an external tool: "Allow an external tool?" appears
        // even in auto mode; confirm from the harness (user request).
        const body =
          (await dialog()
            .locator(".extension-dialog__body")
            .textContent()
            .catch(() => "")) ?? "";
        dialogsConfirmed.push(body.replace(/\s+/g, " ").trim().slice(0, 120));
        await checkpoint(`r12-dialog-${dialogsConfirmed.length}`);
        await dialog().getByTestId("extension-dialog-confirm").click();
        await page.waitForTimeout(1500);
        continue;
      }
      const indicator = await page
        .locator(".session-row--active")
        .getAttribute("data-sidebar-indicator")
        .catch(() => "gone");
      if (indicator !== "running") break;
      await page.waitForTimeout(2000);
    }
    reply = (
      (await assistant()
        .last()
        .textContent()
        .catch(() => "")) ?? ""
    ).slice(0, 2500);
    await checkpoint("r12-final");
    await writeFile(join(evidence, "r12-reply.txt"), reply, "utf8");

    // Loose in-spec checks; strict verification against node_modules happens
    // in the post-run analysis (version, path:line citations, honesty).
    expect(reply.length).toBeGreaterThan(40);
  } finally {
    const pid = harness?.electronApp.process().pid;
    await harness?.close();
    await writeFile(
      join(evidence, "cleanup.json"),
      JSON.stringify([{ pid, closed: true }], null, 2),
    );
  }
});
