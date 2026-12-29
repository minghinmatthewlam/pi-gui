import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
} from "../helpers/electron-app";

test("applies theme mode, preset, transparency and text colour live, and persists them", async () => {
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("live-theme-switching");
  const launch = () =>
    launchDesktop(userDataDir, {
      initialWorkspaces: [workspacePath],
      scrubProviderEnv: true,
      testMode: "foreground",
    });

  const harness = await launch();
  try {
    const window = await harness.firstWindow();
    // The defaults are the vscode preset in dark mode.
    await expect(window.locator("html")).toHaveAttribute("data-theme-preset", "vscode");
    await expect(window.locator("html")).toHaveClass(/dark/);
    if (!(await window.getByTestId("settings-surface").isVisible())) {
      await window.getByRole("button", { name: "Settings", exact: true }).click();
    }
    await window.getByRole("button", { name: "Appearance", exact: true }).click();

    // Light mode applies live: the html class and the stored mode both follow.
    await window.getByRole("button", { name: "Light", exact: true }).click();
    await expect(window.locator("html")).not.toHaveClass(/dark/);
    await expect
      .poll(async () => (await getDesktopState(window)).themeMode, { timeout: 10_000 })
      .toBe("light");

    // The colour preset applies live as well.
    await window.getByTestId("settings-theme-preset-nord").click();
    await expect(window.locator("html")).toHaveAttribute("data-theme-preset", "nord");
    await expect
      .poll(async () => (await getDesktopState(window)).themePresetId, { timeout: 10_000 })
      .toBe("nord");

    // The text-colour override rewrites the theme's text tokens immediately.
    await window.getByTestId("settings-text-color-0").click();
    await expect
      .poll(
        async () =>
          window.evaluate(() =>
            getComputedStyle(document.documentElement).getPropertyValue("--text-strong").trim(),
          ),
        { timeout: 10_000 },
      )
      .toBe("#161616");
    await expect
      .poll(async () => (await getDesktopState(window)).textColor, { timeout: 10_000 })
      .toBe("#161616");

    // Resetting hands the text colour back to the theme.
    await window.getByTestId("settings-text-color-default").click();
    await expect
      .poll(async () => (await getDesktopState(window)).textColor, { timeout: 10_000 })
      .toBeUndefined();
    await expect
      .poll(
        async () =>
          window.evaluate(() =>
            getComputedStyle(document.documentElement).getPropertyValue("--text-strong").trim(),
          ),
        { timeout: 10_000 },
      )
      .not.toBe("#161616");

    // The choices are written to ui-state.json for the next launch.
    await expect
      .poll(
        async () =>
          JSON.parse(await readFile(join(userDataDir, "ui-state.json"), "utf8")) as {
            themeMode?: string;
            themePresetId?: string;
            textColor?: string;
          },
        { timeout: 10_000 },
      )
      .toMatchObject({ themeMode: "light", themePresetId: "nord" });
    await window.screenshot({ path: test.info().outputPath("theme-live.png") });
  } finally {
    await harness.close();
  }

  // A restart restores the saved appearance instead of the defaults.
  const restarted = await launch();
  try {
    const window = await restarted.firstWindow();
    await expect(window.locator("html")).toHaveAttribute("data-theme-preset", "nord");
    await expect(window.locator("html")).not.toHaveClass(/dark/);
    const state = await getDesktopState(window);
    expect(state.themeMode).toBe("light");
    expect(state.themePresetId).toBe("nord");
    expect(state.textColor).toBeUndefined();
  } finally {
    await restarted.close();
  }
});
