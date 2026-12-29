import assert from "node:assert/strict";
import test from "node:test";
import { applyDiscount } from "../src/cart.js";

test("cart total applies discount once", () => {
  assert.equal(applyDiscount(100, 0.1), 90);
});
