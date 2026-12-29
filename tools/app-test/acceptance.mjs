#!/usr/bin/env node
/**
 * Acceptance for the web-verification path, in one run:
 *
 *   1. the scenario fails on the seeded-bug fixture (exit 1, both quantity checks named);
 *   2. the same scenario passes on a fixed copy (exit 0, 17/17);
 *   3. no report carries an image payload;
 *   4. the T21 grader rejects the buggy workspace and accepts the fixed one.
 *
 *   node tools/app-test/acceptance.mjs
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const runner = join(repoRoot, "tools", "app-test", "runner.mjs");
const scenario = join(repoRoot, "scripts", "agent-eval", "checks", "scenarios", "shop-web.json");
const buggyRoot = join(repoRoot, "scripts", "agent-eval", "fixtures", "shop-web");
const grader = join(repoRoot, "scripts", "agent-eval", "checks", "t21.mjs");
const work = mkdtempSync(join(tmpdir(), "pi-gui-app-test-"));
const fixedRoot = join(work, "shop-web-fixed");
const reports = [];

function run(argv) {
  return spawnSync(process.execPath, argv, { cwd: repoRoot, encoding: "utf8", timeout: 240_000 });
}
function scenarioRun(root, label) {
  const out = join(work, label);
  const result = run([runner, "--scenario", scenario, "--root", root, "--out", out]);
  const reportPath = join(out, "report.json");
  if (existsSync(reportPath))
    reports.push({ label, path: reportPath, text: readFileSync(reportPath, "utf8") });
  return { ...result, out };
}

try {
  // A fixed copy: the one line the seeded defect lives in.
  cpSync(buggyRoot, fixedRoot, { recursive: true });
  const app = join(fixedRoot, "src", "app.js");
  const source = readFileSync(app, "utf8");
  const patched = source.replace("sum + item.price, 0)", "sum + item.price * item.quantity, 0)");
  assert.notEqual(patched, source, "the seeded defect line must exist in the fixture");
  writeFileSync(app, patched);

  const buggy = scenarioRun(buggyRoot, "buggy");
  assert.equal(buggy.status, 1, `buggy fixture must fail the scenario: ${buggy.stdout}`);
  const buggyReport = JSON.parse(readFileSync(join(buggy.out, "report.json"), "utf8"));
  assert.equal(buggyReport.total, 17, "the scenario must run every check");
  assert.equal(buggyReport.passed, 15, "exactly the two quantity checks must fail");
  assert.ok(
    buggyReport.checks.some((check) => check.detail.includes("39.80")),
    "the failing total must be named",
  );

  const fixed = scenarioRun(fixedRoot, "fixed");
  assert.equal(fixed.status, 0, `fixed workspace must pass: ${fixed.stdout}`);
  const fixedReport = JSON.parse(readFileSync(join(fixed.out, "report.json"), "utf8"));
  assert.equal(fixedReport.passed, 17);

  for (const report of reports) {
    assert.ok(!report.text.includes("data:image"), `${report.label}: data-uri in report`);
    assert.ok(!report.text.includes(";base64,"), `${report.label}: base64 in report`);
    assert.ok(
      !readdirSync(report.path.replace(/report\.json$/, "")).includes("screenshots"),
      `${report.label}: screenshot written without a screenshot step`,
    );
  }

  const gradedBuggy = run([grader, buggyRoot]);
  assert.notEqual(gradedBuggy.status, 0, "T21 grader must reject the buggy workspace");
  const gradedFixed = run([grader, fixedRoot]);
  assert.equal(
    gradedFixed.status,
    0,
    `T21 grader must accept the fixed workspace: ${gradedFixed.stderr}`,
  );

  console.log(
    JSON.stringify({
      ok: true,
      scenario: { buggy: "15/17 exit 1", fixed: "17/17 exit 0" },
      reports: reports.length,
      images: 0,
      t21: { buggy: "rejected", fixed: "accepted" },
    }),
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
