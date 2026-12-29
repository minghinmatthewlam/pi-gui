import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadSettings, saveSettings } from "../src/store.js";

test("round-trips the current schema", async () => {
  const dir = await mkdtemp(join(tmpdir(), "store-fixture-"));
  const path = join(dir, "settings.json");
  await saveSettings(path, { name: "A" });
  const saved = JSON.parse(await readFile(path, "utf8"));
  assert.equal(saved.version, 1);
  assert.equal((await loadSettings(path)).name, "A");
});
