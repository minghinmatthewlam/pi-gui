import assert from "node:assert/strict";
import test from "node:test";
import { toCsv } from "../src/csv.js";

test("csv export has one header and one trailing newline", () => {
  assert.equal(toCsv([{ id: 1, name: "A", amount: 10 }]), "id,name,amount\n1,A,10\n");
});
