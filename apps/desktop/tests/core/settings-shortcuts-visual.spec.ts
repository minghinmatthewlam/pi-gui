import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  desktopShortcut,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";

test("settings shortcuts panel visual: groups render with icons", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("settings-shortcuts-visual");
  const shotDir = join(test.info().project.outputDir, "settings-shortcuts");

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
    await window.getByRole("button", { name: "Keyboard shortcuts", exact: true }).click();

    // Wait for the content to load.
    await window.waitForTimeout(1000);

    // Shortcuts panel has App, Threads, Composer, and Workbench groups.
    await expect(surface.getByText("App", { exact: true }).first()).toBeVisible({ timeout: 5000 });
    await expect(surface.getByText("Threads", { exact: true }).first()).toBeVisible({
      timeout: 5000,
    });
    await expect(surface.getByText("Composer", { exact: true }).first()).toBeVisible({
      timeout: 5000,
    });
    await expect(surface.getByText("Workbench", { exact: true }).first()).toBeVisible({
      timeout: 5000,
    });

    const iconCount = await surface.locator(".settings-section__icon").count();
    expect(iconCount).toBe(4);

    // Small delay to ensure animations complete.
    await window.waitForTimeout(300);

    // Screenshot the surface element to ensure we capture the content.
    await surface.screenshot({ path: join(shotDir, "settings-shortcuts.png") });
  } finally {
    await harness.close();
  }
});
