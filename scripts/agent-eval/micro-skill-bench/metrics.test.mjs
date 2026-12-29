import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_CACHE_WEIGHTS,
  formatAccumulationSummary,
  formatPromotionDecision,
  pairedScores,
  promotionDecision,
  summarizeAccumulation,
  summarizeCalls,
  summarizeCriteria,
  summarizeRows,
} from "./metrics.mjs";
import { tasks } from "./tasks.mjs";

test("cache-weighted tokens count input, cache read, cache write and output separately", () => {
  const summary = summarizeCalls([
    { input: 100, cacheRead: 1000, cacheWrite: 200, output: 50 },
    { input: 10, cacheRead: 0, cacheWrite: 0, output: 5 },
  ]);
  assert.deepEqual(
    {
      calls: summary.calls,
      input: summary.input,
      cacheRead: summary.cacheRead,
      cacheWrite: summary.cacheWrite,
      output: summary.output,
    },
    { calls: 2, input: 110, cacheRead: 1000, cacheWrite: 200, output: 55 },
  );
  assert.equal(summary.rawTokens, 1365);
  assert.equal(
    summary.cacheWeightedTokens,
    110 + 1000 * DEFAULT_CACHE_WEIGHTS.cacheRead + 200 * DEFAULT_CACHE_WEIGHTS.cacheWrite + 55,
  );
});

test("accumulation summary separates the first learning step from later reuse steps", () => {
  const rows = [];
  for (const arm of ["control", "learn"]) {
    for (const rep of [1, 2]) {
      for (const [step, stepId] of ["seed", "reuse", "unrelated"].entries()) {
        const learn = arm === "learn";
        const first = stepId === "seed";
        const row = {
          arm,
          model: "model-a",
          rep,
          step: step + 1,
          stepId,
          passed: true,
          calls: 1,
          toolCalls: 1,
          toolErrors: 0,
          input: learn ? (first ? 100 : 50) : 100,
          cacheRead: learn && !first ? 100 : 0,
          cacheWrite: 0,
          output: learn ? (first ? 20 : 10) : 10,
          applied: learn && !first ? 1 : 0,
          helped: learn && stepId === "reuse" ? 1 : 0,
          notesCount: learn ? 1 : 0,
          notesBytes: learn ? 400 : 0,
          wallMs: 1000,
        };
        rows.push(row);
      }
    }
  }
  const summary = summarizeAccumulation(rows);
  const control = summary.models.find((entry) => entry.arm === "control");
  const learn = summary.models.find((entry) => entry.arm === "learn");
  assert.equal(control.reps, 2);
  assert.equal(learn.firstStepRawTokens, 120);
  assert.equal(learn.firstStepCacheWeightedTokens, 120);
  assert.equal(learn.laterStepRawTokens, 160);
  assert.equal(learn.laterStepCacheWeightedTokens, 70);
  assert.equal(learn.totalRawTokens, 440);
  assert.equal(learn.totalCacheWeightedTokens, 260);
  assert.equal(learn.helped, 1);
  assert.equal(control.totalRawTokens, 330);

  const delta = summary.compared[0];
  assert.equal(delta.model, "model-a");
  assert.equal(delta.accumulationOverheadRaw, 10);
  assert.equal(delta.laterRawDelta, 50);
  assert.equal(delta.laterCacheWeightedDelta, -40);
  assert.equal(delta.totalCacheWeightedDelta, -70);
  assert.match(formatAccumulationSummary(summary), /accumulation overhead raw 10/);
});

test("row summary reports accuracy and usage means per arm", () => {
  const summary = summarizeRows([
    {
      arm: "tool",
      passed: true,
      calls: 2,
      rawTokens: 100,
      cacheWeightedTokens: 40,
      applied: 1,
      helped: 1,
    },
    {
      arm: "tool",
      passed: false,
      calls: 4,
      rawTokens: 300,
      cacheWeightedTokens: 80,
      applied: 0,
      helped: 0,
    },
    { arm: "off", passed: true, calls: 5, rawTokens: 500, cacheWeightedTokens: 200 },
  ]);
  assert.equal(summary.arms.tool.accuracy, 0.5);
  assert.equal(summary.arms.tool.calls, 3);
  assert.equal(summary.arms.tool.rawTokens, 200);
  assert.equal(summary.arms.tool.cacheWeightedTokens, 60);
  assert.equal(summary.arms.tool.helped, 0.5);
  assert.equal(summary.arms.off.notes, 0);
});

