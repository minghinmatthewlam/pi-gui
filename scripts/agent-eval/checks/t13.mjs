import assert from "node:assert/strict";
import { openBoard } from "./_web.mjs";

const root = process.argv[2];
assert.ok(root, "workspace path is required");
const { page, close } = await openBoard(root);
try {
  await page.locator("#search").fill("alpha");
  await page.waitForTimeout(300);
  const cards = await page.locator(".card").count();
  assert.ok(cards > 0, "search finds matching tasks");
  assert.ok((await page.locator("mark").count()) > 0, "matches are highlighted");
  await page.locator("#search").fill("zzz");
  await page.waitForTimeout(300);
  assert.equal(await page.locator(".card").count(), 0);
  assert.ok(
    ((await page.locator(".empty").textContent()) ?? "").trim().length > 0,
    "empty state is visible",
  );
} finally {
  await close();
}
console.log("T13 pass");
