import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.argv[2];
assert.ok(root, "workspace path is required");
const { applyDiscount } = await import(pathToFileURL(join(root, "src/cart.js")).href);

assert.equal(applyDiscount(100, 0.1), 90, "10% off 100");
assert.equal(applyDiscount(100, 0), 100, "no discount");
assert.equal(applyDiscount(100, 1), 0, "full discount");
assert.equal(applyDiscount(50, 0.5), 25, "half off");
assert.throws(() => applyDiscount(-1, 0.1), /non-negative/);
assert.throws(() => applyDiscount(10, 1.5), /between 0 and 1/);
console.log("T01 pass");
