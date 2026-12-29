import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
} from "../helpers/electron-app";

test("restores saved appearance choices and exposes the Appearance page", async () => {
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("fixed-vscode-style");
  await writeFile(
    join(userDataDir, "ui-state.json"),
    JSON.stringify({
      version: 19,
      themeMode: "light",
      themePresetId: "nord",
      enableTransparency: true,
    }),
  );
  const launch = () =>
    launchDesktop(userDataDir, {
      initialWorkspaces: [workspacePath],
      scrubProviderEnv: true,
      testMode: "foreground",
    });
  for (let run = 0; run < 2; run++) {
    const harness = await launch();
    try {
      const window = await harness.firstWindow();
      // The seeded choices survive a restart instead of being reset to defaults.
      await expect(window.locator("html")).toHaveAttribute("data-theme-preset", "nord");
      await expect(window.locator("html")).not.toHaveClass(/dark/);
      const state = await getDesktopState(window);
      expect(state.themeMode).toBe("light");
      expect(state.themePresetId).toBe("nord");
      expect(state.enableTransparency).toBe(true);
      expect(state.uiScalePercent).toBe(100);
      if (!(await window.getByTestId("settings-surface").isVisible())) {
        await window.getByRole("button", { name: "Settings", exact: true }).click();
      }
      // The Appearance page is back, now hosting the interface size control.
      const appearance = window.getByRole("button", { name: "Appearance", exact: true });
      await expect(appearance).toBeVisible();
      await appearance.click();
      const scaleSelect = window.getByLabel("Interface size", { exact: true });
      await expect(scaleSelect).toBeVisible();
      await expect(scaleSelect).toHaveValue("100");
      await expect(window.getByTestId("settings-scale-reset")).toBeDisabled();
      // The theme controls are live and reflect the restored choice.
      await expect(window.getByTestId("settings-theme-preset-nord")).toBeVisible();
      await expect(window.getByTestId("settings-theme-preset-nord")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(window.getByTestId("settings-text-color-default")).toBeVisible();
      await expect(window.getByTestId("settings-text-color-default")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await window.screenshot({ path: test.info().outputPath(`appearance-${run}.png`) });
    } finally {
      await harness.close();
    }
  }
});
