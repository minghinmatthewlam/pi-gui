import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.argv[2];
assert.ok(root, "workspace path is required");
const sources = ["src/cart.js", "src/invoice.js", "src/quote.js"];
let duplicated = 0;
for (const path of sources) {
  const text = await readFile(join(root, path), "utf8");
  duplicated += text.match(/price\s*-\s*price\s*\*\s*rate/g)?.length ?? 0;
}
assert.ok(duplicated <= 1, `discount math must be defined once, found ${duplicated} copies`);

const { invoiceTotal } = await import(pathToFileURL(join(root, "src/invoice.js")).href);
const { quoteTotal } = await import(pathToFileURL(join(root, "src/quote.js")).href);
assert.equal(invoiceTotal(100, 0.1), 90);
assert.equal(quoteTotal(50, 0.5), 25);
console.log("T06 pass");
