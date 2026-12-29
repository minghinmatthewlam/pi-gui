#!/usr/bin/env node
/**
 * Acceptance for the HTTP contract path:
 *   1. the scenarios pass against the fixture (exit 0);
 *   2. a scenario expecting the wrong status fails (exit 1) and names the check;
 *   3. an unreachable target is a harness failure (exit 2), not a failed service.
 *
 *   node tools/http-probe/acceptance.mjs
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createOrdersServer } from "../../scripts/agent-eval/fixtures/orders-api/server.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const runner = join(repoRoot, "tools", "http-probe", "runner.mjs");
const scenario = join(repoRoot, "scripts", "agent-eval", "checks", "scenarios", "orders-api.json");
const work = mkdtempSync(join(tmpdir(), "pi-gui-http-probe-"));
const server = createOrdersServer();

// Async spawn, not spawnSync: the fixture server lives in this process, and a blocking
// call would stop the event loop that has to answer the child's requests.
const run = (url, scenarioPath, out) =>
  new Promise((resolveRun) => {
    const child = spawn(
      process.execPath,
      [runner, "--scenario", scenarioPath, "--url", url, "--out", out],
      { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const timer = setTimeout(() => child.kill(), 120_000);
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolveRun({ status: code, stdout: stdout + stderr });
    });
  });

try {
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}`;

  const passRun = await run(url, scenario, join(work, "pass"));
  assert.equal(passRun.status, 0, `pass scenario must exit 0:\n${passRun.stdout}`);
  const passReport = JSON.parse(readFileSync(join(work, "pass", "report.json"), "utf8"));
  assert.equal(passReport.total, 22, "every step must produce a check");
  assert.equal(passReport.passed, 22);

  const failScenario = join(work, "wrong-status.json");
  writeFileSync(
    failScenario,
    JSON.stringify({
      steps: [
        { kind: "request", method: "GET", path: "/orders/999" },
        { kind: "expectStatus", status: 200, label: "намеренно неверное ожидание" },
      ],
    }),
  );
  const failRun = await run(url, failScenario, join(work, "fail"));
  assert.equal(failRun.status, 1, `wrong expectation must exit 1:\n${failRun.stdout}`);
  assert.match(failRun.stdout, /404/);

  const closedRun = await run("http://127.0.0.1:1", scenario, join(work, "closed"));
  assert.equal(closedRun.status, 2, `unreachable host must exit 2:\n${closedRun.stdout}`);

  console.log(
    JSON.stringify({
      ok: true,
      pass: { exit: 0, checks: passReport.total },
      wrongExpectation: { exit: 1 },
      unreachable: { exit: 2 },
    }),
  );
} finally {
  server.close();
  rmSync(work, { recursive: true, force: true });
}
