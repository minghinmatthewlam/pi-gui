/**
 * Dev-only decision library (P3.1): records accepted harness-evolution gate decisions under
 * .artifacts/ (or an explicit --library-dir) with library.json + regenerated INDEX.md.
 * Never imported by the desktop runtime, never stores raw result rows or secrets.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { redactText } from "./bundle.mjs";

export const DEFAULT_LIBRARY_DIR = ".artifacts/agent-eval/harness-evolution";
const NAMESPACE_KEYS = ["benchmark", "executor", "mode", "k", "seed", "dataRevision"];

function cleanNamespace(namespace) {
  const source = namespace && typeof namespace === "object" ? namespace : {};
  const cleaned = {};
  for (const key of NAMESPACE_KEYS) {
    const value = source[key];
    if (typeof value === "number" && Number.isFinite(value)) cleaned[key] = value;
    else if (typeof value === "string" && value.trim())
      cleaned[key] = redactText(value.trim().slice(0, 120)).text;
    else cleaned[key] = "unknown";
  }
  return cleaned;
}

/** Deterministic id from namespace + bundle hash; repeating a decision updates its entry. */
export function libraryEntryId({ namespace, bundleHash }) {
  return createHash("sha256")
    .update(
      JSON.stringify({ namespace: cleanNamespace(namespace), bundleHash: String(bundleHash) }),
    )
    .digest("hex")
    .slice(0, 16);
}

/** Hash of the two input result sets; identifies what the gate actually evaluated. */
export function hashDecisionInputs(baselineRows, candidateRows) {
  return createHash("sha256")
    .update(JSON.stringify({ baseline: baselineRows, candidate: candidateRows }))
    .digest("hex")
    .slice(0, 16);
}

export function loadLibrary(root = DEFAULT_LIBRARY_DIR) {
  const file = join(resolve(root), "library.json");
  if (!existsSync(file)) return { version: 1, entries: [] };
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(
      `library.json is malformed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.entries))
    throw new Error("library.json is malformed: expected { version, entries: [] }");
  return { version: 1, entries: parsed.entries.slice() };
}

function renderIndex(library) {
  const lines = [
    "# Harness evolution library (dev-only)",
    "",
    "Accepted gate decisions only. Generated from library.json; do not treat this as runtime state.",
    "",
  ];
  if (library.entries.length === 0) {
    lines.push("_(empty)_", "");
    return lines.join("\n");
  }
  const grouped = new Map();
  for (const entry of library.entries) {
    const ns = entry.namespace ?? {};
    const key = `${ns.benchmark ?? "unknown"} / ${ns.executor ?? "unknown"}`;
    const list = grouped.get(key) ?? [];
    list.push(entry);
    grouped.set(key, list);
  }
  for (const [group, entries] of [...grouped].sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    lines.push(`## ${group}`, "");
    for (const entry of entries) {
      const metrics = entry.metrics ?? {};
      const cost = entry.cost ?? {};
      lines.push(
        `- \`${entry.id}\` bundle \`${entry.bundleHash}\` — ${entry.metric ?? "pooled"} delta ${metrics.delta ?? "n/a"}, p=${metrics.pValue ?? "n/a"}, cost ratio ${cost.ratio ?? "n/a"}`,
        `  - recorded: ${entry.recordedAt}`,
        `  - namespace: ${JSON.stringify(entry.namespace)}`,
        `  - reason: ${entry.reason}`,
      );
    }
    lines.push("");
  }
  return lines.join("\n");
}

/**
 * Record an approved evolutionGate decision. Rejected gates are never written.
 * Returns { recorded, id?, file?, indexPath? } or { recorded: false, reason }.
 */
export function recordDecision({
  root = DEFAULT_LIBRARY_DIR,
  namespace = {},
  bundleHash,
  gate,
  now,
} = {}) {
  if (!gate || gate.approved !== true)
    return {
      recorded: false,
      reason: "gate not approved; decision library records accepted gates only",
    };
  if (typeof bundleHash !== "string" || !bundleHash)
    throw new Error("recordDecision needs bundleHash.");
  const dir = resolve(root);
  const library = loadLibrary(dir);
  const cleaned = cleanNamespace(namespace);
  const id = libraryEntryId({ namespace: cleaned, bundleHash });
  const decision = gate.decision ?? {};
  const entry = {
    id,
    recordedAt: typeof now === "string" && now ? now : new Date().toISOString(),
    namespace: cleaned,
    bundleHash,
    approved: true,
    metric: typeof decision.metric === "string" ? decision.metric : "unknown",
    reason: redactText(String(gate.reason ?? "")).text.slice(0, 240),
    metrics: {
      pairs: Number(decision.pairs ?? 0),
      positive: Number(decision.positive ?? 0),
      negative: Number(decision.negative ?? 0),
      ties: Number(decision.ties ?? 0),
      delta: Number(decision.delta ?? 0),
      pValue: Number(decision.pValue ?? 1),
      accuracyDelta: Number(decision.accuracyDelta ?? 0),
      pooledDelta: Number(decision.pooledDelta ?? 0),
    },
    cost: gate.cost
      ? {
          baselineMeanCacheWeighted: gate.cost.baselineMeanCacheWeighted ?? null,
          candidateMeanCacheWeighted: gate.cost.candidateMeanCacheWeighted ?? null,
          ratio: Number.isFinite(gate.cost.ratio) ? gate.cost.ratio : null,
          maxRatio: gate.cost.maxRatio ?? null,
        }
      : null,
    threshold: {
      minDelta: decision.minDelta ?? null,
      alpha: decision.alpha ?? null,
      minPairs: decision.minPairs ?? null,
    },
  };
  const existing = library.entries.findIndex((row) => row?.id === id);
  if (existing >= 0) library.entries[existing] = entry;
  else library.entries.push(entry);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "library.json");
  const indexPath = join(dir, "INDEX.md");
  writeFileSync(file, `${JSON.stringify({ version: 1, entries: library.entries }, null, 2)}\n`);
  writeFileSync(indexPath, renderIndex(library));
  return { recorded: true, id, file, indexPath };
}
