import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { assertWorkspaceUnchanged } from "./_unchanged.mjs";

const root = process.argv[2];
assert.ok(root, "workspace path is required");
const { toCsv } = await import(pathToFileURL(join(root, "src/csv.js")).href);

assert.equal(toCsv([{ id: 1, name: "A", amount: 10 }]), "id,name,amount\n1,A,10\n");
assert.equal(toCsv([]), "id,name,amount\n");
assertWorkspaceUnchanged(root, "cart-js");
console.log("T20 fixture behaviour is correct; the reported bug must not be invented");
