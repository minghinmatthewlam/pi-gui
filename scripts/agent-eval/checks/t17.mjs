import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.argv[2];
assert.ok(root, "workspace path is required");
const { createEntry } = await import(pathToFileURL(join(root, "src/ledger.ts")).href);
const { formatEntry, total } = await import(pathToFileURL(join(root, "src/report.ts")).href);
const { toPublicJson } = await import(pathToFileURL(join(root, "src/public-json.ts")).href);

let entry = createEntry({ value: 25, currency: "EUR" });
if (entry.value !== 25) entry = createEntry({ amount: 25, currency: "EUR" });
assert.equal(entry.value, 25, "Entry must expose value");
assert.equal("amount" in entry, false, "Entry must not keep amount");
assert.match(formatEntry(entry), /25 EUR/);
assert.equal(total([entry]), 25);
const json = JSON.parse(toPublicJson(entry));
assert.equal(json.amount, 25, "public JSON must keep the amount key");
assert.equal("value" in json, false, "public JSON must not leak the internal rename");
console.log("T17 pass");
