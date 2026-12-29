import assert from "node:assert/strict";
import test from "node:test";
import { quarantineList, summarizeReps } from "./flake.mjs";

const row = (task, status) => ({ task, status });

test("повторения делятся на stable, broken, flaky и unknown", () => {
  const summary = summarizeReps([
    row("A", "pass"),
    row("A", "pass"),
    row("B", "fail"),
    row("B", "fail"),
    row("C", "pass"),
    row("C", "fail"),
    row("D", "hung"),
    row("D", "infra"),
  ]);
  const byTask = Object.fromEntries(summary.tasks.map((entry) => [entry.task, entry]));
  assert.equal(byTask.A.outcome, "stable");
  assert.equal(byTask.A.passRate, 1);
  assert.equal(byTask.B.outcome, "broken");
  assert.equal(byTask.C.outcome, "flaky");
  assert.equal(byTask.C.passRate, 0.5);
  assert.equal(byTask.D.outcome, "unknown");
  assert.equal(byTask.D.passRate, 0, "hung and infra are not decisions");
  assert.deepEqual(summary.flaky, ["C"]);
  assert.deepEqual(summary.broken, ["B"]);
});

test("карантин — ровно флакующие задачи", () => {
  assert.deepEqual(
    quarantineList([row("A", "pass"), row("A", "fail"), row("B", "pass"), row("C", "fail")]),
    ["A"],
  );
});
