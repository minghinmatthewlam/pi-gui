import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { listProjectFilesWithNode } from "../dist/project-search-files.js";

await test("the Node fallback enumerates project files when external enumerators are unavailable", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-files-"));
  await mkdir(join(root, "src"));
  await mkdir(join(root, "node_modules"));
  await mkdir(join(root, "dist"));
  await writeFile(join(root, "src", "a.ts"), "export const value = 1;\n");
  await writeFile(join(root, "src", "image.png"), "not source\n");
  await writeFile(join(root, "node_modules", "dep.ts"), "export {};\n");
  await writeFile(join(root, "dist", "bundle.ts"), "export {};\n");
  await writeFile(join(root, ".env"), "SECRET=1\n");
  const listing = await listProjectFilesWithNode(root);
  assert.equal(listing.enumerator, "node");
  assert.equal(listing.truncated, false);
  assert.deepEqual(listing.paths, ["src/a.ts"]);
});

await test("a missing root is unavailable coverage, not an empty project", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-files-"));
  await assert.rejects(() => listProjectFilesWithNode(join(root, "missing")));
});
