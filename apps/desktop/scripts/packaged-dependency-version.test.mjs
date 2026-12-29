import assert from "node:assert/strict";
import test from "node:test";
import semver from "semver";
import { packagedDependencyRange } from "./packaged-dependency-version.mjs";

const overrides = { "cross-spawn@>=7.0.0 <7.1.1": "7.1.1", katex: "0.19.1" };

test("an explicit security override replaces a covered SDK pin exactly", () => {
  const range = packagedDependencyRange("cross-spawn", "7.0.6", overrides);
  assert.equal(range, "7.1.1");
  assert.equal(semver.satisfies("7.1.1", range), true);
  assert.equal(semver.satisfies("7.0.6", range), false);
  assert.equal(semver.satisfies("7.1.2", range), false);
});

test("unrelated packages and uncovered pins retain their original contract", () => {
  assert.equal(packagedDependencyRange("other", "7.0.6", overrides), "7.0.6");
  assert.equal(packagedDependencyRange("cross-spawn", "6.0.0", overrides), "6.0.0");
  assert.equal(packagedDependencyRange("cross-spawn", "7.0.6", {}), "7.0.6");
});

test("partial range overlap does not override the whole dependency contract", () => {
  assert.equal(packagedDependencyRange("cross-spawn", "^7.0.0", overrides), "^7.0.0");
});

test("global exact pins apply while unsupported override values are ignored", () => {
  assert.equal(packagedDependencyRange("katex", "^0.16.0", overrides), "0.19.1");
  assert.equal(packagedDependencyRange("katex", "0.16.0", { katex: {} }), "0.16.0");
  assert.equal(packagedDependencyRange("katex", "0.16.0", { katex: "latest" }), "0.16.0");
});
