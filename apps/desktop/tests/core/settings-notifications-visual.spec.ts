import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  desktopShortcut,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";

test("settings notifications panel visual: groups render with icons", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("settings-notifications-visual");
  const shotDir = join(test.info().project.outputDir, "settings-notifications");

  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await window.keyboard.press(desktopShortcut(","));

    const surface = window.getByTestId("settings-surface");
    await expect(surface).toBeVisible({ timeout: 15_000 });
    await window.getByRole("button", { name: "Notifications", exact: true }).click();

    // Wait for the content to load.
    await window.waitForTimeout(1000);

    // Notifications panel has Sound and In-app alerts groups.
    await expect(surface.getByText("Sound", { exact: false }).first()).toBeVisible({
      timeout: 5000,
    });
    await expect(surface.getByText("In-app alerts", { exact: false }).first()).toBeVisible({
      timeout: 5000,
    });

    const iconCount = await surface.locator(".settings-section__icon").count();
    expect(iconCount).toBe(2);

    // Small delay to ensure animations complete.
    await window.waitForTimeout(300);

    // Screenshot the surface element to ensure we capture the content.
    await surface.screenshot({ path: join(shotDir, "settings-notifications.png") });
  } finally {
    await harness.close();
  }
});
