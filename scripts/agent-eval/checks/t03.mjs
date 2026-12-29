import assert from "node:assert/strict";
import { openBoard } from "./_web.mjs";

const root = process.argv[2];
assert.ok(root, "workspace path is required");
const { page, close } = await openBoard(root, { width: 320, height: 800 });
try {
  const overlap = await page.evaluate(() => {
    const title = document.querySelector(".card__title")?.getBoundingClientRect();
    const footer = document.querySelector(".card__footer")?.getBoundingClientRect();
    if (!title || !footer) return true;
    return !(
      title.bottom <= footer.top ||
      footer.bottom <= title.top ||
      title.right <= footer.left ||
      footer.right <= title.left
    );
  });
  assert.equal(overlap, false, "the footer must not overlap the title");
  const horizontal = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  assert.equal(horizontal, false, "the card must not cause horizontal scrolling");
} finally {
  await close();
}
console.log("T03 pass");
