#!/usr/bin/env node
/**
 * Verifies that every eval stand speaks the same status vocabulary.
 *
 * Checks two things and exits non-zero if either fails:
 *   1. `cellStatus` maps the four cases to distinct labels — `hung` (the agent produced
 *      output and never finished) is not confused with `infra` (nothing produced, or the
 *      grader crashed) and neither is confused with a model failure.
 *   2. The newest harness of each stand wrote rows that carry `model`, `harness` and a
 *      `status` from the vocabulary, and that `status` agrees with the row's own flags.
 *
 *   node scripts/agent-eval/stand-attribution.mjs
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CELL_STATUSES, cellStatus } from "./status.mjs";

const repoRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));

const vocabulary = [
  [{ passed: true }, "pass"],
  [{ passed: false }, "fail"],
  [{ passed: false, timedOut: true, infraError: true }, "infra"],
  [{ passed: false, timedOut: true, infraError: false }, "hung"],
  [{ passed: false, graderCode: 3221226505, graderAsserted: true }, "fail"],
  [{ passed: false, graderCode: 2 }, "infra"],
];
for (const [input, expected] of vocabulary) {
  assert.equal(cellStatus(input), expected, `cellStatus(${JSON.stringify(input)})`);
}

const stands = [
  {
    name: "ab-battery",
    file: join(repoRoot, ".artifacts/agent-eval/battery/results.jsonl"),
    extra: ["arm"],
  },
  {
    name: "micro-skill",
    file: join(repoRoot, ".artifacts/agent-eval/micro-skill-bench/results.jsonl"),
    extra: ["arm"],
  },
  {
    name: "task-suite",
    file: join(repoRoot, ".artifacts/agent-eval/task-suite/results.jsonl"),
    extra: ["task"],
  },
];

const report = {};
let failed = false;
for (const stand of stands) {
  if (!existsSync(stand.file)) {
    report[stand.name] = { error: "no results file" };
    failed = true;
    continue;
  }
  const rows = readFileSync(stand.file, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const harness = rows.at(-1)?.harness;
  const current = rows.filter((row) => row.harness === harness);
  const problems = [];
  for (const row of current) {
    if (!row.model) problems.push(`${row.key ?? "?"}: missing model`);
    if (!row.harness) problems.push(`${row.key ?? "?"}: missing harness`);
    if (!CELL_STATUSES.includes(row.status))
      problems.push(`${row.key ?? "?"}: bad status ${row.status}`);
    const derived = cellStatus({
      passed: row.passed,
      timedOut: row.agentTimedOut ?? row.hung ?? false,
      infraError: row.infraError,
      graderCode: row.graderCode ?? null,
      graderAsserted: row.graderAsserted ?? false,
    });
    if (derived !== row.status)
      problems.push(`${row.key ?? "?"}: status ${row.status} but flags say ${derived}`);
  }
  if (current.length === 0) problems.push("no cells for the newest harness");
  if (problems.length > 0) failed = true;
  const counts = Object.fromEntries(
    CELL_STATUSES.map((status) => [status, current.filter((row) => row.status === status).length]),
  );
  report[stand.name] = {
    harness: String(harness).slice(0, 12),
    cells: current.length,
    counts,
    problems,
  };
}

console.log(JSON.stringify({ ok: !failed, stands: report }, null, 1));
// `process.exitCode` instead of `process.exit`: lets stdout flush on Windows pipes.
process.exitCode = failed ? 1 : 0;
