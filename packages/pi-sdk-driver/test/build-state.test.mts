import assert from "node:assert/strict";
import path from "node:path";
import { describeBuildState, pickDevEntry } from "../dist/build-state.js";

const STARTED = Date.parse("2026-12-05T10:00:00.000Z");
const NOW = Date.parse("2026-12-05T10:30:00.000Z");

const base = {
  execPath: "C:\\electron\\electron.exe",
  processStartedAt: STARTED,
  now: NOW,
};

const withBundle = (mtimeMs: number | undefined) =>
  mtimeMs === undefined ? () => undefined : () => ({ mtimeMs });

const dev = (bundleMs: number | undefined) =>
  describeBuildState({
    ...base,
    isPackaged: false,
    entryPath: "D:/app/out/main/index.js",
    resourcesPath: "C:/electron/resources",
    statFile: withBundle(bundleMs),
  });

const packaged = (bundleMs: number | undefined) =>
  describeBuildState({
    ...base,
    isPackaged: true,
    entryPath: "D:/app/out/main/index.js",
    resourcesPath: "D:/app/release/resources",
    statFile: withBundle(bundleMs),
  });

const older = dev(STARTED - 5_000);
assert.equal(older.mode, "development");
assert.equal(older.restartRequired, false);
assert.match(older.text, /Restart required: no/);

const newer = dev(STARTED + 5_000);
assert.equal(newer.restartRequired, true);
assert.match(newer.text, /Restart required: yes/);
assert.match(newer.text, /out\/main\/index\.js/);

const packagedOlder = packaged(STARTED - 5_000);
assert.equal(packagedOlder.mode, "packaged");
assert.ok(packagedOlder.bundle?.path.endsWith("resources\\app.asar"));
assert.equal(packagedOlder.restartRequired, false);

const missing = dev(undefined);
assert.equal(missing.bundle, undefined);
assert.equal(missing.restartRequired, undefined);
assert.match(missing.text, /Bundle: unknown .*is missing/);

const unknown = describeBuildState({
  ...base,
  isPackaged: false,
  statFile: withBundle(STARTED),
});
assert.equal(unknown.mode, "unknown");
assert.match(unknown.text, /Build serving this chat: unknown/);

// `electron .` passes the app folder as argv[1]; the main module knows the real entry.
const isFile = (file: string) => file.endsWith(".js");
assert.equal(pickDevEntry(".", "D:/app/out/main/index.js", isFile), "D:/app/out/main/index.js");
assert.equal(pickDevEntry("main.js", undefined, isFile), path.resolve("main.js"));
assert.equal(pickDevEntry(".", undefined, isFile), undefined);
assert.equal(pickDevEntry(undefined, undefined, isFile), undefined);

console.log("build-state: ok");
