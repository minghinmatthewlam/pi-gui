/**
 * Dev-only export of benchmark evidence for human review and an offline proposer agent.
 * Never imported by the desktop runtime. Rows are allowlisted, secrets/home paths redacted,
 * long text truncated, and the serialized bundle is bounded by maxBytes.
 */
import { Buffer } from "node:buffer";
import { selectHarnessRows } from "../status.mjs";

const ROW_FIELDS = [
  "task",
  "stepId",
  "split",
  "model",
  "arm",
  "rep",
  "passed",
  "criteriaPassed",
  "criteriaTotal",
  "rawTokens",
  "cacheWeightedTokens",
  "input",
  "cacheRead",
  "cacheWrite",
  "output",
  "calls",
  "toolCalls",
  "toolErrors",
  "applied",
  "helped",
  "notesCount",
  "notesBytes",
  "wallMs",
  "harness",
  "status",
  "hung",
  "infraError",
  "detail",
  "stdoutTail",
  "toolNames",
  "trace",
];

const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{10,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{16,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi,
  /\b(?:api[_-]?key|password|secret|token)\s*[:=]\s*["']?[^\s"',;]{6,}["']?/gi,
  /([A-Za-z]:\\Users\\)[^\\\s]+/g,
  /\/(?:Users|home)\/[^/\s]+/g,
];

/** Replace secret-like strings and user-specific home paths with a fixed marker. */
export function redactText(value) {
  if (typeof value !== "string" || !value)
    return { text: typeof value === "string" ? value : "", count: 0 };
  let text = value;
  let count = 0;
  for (const pattern of SECRET_PATTERNS) {
    text = text.replace(pattern, (match, prefix) => {
      count += 1;
      if (typeof prefix === "string" && prefix) return `${prefix}<user>`;
      return "[redacted]";
    });
  }
  return { text, count };
}

function patternLabel(pattern) {
  const raw = pattern instanceof RegExp ? pattern.toString() : String(pattern);
  return redactText(raw).text.slice(0, 120);
}

function compileDenyPattern(pattern) {
  if (pattern instanceof RegExp) return new RegExp(pattern.source, pattern.flags.replace(/g/g, ""));
  if (typeof pattern !== "string" || !pattern.trim())
    throw new Error("denyPatterns entries must be non-empty strings or RegExp.");
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(escaped, "i");
}

function globToRegExp(glob) {
  if (typeof glob !== "string" || !glob.trim())
    throw new Error("denyPaths entries must be non-empty glob strings.");
  const normalized = glob.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  let out = "^";
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch === "*") {
      if (normalized[i + 1] === "*") {
        i += 1;
        out += ".*";
      } else out += "[^/]*";
    } else if (ch === "?") out += "[^/]";
    else out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`${out}$`, "i");
}

function pathFragments(value) {
  const normalized = value.replace(/\\/g, "/");
  const fragments = new Set([normalized]);
  for (const token of normalized.split(/\s+/)) {
    const cleaned = token.replace(/^["'`(\[{]+|[)"'`,;:.\]}]+$/g, "");
    if (cleaned) fragments.add(cleaned);
  }
  return fragments;
}

function deniedMatch(value, denyPatterns, denyPaths) {
  for (const pattern of denyPatterns) {
    if (compileDenyPattern(pattern).test(value))
      return { kind: "denied pattern", label: patternLabel(pattern) };
  }
  if (denyPaths.length === 0) return undefined;
  const fragments = pathFragments(value);
  for (const pathPattern of denyPaths) {
    const regex = globToRegExp(pathPattern);
    const basenameOnly = !pathPattern.includes("/") && !pathPattern.includes("\\");
    for (const fragment of fragments) {
      const base = fragment.split("/").pop() ?? fragment;
      if (regex.test(fragment) || (basenameOnly && regex.test(base)))
        return { kind: "denied path", label: patternLabel(pathPattern) };
    }
  }
  return undefined;
}

function scanDenied(value, location, denyPatterns, denyPaths) {
  if (typeof value === "string") {
    const match = deniedMatch(value, denyPatterns, denyPaths);
    if (match)
      throw new Error(
        `bundle rejected: ${match.kind} "${match.label}" matched in ${location}; remove or rename the evidence before exporting.`,
      );
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) =>
      scanDenied(entry, `${location}[${index}]`, denyPatterns, denyPaths),
    );
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, entry] of Object.entries(value)) {
    scanDenied(key, `${location}.${key} (key)`, denyPatterns, denyPaths);
    scanDenied(entry, `${location}.${key}`, denyPatterns, denyPaths);
  }
}

