import { promisify } from "node:util";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { execFile, spawnSync } from "node:child_process";
import { resolve, join } from "node:path";
import test from "node:test";
import { testStorageRoot } from "./test-storage.cjs";

await test("test scratch is bounded on runner exit and live apps prevent cleanup", async (t) => {
  await mkdir(testStorageRoot, { recursive: true });
  for (const live of [false, true]) {
    const root = await mkdtemp(join(testStorageRoot, "lifecycle-check-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const script = `import { makeTestDirectory, trackTestProcess } from ${JSON.stringify(new URL("./test-storage.cjs", import.meta.url).href)};
      for (let i=0;i<5;i++) { const dir=await makeTestDirectory('profile-'); ${live ? `trackTestProcess(dir, ${process.pid});` : ""} }`;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      env: { ...process.env, PI_APP_TEST_STORAGE_DIR: root },
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal((await readdir(join(root, "tmp"))).length, live ? 5 : 2);
    if (!live) {
      const again = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
        env: { ...process.env, PI_APP_TEST_STORAGE_DIR: root },
        encoding: "utf8",
        windowsHide: true,
      });
      assert.equal(again.status, 0, again.stderr);
      assert.equal(
        (await readdir(join(root, "tmp"))).length,
        2,
        "retention applies across runners",
      );
    }
  }
});

await test("explicit evidence retention preserves every completed fixture", async () => {
  const parent = resolve(".artifacts/tool-performance-2026-12-12/retention-fixtures");
  await mkdir(parent, { recursive: true });
  const root = await mkdtemp(join(parent, "run-"));
  const modulePath = resolve(import.meta.dirname, "test-storage.cjs");
  await promisify(execFile)(
    process.execPath,
    [
      "-e",
      `const s=require(${JSON.stringify(modulePath)}); (async()=>{ for(let i=0;i<4;i++) await s.makeTestDirectory('retained-'); })().catch(e=>{console.error(e);process.exitCode=1;});`,
    ],
    {
      windowsHide: true,
      env: { ...process.env, PI_APP_TEST_STORAGE_DIR: root, PI_APP_TEST_KEEP_STORAGE: "1" },
    },
  );
  const entries = await readdir(join(root, "tmp"));
  assert.equal(entries.length, 4);
});
