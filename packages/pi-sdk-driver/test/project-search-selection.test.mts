import assert from "node:assert/strict";
import test from "node:test";
import { selectIndexedPaths } from "../dist/project-search-index.js";

const paths = ["a/1.ts", "a/2.ts", "a/3.ts", "b/1.ts", "b/2.ts", "c/1.ts", "root.ts"];

await test("the index cap samples every top-level folder before taking a second file", () => {
  assert.deepEqual(selectIndexedPaths(paths, 4), ["a/1.ts", "b/1.ts", "c/1.ts", "root.ts"]);
  assert.deepEqual(selectIndexedPaths(paths, 5), [
    "a/1.ts",
    "b/1.ts",
    "c/1.ts",
    "root.ts",
    "a/2.ts",
  ]);
});

await test("selection keeps every path when the cap is not exceeded and handles zero", () => {
  assert.deepEqual(selectIndexedPaths(paths, paths.length), paths);
  assert.deepEqual(selectIndexedPaths(paths, 100), paths);
  assert.deepEqual(selectIndexedPaths(paths, 0), []);
  assert.deepEqual(selectIndexedPaths([], 3), []);
});

await test("a deterministic sample never duplicates a path", () => {
  const selected = selectIndexedPaths(paths, 6);
  assert.equal(new Set(selected).size, selected.length);
  for (const path of selected) assert.ok(paths.includes(path));
});
