import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { defaultNotificationSound } from "../../electron/platform/notification-sound";
import {
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  stubNextOpenDialogResult,
} from "../helpers/electron-app";

test("custom audio and volume survive restart, preview plays, and silence is supported", async () => {
  test.setTimeout(120000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("notification-audio");
  const soundPath = join(userDataDir, "my-bell.wav");
  const defaultSound = defaultNotificationSound();
  await writeFile(soundPath, Buffer.from(defaultSound.dataUrl.split(",")[1]!, "base64"));
  const launch = () =>
    launchDesktop(userDataDir, {
      initialWorkspaces: [workspacePath],
      scrubProviderEnv: true,
      testMode: "foreground",
    });
  let harness = await launch();
  try {
    let window = await harness.firstWindow();
    await window.getByRole("button", { name: "Settings", exact: true }).click();
    await window.getByRole("button", { name: "Notifications", exact: true }).click();
    await stubNextOpenDialogResult(harness, { canceled: false, filePaths: [soundPath] });
    await window.getByRole("button", { name: "Choose sound", exact: true }).click();
    await expect(window.getByTestId("settings-surface")).toContainText("my-bell.wav");
    const slider = window.getByRole("slider", { name: "Sound volume" });
    await slider.press("Home");
    await expect
      .poll(async () => (await getDesktopState(window)).notificationPreferences.soundVolume)
      .toBe(0);
    await expect(window.getByRole("button", { name: "Preview sound" })).toBeDisabled();
    await slider.press("ArrowRight");
    await expect
      .poll(async () => (await getDesktopState(window)).notificationPreferences.soundVolume)
      .toBe(0.01);
    await window.evaluate(() => {
      const original = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
        document.documentElement.dataset.previewVolume = String(this.volume);
        return original.call(this);
      };
    });
    await window.getByRole("button", { name: "Preview sound" }).click();
    await expect(window.locator("html")).toHaveAttribute("data-preview-volume", "0.01");
    await expect(window.getByRole("alert")).toHaveCount(0);
    await window.screenshot({ path: test.info().outputPath("custom-sound.png") });
    await writeFile(soundPath, "source file has moved or changed");
    await harness.close();
    harness = await launch();
    window = await harness.firstWindow();
    if (!(await window.getByTestId("settings-surface").isVisible())) {
      await window.getByRole("button", { name: "Settings", exact: true }).click();
    }
    await window.getByRole("button", { name: "Notifications", exact: true }).click();
    await expect(window.getByTestId("settings-surface")).toContainText("my-bell.wav");
    await expect(window.getByRole("slider", { name: "Sound volume" })).toHaveValue("1");
    await window.getByRole("button", { name: "Preview sound" }).click();
    await expect(window.getByRole("alert")).toHaveCount(0);
    await stubNextOpenDialogResult(harness, { canceled: false, filePaths: [soundPath] });
    await window.getByRole("button", { name: "Choose sound", exact: true }).click();
    await expect(window.getByRole("alert")).toContainText("Choose a valid");
    await window.getByRole("button", { name: "Use built-in sound" }).click();
    await expect(window.getByTestId("settings-surface")).toContainText("Built-in chime");
    await expect(window.getByRole("alert")).toHaveCount(0);
  } finally {
    await harness.close();
  }
});
