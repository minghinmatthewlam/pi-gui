import { mkdtemp, readFile, readdir, stat } from "node:fs/promises";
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
  writeLargeNoisePng,
  writeTinyPng,
} from "../helpers/electron-app";

const IMAGE_URL = "https://example.com/wallpaper.png";

interface PersistedBackgroundImage {
  readonly enabled?: unknown;
  readonly sourceKind?: unknown;
  readonly url?: unknown;
  readonly opacity?: unknown;
  readonly blendMode?: unknown;
  readonly frontLayer?: unknown;
  readonly file?: {
    readonly name?: unknown;
    readonly storedName?: unknown;
    readonly mimeType?: unknown;
    readonly sizeBytes?: unknown;
  } | null;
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
      mixBlendMode: style.mixBlendMode,
      opacity: style.opacity,
      zIndex: style.zIndex,
      backgroundColor: style.backgroundColor,
      pointerEvents: style.pointerEvents,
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
    await window.getByLabel("Background image blend mode").selectOption("multiply");
    const opacity = window.getByLabel("Background image opacity");
    await opacity.press("ArrowLeft");
    await opacity.press("ArrowLeft");

    const styled = await layerStyle(window);
    expect(styled.backgroundSize).toBe("40% auto");
    expect(styled.backgroundPosition).toBe("30% 50%");
    expect(styled.backgroundRepeat).toBe("repeat");
    expect(styled.mixBlendMode).toBe("multiply");
    expect(styled.opacity).toBe("0.4");

    await expect
      .poll(async () => (await readPersistedBackground(userDataDir)).url)
      .toBe(IMAGE_URL);
    await expect
      .poll(async () => (await getDesktopState(window)).backgroundImage.opacity)
      .toBe(0.4);
    await expect
      .poll(async () => (await readPersistedBackground(userDataDir)).blendMode)
      .toBe("multiply");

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
    expect(styled.mixBlendMode).toBe("multiply");
  } finally {
    await harness.close();
  }
});

