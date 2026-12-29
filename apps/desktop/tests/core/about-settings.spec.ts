import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { translatorFor } from "../../src/i18n/translate";
import {
  desktopShortcut,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
} from "../helpers/electron-app";

const en = translatorFor("en");
const ru = translatorFor("ru");
const repositoryUrl = "https://github.com/DredusCLWN/pi-gui";
const packageVersion = (
  JSON.parse(readFileSync(resolve(__dirname, "../../package.json"), "utf8")) as {
    readonly version: string;
  }
).version;

test("About settings shows appVersion, GitHub/Releases/Issues openExternal links, MIT license and credits in en/ru", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("about-settings");
  const harness = await launchDesktop(userDataDir, { initialWorkspaces: [workspacePath] });
  try {
    await harness.electronApp.evaluate(({ shell }) => {
      const globals = globalThis as typeof globalThis & {
        __piGuiOpenedExternalUrls?: string[];
      };
      globals.__piGuiOpenedExternalUrls = [];
      shell.openExternal = async (url: string) => {
        globals.__piGuiOpenedExternalUrls?.push(url);
      };
    });
    const openedExternalUrls = () =>
      harness.electronApp.evaluate(
        () =>
          (
            globalThis as typeof globalThis & {
              __piGuiOpenedExternalUrls?: string[];
            }
          ).__piGuiOpenedExternalUrls ?? [],
      );

    const window = await harness.firstWindow();
    await window.keyboard.press(desktopShortcut(","));
    const surface = window.getByTestId("settings-surface");
    await expect(surface).toBeVisible();

    await surface.getByRole("button", { name: en("settings.nav.about"), exact: true }).click();
    await expect(
      surface.getByRole("heading", { name: en("settings.nav.about"), exact: true }),
    ).toBeVisible();
    await expect(surface.getByText(packageVersion, { exact: true })).toBeVisible();
    await expect(surface).toContainText(en("settings.about.license.value"));
    await expect(surface).toContainText(en("settings.about.credits.name"));
    await expect(surface).toContainText(en("settings.about.credits.description"));

    for (const id of ["github", "releases", "issues"] as const) {
      await surface.getByTestId(`about-link-${id}`).click();
    }
    await expect
      .poll(openedExternalUrls)
      .toEqual([repositoryUrl, `${repositoryUrl}/releases`, `${repositoryUrl}/issues`]);

    await surface.getByRole("button", { name: en("settings.nav.general"), exact: true }).click();
    await window.getByRole("combobox", { name: /^(Language|Язык)$/ }).selectOption("ru");
    await expect(window.locator("html")).toHaveAttribute("lang", "ru");
    await surface.getByRole("button", { name: ru("settings.nav.about"), exact: true }).click();
    await expect(
      surface.getByRole("heading", { name: ru("settings.nav.about"), exact: true }),
    ).toBeVisible();
    await expect(surface.getByText(packageVersion, { exact: true })).toBeVisible();
    await expect(surface).toContainText(ru("settings.about.links.github"));
    await expect(surface).toContainText(ru("settings.about.license.value"));
    await expect(surface).toContainText(ru("settings.about.credits.name"));
  } finally {
    await harness.close();
  }
});
