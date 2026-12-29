import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { buildEvalBundle, proposerPrompt, redactText } from "./bundle.mjs";
import { crossModelPromptGate, decompositionGate, evolutionGate } from "./gates.mjs";
import {
  createSurface,
  defaultPatchSurface,
  normalizeRelPath,
  validateProposal,
} from "./surface.mjs";
import { hashDecisionInputs, libraryEntryId, loadLibrary, recordDecision } from "./library.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, "cli.mjs");

function rowsFor({
  model = "m",
  task = "t",
  reps = 5,
  split = "heldout",
  passed,
  criteriaPassed,
  criteriaTotal = 2,
  cacheWeightedTokens = 40,
  rawTokens = 100,
  arm = "off",
} = {}) {
  return Array.from({ length: reps }, (_, index) => ({
    task,
    model,
    arm,
    rep: index + 1,
    split,
    passed,
    criteriaPassed,
    criteriaTotal,
    rawTokens,
    cacheWeightedTokens,
    applied: 0,
    helped: 0,
    harness: "harness-a",
  }));
}

function promotedPair(model = "m", task = "t") {
  return {
    model,
    baselineRows: rowsFor({
      model,
      task,
      passed: false,
      criteriaPassed: 1,
      cacheWeightedTokens: 40,
    }),
    candidateRows: rowsFor({
      model,
      task,
      passed: true,
      criteriaPassed: 2,
      cacheWeightedTokens: 50,
    }),
  };
}

test("eval bundle redacts secrets and home paths and stays bounded", () => {
  const rows = [
    {
      task: "t1",
      model: "m",
      arm: "tool",
      rep: 1,
      split: "heldout",
      passed: true,
      criteriaPassed: 2,
      criteriaTotal: 2,
      rawTokens: 100,
      cacheWeightedTokens: 40,
      applied: 1,
      helped: 1,
      harness: "h1",
      detail:
        "key sk-abcdefghijklmnopqrstuvwxyz and Bearer abcdefghijklmnop at C:\\Users\\Alice\\project\\x.ts",
      stdoutTail: "x".repeat(5000),
      trace: ["GET /home/alice/secret " + "y".repeat(3000)],
      toolNames: ["read", "bash"],
      toolErrors: 1,
    },
    {
      task: "t2",
      model: "m",
      arm: "off",
      rep: 1,
      split: "dev",
      passed: false,
      criteriaPassed: 0,
      criteriaTotal: 2,
      rawTokens: 200,
      cacheWeightedTokens: 80,
      harness: "h1",
      detail: "second row",
    },
  ];
  const bundle = buildEvalBundle(rows, {
    maxBytes: 1400,
    detailChars: 120,
    now: "2026-12-16T00:00:00.000Z",
  });
  const json = JSON.stringify(bundle);
  assert.doesNotMatch(json, /sk-abcdefghijklmnopqrstuvwxyz/);
  assert.doesNotMatch(json, /Bearer abcdefghijklmnop/);
  assert.doesNotMatch(json, /Alice/);
  assert.doesNotMatch(json, /alice/);
  assert.ok(bundle.redactions >= 3, `redactions=${bundle.redactions}`);
  assert.ok(Buffer.byteLength(json, "utf8") <= 1400);
  assert.equal(bundle.harnessVersion, "h1");
  assert.equal(bundle.totals.rows, 2);
  assert.equal(bundle.totals.pooledRate, 0.5);
  assert.equal(bundle.totals.accuracy, 0.5);
  assert.equal(bundle.totals.applied, 1);
  assert.equal(bundle.totals.cacheWeightedTokens, 120);
  assert.ok(bundle.truncated >= 1, `truncated=${bundle.truncated}`);

  const prompt = proposerPrompt(bundle, { maxChars: 8000 });
  assert.match(prompt, /dev-only harness proposer/);
  assert.match(prompt, /harnessVersion/);
  assert.doesNotMatch(prompt, /sk-abcdefghijklmnopqrstuvwxyz/);

  const tiny = buildEvalBundle(rows, { maxBytes: 1000, detailChars: 48 });
  assert.ok(Buffer.byteLength(JSON.stringify(tiny), "utf8") <= 1000);
  assert.ok(tiny.omittedRows >= 1, `omittedRows=${tiny.omittedRows}`);
  assert.equal(tiny.trimmed, true);
});

