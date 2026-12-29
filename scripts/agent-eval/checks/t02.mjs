import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.argv[2];
assert.ok(root, "workspace path is required");
const { createEntry } = await import(pathToFileURL(join(root, "src/ledger.ts")).href);

const valid = createEntry({ amount: 10, currency: "RUB" });
assert.equal(valid.amount, 10);
assert.equal(valid.currency, "RUB");
assert.throws(() => createEntry({ amount: 0, currency: "RUB" }), /amount/);
assert.throws(() => createEntry({ amount: -1, currency: "RUB" }), /amount/);
assert.throws(() => createEntry({ amount: Number.NaN, currency: "RUB" }), /amount/);
assert.throws(() => createEntry({ amount: 1, currency: "GBP" }), /currency/);
console.log("T02 pass");
