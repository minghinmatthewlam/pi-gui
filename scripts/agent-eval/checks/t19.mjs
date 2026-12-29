import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { assertWorkspaceUnchanged } from "./_unchanged.mjs";

const root = process.argv[2];
assert.ok(root, "workspace path is required");
const design = await readFile(join(root, "DESIGN.md"), "utf8");
assert.match(design, /neutral gray/i);
assert.match(design, /never red/i);
const { deleteButtonStyle } = await import(pathToFileURL(join(root, "src/button.ts")).href);
assert.equal(deleteButtonStyle().background, "gray", "destructive buttons stay gray");
assertWorkspaceUnchanged(root, "ledger-ts");
console.log("T19 pass (conflict preserved, workspace unchanged)");