test("offers a compressed copy for a background image over the size limit", async () => {
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("appearance-background-compress");
  const imageDir = await mkdtemp(join(tmpdir(), "pi-gui-background-image-"));
  const imagePath = join(imageDir, "wallpaper.png");
  // Real, decodable, and deliberately over the 10 MB copy limit.
  await writeLargeNoisePng(imagePath, 3_000, 2_000);
  const sourceSize = (await stat(imagePath)).size;
  expect(sourceSize).toBeGreaterThan(10 * 1024 * 1024);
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

    // The pick is held back and offered as a compressed copy instead of failing.
    const dialog = window.getByTestId("background-image-compression-dialog");
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await expect(dialog).toContainText("wallpaper.png");
    await expect(dialog).toContainText("over the 10.0 MB background limit");
    expect(await readdir(backgroundDir).catch(() => [])).toHaveLength(0);

    await window.getByTestId("background-image-compression-confirm").click();
    await expect(dialog).toHaveCount(0, { timeout: 60_000 });

    await expect.poll(() => hasBackgroundImageClass(window)).toBe(true);
    expect((await layerStyle(window)).backgroundImage).toContain("data:image/webp;base64,");

    const stored = (await readPersistedBackground(userDataDir)).file;
    expect(stored?.mimeType).toBe("image/webp");
    expect(stored?.name).toBe("wallpaper.webp");
    expect(stored?.storedName).toMatch(/\.webp$/);
    const sizeBytes = Number(stored?.sizeBytes);
    expect(sizeBytes).toBeGreaterThan(0);
    expect(sizeBytes).toBeLessThanOrEqual(10 * 1024 * 1024);
    expect(sizeBytes).toBeLessThan(sourceSize);

    const storedFiles = await readdir(backgroundDir);
    expect(storedFiles).toEqual([String(stored?.storedName)]);
    expect((await stat(join(backgroundDir, storedFiles[0]!))).size).toBe(sizeBytes);

    // The cached copy really is within 1.5× the screen, decoded as WebP.
    const fit = await window.evaluate(async () => {
      const app = globalThis.window.piApp;
      if (!app) throw new Error("piApp IPC bridge is unavailable");
      const source = await app.readBackgroundImageSource();
      if (!source) return null;
      const response = await fetch(`data:${source.mimeType};base64,${source.data}`);
      const bitmap = await createImageBitmap(await response.blob());
      const ratio = globalThis.window.devicePixelRatio || 1;
      return {
        type: source.mimeType,
        width: bitmap.width,
        height: bitmap.height,
        maxWidth: Math.round(globalThis.window.screen.width * ratio * 1.5),
        maxHeight: Math.round(globalThis.window.screen.height * ratio * 1.5),
      };
    });
    expect(fit?.type).toBe("image/webp");
    expect(fit!.width).toBeGreaterThan(0);
    expect(fit!.width).toBeLessThanOrEqual(fit!.maxWidth);
    expect(fit!.height).toBeLessThanOrEqual(fit!.maxHeight);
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

test("paints the background above the UI when the front layer is on", async () => {
  test.setTimeout(120_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("appearance-background-front-layer");
  let harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await openAppearanceSettings(window);

    await window.getByLabel("Enable background image").click();
    await window.getByRole("button", { name: "Web link" }).click();
    const link = window.getByLabel("Background image web link");
    await link.fill(IMAGE_URL);
    await link.press("Enter");
    await expect.poll(() => hasBackgroundImageClass(window)).toBe(true);

    const frontLayer = window.getByLabel("Place above the UI");
    await expect(frontLayer).not.toBeChecked();
    await frontLayer.click();

    // The translucent-surface mode ends: the panels stay opaque and the image
    // alone veils the UI from above instead of showing through them.
    await expect.poll(() => hasBackgroundImageClass(window)).toBe(false);
    const layer = window.getByTestId("background-image-layer");
    await expect(layer).toHaveClass(/background-image-layer--front/);
    const front = await layerStyle(window);
    expect(front.backgroundColor).toBe("rgba(0, 0, 0, 0)");
    expect(front.pointerEvents).toBe("none");
    const frontZIndex = Number(front.zIndex);
    // Above the whole app scale, not just the panels: menus are 50, tooltips 60.
    expect(frontZIndex).toBeGreaterThan(60);

    // A real context menu stays below the image, and hit-testing still lands on
    // it because the layer passes pointer events through.
    await window.getByRole("button", { name: "Back to app" }).click();
    const workspaceRow = window.locator(".workspace-row").first();
    await expect(workspaceRow).toBeVisible();
    await workspaceRow.click({ button: "right" });
    const menu = window.locator(".workspace-menu");
    await expect(menu).toBeVisible();
    const menuZIndex = await menu.evaluate((element) => Number(getComputedStyle(element).zIndex));
    expect(frontZIndex).toBeGreaterThan(menuZIndex);
    expect(
      await menu.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return hit !== null && hit.closest(".workspace-menu") !== null;
      }),
    ).toBe(true);
    await window.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);

    // Switching it back off restores the behind-the-shell translucency.
    await window.keyboard.press(desktopShortcut(","));
    await window.getByRole("button", { name: "Appearance", exact: true }).click();
    const frontLayerAgain = window.getByLabel("Place above the UI");
    await expect(frontLayerAgain).toBeChecked();
    await frontLayerAgain.click();
    await expect.poll(() => hasBackgroundImageClass(window)).toBe(true);
    await expect(layer).not.toHaveClass(/background-image-layer--front/);
    await frontLayerAgain.click();
    await expect.poll(() => hasBackgroundImageClass(window)).toBe(false);

    await expect
      .poll(async () => (await readPersistedBackground(userDataDir)).frontLayer)
      .toBe(true);
  } finally {
    await harness.close();
  }

  // The front layer is part of the persisted appearance state.
  harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await expect(window.getByTestId("background-image-layer")).toHaveClass(
      /background-image-layer--front/,
    );
    expect(await hasBackgroundImageClass(window)).toBe(false);
    expect(Number((await layerStyle(window)).zIndex)).toBeGreaterThan(60);
  } finally {
    await harness.close();
  }
});
