import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
} from "../helpers/electron-app";

test("interface scale applies live to the window and persists", async () => {
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("settings-scale");
  await seedAgentDir(agentDir);
  const harness = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    testMode: "foreground",
  });
  try {
    const page = await harness.firstWindow();
    await harness.focusWindow();
    if (!(await page.getByTestId("settings-surface").isVisible())) {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
    }
    await page.getByRole("button", { name: "Appearance", exact: true }).click();
    const scaleSelect = page.getByLabel("Interface size", { exact: true });
    await expect(scaleSelect).toBeVisible();
    await expect(scaleSelect).toHaveValue("100");
    await expect(page.getByTestId("settings-scale-reset")).toBeDisabled();

    // Zooming in shrinks the layout viewport in CSS pixels by the same ratio,
    // which proves the window re-zoomed without a restart.
    const viewportBefore = await page.evaluate(() => document.documentElement.clientWidth);
    await scaleSelect.selectOption("125");
    await expect(scaleSelect).toHaveValue("125");
    await expect(page.getByTestId("settings-scale-reset")).toBeEnabled();
    await expect
      .poll(
        async () => {
          const viewportAfter = await page.evaluate(() => document.documentElement.clientWidth);
          return viewportAfter / viewportBefore;
        },
        { timeout: 10_000 },
      )
      .toBeCloseTo(100 / 125, 1);

    // The choice is persisted for the next launch.
    const persisted = JSON.parse(await readFile(join(profile, "ui-state.json"), "utf8")) as {
      uiScalePercent?: number;
    };
    expect(persisted.uiScalePercent).toBe(125);

    await page.screenshot({ path: test.info().outputPath("settings-scale.png") });
  } finally {
    await harness.close();
  }
});
