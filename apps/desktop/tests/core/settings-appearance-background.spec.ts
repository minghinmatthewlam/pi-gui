import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  desktopShortcut,
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  stubNextOpenDialog,
  waitForWorkspaceByPath,
  writeTinyPng,
} from "../helpers/electron-app";

const IMAGE_URL = "https://example.com/wallpaper.png";

interface PersistedBackgroundImage {
  readonly enabled?: unknown;
  readonly sourceKind?: unknown;
  readonly url?: unknown;
  readonly file?: { readonly storedName?: unknown } | null;
}

async function openAppearanceSettings(window: Page): Promise<void> {
  await window.keyboard.press(desktopShortcut(","));
  await expect(window.getByTestId("settings-surface")).toBeVisible();
  await window.getByRole("button", { name: "Appearance", exact: true }).click();
}

async function layerStyle(window: Page) {
  return window.getByTestId("background-image-layer").evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      backgroundImage: style.backgroundImage,
      backgroundPosition: style.backgroundPosition,
      backgroundSize: style.backgroundSize,
      backgroundRepeat: style.backgroundRepeat,
      opacity: style.opacity,
    };
  });
}

function hasBackgroundImageClass(window: Page): Promise<boolean> {
  return window.evaluate(() => document.documentElement.classList.contains("has-background-image"));
}

async function readPersistedBackground(userDataDir: string): Promise<PersistedBackgroundImage> {
  const raw = await readFile(join(userDataDir, "ui-state.json"), "utf8");
  const parsed = JSON.parse(raw) as { readonly backgroundImage?: PersistedBackgroundImage };
  return parsed.backgroundImage ?? {};
}

test("paints a web-link background and restores it after a restart", async () => {
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("appearance-background-url");
  let harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await openAppearanceSettings(window);

    const enable = window.getByLabel("Enable background image");
    await expect(enable).not.toBeChecked();
    await enable.click();
    await expect.poll(() => hasBackgroundImageClass(window)).toBe(false);

    await window.getByRole("button", { name: "Web link" }).click();
    const link = window.getByLabel("Background image web link");
    await link.fill(IMAGE_URL);
    await link.press("Enter");

    await expect.poll(() => hasBackgroundImageClass(window)).toBe(true);
    expect((await layerStyle(window)).backgroundImage).toContain(IMAGE_URL);

    await window.getByLabel("Background image size").selectOption("custom");
    const customWidth = window.getByLabel("Background image custom width");
    await customWidth.fill("40");
    await customWidth.press("Enter");
    await window.getByLabel("Background image position").selectOption("custom");
    const offsetX = window.getByLabel("Background image horizontal offset");
    await offsetX.fill("30");
    await offsetX.press("Enter");
    await window.getByLabel("Background image fill").selectOption("repeat");
    const opacity = window.getByLabel("Background image opacity");
    await opacity.press("ArrowLeft");
    await opacity.press("ArrowLeft");

    const styled = await layerStyle(window);
    expect(styled.backgroundSize).toBe("40% auto");
    expect(styled.backgroundPosition).toBe("30% 50%");
    expect(styled.backgroundRepeat).toBe("repeat");
    expect(styled.opacity).toBe("0.4");

    await expect
      .poll(async () => (await readPersistedBackground(userDataDir)).url)
      .toBe(IMAGE_URL);
    await expect
      .poll(async () => (await getDesktopState(window)).backgroundImage.opacity)
      .toBe(0.4);

    await enable.click();
    await expect.poll(() => hasBackgroundImageClass(window)).toBe(false);
    await enable.click();
    await expect.poll(() => hasBackgroundImageClass(window)).toBe(true);
  } finally {
    await harness.close();
  }

  harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await expect.poll(() => hasBackgroundImageClass(window)).toBe(true);
    const styled = await layerStyle(window);
    expect(styled.backgroundImage).toContain(IMAGE_URL);
    expect(styled.backgroundRepeat).toBe("repeat");
  } finally {
    await harness.close();
  }
});

test("copies a local background image into the profile and removes it", async () => {
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("appearance-background-file");
  const imageDir = await mkdtemp(join(tmpdir(), "pi-gui-background-image-"));
  const imagePath = join(imageDir, "wallpaper.png");
  await writeTinyPng(imagePath);
  const backgroundDir = join(userDataDir, "background-image");
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await openAppearanceSettings(window);

    await window.getByLabel("Enable background image").click();
    await stubNextOpenDialog(harness, [imagePath]);
    await window.getByRole("button", { name: "Local file" }).click();

    await expect.poll(() => hasBackgroundImageClass(window)).toBe(true);
    expect((await layerStyle(window)).backgroundImage).toContain("data:image/png;base64,");
    expect(await readdir(backgroundDir)).toHaveLength(1);
    await expect
      .poll(async () => (await readPersistedBackground(userDataDir)).sourceKind)
      .toBe("file");

    await window.getByRole("button", { name: "Remove" }).click();
    await expect.poll(() => hasBackgroundImageClass(window)).toBe(false);
    await expect.poll(async () => (await readdir(backgroundDir)).length).toBe(0);
  } finally {
    await harness.close();
  }
});