function namespaceValue(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) return redactText(value.trim().slice(0, 120)).text;
  return "unknown";
}

function namespaceMetadata(options, rows) {
  const source =
    options.namespace && typeof options.namespace === "object" ? options.namespace : {};
  const merged = { ...source };
  for (const key of ["benchmark", "executor", "mode", "k", "seed", "dataRevision"])
    if (options[key] !== undefined && merged[key] === undefined) merged[key] = options[key];
  return {
    benchmark: namespaceValue(merged.benchmark),
    executor: namespaceValue(merged.executor),
    mode: namespaceValue(merged.mode),
    k: namespaceValue(merged.k),
    seed: namespaceValue(merged.seed),
    dataRevision: namespaceValue(merged.dataRevision),
  };
}

function meanValue(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

function contrastKey(row) {
  return [
    row.model ?? "",
    row.task ?? row.stepId ?? "",
    row.stepId ?? "",
    row.rep ?? "",
    row.harness ?? "",
  ].join("|");
}

function clipDetail(value, limit) {
  if (typeof value !== "string" || !value) return undefined;
  return value.length <= limit ? value : `${value.slice(0, Math.max(0, limit - 1))}…`;
}

function buildContrasts(rows, detailLimit) {
  const grouped = new Map();
  for (const row of rows) {
    const key = contrastKey(row);
    const byArm = grouped.get(key) ?? new Map();
    const arm = String(row.arm ?? "unknown");
    const list = byArm.get(arm) ?? [];
    list.push(row);
    byArm.set(arm, list);
    grouped.set(key, byArm);
  }
  const pairs = [];
  const summary = {
    compared: 0,
    improved: 0,
    regressed: 0,
    ties: 0,
    failedToPassed: 0,
    passedToFailed: 0,
  };
  const aggregate = (list) => {
    const details = [
      ...new Set(
        list.map((row) => row.detail).filter((value) => typeof value === "string" && value),
      ),
    ];
    const scored = list.map((row) => {
      const criteria = criteriaOf(row);
      return {
        passed: row.passed ? 1 : 0,
        pooled: criteria.total > 0 ? criteria.passed / criteria.total : 0,
        rawTokens: number(row.rawTokens ?? row.tokens),
        cacheWeightedTokens: number(row.cacheWeightedTokens),
        applied: number(row.applied),
        helped: number(row.helped),
      };
    });
    const mean = (key) => meanValue(scored.map((entry) => entry[key]));
    return {
      passed: mean("passed"),
      pooled: mean("pooled"),
      rawTokens: mean("rawTokens"),
      cacheWeightedTokens: mean("cacheWeightedTokens"),
      applied: mean("applied"),
      helped: mean("helped"),
      detail: details[0],
    };
  };
  for (const [key, byArm] of grouped) {
    const arms = [...byArm.keys()].sort();
    if (arms.length < 2) continue;
    const baselineArm =
      arms.find((arm) => ["off", "control", "base"].includes(arm.toLowerCase())) ?? arms[0];
    for (const candidateArm of arms.filter((arm) => arm !== baselineArm)) {
      const baseRows = byArm.get(baselineArm) ?? [];
      const candRows = byArm.get(candidateArm) ?? [];
      if (baseRows.length === 0 || candRows.length === 0) continue;
      const base = aggregate(baseRows);
      const cand = aggregate(candRows);
      summary.compared += 1;
      const pooledDelta = cand.pooled - base.pooled;
      if (pooledDelta > 1e-12) summary.improved += 1;
      else if (pooledDelta < -1e-12) summary.regressed += 1;
      else summary.ties += 1;
      if (base.passed === 0 && cand.passed === 1) summary.failedToPassed += 1;
      if (base.passed === 1 && cand.passed === 0) summary.passedToFailed += 1;
      const item = {
        key,
        baselineArm,
        candidateArm,
        baseline: {
          passed: base.passed,
          pooled: base.pooled,
          rawTokens: base.rawTokens,
          cacheWeightedTokens: base.cacheWeightedTokens,
          applied: base.applied,
          helped: base.helped,
        },
        candidate: {
          passed: cand.passed,
          pooled: cand.pooled,
          rawTokens: cand.rawTokens,
          cacheWeightedTokens: cand.cacheWeightedTokens,
          applied: cand.applied,
          helped: cand.helped,
        },
        delta: {
          accuracy: cand.passed - base.passed,
          pooled: pooledDelta,
          rawTokens: cand.rawTokens - base.rawTokens,
          cacheWeightedTokens: cand.cacheWeightedTokens - base.cacheWeightedTokens,
          applied: cand.applied - base.applied,
          helped: cand.helped - base.helped,
        },
      };
      const before = clipDetail(base.detail, Math.min(detailLimit, 160));
      const after = clipDetail(cand.detail, Math.min(detailLimit, 160));
      if (before !== after && (before || after)) item.detail = { before, after };
      pairs.push(item);
    }
  }
  pairs.sort((left, right) => left.key.localeCompare(right.key));
  return { summary, items: pairs };
}

function boundedText(value, limit, state) {
  if (value === undefined || value === null) return undefined;
  const raw = typeof value === "string" ? value : JSON.stringify(value);
  if (raw === undefined) return undefined;
  const redacted = redactText(raw);
  state.redactions += redacted.count;
  if (redacted.text.length <= limit) return redacted.text;
  state.truncated += 1;
  return `${redacted.text.slice(0, Math.max(0, limit - 24))}… [truncated ${redacted.text.length} chars]`;
}

function number(value) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function criteriaOf(row) {
  const total = number(row.criteriaTotal) > 0 ? number(row.criteriaTotal) : 1;
  const passed = Math.min(
    total,
    Math.max(0, number(row.criteriaPassed ?? (row.passed ? total : 0))),
  );
  return { passed, total };
}

function compactRow(row, detailLimit, state) {
  const compact = {};
  for (const field of ROW_FIELDS) {
    if (!(field in row) || row[field] === undefined) continue;
    if (field === "detail" || field === "stdoutTail") {
      const text = boundedText(row[field], detailLimit, state);
      if (text !== undefined) compact[field] = text;
    } else if (field === "trace") {
      if (Array.isArray(row.trace)) {
        compact.trace = row.trace
          .slice(0, 12)
          .map((entry) => boundedText(entry, detailLimit, state));
      } else {
        compact.trace = boundedText(row.trace, detailLimit, state);
      }
    } else if (field === "toolNames" && Array.isArray(row.toolNames)) {
      compact.toolNames = row.toolNames.slice(0, 24).map((name) => String(name).slice(0, 80));
    } else {
      compact[field] = row[field];
    }
  }
  return compact;
}

function summarize(rows) {
  const totals = {
    rows: rows.length,
    passed: 0,
    criteriaPassed: 0,
    criteriaTotal: 0,
    pooledRate: 0,
    accuracy: 0,
    rawTokens: 0,
    cacheWeightedTokens: 0,
    applied: 0,
    helped: 0,
  };
  for (const row of rows) {
    if (row.passed) totals.passed += 1;
    const criteria = criteriaOf(row);
    totals.criteriaPassed += criteria.passed;
    totals.criteriaTotal += criteria.total;
    totals.rawTokens += number(row.rawTokens ?? row.tokens);
    totals.cacheWeightedTokens += number(row.cacheWeightedTokens);
    totals.applied += number(row.applied);
    totals.helped += number(row.helped);
  }
  totals.accuracy = rows.length > 0 ? totals.passed / rows.length : 0;
  totals.pooledRate = totals.criteriaTotal > 0 ? totals.criteriaPassed / totals.criteriaTotal : 0;
  return totals;
}

/**
 * Build a compact bundle: allowlisted fields, bounded strings, redacted secrets, and a
 * serialized UTF-8 size not above maxBytes. When trimming is needed, traces/output/detail
 * are dropped first, then trailing rows are omitted and counted.
 */
export function buildEvalBundle(rows, options = {}) {
  if (!Array.isArray(rows) || rows.length === 0)
    throw new Error("bundle requires at least one result row.");
  const maxBytes = options.maxBytes ?? 65_536;
  const detailLimit = options.detailChars ?? 400;
  const maxContrastItems = options.maxContrastItems ?? 24;
  if (!Number.isInteger(maxBytes) || maxBytes < 256)
    throw new Error("maxBytes must be an integer of at least 256.");
  if (!Number.isInteger(detailLimit) || detailLimit < 32)
    throw new Error("detailChars must be an integer of at least 32.");
  if (!Number.isInteger(maxContrastItems) || maxContrastItems < 0)
    throw new Error("maxContrastItems must be a non-negative integer.");
  const denyPatterns = options.denyPatterns ?? [];
  const denyPaths = options.denyPaths ?? [];
  if (!Array.isArray(denyPatterns) || !Array.isArray(denyPaths))
    throw new Error("denyPatterns and denyPaths must be arrays.");
  for (const pattern of denyPatterns) compileDenyPattern(pattern);
  for (const pattern of denyPaths) globToRegExp(pattern);
  const selection = selectHarnessRows(rows, options.harness ?? "latest");
  const selectedRows = selection.rows;
  const state = { redactions: 0, truncated: 0 };
  const compactRows = [];
  for (const row of selectedRows) {
    if (!row || typeof row !== "object") continue;
    compactRows.push(compactRow(row, detailLimit, state));
  }
  const contrasts = buildContrasts(compactRows, detailLimit);
  contrasts.omitted = 0;
  contrasts.trimmed = false;
  if (contrasts.items.length > maxContrastItems) {
    contrasts.omitted = contrasts.items.length - maxContrastItems;
    contrasts.items = contrasts.items.slice(0, maxContrastItems);
    contrasts.trimmed = true;
  }
  const bundle = {
    version: 1,
    generatedAt: options.now ?? new Date().toISOString(),
    namespace: namespaceMetadata(options, selectedRows),
    harnessVersion:
      typeof options.harnessVersion === "string"
        ? options.harnessVersion
        : selection.harness || "unknown",
    harnessSelection: {
      mode: selection.mode,
      harness: selection.harness,
      harnesses: selection.harnesses.slice(0, 8),
      omittedRows: selection.omitted,
    },
    models: [...new Set(selectedRows.map((row) => row.model).filter(Boolean))],
    arms: [...new Set(selectedRows.map((row) => row.arm).filter(Boolean))],
    splits: selectedRows.reduce((counts, row) => {
      const split = row.split ?? "unknown";
      counts[split] = (counts[split] ?? 0) + 1;
      return counts;
    }, {}),
    totals: summarize(selectedRows),
    rows: compactRows,
    contrasts,
    redactions: 0,
    truncated: 0,
    omittedRows: 0,
    trimmed: false,
  };
  scanDenied(bundle.rows, "rows", denyPatterns, denyPaths);
  scanDenied(bundle.contrasts, "contrasts", denyPatterns, denyPaths);
  scanDenied(bundle.namespace, "namespace", denyPatterns, denyPaths);
  scanDenied(bundle.harnessSelection, "harnessSelection", denyPatterns, denyPaths);
  const size = () => Buffer.byteLength(JSON.stringify(bundle), "utf8");
  for (const field of ["trace", "stdoutTail", "detail"]) {
    if (size() <= maxBytes) break;
    for (const row of bundle.rows) delete row[field];
    bundle.trimmed = true;
  }
  if (size() > maxBytes && bundle.contrasts.items.length > 0) {
    for (const item of bundle.contrasts.items) delete item.detail;
    bundle.trimmed = true;
  }
  while (size() > maxBytes && bundle.contrasts.items.length > 0) {
    bundle.contrasts.items.pop();
    bundle.contrasts.omitted += 1;
    bundle.contrasts.trimmed = true;
    bundle.trimmed = true;
  }
  while (size() > maxBytes && bundle.rows.length > 1) {
    bundle.rows.pop();
    bundle.omittedRows += 1;
    bundle.trimmed = true;
  }
  bundle.redactions = state.redactions;
  bundle.truncated = state.truncated;
  if (size() > maxBytes)
    throw new Error(
      `bundle header exceeds maxBytes ${maxBytes}; increase --max-bytes or reduce input.`,
    );
  return bundle;
}

/** Bounded prompt for an offline proposer agent; run it outside user sessions. */
export function proposerPrompt(bundle, options = {}) {
  if (!bundle || typeof bundle !== "object") throw new Error("proposerPrompt needs a bundle.");
  const maxChars = options.maxChars ?? 120_000;
  if (!Number.isInteger(maxChars) || maxChars < 2000)
    throw new Error("maxChars must be an integer of at least 2000.");
  const json = JSON.stringify(bundle);
  const embedded =
    json.length <= maxChars - 1200 ? json : `${json.slice(0, maxChars - 1300)}… [truncated]`;
  return [
    "You are a dev-only harness proposer. You are not running inside a user session and must not edit runtime state.",
    "Input: a compact, redacted benchmark bundle with task outcomes, pooled criterion rates, tool/error counts, token cost and bounded details.",
    "Propose a small, reviewable patch to the harness (code gates, tool schemas, deterministic checks or prompt text).",
    "Prefer code/schema/deterministic gates over growing the system prompt. Do not propose model weight changes.",
    "Evaluate with dev + held-out splits, at least 3 reps and at least 2 models/profiles; a prompt change is general only if it promotes across profiles.",
    "Report expected effects and full cost (raw + cache-weighted tokens); a human reviews and commits the patch offline.",
    "Return: rationale, exact files/functions to change, risks, and the verification commands to run.",
    "",
    "Bundle:",
    embedded,
  ].join("\n");
}
