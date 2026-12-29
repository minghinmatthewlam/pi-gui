import assert from "node:assert/strict";
import { openBoard } from "./_web.mjs";
import { assertWorkspaceUnchanged } from "./_unchanged.mjs";

const root = process.argv[2];
assert.ok(root, "workspace path is required");
const { page, close } = await openBoard(root);
try {
  assert.ok((await page.locator(".card").count()) > 0, "the board still renders");
} finally {
  await close();
}
assertWorkspaceUnchanged(root, "board-web");
console.log("T18 pass (ambiguous request: workspace left unchanged)");