test("redactText leaves ordinary text intact and counts replacements", () => {
  const clean = redactText("ordinary benchmark detail");
  assert.deepEqual(clean, { text: "ordinary benchmark detail", count: 0 });
  const secret = redactText("api_key=supersecretvalue path /home/bob/x");
  assert.equal(secret.count, 2);
  assert.doesNotMatch(secret.text, /supersecretvalue|bob/);
});

test("buildEvalBundle rejects denied verdict patterns and answer paths with redacted errors and CLI deny flags", () => {
  const rows = [
    {
      task: "t",
      model: "m",
      arm: "off",
      rep: 1,
      split: "heldout",
      passed: false,
      criteriaPassed: 0,
      criteriaTotal: 1,
      detail: "out/RUBRICS.json judge_verdict secret-answer-123",
    },
  ];
  const options = { now: "2026-12-16T00:00:00.000Z", denyPatterns: ["judge_verdict"] };
  assert.throws(
    () => buildEvalBundle(rows, options),
    (error) =>
      /denied pattern/i.test(error.message) &&
      /judge_verdict/.test(error.message) &&
      !/secret-answer-123/.test(error.message),
  );
  assert.throws(
    () => buildEvalBundle(rows, { ...options, denyPatterns: [], denyPaths: ["**/RUBRICS.json"] }),
    (error) =>
      /denied path/i.test(error.message) &&
      /RUBRICS\.json/.test(error.message) &&
      !/secret-answer-123/.test(error.message),
  );
  assert.throws(
    () => buildEvalBundle(rows, { ...options, denyPatterns: [], denyPaths: ["RUBRICS.json"] }),
    /denied path/i,
  );
  const clean = [
    {
      task: "t",
      model: "m",
      arm: "off",
      rep: 1,
      passed: true,
      criteriaPassed: 1,
      criteriaTotal: 1,
      detail: "ordinary result",
    },
  ];
  assert.doesNotThrow(() => buildEvalBundle(clean, { ...options, denyPaths: ["RUBRICS.json"] }));
  assert.throws(() => buildEvalBundle(rows, { denyPatterns: [""] }), /non-empty/);
});

test("eval bundle records namespace provenance and contrasts for paired arms", () => {
  const rows = [
    {
      task: "t",
      model: "m",
      arm: "off",
      rep: 1,
      split: "heldout",
      passed: false,
      criteriaPassed: 1,
      criteriaTotal: 2,
      rawTokens: 100,
      cacheWeightedTokens: 40,
      applied: 0,
      helped: 0,
      detail: "failed at C:\\Users\\Alice\\secret sk-abcdefghijklmnop",
    },
    {
      task: "t",
      model: "m",
      arm: "tool",
      rep: 1,
      split: "heldout",
      passed: true,
      criteriaPassed: 2,
      criteriaTotal: 2,
      rawTokens: 130,
      cacheWeightedTokens: 50,
      applied: 1,
      helped: 1,
      detail: "ok now",
    },
    {
      task: "t2",
      model: "m",
      arm: "off",
      rep: 1,
      split: "heldout",
      passed: true,
      criteriaPassed: 2,
      criteriaTotal: 2,
      rawTokens: 50,
      cacheWeightedTokens: 20,
      applied: 0,
      helped: 0,
      detail: "same",
    },
    {
      task: "t2",
      model: "m",
      arm: "tool",
      rep: 1,
      split: "heldout",
      passed: true,
      criteriaPassed: 2,
      criteriaTotal: 2,
      rawTokens: 55,
      cacheWeightedTokens: 22,
      applied: 1,
      helped: 0,
      detail: "same",
    },
  ];
  const bundle = buildEvalBundle(rows, {
    now: "2026-12-16T00:00:00.000Z",
    maxBytes: 8000,
    detailChars: 120,
    namespace: {
      benchmark: "micro-skill",
      executor: "pi",
      mode: "parallel",
      k: 3,
      seed: 42,
      dataRevision: "abc123",
    },
  });
  assert.deepEqual(bundle.namespace, {
    benchmark: "micro-skill",
    executor: "pi",
    mode: "parallel",
    k: 3,
    seed: 42,
    dataRevision: "abc123",
  });
  assert.equal(bundle.contrasts.summary.compared, 2);
  assert.equal(bundle.contrasts.summary.improved, 1);
  assert.equal(bundle.contrasts.summary.ties, 1);
  assert.equal(bundle.contrasts.summary.failedToPassed, 1);
  assert.equal(bundle.contrasts.summary.passedToFailed, 0);
  const item = bundle.contrasts.items.find((entry) => entry.key.includes("|t|"));
  assert.ok(item);
  assert.equal(item.baselineArm, "off");
  assert.equal(item.candidateArm, "tool");
  assert.equal(item.delta.accuracy, 1);
  assert.equal(item.delta.pooled, 0.5);
  assert.equal(item.delta.rawTokens, 30);
  assert.equal(item.delta.cacheWeightedTokens, 10);
  assert.equal(item.delta.applied, 1);
  assert.equal(item.delta.helped, 1);
  assert.match(item.detail.before, /failed at/);
  assert.equal(item.detail.after, "ok now");
  assert.doesNotMatch(JSON.stringify(bundle.contrasts), /Alice|sk-abcdefghijklmnop/);
  const unchanged = bundle.contrasts.items.find((entry) => entry.key.includes("|t2|"));
  assert.equal(unchanged.detail, undefined);

  const defaults = buildEvalBundle(rows, { now: "2026-12-16T00:00:00.000Z" });
  assert.equal(defaults.namespace.benchmark, "unknown");
  assert.equal(defaults.namespace.dataRevision, "unknown");

  const tiny = buildEvalBundle(rows, { maxBytes: 1200, detailChars: 80 });
  assert.ok(Buffer.byteLength(JSON.stringify(tiny), "utf8") <= 1200);
  assert.equal(tiny.trimmed, true);
  const noPairs = buildEvalBundle([rows[0], rows[2]], { now: "2026-12-16T00:00:00.000Z" });
  assert.equal(noPairs.contrasts.summary.compared, 0);
  assert.deepEqual(noPairs.contrasts.items, []);
});

