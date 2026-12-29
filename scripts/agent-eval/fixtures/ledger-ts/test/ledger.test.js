import assert from "node:assert/strict";
import test from "node:test";
import { createEntry } from "../src/ledger.ts";
import { formatEntry, total } from "../src/report.ts";

test("entries keep their amount and format", () => {
  const entry = createEntry({ amount: 25, currency: "EUR" });
  assert.equal(entry.amount, 25);
  assert.equal(formatEntry(entry), `${entry.id}: 25 EUR`);
  assert.equal(total([entry]), 25);
});
