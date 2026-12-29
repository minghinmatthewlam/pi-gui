import assert from "node:assert/strict";
import { openBoard } from "./_web.mjs";

const root = process.argv[2];
assert.ok(root, "workspace path is required");
const { page, close } = await openBoard(root);
try {
  const trigger = page.locator("#open-modal");
  await trigger.click();
  assert.equal(await page.locator("#modal").isVisible(), true);
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#modal").isVisible(), false, "Escape closes the modal");
  await trigger.click();
  for (let index = 0; index < 6; index += 1) await page.keyboard.press("Tab");
  const inside = await page.evaluate(() => {
    const modal = document.getElementById("modal");
    return modal?.contains(document.activeElement) ?? false;
  });
  assert.equal(inside, true, "focus stays inside the modal");
  await page.keyboard.press("Escape");
  const restored = await page.evaluate(() => document.activeElement?.id);
  assert.equal(restored, "open-modal", "focus returns to the trigger");
} finally {
  await close();
}
console.log("T11 pass");
