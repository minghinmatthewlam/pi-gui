import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  desktopShortcut,
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";

/**
 * The test harness pins `PI_APP_LOCALE=en` for every other spec (they assert
 * English copy). This suite removes that pin so the *stored preference* is what
 * decides the language — the real user-facing path.
 */
const NO_LOCALE_PIN = { PI_APP_LOCALE: undefined };

test("language preference translates the shell and survives a restart", async () => {
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("settings-language");
  let harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
    envOverrides: NO_LOCALE_PIN,
  });

  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);

    await window.keyboard.press(desktopShortcut(","));
    await expect(window.getByTestId("settings-surface")).toBeVisible();

    // Each language is labelled in its own language inside the picker, and the
    // picker itself is found by test id so this spec is language-agnostic.
    const settingsSurface = window.getByTestId("settings-surface");
    const languagePicker = settingsSurface.getByTestId("settings-language");
    await expect(languagePicker).toBeVisible();
    await expect(languagePicker).toHaveAttribute("aria-haspopup", "menu");

    const openMenuAndSelect = async (label: string) => {
      await languagePicker.click();
      const menu = settingsSurface.getByRole("menu");
      await expect(menu).toBeVisible();
      await settingsSurface.getByRole("menuitemradio", { name: label }).click();
      await expect(menu).toBeHidden();
    };

    await languagePicker.click();
    const optionValues = await settingsSurface
      .getByRole("menu")
      .locator("[data-value]")
      .evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).dataset.value));
    // Options are derived from the shipped i18n resources, not hard-coded.
    expect(optionValues).toEqual(["system", "en", "zh-CN"]);
    await window.keyboard.press("Escape");
    await expect(settingsSurface.getByRole("menu")).toBeHidden();

    await openMenuAndSelect("简体中文");
    await expect.poll(async () => (await getDesktopState(window)).locale).toBe("zh-CN");
    await expect(window.getByRole("button", { name: "通用", exact: true })).toBeVisible();
    await expect.poll(() => window.evaluate(() => document.documentElement.lang)).toBe("zh-CN");

    await openMenuAndSelect("English");
    await expect.poll(async () => (await getDesktopState(window)).locale).toBe("en");
    await expect(window.getByRole("button", { name: "General", exact: true })).toBeVisible();

    // Leave it on Chinese so the restart proves a non-default value persists.
    await openMenuAndSelect("简体中文");
    await expect.poll(async () => (await getDesktopState(window)).locale).toBe("zh-CN");
  } finally {
    await harness.close();
  }

  harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
    envOverrides: NO_LOCALE_PIN,
  });

  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);

    await expect
      .poll(async () => (await getDesktopState(window)).localePreference)
      .toBe("zh-CN");
    await expect.poll(async () => (await getDesktopState(window)).locale).toBe("zh-CN");
    await expect
      .poll(async () => {
        const raw = await readFile(join(userDataDir, "ui-state.json"), "utf8");
        const persisted = JSON.parse(raw) as {
          readonly localePreference?: unknown;
          readonly version?: unknown;
        };
        return `${persisted.localePreference}:${persisted.version}`;
      })
      .toBe("zh-CN:18");

    await window.keyboard.press(desktopShortcut(","));
    await expect(window.getByTestId("settings-surface")).toBeVisible();
    await expect(window.getByRole("button", { name: "通用", exact: true })).toBeVisible();
  } finally {
    await harness.close();
  }
});

test("PI_APP_LOCALE overrides the stored preference", async () => {
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("settings-language-override");
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
    envOverrides: { PI_APP_LOCALE: "zh-CN" },
  });

  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);

    // The override forces the rendered language without touching what the user
    // chose, which is exactly what the other 80+ specs rely on.
    await expect.poll(async () => (await getDesktopState(window)).locale).toBe("zh-CN");
    await expect.poll(async () => (await getDesktopState(window)).localePreference).toBe("system");
  } finally {
    await harness.close();
  }
});