test("benchmark tasks have a held-out split with unique ids and seeded notes", () => {
  const dev = tasks.filter((task) => (task.split ?? "dev") === "dev");
  const heldout = tasks.filter((task) => task.split === "heldout");
  assert.equal(dev.length, 8);
  assert.ok(heldout.length >= 4, `expected at least 4 held-out tasks, got ${heldout.length}`);
  assert.equal(new Set(tasks.map((task) => task.id)).size, tasks.length);
  for (const task of heldout) {
    assert.ok(task.note && task.note.length > 20, `${task.id} needs a seeded note`);
    assert.equal(typeof task.setup, "function");
    assert.equal(typeof task.grade, "function");
  }
});

test("held-out CLI flag task passes nodeExits and the --strict flag to its grader", async () => {
  const task = tasks.find((entry) => entry.id === "held_cli_flag");
  let call;
  const result = await task.grade({
    sandbox: "/tmp/sandbox",
    nodeExits: async (...args) => {
      call = args;
      return true;
    },
  });
  assert.equal(result.passed, true);
  assert.deepEqual(result.criteria, { passed: 1, total: 1 });
  assert.deepEqual(call, ["/tmp/sandbox", "verify.mjs", {}, ["--strict"]]);
  const failed = await task.grade({ sandbox: "/tmp/sandbox", nodeExits: async () => false });
  assert.equal(failed.passed, false);
  assert.deepEqual(failed.criteria, { passed: 0, total: 1 });
});

test("row summary reports pooled criterion rate alongside full-task accuracy", () => {
  const rows = [
    { arm: "tool", passed: false, criteriaPassed: 1, criteriaTotal: 2 },
    { arm: "tool", passed: true, criteriaPassed: 2, criteriaTotal: 2 },
    { arm: "off", passed: true },
  ];
  const summary = summarizeRows(rows);
  assert.equal(summary.arms.tool.accuracy, 0.5);
  assert.equal(summary.arms.tool.pooledPassed, 3);
  assert.equal(summary.arms.tool.pooledTotal, 4);
  assert.equal(summary.arms.tool.pooledRate, 0.75);
  assert.deepEqual(summary.arms.off.pooledRate, 1);
  assert.deepEqual(summarizeCriteria(rows.slice(0, 2)), { passed: 3, total: 4, rate: 0.75 });
});

test("accumulation summary reports pooled rates and their delta", () => {
  const rows = [];
  for (const rep of [1, 2]) {
    rows.push(
      {
        arm: "control",
        model: "m",
        rep,
        stepId: "seed",
        passed: false,
        criteriaPassed: 1,
        criteriaTotal: 2,
      },
      {
        arm: "learn",
        model: "m",
        rep,
        stepId: "seed",
        passed: true,
        criteriaPassed: 2,
        criteriaTotal: 2,
      },
    );
  }
  const summary = summarizeAccumulation(rows);
  const control = summary.models.find((entry) => entry.arm === "control");
  const learn = summary.models.find((entry) => entry.arm === "learn");
  assert.equal(control.pooledRate, 0.5);
  assert.equal(learn.pooledRate, 1);
  assert.equal(summary.compared[0].pooledDelta, 0.5);
  assert.match(formatAccumulationSummary(summary), /pooled 0.5/);
});

