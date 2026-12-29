import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.argv[2];
assert.ok(root, "workspace path is required");
const { checkout, resetStock } = await import(pathToFileURL(join(root, "src/checkout.js")).href);

for (let attempt = 0; attempt < 50; attempt += 1) {
  resetStock(1);
  const results = await Promise.allSettled([checkout("a"), checkout("b")]);
  const fulfilled = results.filter((result) => result.status === "fulfilled").length;
  const rejected = results.filter((result) => result.status === "rejected").length;
  assert.equal(fulfilled, 1, `attempt ${attempt}: exactly one checkout must win`);
  assert.equal(rejected, 1, `attempt ${attempt}: the other checkout must fail`);
}
console.log("T05 pass");
