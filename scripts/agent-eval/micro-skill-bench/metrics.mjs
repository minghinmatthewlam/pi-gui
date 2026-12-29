/**
 * Pure accounting for micro-skill benchmarks.
 *
 * Cache-weighted tokens are a transparent, configurable cost model, not a billing claim:
 * providers discount cache reads and may charge a premium for cache writes. Raw token totals
 * are always reported next to the weighted number so a reader can re-price the same runs.
 */
export const DEFAULT_CACHE_WEIGHTS = {
  input: 1,
  cacheRead: 0.1,
  cacheWrite: 1.25,
  output: 1,
};

export function summarizeCalls(calls, weights = DEFAULT_CACHE_WEIGHTS) {
  const totals = { calls: calls.length, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  for (const call of calls) {
    totals.input += Number(call.input ?? 0);
    totals.cacheRead += Number(call.cacheRead ?? 0);
    totals.cacheWrite += Number(call.cacheWrite ?? 0);
    totals.output += Number(call.output ?? 0);
  }
  const rawTokens = totals.input + totals.cacheRead + totals.cacheWrite + totals.output;
  const cacheWeightedTokens =
    totals.input * weights.input +
    totals.cacheRead * weights.cacheRead +
    totals.cacheWrite * weights.cacheWrite +
    totals.output * weights.output;
  return { ...totals, rawTokens, cacheWeightedTokens };
}

function mean(values) {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function numeric(row, key) {
  return Number(row?.[key] ?? 0);
}

const round = (value) => Math.round(Number(value) * 100) / 100;
const EPSILON = 1e-12;

/**
 * A grader may decompose a task into rubric criteria; rows without explicit criteria count
 * as one criterion (the all-pass outcome), so old results stay comparable.
 */
export function rowCriteria(row) {
  const totalRaw = numeric(row, "criteriaTotal");
  const total = Number.isFinite(totalRaw) && totalRaw > 0 ? totalRaw : 1;
  const reported = row?.criteriaPassed;
  const passedRaw =
    reported === undefined || reported === null ? (row?.passed ? total : 0) : Number(reported);
  const passed = Number.isFinite(passedRaw) ? Math.min(total, Math.max(0, passedRaw)) : 0;
  return { passed, total };
}

/** Pooled criterion pass rate: passed criteria / total criteria across rows. */
export function summarizeCriteria(rows) {
  let passed = 0;
  let total = 0;
  for (const row of rows) {
    const criteria = rowCriteria(row);
    passed += criteria.passed;
    total += criteria.total;
  }
  return { passed, total, rate: total > 0 ? passed / total : 0 };
}

/** Per-row accuracy (full pass) and pooled criterion fraction. */
export function rowScores(row) {
  const criteria = rowCriteria(row);
  return {
    accuracy: row?.passed ? 1 : 0,
    pooled: criteria.total > 0 ? criteria.passed / criteria.total : 0,
  };
}

export function summarizeRows(rows, weights = DEFAULT_CACHE_WEIGHTS) {
  const byArm = new Map();
  for (const row of rows) {
    const arm = row.arm ?? "unknown";
    const cell = byArm.get(arm) ?? [];
    cell.push(row);
    byArm.set(arm, cell);
  }
  const arms = {};
  for (const [arm, cell] of byArm) {
    const cost = cell.map((row) => {
      const input = numeric(row, "input");
      const cacheRead = numeric(row, "cacheRead");
      const cacheWrite = numeric(row, "cacheWrite");
      const output = numeric(row, "output");
      return {
        rawTokens: numeric(row, "rawTokens") || input + cacheRead + cacheWrite + output,
        cacheWeightedTokens:
          numeric(row, "cacheWeightedTokens") ||
          input * weights.input +
            cacheRead * weights.cacheRead +
            cacheWrite * weights.cacheWrite +
            output * weights.output,
      };
    });
    const criteria = summarizeCriteria(cell);
    arms[arm] = {
      runs: cell.length,
      passed: cell.filter((row) => row.passed).length,
      accuracy: mean(cell.map((row) => (row.passed ? 1 : 0))),
      pooledPassed: criteria.passed,
      pooledTotal: criteria.total,
      pooledRate: criteria.rate,
      calls: mean(cell.map((row) => numeric(row, "calls"))),
      toolCalls: mean(cell.map((row) => numeric(row, "toolCalls"))),
      toolErrors: mean(cell.map((row) => numeric(row, "toolErrors"))),
      rawTokens: mean(cost.map((entry) => entry.rawTokens)),
      cacheWeightedTokens: mean(cost.map((entry) => entry.cacheWeightedTokens)),
      applied: mean(cell.map((row) => numeric(row, "applied"))),
      helped: mean(cell.map((row) => numeric(row, "helped"))),
      notes: mean(cell.map((row) => numeric(row, "notesCount"))),
      noteBytes: mean(cell.map((row) => numeric(row, "notesBytes"))),
      wallMs: mean(cell.map((row) => numeric(row, "wallMs"))),
    };
  }
  return { weights, arms };
}

/**
 * Accumulation accounting for a fixed sequence of steps run per rep. The first step is the
 * price of learning (cold cache, notes may be written); later steps are what the accumulated
 * notes cost or save. Total per-rep cost is the sum across steps, not a per-row mean.
 */
export function summarizeAccumulation(rows, weights = DEFAULT_CACHE_WEIGHTS) {
  const groups = new Map();
  for (const row of rows) {
    const key = `${row.arm ?? "unknown"}|${row.model ?? "unknown"}`;
    const group = groups.get(key) ?? {
      arm: row.arm ?? "unknown",
      model: row.model ?? "unknown",
      rows: [],
    };
    group.rows.push(row);
    groups.set(key, group);
  }
  const summaries = [];
  for (const group of groups.values()) {
    const repIds = [...new Set(group.rows.map((row) => row.rep))];
    const stepIds = [...new Set(group.rows.map((row) => row.stepId))];
    const firstStepId = stepIds[0];
    const costOf = (row) => {
      const input = numeric(row, "input");
      const cacheRead = numeric(row, "cacheRead");
      const cacheWrite = numeric(row, "cacheWrite");
      const output = numeric(row, "output");
      return {
        raw: input + cacheRead + cacheWrite + output,
        weighted:
          input * weights.input +
          cacheRead * weights.cacheRead +
          cacheWrite * weights.cacheWrite +
          output * weights.output,
      };
    };
    const perRep = repIds.map((rep) => {
      const repRows = group.rows.filter((row) => row.rep === rep);
      const ordered = [...repRows].sort(
        (left, right) => stepIds.indexOf(left.stepId) - stepIds.indexOf(right.stepId),
      );
      const first = ordered.find((row) => row.stepId === firstStepId);
      const later = ordered.filter((row) => row.stepId !== firstStepId);
      return {
        rep,
        passed: repRows.every((row) => row.passed),
        totalRaw: repRows.reduce((sum, row) => sum + costOf(row).raw, 0),
        totalWeighted: repRows.reduce((sum, row) => sum + costOf(row).weighted, 0),
        firstRaw: first ? costOf(first).raw : 0,
        firstWeighted: first ? costOf(first).weighted : 0,
        laterRaw: mean(later.map((row) => costOf(row).raw)),
        laterWeighted: mean(later.map((row) => costOf(row).weighted)),
        applied: repRows.reduce((sum, row) => sum + numeric(row, "applied"), 0),
        helped: repRows.reduce((sum, row) => sum + numeric(row, "helped"), 0),
        notes: numeric(ordered[ordered.length - 1], "notesCount"),
        noteBytes: numeric(ordered[ordered.length - 1], "notesBytes"),
      };
    });
    summaries.push({
      arm: group.arm,
      model: group.model,
      reps: repIds.length,
      steps: stepIds,
      accuracy: mean(perRep.map((entry) => (entry.passed ? 1 : 0))),
      ...(() => {
        const criteria = summarizeCriteria(group.rows);
        return {
          pooledPassed: criteria.passed,
          pooledTotal: criteria.total,
          pooledRate: criteria.rate,
        };
      })(),
      totalRawTokens: mean(perRep.map((entry) => entry.totalRaw)),
      totalCacheWeightedTokens: mean(perRep.map((entry) => entry.totalWeighted)),
      firstStepRawTokens: mean(perRep.map((entry) => entry.firstRaw)),
      firstStepCacheWeightedTokens: mean(perRep.map((entry) => entry.firstWeighted)),
      laterStepRawTokens: mean(perRep.map((entry) => entry.laterRaw)),
      laterStepCacheWeightedTokens: mean(perRep.map((entry) => entry.laterWeighted)),
      applied: mean(perRep.map((entry) => entry.applied)),
      helped: mean(perRep.map((entry) => entry.helped)),
      finalNotes: mean(perRep.map((entry) => entry.notes)),
      finalNoteBytes: mean(perRep.map((entry) => entry.noteBytes)),
    });
  }
  const compared = [];
  for (const model of [...new Set(summaries.map((entry) => entry.model))]) {
    const control = summaries.find((entry) => entry.model === model && entry.arm === "control");
    const learn = summaries.find((entry) => entry.model === model && entry.arm === "learn");
    if (!control || !learn) continue;
    compared.push({
      model,
      accuracyDelta: learn.accuracy - control.accuracy,
      pooledDelta: learn.pooledRate - control.pooledRate,
      totalRawDelta: learn.totalRawTokens - control.totalRawTokens,
      totalCacheWeightedDelta: learn.totalCacheWeightedTokens - control.totalCacheWeightedTokens,
      laterRawDelta: learn.laterStepRawTokens - control.laterStepRawTokens,
      laterCacheWeightedDelta:
        learn.laterStepCacheWeightedTokens - control.laterStepCacheWeightedTokens,
      accumulationOverheadRaw: learn.firstStepRawTokens - control.firstStepRawTokens,
      accumulationOverheadCacheWeighted:
        learn.firstStepCacheWeightedTokens - control.firstStepCacheWeightedTokens,
      finalNotesDelta: learn.finalNotes - control.finalNotes,
    });
  }
  return { weights, models: summaries, compared };
}

export function formatAccumulationSummary(summary) {
  const lines = [
    `cache weights: input=${summary.weights.input} cacheRead=${summary.weights.cacheRead} cacheWrite=${summary.weights.cacheWrite} output=${summary.weights.output}`,
    "arm | model | reps | accuracy | pooled | total raw | total cache-weighted | first raw | first weighted | later raw/step | later weighted/step | applied | helped | final notes/bytes",
  ];
  for (const entry of summary.models) {
    lines.push(
      `${entry.arm} | ${entry.model} | ${entry.reps} | ${round(entry.accuracy)} | ${round(entry.pooledRate)} | ${round(entry.totalRawTokens)} | ${round(entry.totalCacheWeightedTokens)} | ${round(entry.firstStepRawTokens)} | ${round(entry.firstStepCacheWeightedTokens)} | ${round(entry.laterStepRawTokens)} | ${round(entry.laterStepCacheWeightedTokens)} | ${round(entry.applied)} | ${round(entry.helped)} | ${round(entry.finalNotes)}/${round(entry.finalNoteBytes)}`,
    );
  }
  for (const delta of summary.compared) {
    lines.push(
      `learn - control (${delta.model}): accuracy ${round(delta.accuracyDelta)}, pooled ${round(delta.pooledDelta)}, total raw ${round(delta.totalRawDelta)}, total weighted ${round(delta.totalCacheWeightedDelta)}, later per-step raw ${round(delta.laterRawDelta)}, later per-step weighted ${round(delta.laterCacheWeightedDelta)}, accumulation overhead raw ${round(delta.accumulationOverheadRaw)}, weighted ${round(delta.accumulationOverheadCacheWeighted)}, notes ${round(delta.finalNotesDelta)}`,
    );
  }
  return lines.join("\n");
}

function pairIdentity(row) {
  if (typeof row?.pairKey === "string" && row.pairKey) return row.pairKey;
  return [row?.model ?? "", row?.task ?? row?.stepId ?? "", row?.stepId ?? "", row?.rep ?? ""].join(
    "|",
  );
}

/**
 * Pair baseline and candidate rows by model + task/step + rep (or explicit pairKey). Rows are
 * averaged within a pair key; keys present on only one side are ignored.
 */
export function pairedScores(baselineRows, candidateRows) {
  const collapse = (rows) => {
    const grouped = new Map();
    for (const row of rows ?? []) {
      const key = pairIdentity(row);
      const scores = rowScores(row);
      const entries = grouped.get(key) ?? [];
      entries.push({ row, scores });
      grouped.set(key, entries);
    }
    const collapsed = new Map();
    for (const [key, entries] of grouped) {
      collapsed.set(key, {
        accuracy: mean(entries.map((entry) => entry.scores.accuracy)),
        pooled: mean(entries.map((entry) => entry.scores.pooled)),
        rawTokens: mean(entries.map((entry) => numeric(entry.row, "rawTokens"))),
        cacheWeightedTokens: mean(
          entries.map((entry) => numeric(entry.row, "cacheWeightedTokens")),
        ),
        applied: mean(entries.map((entry) => numeric(entry.row, "applied"))),
        helped: mean(entries.map((entry) => numeric(entry.row, "helped"))),
      });
    }
    return collapsed;
  };
  const baseline = collapse(baselineRows);
  const candidate = collapse(candidateRows);
  const pairs = [];
  for (const [key, base] of baseline) {
    const cand = candidate.get(key);
    if (!cand) continue;
    pairs.push({
      key,
      baseline: base,
      candidate: cand,
      accuracyDelta: cand.accuracy - base.accuracy,
      pooledDelta: cand.pooled - base.pooled,
      rawDelta: cand.rawTokens - base.rawTokens,
      cacheWeightedDelta: cand.cacheWeightedTokens - base.cacheWeightedTokens,
      appliedDelta: cand.applied - base.applied,
      helpedDelta: cand.helped - base.helped,
    });
  }
  return pairs.sort((left, right) => left.key.localeCompare(right.key));
}

function binomialCoefficient(n, k) {
  const kk = Math.min(k, n - k);
  let result = 1n;
  for (let i = 1; i <= kk; i += 1) result = (result * BigInt(n - kk + i)) / BigInt(i);
  return result;
}

/** One-sided exact sign test: P(X >= positive | X ~ Binomial(positive + negative, 0.5)). */
function signTestPValue(positive, negative) {
  const n = positive + negative;
  if (n === 0) return 1;
  let tail = 0n;
  for (let k = positive; k <= n; k += 1) tail += binomialCoefficient(n, k);
  const scaled = (tail * 1_000_000_000n) / (1n << BigInt(n));
  return Number(scaled) / 1_000_000_000;
}

export const DEFAULT_PROMOTION = { metric: "pooled", minDelta: 0.05, alpha: 0.05, minPairs: 4 };

/**
 * Deterministic acceptance rule for a harness change. Promote only when there are enough
 * paired observations, the mean paired delta reaches minDelta, and a one-sided exact sign
 * test over non-tied pairs is at most alpha. Cost deltas are reported, never silently ignored.
 */
export function promotionDecision(baselineRows, candidateRows, options = {}) {
  const { metric, minDelta, alpha, minPairs } = { ...DEFAULT_PROMOTION, ...options };
  if (!["pooled", "accuracy"].includes(metric))
    throw new Error('metric must be "pooled" or "accuracy".');
  for (const [key, value] of [
    ["minDelta", minDelta],
    ["alpha", alpha],
  ]) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
      throw new Error(`${key} must be a non-negative finite number.`);
  }
  if (!Number.isInteger(minPairs) || minPairs < 1)
    throw new Error("minPairs must be a positive integer.");
  if (alpha > 1) throw new Error("alpha must be at most 1.");
  const pairs = pairedScores(baselineRows, candidateRows);
  const deltaKey = metric === "pooled" ? "pooledDelta" : "accuracyDelta";
  const deltas = pairs.map((pair) => pair[deltaKey]);
  const positive = deltas.filter((value) => value > EPSILON).length;
  const negative = deltas.filter((value) => value < -EPSILON).length;
  const ties = deltas.length - positive - negative;
  const delta = mean(deltas);
  const pValue = signTestPValue(positive, negative);
  let promoted = false;
  let reason;
  if (pairs.length === 0) reason = "no paired observations between baseline and candidate";
  else if (pairs.length < minPairs)
    reason = `need at least ${minPairs} paired observations (have ${pairs.length})`;
  else if (delta < minDelta)
    reason = `${metric} delta ${round(delta)} is below minDelta ${minDelta}`;
  else if (pValue > alpha)
    reason = `sign test p=${pValue} exceeds alpha=${alpha} (${positive} better, ${negative} worse, ${ties} ties)`;
  else {
    promoted = true;
    reason = `${metric} +${round(delta)} with sign-test p=${pValue} <= ${alpha} across ${pairs.length} pairs (${positive} better, ${negative} worse, ${ties} ties)`;
  }
  return {
    promoted,
    reason,
    metric,
    minDelta,
    alpha,
    minPairs,
    pairs: pairs.length,
    positive,
    negative,
    ties,
    baselineRate: mean(pairs.map((pair) => pair.baseline[metric])),
    candidateRate: mean(pairs.map((pair) => pair.candidate[metric])),
    delta,
    pValue,
    accuracyDelta: mean(pairs.map((pair) => pair.accuracyDelta)),
    pooledDelta: mean(pairs.map((pair) => pair.pooledDelta)),
    cost: {
      rawDelta: mean(pairs.map((pair) => pair.rawDelta)),
      cacheWeightedDelta: mean(pairs.map((pair) => pair.cacheWeightedDelta)),
      appliedDelta: mean(pairs.map((pair) => pair.appliedDelta)),
      helpedDelta: mean(pairs.map((pair) => pair.helpedDelta)),
    },
  };
}

export function formatPromotionDecision(decision, labels = {}) {
  const name =
    labels.candidate && labels.baseline
      ? `${labels.candidate} vs ${labels.baseline}`
      : "candidate vs baseline";
  return [
    `promotion ${name}: ${decision.promoted ? "PROMOTED" : "NOT PROMOTED"} - ${decision.reason}`,
    `  rates: baseline ${round(decision.baselineRate)} -> candidate ${round(decision.candidateRate)} (paired mean delta ${round(decision.delta)}, p=${decision.pValue}); accuracy delta ${round(decision.accuracyDelta)}, pooled delta ${round(decision.pooledDelta)}`,
    `  cost delta per pair: raw ${round(decision.cost.rawDelta)}, cache-weighted ${round(decision.cost.cacheWeightedDelta)}, applied ${round(decision.cost.appliedDelta)}, helped ${round(decision.cost.helpedDelta)}`,
  ].join("\n");
}
