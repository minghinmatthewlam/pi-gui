import { expect, test, type Page } from "@playwright/test";
import { desktopIpc } from "../../contracts/ipc";
import { launchDesktop, makeUserDataDir, makeWorkspace } from "../helpers/electron-app";

async function openAdaptation(window: Page) {
  await window.keyboard.press("Control+,");
  await expect(window.getByTestId("settings-surface")).toBeVisible();
  await window.getByRole("button", { name: "Adaptation", exact: true }).click();
}

test("adaptation panel empty/loading/error states: grouped layout, stats, empty states and policy note", async () => {
  test.setTimeout(60_000);
  const profile = await makeUserDataDir();
  const workspace = await makeWorkspace("adaptation-visual");
  const harness = await launchDesktop(profile, {
    initialWorkspaces: [workspace],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await window.emulateMedia({ reducedMotion: "reduce" });
    await openAdaptation(window);

    const surface = window.getByTestId("settings-surface");
    await expect(surface.locator(".adaptation-panel")).toHaveCount(2);
    await expect(surface.locator(".adaptation-stats")).toHaveCount(2);
    await expect(window.getByTestId("adaptation-lessons-stats")).toContainText(
      "0 total · applied 0 · helped 0",
    );
    await expect(window.getByTestId("adaptation-recipes-stats")).toContainText(
      "0 total · applied 0 · helped 0",
    );
    await expect(surface.locator(".adaptation-empty")).toHaveCount(2);
    await expect(surface.locator(".adaptation-empty__icon")).toHaveCount(2);
    await expect(surface.locator(".adaptation-policy")).toContainText(
      /Adaptation follows the model capabilities/,
    );
    await expect(surface.locator(".adaptation-alert")).toHaveCount(0);
    await expect(
      surface.getByRole("heading", { name: "Lessons from failed commands" }),
    ).toBeVisible();
    await expect(
      surface.getByRole("heading", { name: "Recipes from verified requests" }),
    ).toBeVisible();

    const shot = test.info().outputPath("adaptation-panel.png");
    await window.screenshot({ path: shot });
    await test.info().attach("adaptation-panel", { path: shot, contentType: "image/png" });
  } finally {
    await harness.close();
  }
});

test("adaptation panel shows loading skeleton and read error states", async () => {
  test.setTimeout(60_000);
  const profile = await makeUserDataDir();
  const workspace = await makeWorkspace("adaptation-states");
  const harness = await launchDesktop(profile, {
    initialWorkspaces: [workspace],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await harness.electronApp.evaluate(({ ipcMain }, channel) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => new Promise(() => {}));
    }, desktopIpc.readAdaptation);
    await openAdaptation(window);
    const surface = window.getByTestId("settings-surface");
    await expect(surface.locator(".adaptation-loading")).toHaveCount(2);
    await expect(surface.locator(".adaptation-loading").first()).toContainText(
      "Reading project notes…",
    );

    await harness.electronApp.evaluate(({ ipcMain }, channel) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => {
        throw new Error("notes unavailable");
      });
    }, desktopIpc.readAdaptation);
    await surface.getByRole("button", { name: "General", exact: true }).click();
    await surface.getByRole("button", { name: "Adaptation", exact: true }).click();
    await expect(surface.getByRole("alert")).toContainText("Project notes could not be read.");
    await expect(surface.locator(".adaptation-loading")).toHaveCount(0);
    await expect(surface.locator(".adaptation-panel")).toHaveCount(0);
    await expect(surface.locator(".adaptation-policy")).toBeVisible();
  } finally {
    await harness.close();
  }
});