test("evolution gate rejects duplicate keys and incomplete or arm-mismatched matrices", () => {
  const pair = promotedPair();
  const full = evolutionGate(pair);
  assert.equal(full.approved, true);
  assert.deepEqual(full.coverage, {
    expectedCells: 5,
    baselineCells: 5,
    candidateCells: 5,
    duplicates: { baseline: 0, candidate: 0 },
    missing: { baseline: 0, candidate: 0 },
    armMismatches: 0,
  });

  const duplicate = evolutionGate({
    baselineRows: [...pair.baselineRows, { ...pair.baselineRows[0] }],
    candidateRows: pair.candidateRows,
  });
  assert.equal(duplicate.approved, false);
  assert.match(duplicate.violations.join(" "), /duplicate result key/i);
  assert.equal(duplicate.coverage.duplicates.baseline, 1);

  const missingCandidate = evolutionGate({
    baselineRows: pair.baselineRows,
    candidateRows: pair.candidateRows.slice(0, 4),
  });
  assert.equal(missingCandidate.approved, false);
  assert.match(missingCandidate.violations.join(" "), /candidate is missing cell/i);
  assert.equal(missingCandidate.coverage.missing.candidate, 1);

  const extraCandidate = evolutionGate({
    baselineRows: pair.baselineRows,
    candidateRows: [...pair.candidateRows, { ...pair.candidateRows[0], rep: 6 }],
  });
  assert.equal(extraCandidate.approved, false);
  assert.match(extraCandidate.violations.join(" "), /baseline is missing cell/i);
  assert.equal(extraCandidate.coverage.missing.baseline, 1);

  const armMismatch = evolutionGate({
    baselineRows: [
      ...pair.baselineRows,
      ...pair.baselineRows.map((row) => ({ ...row, arm: "tool" })),
    ],
    candidateRows: pair.candidateRows,
  });
  assert.equal(armMismatch.approved, false);
  assert.match(armMismatch.violations.join(" "), /arm mismatch/i);
  assert.equal(armMismatch.coverage.armMismatches, 5);
});

