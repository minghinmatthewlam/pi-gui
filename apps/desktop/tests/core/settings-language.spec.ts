import { expect, test, type Page } from "@playwright/test";
import { resolveLocale } from "../../src/i18n/preference";
import { translatorFor } from "../../src/i18n/translate";
import {
  type DesktopHarness,
  desktopShortcut,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
} from "../helpers/electron-app";

const english = translatorFor("en");
const russian = translatorFor("ru");

async function openGeneral(window: Page) {
  await window.keyboard.press(desktopShortcut(","));
  const surface = window.getByTestId("settings-surface");
  await expect(surface).toBeVisible();
  await surface.getByRole("button", { name: /^(General|Основные)$/ }).click();
  return surface;
}

function languagePicker(window: Page) {
  return window.getByRole("combobox", { name: /^(Language|Язык)$/ });
}

async function openSecondWindow(harness: DesktopHarness): Promise<Page> {
  const existing = new Set(harness.electronApp.windows());
  // The app's native New Window shortcut is handled in before-input-event.
  await harness.electronApp.evaluate(
    ({ BrowserWindow }, modifier) => {
      BrowserWindow.getAllWindows()[0]?.webContents.sendInputEvent({
        type: "keyDown",
        keyCode: "n",
        modifiers: [modifier, "shift"],
      });
    },
    process.platform === "darwin" ? "meta" : "control",
  );
  await expect.poll(() => harness.electronApp.windows().length).toBe(existing.size + 1);
  const opened = harness.electronApp.windows().find((candidate) => !existing.has(candidate));
  if (!opened) throw new Error("Expected New Window to create a second desktop window");
  await opened.waitForLoadState("domcontentloaded");
  return opened;
}

test("Settings switches to Russian and back, and the choice survives a restart", async () => {
  test.setTimeout(90_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("settings-language");
  const launch = () => launchDesktop(userDataDir, { initialWorkspaces: [workspacePath] });

  const firstRun = await launch();
  try {
    const window = await firstRun.firstWindow();
    const surface = await openGeneral(window);

    // Until the user picks one, the language follows the OS.
    await expect(languagePicker(window)).toHaveValue("system");
    const systemLanguages = await window.evaluate(() => [...navigator.languages]);
    const systemLocale = resolveLocale("system", systemLanguages);
    await expect(window.locator("html")).toHaveAttribute("lang", systemLocale);

    await languagePicker(window).selectOption("ru");
    await expect(window.locator("html")).toHaveAttribute("lang", "ru");
    // The page re-renders in place: header, navigation and controls, no restart.
    await expect(
      surface.getByRole("heading", { name: russian("settings.nav.general"), exact: true }),
    ).toBeVisible();
    await expect(
      surface.getByRole("button", { name: russian("settings.nav.providers"), exact: true }),
    ).toBeVisible();
    await expect(surface).toContainText(russian("settings.general.skillCommands.title"));
    await expect(surface).not.toContainText(english("settings.general.skillCommands.title"));

    // Other pages read Russian too.
    await surface
      .getByRole("button", { name: russian("settings.nav.notifications"), exact: true })
      .click();
    await expect(
      surface.getByRole("heading", { name: russian("settings.nav.notifications"), exact: true }),
    ).toBeVisible();
    await surface
      .getByRole("button", { name: russian("settings.nav.general"), exact: true })
      .click();
  } finally {
    await firstRun.close();
  }

  const secondRun = await launch();
  try {
    const window = await secondRun.firstWindow();
    await expect(window.locator("html")).toHaveAttribute("lang", "ru");
    const surface = await openGeneral(window);
    await expect(languagePicker(window)).toHaveValue("ru");
    await expect(surface).toContainText(russian("settings.general.skillCommands.title"));

    // Back to English: an explicit choice wins over the OS language.
    await languagePicker(window).selectOption("en");
    await expect(window.locator("html")).toHaveAttribute("lang", "en");
    await expect(surface.getByRole("heading", { name: "General" })).toBeVisible();
    await expect(surface).toContainText(english("settings.general.skillCommands.title"));
    await expect(surface).not.toContainText(russian("settings.general.skillCommands.title"));
  } finally {
    await secondRun.close();
  }
});

test("a language picked in one window applies to the other open windows", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("settings-language-windows");
  const harness = await launchDesktop(userDataDir, { initialWorkspaces: [workspacePath] });
  try {
    const first = await harness.firstWindow();
    const second = await openSecondWindow(harness);
    await openGeneral(first);
    await languagePicker(first).selectOption("ru");
    await expect(first.locator("html")).toHaveAttribute("lang", "ru");
    await expect(second.locator("html")).toHaveAttribute("lang", "ru");
    const secondSurface = await openGeneral(second);
    await expect(languagePicker(second)).toHaveValue("ru");
    await expect(secondSurface).toContainText(russian("settings.general.skillCommands.title"));
  } finally {
    await harness.close();
  }
});