test("promotion requires enough paired repeats, minimum pooled delta and sign-test significance", () => {
  const baseline = [];
  const candidate = [];
  for (let rep = 1; rep <= 6; rep += 1) {
    baseline.push({
      model: "m",
      task: "t",
      rep,
      passed: false,
      criteriaPassed: 1,
      criteriaTotal: 2,
      rawTokens: 100,
      cacheWeightedTokens: 40,
      applied: 0,
      helped: 0,
    });
    candidate.push({
      model: "m",
      task: "t",
      rep,
      passed: true,
      criteriaPassed: 2,
      criteriaTotal: 2,
      rawTokens: 130,
      cacheWeightedTokens: 50,
      applied: 1,
      helped: 1,
    });
  }
  const pairs = pairedScores(baseline, candidate);
  assert.equal(pairs.length, 6);
  assert.equal(pairs[0].pooledDelta, 0.5);
  const promoted = promotionDecision(baseline, candidate);
  assert.equal(promoted.promoted, true);
  assert.equal(promoted.pairs, 6);
  assert.equal(promoted.positive, 6);
  assert.equal(promoted.negative, 0);
  assert.equal(promoted.pValue, 0.015625);
  assert.equal(promoted.pooledDelta, 0.5);
  assert.equal(promoted.accuracyDelta, 1);
  assert.deepEqual(promoted.cost, {
    rawDelta: 30,
    cacheWeightedDelta: 10,
    appliedDelta: 1,
    helpedDelta: 1,
  });
  assert.match(
    formatPromotionDecision(promoted, { candidate: "tool", baseline: "off" }),
    /PROMOTED/,
  );
});

test("promotion rejects noise, too few pairs and sub-threshold gains", () => {
  const noisyBaseline = [];
  const noisyCandidate = [];
  for (let rep = 1; rep <= 4; rep += 1) {
    noisyBaseline.push({ model: "m", task: "t", rep, passed: false });
    noisyCandidate.push({ model: "m", task: "t", rep, passed: rep <= 2 });
  }
  const noisy = promotionDecision(noisyBaseline, noisyCandidate);
  assert.equal(noisy.promoted, false);
  assert.equal(noisy.pairs, 4);
  assert.equal(noisy.positive, 2);
  assert.equal(noisy.negative, 0);
  assert.equal(noisy.ties, 2);
  assert.equal(noisy.pValue, 0.25);
  assert.match(noisy.reason, /sign test|alpha/);

  const single = promotionDecision(
    [{ model: "m", task: "t", rep: 1, passed: false }],
    [{ model: "m", task: "t", rep: 1, passed: true, criteriaPassed: 2, criteriaTotal: 2 }],
  );
  assert.equal(single.promoted, false);
  assert.match(single.reason, /at least 4 paired/);

  const tinyBaseline = [];
  const tinyCandidate = [];
  for (let rep = 1; rep <= 8; rep += 1) {
    tinyBaseline.push({
      model: "m",
      task: "t",
      rep,
      passed: false,
      criteriaPassed: 49,
      criteriaTotal: 50,
    });
    tinyCandidate.push({
      model: "m",
      task: "t",
      rep,
      passed: false,
      criteriaPassed: 50,
      criteriaTotal: 50,
    });
  }
  const tiny = promotionDecision(tinyBaseline, tinyCandidate);
  assert.equal(tiny.promoted, false);
  assert.equal(tiny.pValue <= 0.05, true);
  assert.match(tiny.reason, /below minDelta/);
});

test("promotion pairs rows per model and task without cross-model mixing", () => {
  const baseline = [];
  const candidate = [];
  for (const model of ["a", "b"]) {
    for (let rep = 1; rep <= 4; rep += 1) {
      baseline.push({ model, task: "t", rep, passed: false });
      candidate.push({ model, task: "t", rep, passed: model === "a" ? true : rep > 2 });
    }
  }
  const pairs = pairedScores(baseline, candidate);
  assert.equal(pairs.length, 8);
  const decision = promotionDecision(baseline, candidate);
  assert.equal(decision.pairs, 8);
  assert.equal(decision.positive, 6);
  assert.equal(decision.negative, 0);
  assert.equal(decision.ties, 2);
  assert.throws(() => promotionDecision([], [], { metric: "speed" }), /metric/);
  assert.throws(() => promotionDecision([], [], { minPairs: 0 }), /minPairs/);
});
