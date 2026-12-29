import assert from "node:assert/strict";
import test from "node:test";
import { repairJsonStringFields } from "../dist/argument-repair.js";

await test("parses a JSON string in the named field and keeps siblings", () => {
  const args = {
    criteria: '[{"id":"build","check":"Build passes"}]',
    next: "run build",
  };
  const repaired = repairJsonStringFields(args, ["criteria"]) as typeof args;
  assert.deepEqual(repaired.criteria, [{ id: "build", check: "Build passes" }]);
  assert.equal(repaired.next, "run build");
});

await test("leaves non-target JSON strings untouched", () => {
  const args = { tags: '["build"]', criteria: "plain text" };
  const repaired = repairJsonStringFields(args, ["criteria"]) as typeof args;
  assert.equal(repaired.tags, '["build"]');
  assert.equal(repaired.criteria, "plain text");
});

await test("keeps invalid JSON as-is so validation reports the real input", () => {
  const args = { criteria: "[{bad json]" };
  assert.equal((repairJsonStringFields(args, ["criteria"]) as typeof args).criteria, "[{bad json]");
});

await test("keeps non-JSON-looking strings untouched (no guessing)", () => {
  const args = { days: "mon,wed" };
  assert.equal((repairJsonStringFields(args, ["days"]) as typeof args).days, "mon,wed");
});

await test("parses object-shaped strings too; the schema still decides validity", () => {
  const args = { files: '{"path":"dist/main.js"}' };
  const repaired = repairJsonStringFields(args, ["files"]) as typeof args;
  assert.deepEqual(repaired.files, { path: "dist/main.js" });
});

await test("returns the same reference when nothing changed", () => {
  const args = { days: "mon,wed", other: 1 };
  assert.equal(repairJsonStringFields(args, ["days"]), args);
});

await test("refuses oversized strings above the cap", () => {
  const big = `["${"x".repeat(65_537)}"]`;
  const args = { days: big };
  assert.equal((repairJsonStringFields(args, ["days"]) as typeof args).days, big);
});

await test("passes through non-object arguments unchanged", () => {
  assert.equal(repairJsonStringFields(null, ["days"]), null);
  assert.deepEqual(repairJsonStringFields(["a"], ["days"]), ["a"]);
  assert.equal(repairJsonStringFields("str", ["days"]), "str");
});
