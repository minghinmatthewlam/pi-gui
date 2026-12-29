const { mkdir, mkdtemp } = require("node:fs/promises");
const { dirname, join, resolve } = require("node:path");
const { rmSync, readdirSync, writeFileSync, statSync, unlinkSync } = require("node:fs");

// Repository-local by default: this checkout is on D:, not the system Temp.
const testStorageRoot = resolve(
  process.env.PI_APP_TEST_STORAGE_DIR || join(__dirname, "../../../.artifacts/test-storage"),
);
const sandboxCacheRoot = join(testStorageRoot, "shared-cache");
const testTempRoot = join(testStorageRoot, "tmp");
const owned = new Set();
const completedMarker = ".pigui-test-completed";
const trackedProcesses = new Set();
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== "ESRCH";
  }
};

function trackTestProcess(directory, pid) {
  if (Number.isInteger(pid)) trackedProcesses.add(pid);
  if (dirname(directory) === testTempRoot) {
    try {
      unlinkSync(join(directory, completedMarker));
    } catch {
      /* Not completed. */
    }
  }
}

// Test reports/screenshots live in test-results. Retain the last two scratch
// directories for diagnosis; never touch another runner's or a live app's files.
process.once("exit", () => {
  if ([...trackedProcesses].some(alive)) return;
  for (const directory of owned) {
    if (dirname(directory) !== testTempRoot) continue;
    try {
      writeFileSync(join(directory, completedMarker), "completed");
    } catch {
      /* Retain. */
    }
  }
  if (process.env.PI_APP_TEST_KEEP_STORAGE === "1") return;
  try {
    const completed = [];
    for (const entry of readdirSync(testTempRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const directory = join(testTempRoot, entry.name);
      try {
        completed.push({ directory, time: statSync(join(directory, completedMarker)).mtimeMs });
      } catch {
        /* Unowned or still running: retain. */
      }
    }
    for (const { directory } of completed.sort((a, b) => b.time - a.time).slice(2)) {
      try {
        rmSync(directory, { recursive: true, force: true });
      } catch {
        /* A still-open file is retained; never kill its owner. */
      }
    }
  } catch {
    /* Storage is unavailable; never fail runner shutdown. */
  }
});

async function makeTestDirectory(prefix) {
  if (!/^[\w-]+$/.test(prefix)) throw new Error("Invalid test directory prefix");
  await mkdir(testTempRoot, { recursive: true });
  const directory = await mkdtemp(join(testTempRoot, prefix));
  owned.add(directory);
  return directory;
}
module.exports = {
  testStorageRoot,
  sandboxCacheRoot,
  testTempRoot,
  makeTestDirectory,
  trackTestProcess,
};
