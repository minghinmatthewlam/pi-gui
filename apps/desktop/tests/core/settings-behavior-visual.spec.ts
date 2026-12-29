import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  desktopShortcut,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";

test("settings behavior panel visual: group renders with icon", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("settings-behavior-visual");
  const shotDir = join(test.info().project.outputDir, "settings-behavior");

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
    await window.getByRole("button", { name: "Behavior", exact: true }).click();

    // Behavior panel has Instructions group.
    await expect(surface.getByText("Instructions", { exact: true }).first()).toBeVisible();

    const iconCount = await surface.locator(".settings-section__icon").count();
    expect(iconCount).toBe(1);

    // Small delay to ensure animations complete.
    await window.waitForTimeout(300);

    // Screenshot the surface element to ensure we capture the content.
    await surface.screenshot({ path: join(shotDir, "settings-behavior.png") });
  } finally {
    await harness.close();
  }
});
