import { expect, test } from "@playwright/test";

test("renders WebGL scene, collects lumen cube and stays console-clean", async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => consoleErrors.push(error.message));

  await page.goto("/");
  await page.waitForSelector('body[data-ready="true"]');

  const canvas = page.locator("#game-canvas");
  await expect(canvas).toBeVisible();

  const score = page.locator("#score-label");
  const status = page.locator("#status-label");
  await expect(score).toHaveText("0 / 3");
  await expect(status).toHaveText("CLICK THE LUMEN CUBE");

  await page.screenshot({ path: "GameDesign/previews/web-start.png" });

  const box = await canvas.boundingBox();
  if (!box) throw new Error("Canvas has no bounding box");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(score).toHaveText("1 / 3");

  await page.screenshot({ path: "GameDesign/previews/web-collected.png" });
  expect(consoleErrors).toEqual([]);
});
