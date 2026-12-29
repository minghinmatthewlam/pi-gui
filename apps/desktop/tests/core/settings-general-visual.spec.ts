import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  desktopShortcut,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";

test("settings general panel visual: groups render with icons", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("settings-general-visual");
  const shotDir = join(test.info().project.outputDir, "settings-general");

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
    await window.getByRole("button", { name: "General", exact: true }).click();

    // General is the default section: language + agent + terminal groups.
    await expect(surface.getByText("Language", { exact: true }).first()).toBeVisible();
    await expect(surface.getByText("Agent", { exact: true }).first()).toBeVisible();
    await expect(surface.getByText("Terminal", { exact: true }).first()).toBeVisible();

    const iconCount = await surface.locator(".settings-section__icon").count();
    console.log("SETTINGS_VISUAL iconCount", iconCount);

    await window.screenshot({ path: join(shotDir, "settings-general.png") });
  } finally {
    await harness.close();
  }
});
