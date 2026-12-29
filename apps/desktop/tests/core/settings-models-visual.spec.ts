import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  desktopShortcut,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";

test("settings models panel visual: sections render with icons", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("settings-models-visual");
  const shotDir = join(test.info().project.outputDir, "settings-models");

  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await window.keyboard.press(desktopShortcut(","));

    const surface = window.getByTestId("settings-surface");
    await expect(surface).toBeVisible({ timeout: 10_000 });
    await window.getByRole("button", { name: "Models", exact: true }).click();

    // Models panel has Defaults group and Enabled models section.
    await expect(surface.getByText("Defaults", { exact: true }).first()).toBeVisible();
    await expect(surface.getByText("Enabled models", { exact: false }).first()).toBeVisible();

    const iconCount = await surface.locator(".settings-section__icon").count();
    expect(iconCount).toBeGreaterThanOrEqual(2);

    // Small delay to ensure animations complete.
    await window.waitForTimeout(300);

    // Screenshot the surface element to ensure we capture the content.
    await surface.screenshot({ path: join(shotDir, "settings-models.png") });
  } finally {
    await harness.close();
  }
});
