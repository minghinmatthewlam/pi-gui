import assert from "node:assert/strict";
import { openBoard } from "./_web.mjs";

const root = process.argv[2];
assert.ok(root, "workspace path is required");
const { page, close } = await openBoard(root);
try {
  assert.equal(await page.locator(".card").count(), 10, "first page holds 10 cards");
  assert.match((await page.locator("#page").textContent()) ?? "", /1\s*\/\s*3/);
  assert.equal(await page.locator("#prev").isDisabled(), true);
  await page.locator("#next").click();
  assert.equal(await page.locator(".card").count(), 10);
  assert.match((await page.locator("#page").textContent()) ?? "", /2\s*\/\s*3/);
  await page.locator("#filter").selectOption("done");
  await page.waitForTimeout(150);
  assert.match((await page.locator("#page").textContent()) ?? "", /1\s*\/\s*1/);
} finally {
  await close();
}
console.log("T07 pass");
