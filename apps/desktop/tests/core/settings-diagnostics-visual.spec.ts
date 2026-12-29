import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  desktopShortcut,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";

test("settings diagnostics panel visual: group renders with icon", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("settings-diagnostics-visual");
  const shotDir = join(test.info().project.outputDir, "settings-diagnostics");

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
    await window.getByRole("button", { name: "Diagnostics", exact: true }).click();

    // Wait for the content to load.
    await window.waitForTimeout(1000);

    // Diagnostics panel has Diagnostics group.
    await expect(surface.getByText("Diagnostics", { exact: false }).first()).toBeVisible({
      timeout: 5000,
    });

    const iconCount = await surface.locator(".settings-section__icon").count();
    expect(iconCount).toBe(1);

    // Small delay to ensure animations complete.
    await window.waitForTimeout(300);

    // Screenshot the surface element to ensure we capture the content.
    await surface.screenshot({ path: join(shotDir, "settings-diagnostics.png") });
  } finally {
    await harness.close();
  }
});