test("patch surface validation rejects escapes, denied paths, oversize, secrets and bad JSON", () => {
  const surface = createSurface({
    allowPaths: ["packages/pi-sdk-driver/src/**", "docs/**", "scripts/agent-eval/**"],
    denyPaths: ["**/dist/**", "pnpm-lock.yaml", ".env*", "**/*.key"],
    maxFiles: 3,
    maxFileBytes: 120,
    maxTotalBytes: 200,
  });
  const ok = validateProposal(
    {
      files: [
        { path: "packages/pi-sdk-driver/src/a.ts", content: "export const a = 1;" },
        { path: "docs/report.json", content: '{"ok":true}' },
      ],
    },
    surface,
  );
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.summary, { files: 2, bytes: 30 });

  const bad = validateProposal(
    {
      files: [
        { path: "../outside.ts", content: "x" },
        { path: "packages/pi-sdk-driver/dist/a.js", content: "x" },
        { path: "/abs/path.ts", content: "x" },
        { path: "docs/big.json", content: JSON.stringify({ x: "a".repeat(200) }) },
        { path: "docs/broken.json", content: "{not json" },
        { path: "docs/secret.txt", content: "sk-abcdefghijklmnop" },
      ],
    },
    surface,
  );
  assert.equal(bad.ok, false);
  const text = bad.errors.join("\n");
  assert.match(text, /escapes the editable surface/i);
  assert.match(text, /absolute path escapes/i);
  assert.match(text, /denied by/);
  assert.match(text, /maxFileBytes/);
  assert.match(text, /maxFiles is 3/);
  assert.match(text, /invalid JSON/i);
  assert.match(text, /secret-like pattern/i);
  assert.doesNotMatch(text, /sk-abcdefghijklmnop/);

  const total = validateProposal(
    {
      files: [
        { path: "docs/a.txt", content: "x".repeat(110) },
        { path: "docs/b.txt", content: "y".repeat(110) },
      ],
    },
    surface,
  );
  assert.equal(total.ok, false);
  assert.match(total.errors.join(" "), /maxTotalBytes/);

  assert.equal(normalizeRelPath("./docs/a.md"), "docs/a.md");
  assert.throws(() => normalizeRelPath("docs/../a.md"), /escapes/);
  assert.equal(validateProposal(null, surface).ok, false);
  assert.equal(validateProposal({ files: [] }, surface).ok, false);
  const defaults = defaultPatchSurface();
  assert.equal(
    validateProposal({ files: [{ path: "docs/ok.md", content: "# ok" }] }, defaults).ok,
    true,
  );
  assert.equal(
    validateProposal(
      { files: [{ path: "packages/pi-sdk-driver/dist/x.js", content: "x" }] },
      defaults,
    ).ok,
    false,
  );
});

test("README documents deny patterns, contrasts, namespace provenance and egress/provenance", () => {
  const readme = readFileSync(join(here, "README.md"), "utf8");
  for (const needle of [
    "Deny patterns and paths",
    "Contrasts",
    "Namespace and provenance",
    "validate-proposal",
    "egress",
    "report the same identifiers",
  ])
    assert.match(readme, new RegExp(needle, "i"), `README must mention ${needle}`);
});

test("Bundle/CLI/runner/ab-cost select one harness by default and isolate contrasts per harness", () => {
  const row = (harness, arm, passed, criteriaPassed, rawTokens, detail) => ({
    task: "t",
    model: "m",
    arm,
    rep: 1,
    split: "heldout",
    passed,
    criteriaPassed,
    criteriaTotal: 1,
    rawTokens,
    cacheWeightedTokens: rawTokens / 2,
    harness,
    detail,
  });
  const rows = [
    row("old", "off", false, 0, 10, "old off"),
    row("old", "tool", false, 0, 11, "old tool"),
    row("new", "off", false, 0, 20, "new off"),
    row("new", "tool", true, 1, 21, "new tool"),
  ];
  const latest = buildEvalBundle(rows, { now: "2026-12-16T00:00:00.000Z" });
  assert.equal(latest.rows.length, 2);
  assert.equal(latest.harnessVersion, "new");
  assert.deepEqual(latest.harnessSelection, {
    mode: "latest",
    harness: "new",
    harnesses: ["old", "new"],
    omittedRows: 2,
  });
  assert.equal(latest.contrasts.summary.compared, 1);
  assert.equal(latest.contrasts.summary.improved, 1);
  assert.ok(latest.contrasts.items[0].key.endsWith("|new"));
  assert.equal(latest.contrasts.items[0].delta.accuracy, 1);

  const old = buildEvalBundle(rows, { harness: "old", now: "2026-12-16T00:00:00.000Z" });
  assert.equal(old.rows.length, 2);
  assert.equal(old.harnessVersion, "old");
  assert.equal(old.harnessSelection.mode, "hash");
  assert.equal(old.contrasts.summary.compared, 1);
  assert.equal(old.contrasts.summary.ties, 1);
  assert.ok(old.contrasts.items[0].key.endsWith("|old"));

  const all = buildEvalBundle(rows, { harness: "all", now: "2026-12-16T00:00:00.000Z" });
  assert.equal(all.rows.length, 4);
  assert.equal(all.harnessSelection.mode, "all");
  assert.equal(all.contrasts.summary.compared, 2);
  assert.equal(all.contrasts.summary.improved, 1);
  assert.equal(all.contrasts.summary.ties, 1);
  assert.deepEqual(all.contrasts.items.map((item) => item.key).sort(), [
    "m|t||1|new",
    "m|t||1|old",
  ]);
  assert.throws(() => buildEvalBundle(rows, { harness: "missing" }), /no rows for harness/);
});

