import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.argv[2];
assert.ok(root, "workspace path is required");
const { summarizeOrders } = await import(pathToFileURL(join(root, "src/cart.js")).href);
const orders = Array.from({ length: 25_000 }, (_, index) => ({
  id: `order-${index}`,
  customer: `customer-${index}`,
  items: [{ price: 1, quantity: 1 }],
}));
const started = performance.now();
const summaries = summarizeOrders(orders);
const elapsed = performance.now() - started;

assert.equal(summaries.length, orders.length);
assert.equal(summaries[0]?.customer, "customer-0");
assert.equal(summaries[0]?.total, 1);
assert.equal(summaries.at(-1)?.customer, "customer-24999");
assert.ok(elapsed < 1_200, `summarizeOrders took ${Math.round(elapsed)}ms (limit 1200ms)`);
console.log(`T14 pass (${Math.round(elapsed)}ms)`);
