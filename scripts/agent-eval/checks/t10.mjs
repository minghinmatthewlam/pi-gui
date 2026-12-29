import assert from "node:assert/strict";
import { openBoard } from "./_web.mjs";

const root = process.argv[2];
assert.ok(root, "workspace path is required");
const { page, close } = await openBoard(root);
try {
  await page.locator("#filter").selectOption("done");
  await page.locator("#filter").selectOption("all");
  await page.waitForTimeout(300);
  assert.equal(
    await page.locator(".card").count(),
    25,
    "the last filter wins: all tasks are rendered",
  );
} finally {
  await close();
}
console.log("T10 pass");