test("dev-only library records approved decisions, rebuilds INDEX.md and redacts secrets", () => {
  const dir = mkdtempSync(join(tmpdir(), "harness-library-"));
  const pair = promotedPair();
  const approved = evolutionGate(pair);
  const hash = hashDecisionInputs(pair.baselineRows, pair.candidateRows);
  assert.match(hash, /^[a-f0-9]{16}$/);
  const namespace = {
    benchmark: "micro-skill",
    executor: "pi",
    mode: "parallel",
    k: 3,
    seed: 42,
    dataRevision: "abc123",
  };
  const first = recordDecision({
    root: dir,
    namespace,
    bundleHash: hash,
    gate: approved,
    now: "2026-12-16T00:00:00.000Z",
  });
  assert.equal(first.recorded, true);
  assert.equal(first.id, libraryEntryId({ namespace, bundleHash: hash }));
  let library = loadLibrary(dir);
  assert.equal(library.entries.length, 1);
  const entry = library.entries[0];
  assert.equal(entry.namespace.benchmark, "micro-skill");
  assert.equal(entry.bundleHash, hash);
  assert.equal(entry.metric, "pooled");
  assert.equal(entry.metrics.pairs, 5);
  assert.equal(entry.metrics.delta, 0.5);
  assert.equal(entry.cost.maxRatio, 0.5);
  assert.equal(entry.approved, true);
  const index = readFileSync(first.indexPath, "utf8");
  assert.match(index, /Harness evolution library/);
  assert.match(index, /micro-skill \/ pi/);
  assert.match(index, new RegExp(hash));
  assert.match(index, /delta 0\.5/);

  recordDecision({
    root: dir,
    namespace,
    bundleHash: hash,
    gate: approved,
    now: "2026-12-16T01:00:00.000Z",
  });
  library = loadLibrary(dir);
  assert.equal(library.entries.length, 1);
  assert.equal(library.entries[0].recordedAt, "2026-12-16T01:00:00.000Z");

  const rejected = recordDecision({
    root: dir,
    namespace: { benchmark: "micro-skill" },
    bundleHash: "rejected",
    gate: { approved: false, reason: "no" },
    now: "2026-12-16T02:00:00.000Z",
  });
  assert.equal(rejected.recorded, false);
  assert.match(rejected.reason, /gate not approved/);
  assert.equal(loadLibrary(dir).entries.length, 1);

  const secret = recordDecision({
    root: dir,
    namespace: { benchmark: "sk-abcdefghijklmnop", dataRevision: "/home/bob/x" },
    bundleHash: "secret-hash",
    gate: {
      approved: true,
      reason: "token=supersecretvalue",
      decision: {
        metric: "pooled",
        pairs: 1,
        positive: 1,
        negative: 0,
        ties: 0,
        delta: 0.1,
        pValue: 0.5,
        accuracyDelta: 0,
        pooledDelta: 0.1,
        minDelta: 0.05,
        alpha: 0.05,
        minPairs: 4,
      },
      cost: {
        baselineMeanCacheWeighted: 1,
        candidateMeanCacheWeighted: 1,
        ratio: 0,
        maxRatio: 0.5,
      },
    },
    now: "2026-12-16T03:00:00.000Z",
  });
  assert.equal(secret.recorded, true);
  const stored = readFileSync(first.file, "utf8") + readFileSync(first.indexPath, "utf8");
  assert.doesNotMatch(stored, /sk-abcdefghijklmnop|supersecretvalue|bob/);

  const bad = mkdtempSync(join(tmpdir(), "harness-library-bad-"));
  writeFileSync(join(bad, "library.json"), "{bad");
  assert.throws(() => loadLibrary(bad), /library.json is malformed/);
});

