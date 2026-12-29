import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  stubNextOpenDialog,
} from "../helpers/electron-app";
import { tallPng } from "../helpers/png";

/**
 * A tall screenshot must open whole (contained, not cropped), zoom in and out in the viewer,
 * and copy from the right-click menu into the real Electron clipboard.
 */
test("the image viewer contains tall screenshots, zooms, and copies the image", async () => {
  test.setTimeout(90_000);
  const WIDTH = 640;
  const HEIGHT = 2400;
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("image-viewer-zoom");
  const imageDir = await mkdtemp(join(tmpdir(), "pi-gui-tall-image-"));
  const imagePath = join(imageDir, "tall.png");
  await writeFile(imagePath, tallPng(WIDTH, HEIGHT));

  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Tall image");

    await stubNextOpenDialog(harness, [imagePath]);
    await window.getByRole("button", { name: "Attach files" }).click();
    const thumb = window.getByRole("button", { name: "View tall.png" });
    await thumb.click();

    const viewer = window.getByTestId("image-viewer");
    await expect(viewer).toBeVisible();
    const stage = window.locator(".image-viewer__stage");
    const image = window.locator(".image-viewer__image");
    const stageBox = await stage.boundingBox();
    const imageBox = await image.boundingBox();
    expect(stageBox).not.toBeNull();
    expect(imageBox).not.toBeNull();
    // Contained with the stage padding, not clipped at the bottom.
    expect(imageBox!.height).toBeLessThanOrEqual(stageBox!.height - 40);
    expect(imageBox!.width).toBeLessThanOrEqual(stageBox!.width - 40);
    expect(Math.abs(imageBox!.width / imageBox!.height - WIDTH / HEIGHT)).toBeLessThan(0.02);

    await window.getByTestId("image-zoom-in").click();
    await expect(window.getByTestId("image-zoom-reset")).toHaveText("125%");
    const zoomed = await image.boundingBox();
    expect(zoomed!.height).toBeGreaterThan(imageBox!.height);

    await window.getByTestId("image-zoom-out").click();
    await window.getByTestId("image-zoom-out").click();
    await expect(window.getByTestId("image-zoom-reset")).toHaveText("75%");
    await window.getByTestId("image-zoom-reset").click();
    await expect(window.getByTestId("image-zoom-reset")).toHaveText("100%");

    await image.click({ button: "right" });
    await expect(window.getByTestId("image-viewer-menu")).toBeVisible();
    await window.getByRole("menuitem", { name: "Copy image" }).click();
    await expect(window.getByTestId("image-copy-toast")).toContainText("Image copied");

    const size = await harness.electronApp.evaluate(({ clipboard }) =>
      clipboard.readImage().getSize(),
    );
    expect(size).toEqual({ width: WIDTH, height: HEIGHT });
  } finally {
    await harness.close();
  }
});
