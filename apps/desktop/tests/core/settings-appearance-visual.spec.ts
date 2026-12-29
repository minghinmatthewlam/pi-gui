import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  desktopShortcut,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";

test("settings appearance panel visual: groups render with icons", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("settings-appearance-visual");
  const shotDir = join(test.info().project.outputDir, "settings-appearance");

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
    await window.getByRole("button", { name: "Appearance", exact: true }).click();

    // Appearance has 2 groups: Theme and Interface.
    await expect(surface.getByText("Theme", { exact: true }).first()).toBeVisible();
    await expect(surface.getByText("Interface", { exact: true }).first()).toBeVisible();

    // Wait for the actual content to render.
    await expect(surface.getByRole("button", { name: "System", exact: true })).toBeVisible();
    await expect(surface.getByTestId("settings-theme-preset-default")).toBeVisible();

    const iconCount = await surface.locator(".settings-section__icon").count();
    expect(iconCount).toBe(2);

    // Small delay to ensure animations complete.
    await window.waitForTimeout(300);

    // Screenshot the surface element specifically to ensure we capture the content.
    await surface.screenshot({ path: join(shotDir, "settings-appearance.png") });
  } finally {
    await harness.close();
  }
});