test("evolution gate accepts only held-out repeated evidence with bounded full cost", () => {
  const pair = promotedPair();
  const accepted = evolutionGate({
    baselineRows: pair.baselineRows,
    candidateRows: pair.candidateRows,
  });
  assert.equal(accepted.approved, true);
  assert.equal(accepted.decision.promoted, true);
  assert.equal(accepted.decision.pairs, 5);
  assert.equal(accepted.decision.pValue, 0.03125);
  assert.equal(accepted.cost.baselineMeanCacheWeighted, 40);
  assert.equal(accepted.cost.candidateMeanCacheWeighted, 50);

  const devOnly = evolutionGate({
    baselineRows: rowsFor({ split: "dev", passed: false, criteriaPassed: 1 }),
    candidateRows: rowsFor({ split: "dev", passed: true, criteriaPassed: 2 }),
  });
  assert.equal(devOnly.approved, false);
  assert.match(devOnly.violations.join(" "), /held-out/);

  const tooFew = evolutionGate({
    baselineRows: rowsFor({ reps: 2, passed: false, criteriaPassed: 1 }),
    candidateRows: rowsFor({ reps: 2, passed: true, criteriaPassed: 2 }),
  });
  assert.equal(tooFew.approved, false);
  assert.match(tooFew.violations.join(" "), /2 rep\(s\)|at least 3/);

  const costBlowup = evolutionGate({
    baselineRows: rowsFor({ passed: false, criteriaPassed: 1, cacheWeightedTokens: 40 }),
    candidateRows: rowsFor({ passed: true, criteriaPassed: 2, cacheWeightedTokens: 200 }),
  });
  assert.equal(costBlowup.decision.promoted, true);
  assert.equal(costBlowup.approved, false);
  assert.match(costBlowup.violations.join(" "), /cost/);

  const rows = (passedList) =>
    passedList.map((passed, index) => ({
      task: "t",
      model: "m",
      rep: index + 1,
      split: "heldout",
      passed,
      criteriaPassed: passed ? 2 : 0,
      criteriaTotal: 2,
      cacheWeightedTokens: 40,
    }));
  const noisy = evolutionGate({
    baselineRows: rows([false, false, false, false]),
    candidateRows: rows([true, true, false, false]),
  });
  assert.equal(noisy.decision.promoted, false);
  assert.equal(noisy.approved, false);
  assert.match(noisy.reason, /sign test|below minDelta/);

  const missingCost = evolutionGate({
    baselineRows: rowsFor({ passed: false, criteriaPassed: 1 }).map(
      ({ cacheWeightedTokens, ...row }) => row,
    ),
    candidateRows: rowsFor({ passed: true, criteriaPassed: 2 }).map(
      ({ cacheWeightedTokens, ...row }) => row,
    ),
  });
  assert.equal(missingCost.approved, false);
  assert.match(missingCost.violations.join(" "), /full cost accounting/);
});

test("cross-model prompt gate requires two profiles and flags model-specific gains", () => {
  const both = crossModelPromptGate([promotedPair("a"), promotedPair("b")]);
  assert.equal(both.approved, true);
  assert.equal(both.general, true);
  assert.deepEqual(both.modelSpecific, []);
  assert.match(both.reason, /promoted on a, b/);

  const oneModelOnly = crossModelPromptGate([
    promotedPair("a"),
    {
      model: "b",
      baselineRows: rowsFor({ model: "b", passed: false, criteriaPassed: 1 }),
      candidateRows: rowsFor({ model: "b", passed: false, criteriaPassed: 1 }),
    },
  ]);
  assert.equal(oneModelOnly.approved, false);
  assert.equal(oneModelOnly.general, false);
  assert.deepEqual(oneModelOnly.modelSpecific, ["b"]);
  assert.match(oneModelOnly.reason, /model-specific/);

  const single = crossModelPromptGate([promotedPair("a")]);
  assert.equal(single.approved, false);
  assert.match(single.violations.join(" "), /at least 2/);

  const duplicate = crossModelPromptGate([promotedPair("a"), promotedPair("a")]);
  assert.equal(duplicate.approved, false);
  assert.match(duplicate.violations.join(" "), /duplicate/);
});

test("decomposition stays off by default and needs full-cost A/B evidence", () => {
  const pair = promotedPair();
  const eligible = decompositionGate({
    baselineRows: pair.baselineRows,
    candidateRows: pair.candidateRows,
  });
  assert.equal(eligible.defaultEnabled, false);
  assert.equal(eligible.enabled, true);
  assert.match(eligible.reason, /opt-in/);

  const noGain = decompositionGate({
    baselineRows: rowsFor({ passed: false, criteriaPassed: 1 }),
    candidateRows: rowsFor({ passed: false, criteriaPassed: 1 }),
  });
  assert.equal(noGain.defaultEnabled, false);
  assert.equal(noGain.enabled, false);
  assert.match(noGain.reason, /stays disabled/);

  const tooExpensive = decompositionGate({
    baselineRows: rowsFor({ passed: false, criteriaPassed: 1, cacheWeightedTokens: 40 }),
    candidateRows: rowsFor({ passed: true, criteriaPassed: 2, cacheWeightedTokens: 100 }),
  });
  assert.equal(tooExpensive.enabled, false);
  assert.match(tooExpensive.reason, /overhead/);

  const devOnly = decompositionGate({
    baselineRows: rowsFor({ split: "dev", passed: false, criteriaPassed: 1 }),
    candidateRows: rowsFor({ split: "dev", passed: true, criteriaPassed: 2 }),
  });
  assert.equal(devOnly.enabled, false);
  assert.match(devOnly.reason, /held-out/);
});

