import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  stubNextOpenDialog,
  writeTinyPng,
} from "../helpers/electron-app";

test("attaches an image from a stubbed picker result and shows the attachment chip", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("native-attach-image-workspace");
  const imageDir = await mkdtemp(join(tmpdir(), "pi-gui-native-image-"));
  const imagePath = join(imageDir, "screenshot.png");
  await writeTinyPng(imagePath);

  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Image attach session");

    await stubNextOpenDialog(harness, [imagePath]);
    await window.getByRole("button", { name: "Attach files" }).click();

    const thumb = window.getByRole("button", { name: "View screenshot.png" });
    await expect(thumb).toBeVisible();
    await expect(window.locator(".composer-attachment__name")).toHaveCount(0);

    const viewer = window.getByTestId("image-viewer");
    await thumb.click();
    await expect(viewer).toBeVisible();
    await expect(viewer.getByRole("img", { name: "screenshot.png" })).toBeVisible();
    await window.keyboard.press("Shift+Tab");
    await expect(viewer.getByTestId("image-zoom-in")).toBeFocused();
    await window.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    await expect(thumb).toBeFocused();

    await thumb.click();
    await expect(viewer).toBeVisible();
    await viewer.click({ position: { x: 8, y: 8 } });
    await expect(viewer).toHaveCount(0);

    await window.getByRole("button", { name: "Remove screenshot.png" }).click();
    await expect(window.locator(".composer-attachment")).toHaveCount(0);
  } finally {
    await harness.close();
  }
});

// A 64x64 PNG with a solid fill, large enough to drag a crop region over.
const CROP_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAZUlEQVR42u3QQREAAAQAMEnkFFErcjh7rMAiq+ezECBAgAABAgQIECBAgAABAgQIECBAgAABAgQIECBAgAABAgQIECBAgAABAgQIECBAgAABAgQIECBAgAABAgQIECBAgAABAu5b1+fSLOJPN7QAAAAASUVORK5CYII=";

test("a pending image can be cropped to a region before sending", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("native-crop-image-workspace");
  const imageDir = await mkdtemp(join(tmpdir(), "pi-gui-crop-image-"));
  const imagePath = join(imageDir, "crop-test.png");
  await writeFile(imagePath, Buffer.from(CROP_PNG_BASE64, "base64"));

  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Crop image session");

    await stubNextOpenDialog(harness, [imagePath]);
    await window.getByRole("button", { name: "Attach files" }).click();
    await expect(window.getByRole("button", { name: "View crop-test.png" })).toBeVisible();

    await window.getByRole("button", { name: "View crop-test.png" }).click();
    await window.getByTestId("image-crop-open").click();
    const frame = window.locator(".image-crop__frame");
    await expect(frame).toBeVisible();
    const box = await frame.boundingBox();
    if (!box) throw new Error("The crop frame has no box");
    await window.mouse.move(box.x + 10, box.y + 10);
    await window.mouse.down();
    await window.mouse.move(box.x + 42, box.y + 42);
    await window.mouse.up();
    await expect(window.getByTestId("image-crop-apply")).toBeEnabled();
    await window.getByTestId("image-crop-apply").click();

    await expect(window.getByRole("button", { name: "View crop-test-crop.png" })).toBeVisible();
    await expect(window.locator(".composer-attachment")).toHaveCount(1);
  } finally {
    await harness.close();
  }
});

test("a pending image can be drawn on with a color and gets coordinate notes", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("native-annotate-image-workspace");
  const imageDir = await mkdtemp(join(tmpdir(), "pi-gui-annotate-image-"));
  const imagePath = join(imageDir, "annotate-test.png");
  await writeFile(imagePath, Buffer.from(CROP_PNG_BASE64, "base64"));

  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Annotate image session");

    await stubNextOpenDialog(harness, [imagePath]);
    await window.getByRole("button", { name: "Attach files" }).click();
    await window.getByRole("button", { name: "View annotate-test.png" }).click();
    await window.getByTestId("image-draw-open").click();

    await window.getByTestId("annotate-color-blue").click();
    const frame = window.locator(".image-annotate__frame");
    await expect(frame).toBeVisible();
    const box = await frame.boundingBox();
    if (!box) throw new Error("The annotation frame has no box");
    await window.mouse.move(box.x + 10, box.y + 10);
    await window.mouse.down();
    await window.mouse.move(box.x + 40, box.y + 40);
    await window.mouse.up();
    await expect(window.getByTestId("image-annotate-apply")).toBeEnabled();
    await window.getByTestId("image-annotate-apply").click();

    await expect(
      window.getByRole("button", { name: "View annotate-test-annotated.png" }),
    ).toBeVisible();
    await expect(window.locator(".composer-attachment")).toHaveCount(1);
    const annotatedSrc = await window
      .getByRole("button", { name: "View annotate-test-annotated.png" })
      .locator("img")
      .getAttribute("src");
    expect(annotatedSrc).not.toBe(`data:image/png;base64,${CROP_PNG_BASE64}`);
    await expect(window.getByTestId("composer")).toHaveValue(/Screenshot annotations/);
    await expect(window.getByTestId("composer")).toHaveValue(/blue x/);
  } finally {
    await harness.close();
  }
});
