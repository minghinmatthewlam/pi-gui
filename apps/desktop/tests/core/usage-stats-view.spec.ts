import { expect, test, type Page } from "@playwright/test";
import { translatorFor } from "../../src/i18n/translate";
import {
  desktopShortcut,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
} from "../helpers/electron-app";

const en = translatorFor("en");

test("usage statistics page opens from settings and renders", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("usage-stats-view");
  const harness = await launchDesktop(userDataDir, { initialWorkspaces: [workspacePath] });
  try {
    const window = await harness.firstWindow();
    await window.keyboard.press(desktopShortcut(","));
    const surface = window.getByTestId("settings-surface");
    await expect(surface).toBeVisible();
    await surface.getByRole("button", { name: en("settings.nav.usage") }).click();

    await expect(surface.getByRole("heading", { name: en("settings.nav.usage") })).toBeVisible();
    await expect(surface.getByRole("tab", { name: en("usage.tab.app") })).toBeVisible();
    await expect(surface.getByRole("tab", { name: en("usage.tab.tariff") })).toBeVisible();
    await expect(surface.getByText(en("usage.card.total"))).toBeVisible();
    await expect(surface.getByText(en("usage.activity"))).toBeVisible();
    await expect(surface.getByText(en("usage.period"))).toBeVisible();
    await expect(surface.getByText(en("usage.chartTitle"))).toBeVisible();

    // Switching tabs renders different heatmap modes without errors.
    await surface.getByRole("tab", { name: en("usage.tab.weeks") }).click();
    await surface.getByRole("tab", { name: en("usage.tab.cumulative") }).click();
    await surface.getByRole("tab", { name: en("usage.period.30") }).click();

    // Empty store: the page must still render gracefully.
    await expect(surface.getByText(en("usage.empty"))).toBeVisible();

    const shotPath = test.info().outputPath("usage-stats.png");
    await window.screenshot({ path: shotPath });
    await test.info().attach("usage-stats", { path: shotPath, contentType: "image/png" });
  } finally {
    await harness.close();
  }
});