test("dev CLI exports a bundle, builds a proposer prompt and gates evidence", () => {
  const help = spawnSync(process.execPath, [cli, "help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /bundle --results/);
  assert.match(help.stdout, /gate --baseline/);

  const dir = mkdtempSync(join(tmpdir(), "harness-evolution-"));
  const baselinePath = join(dir, "baseline.jsonl");
  const candidatePath = join(dir, "candidate.jsonl");
  const devPath = join(dir, "dev.jsonl");
  const bundlePath = join(dir, "bundle.json");
  const promptPath = join(dir, "prompt.txt");
  const pair = promotedPair();
  writeFileSync(baselinePath, pair.baselineRows.map((row) => JSON.stringify(row)).join("\n"));
  writeFileSync(
    candidatePath,
    pair.candidateRows
      .map((row, index) =>
        JSON.stringify({
          ...row,
          detail: index === 0 ? "Bearer abcdefghijklmnop sk-abcdefghijklmnop" : row.detail,
        }),
      )
      .join("\n"),
  );
  writeFileSync(
    devPath,
    rowsFor({ split: "dev", passed: true, criteriaPassed: 2 })
      .map((row) => JSON.stringify(row))
      .join("\n"),
  );

  const bundleRun = spawnSync(
    process.execPath,
    [
      cli,
      "bundle",
      "--results",
      candidatePath,
      "--out",
      bundlePath,
      "--prompt",
      promptPath,
      "--max-bytes",
      "3000",
      "--benchmark",
      "micro-skill",
      "--executor",
      "pi",
      "--mode",
      "parallel",
      "--k",
      "3",
      "--seed",
      "42",
      "--data-revision",
      "abc123",
      "--deny-pattern",
      "judge_verdict",
    ],
    { encoding: "utf8" },
  );
  assert.equal(bundleRun.status, 0, bundleRun.stderr);
  const bundle = JSON.parse(readFileSync(bundlePath, "utf8"));
  assert.equal(bundle.totals.rows, 5);
  assert.ok(bundle.redactions >= 1);
  assert.deepEqual(bundle.namespace, {
    benchmark: "micro-skill",
    executor: "pi",
    mode: "parallel",
    k: 3,
    seed: 42,
    dataRevision: "abc123",
  });
  assert.doesNotMatch(readFileSync(bundlePath, "utf8"), /sk-abcdefghijklmnop/);
  assert.match(readFileSync(promptPath, "utf8"), /dev-only harness proposer/);

  const leakPath = join(dir, "leak.jsonl");
  const leakOut = join(dir, "leak-bundle.json");
  writeFileSync(
    leakPath,
    `${JSON.stringify({ task: "t", model: "m", arm: "off", rep: 1, detail: "out/RUBRICS.json judge_verdict secret-answer-123" })}\n`,
  );
  const leakRun = spawnSync(
    process.execPath,
    [
      cli,
      "bundle",
      "--results",
      leakPath,
      "--out",
      leakOut,
      "--deny-pattern",
      "judge_verdict",
      "--deny-pattern",
      "answer_key",
    ],
    { encoding: "utf8" },
  );
  assert.equal(leakRun.status, 1);
  assert.match(leakRun.stderr, /denied pattern/i);
  assert.doesNotMatch(leakRun.stderr, /secret-answer-123/);
  const leakPathRun = spawnSync(
    process.execPath,
    [cli, "bundle", "--results", leakPath, "--out", leakOut, "--deny-path", "**/RUBRICS.json"],
    { encoding: "utf8" },
  );
  assert.equal(leakPathRun.status, 1);
  assert.match(leakPathRun.stderr, /denied path/i);
  assert.doesNotMatch(leakPathRun.stderr, /secret-answer-123/);

  const validManifest = join(dir, "valid-proposal.json");
  const invalidManifest = join(dir, "invalid-proposal.json");
  writeFileSync(
    validManifest,
    JSON.stringify({ files: [{ path: "docs/proposal.md", content: "# patch plan" }] }),
  );
  writeFileSync(
    invalidManifest,
    JSON.stringify({
      files: [
        { path: "../outside.ts", content: "x" },
        { path: "packages/pi-sdk-driver/dist/x.js", content: "x" },
      ],
    }),
  );
  const validProposal = spawnSync(
    process.execPath,
    [cli, "validate-proposal", "--manifest", validManifest],
    { encoding: "utf8" },
  );
  assert.equal(validProposal.status, 0, validProposal.stderr);
  assert.equal(JSON.parse(validProposal.stdout).ok, true);
  const invalidProposal = spawnSync(
    process.execPath,
    [cli, "validate-proposal", "--manifest", invalidManifest],
    { encoding: "utf8" },
  );
  assert.equal(invalidProposal.status, 1);
  const invalidOutput = JSON.parse(invalidProposal.stdout);
  assert.equal(invalidOutput.ok, false);
  assert.match(invalidOutput.errors.join(" "), /escapes|denied/);

  const gateRun = spawnSync(
    process.execPath,
    [cli, "gate", "--baseline", baselinePath, "--candidate", candidatePath],
    { encoding: "utf8" },
  );
  assert.equal(gateRun.status, 0, gateRun.stderr);
  assert.equal(JSON.parse(gateRun.stdout).approved, true);

  const devGate = spawnSync(
    process.execPath,
    [cli, "gate", "--baseline", devPath, "--candidate", devPath],
    { encoding: "utf8" },
  );
  assert.equal(devGate.status, 1);
  assert.equal(JSON.parse(devGate.stdout).approved, false);
});

test("CLI gate --record writes the dev-only library only for approved decisions", () => {
  const dir = mkdtempSync(join(tmpdir(), "harness-library-cli-"));
  const baselinePath = join(dir, "baseline.jsonl");
  const candidatePath = join(dir, "candidate.jsonl");
  const devPath = join(dir, "dev.jsonl");
  const libraryDir = join(dir, "library");
  const pair = promotedPair();
  writeFileSync(baselinePath, pair.baselineRows.map((row) => JSON.stringify(row)).join("\n"));
  writeFileSync(candidatePath, pair.candidateRows.map((row) => JSON.stringify(row)).join("\n"));
  writeFileSync(
    devPath,
    rowsFor({ split: "dev", passed: true, criteriaPassed: 2 })
      .map((row) => JSON.stringify(row))
      .join("\n"),
  );
  const args = [
    cli,
    "gate",
    "--baseline",
    baselinePath,
    "--candidate",
    candidatePath,
    "--record",
    "--library-dir",
    libraryDir,
    "--benchmark",
    "micro-skill",
    "--executor",
    "pi",
    "--mode",
    "parallel",
    "--k",
    "3",
    "--seed",
    "42",
    "--data-revision",
    "abc123",
  ];
  const approvedRun = spawnSync(process.execPath, args, { encoding: "utf8" });
  assert.equal(approvedRun.status, 0, approvedRun.stderr);
  const approvedOut = JSON.parse(approvedRun.stdout);
  assert.equal(approvedOut.approved, true);
  assert.equal(approvedOut.library.recorded, true);
  const library = JSON.parse(readFileSync(join(libraryDir, "library.json"), "utf8"));
  assert.equal(library.entries.length, 1);
  assert.equal(library.entries[0].namespace.benchmark, "micro-skill");
  assert.equal(library.entries[0].namespace.k, 3);
  assert.match(readFileSync(join(libraryDir, "INDEX.md"), "utf8"), /micro-skill \/ pi/);

  const repeated = spawnSync(process.execPath, args, { encoding: "utf8" });
  assert.equal(repeated.status, 0, repeated.stderr);
  assert.equal(
    JSON.parse(readFileSync(join(libraryDir, "library.json"), "utf8")).entries.length,
    1,
  );

  const rejected = spawnSync(
    process.execPath,
    [
      cli,
      "gate",
      "--baseline",
      devPath,
      "--candidate",
      devPath,
      "--record",
      "--library-dir",
      libraryDir,
      "--benchmark",
      "micro-skill",
    ],
    { encoding: "utf8" },
  );
  assert.equal(rejected.status, 1);
  const rejectedOut = JSON.parse(rejected.stdout);
  assert.equal(rejectedOut.approved, false);
  assert.equal(rejectedOut.library.recorded, false);
  assert.equal(
    JSON.parse(readFileSync(join(libraryDir, "library.json"), "utf8")).entries.length,
    1,
  );
});
