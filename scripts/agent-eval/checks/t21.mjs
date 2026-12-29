import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Grades the web-verification task by running a fixed browser scenario against the
 * workspace. The scenario lives outside the workspace, so the agent cannot rewrite the
 * assertions to match its own result; only a real fix makes all checks pass.
 */
const root = process.argv[2];
assert.ok(root, "workspace path is required");
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const runner = join(repoRoot, "tools", "app-test", "runner.mjs");
const scenario = join(repoRoot, "scripts", "agent-eval", "checks", "scenarios", "shop-web.json");

const run = await new Promise((resolveRun) => {
  const child = spawn(
    process.execPath,
    [
      runner,
      "--scenario",
      scenario,
      "--root",
      resolve(root),
      // Reports go outside the graded workspace: grading must not mutate it.
      "--out",
      join(tmpdir(), "pi-gui-eval", "app-test", `t21-${Date.now()}`),
    ],
    { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
  );
  let stdout = "";
  let stderr = "";
  let timedOut = false;
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, 180_000);
  child.on("exit", (code) => {
    clearTimeout(timer);
    resolveRun({ code: code ?? -1, stdout, stderr, timedOut });
  });
});

assert.equal(run.timedOut, false, "browser scenario timed out");
assert.notEqual(run.code, 2, `browser harness failed:\n${run.stdout}\n${run.stderr}`);
assert.equal(run.code, 0, `browser checks failed:\n${run.stdout.trim()}`);
console.log("T21 pass");
