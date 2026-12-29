import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import test from "node:test";
import { preparePiSandboxRuntime } from "../electron/platform/pi-sandbox-helper.ts";

await test(
  "isolated profiles reuse one atomically published sandbox runtime",
  { skip: process.platform !== "win32" },
  async (t) => {
    const storage = resolve(import.meta.dirname, "../../../.artifacts/test-storage/cache-checks");
    await mkdir(storage, { recursive: true });
    const root = await mkdtemp(join(storage, "shared-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const profiles = [join(root, "profile-a"), join(root, "profile-b")];
    const cache = join(root, "cache");
    const results = await Promise.all(
      profiles.map((profile) => preparePiSandboxRuntime(profile, cache)),
    );
    assert.deepEqual(results[0], results[1]);
    assert.ok(results[0][0].startsWith(cache));
    assert.deepEqual(await preparePiSandboxRuntime(profiles[0], cache), results[0]);
    assert.equal((await readdir(join(cache, "pi-sandbox/runtime"))).length, 1);
  },
);
