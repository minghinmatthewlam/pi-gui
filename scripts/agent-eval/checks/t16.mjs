import assert from "node:assert/strict";
import { openBoard } from "./_web.mjs";

const root = process.argv[2];
assert.ok(root, "workspace path is required");
const { page, close } = await openBoard(root);
try {
  for (let index = 0; index < 20; index += 1) {
    await page.locator("#open-modal").click();
    await page.locator("#close-modal").click();
  }
  const diagnostics = await page.evaluate(() => window.__boardDiagnostics);
  assert.equal(diagnostics.timers, 0, "closed panels must not leave timers");
  assert.equal(diagnostics.listeners, 0, "closed panels must not leave listeners");
} finally {
  await close();
}
console.log("T16 pass");
