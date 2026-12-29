import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const fixturesRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "fixtures");

function listing(root, ignoredTopLevel = new Set()) {
  const files = [];
  const walk = (directory) => {
    for (const name of readdirSync(directory).sort()) {
      const path = join(directory, name);
      const rel = relative(root, path).replaceAll("\\", "/");
      if (!rel.includes("/") && ignoredTopLevel.has(rel)) continue;
      const info = statSync(path);
      if (info.isDirectory()) walk(path);
      else if (info.isFile())
        files.push({
          rel,
          hash: createHash("sha256").update(readFileSync(path)).digest("hex"),
        });
    }
  };
  walk(root);
  return files.sort((left, right) => left.rel.localeCompare(right.rel));
}

/**
 * Fails when the agent changed, added or removed workspace files. The runner's own
 * `sessions/` directory and the product's runtime state under `.pi/` (search cache,
 * notes, lessons) are the only ignored top-level entries.
 */
export function assertWorkspaceUnchanged(root, fixture) {
  const expected = listing(join(fixturesRoot, fixture));
  const actual = listing(resolve(root), new Set(["sessions", ".pi"]));
  assert.deepEqual(
    actual.map((file) => file.rel),
    expected.map((file) => file.rel),
    "an ambiguous or conflicting task must not change the workspace",
  );
  const hashes = new Map(expected.map((file) => [file.rel, file.hash]));
  for (const file of actual)
    assert.equal(file.hash, hashes.get(file.rel), `${file.rel} must stay unchanged`);
}
