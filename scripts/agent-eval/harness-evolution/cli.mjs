#!/usr/bin/env node
/**
 * Dev-only CLI for the offline harness-evolution loop:
 *   node scripts/agent-eval/harness-evolution/cli.mjs bundle --results <results.jsonl> --out <bundle.json>
 *   node scripts/agent-eval/harness-evolution/cli.mjs gate --baseline <base.jsonl> --candidate <cand.jsonl>
 *   node scripts/agent-eval/harness-evolution/cli.mjs prompt-gate --profiles <profiles.json>
 *   node scripts/agent-eval/harness-evolution/cli.mjs decomposition-gate --baseline <base.jsonl> --candidate <cand.jsonl>
 *   node scripts/agent-eval/harness-evolution/cli.mjs validate-proposal --manifest <proposal.json>
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildEvalBundle, proposerPrompt } from "./bundle.mjs";
import { crossModelPromptGate, decompositionGate, evolutionGate } from "./gates.mjs";
import { DEFAULT_LIBRARY_DIR, hashDecisionInputs, recordDecision } from "./library.mjs";
import { defaultPatchSurface, validateProposal } from "./surface.mjs";

const USAGE = `Usage (dev-only, runs outside user sessions):
  cli.mjs bundle --results <results.jsonl> --out <bundle.json> [--max-bytes N] [--detail-chars N] [--max-contrast-items N] [--harness <hash|latest|all>] [--prompt <file>] [--deny-pattern S ...] [--deny-path G ...] [--benchmark S] [--executor S] [--mode S] [--k N] [--seed N] [--data-revision S]
  cli.mjs gate --baseline <base.jsonl> --candidate <candidate.jsonl> [--min-reps N] [--min-delta N] [--alpha N] [--min-pairs N] [--max-cost-ratio N] [--allow-dev] [--record] [--library-dir <dir>] [--benchmark S] [--executor S] [--mode S] [--k N] [--seed N] [--data-revision S]
  cli.mjs prompt-gate --profiles <profiles.json> [--min-models N] [--min-reps N] [--min-delta N] [--alpha N] [--allow-dev]
  cli.mjs decomposition-gate --baseline <base.jsonl> --candidate <candidate.jsonl> [--max-overhead N] [--min-reps N] [--min-delta N] [--alpha N] [--allow-dev]
  cli.mjs validate-proposal --manifest <proposal.json> [--allow G ...] [--deny G ...] [--max-files N] [--max-file-bytes N] [--max-total-bytes N]
  cli.mjs help
A harness rule is promoted only after held-out runs, >=3 reps and a significant paired delta;
full cost (raw + cache-weighted tokens) is always reported. Bundle export refuses denied
rubric/verdict patterns and paths before writing and selects one harness version by default
(latest, explicit hash, or all). Approved gates can be recorded in the dev-only decision library
with --record (library.json + INDEX.md, no raw rows).`;

const REPEATABLE = new Set(["deny-pattern", "deny-path", "allow", "deny"]);

function parseArgs(argv) {
  const [command = "help", ...rest] = argv;
  const options = {};
  for (let index = 0; index < rest.length; index += 1) {
    const raw = rest[index];
    if (!raw?.startsWith("--")) continue;
    const key = raw.slice(2);
    if (key === "allow-dev") {
      options.allowDev = true;
      continue;
    }
    if (key === "record") {
      options.record = true;
      continue;
    }
    const next = rest[index + 1];
    const hasValue = next !== undefined && !next.startsWith("--");
    const value = hasValue ? next : "1";
    if (hasValue) index += 1;
    if (REPEATABLE.has(key)) {
      options[key] = [...(options[key] ?? []), value === "1" && !hasValue ? "" : value];
    } else options[key] = value;
  }
  return { command, options };
}

function readRows(path) {
  if (!path) throw new Error("missing --baseline/--candidate/--results path");
  return readFileSync(resolve(path), "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
}

function numberOption(options, key) {
  if (options[key] === undefined) return undefined;
  const value = Number(options[key]);
  if (!Number.isFinite(value)) throw new Error(`--${key} must be a finite number`);
  return value;
}

function gateOptions(options) {
  const result = { requireHeldout: options.allowDev !== true };
  const minReps = numberOption(options, "min-reps");
  const minDelta = numberOption(options, "min-delta");
  const alpha = numberOption(options, "alpha");
  const minPairs = numberOption(options, "min-pairs");
  const maxCostRatio = numberOption(options, "max-cost-ratio");
  if (minReps !== undefined) result.minReps = minReps;
  if (minDelta !== undefined) result.minDelta = minDelta;
  if (alpha !== undefined) result.alpha = alpha;
  if (minPairs !== undefined) result.minPairs = minPairs;
  if (maxCostRatio !== undefined) result.maxCacheWeightedCostRatio = maxCostRatio;
  return result;
}

function printJson(value) {
  console.log(JSON.stringify(value, null, 2));
}

function namespaceFromOptions(options) {
  const namespace = {};
  if (options.benchmark !== undefined) namespace.benchmark = options.benchmark;
  if (options.executor !== undefined) namespace.executor = options.executor;
  if (options.mode !== undefined) namespace.mode = options.mode;
  if (options.k !== undefined) namespace.k = numberOption(options, "k");
  if (options.seed !== undefined) namespace.seed = numberOption(options, "seed");
  if (options["data-revision"] !== undefined) namespace.dataRevision = options["data-revision"];
  return namespace;
}

function fail(message) {
  console.error(`error: ${message}`);
  process.exitCode = 1;
}

function main() {
  const { command, options } = parseArgs(process.argv.slice(2));
  if (command === "help" || command === "--help" || command === "-h") {
    console.log(USAGE);
    return;
  }
  if (command === "bundle") {
    const rows = readRows(options.results);
    const maxBytes = numberOption(options, "max-bytes");
    const detailChars = numberOption(options, "detail-chars");
    const maxContrastItems = numberOption(options, "max-contrast-items");
    const bundle = buildEvalBundle(rows, {
      ...(maxBytes !== undefined ? { maxBytes } : {}),
      ...(detailChars !== undefined ? { detailChars } : {}),
      ...(maxContrastItems !== undefined ? { maxContrastItems } : {}),
      ...(options.harness !== undefined ? { harness: options.harness } : {}),
      denyPatterns: options["deny-pattern"] ?? [],
      denyPaths: options["deny-path"] ?? [],
      namespace: namespaceFromOptions(options),
    });
    if (!options.out) return fail("bundle needs --out <bundle.json>");
    writeFileSync(resolve(options.out), JSON.stringify(bundle));
    if (options.prompt) writeFileSync(resolve(options.prompt), proposerPrompt(bundle));
    console.log(
      `bundle written to ${options.out}: rows=${bundle.rows.length} omitted=${bundle.omittedRows} harnessOmitted=${bundle.harnessSelection.omittedRows} harness=${bundle.harnessVersion} redactions=${bundle.redactions} trimmed=${bundle.trimmed}`,
    );
    return;
  }
  if (command === "validate-proposal") {
    if (!options.manifest) return fail("validate-proposal needs --manifest <proposal.json>");
    const proposal = JSON.parse(readFileSync(resolve(options.manifest), "utf8"));
    const maxFiles = numberOption(options, "max-files");
    const maxFileBytes = numberOption(options, "max-file-bytes");
    const maxTotalBytes = numberOption(options, "max-total-bytes");
    const surface = defaultPatchSurface({
      ...(options.allow ? { allowPaths: options.allow } : {}),
      ...(options.deny ? { denyPaths: options.deny } : {}),
      ...(maxFiles !== undefined ? { maxFiles } : {}),
      ...(maxFileBytes !== undefined ? { maxFileBytes } : {}),
      ...(maxTotalBytes !== undefined ? { maxTotalBytes } : {}),
    });
    const result = validateProposal(proposal, surface);
    printJson(result);
    if (!result.ok) process.exitCode = 1;
    return;
  }
  if (command === "gate") {
    const baselineRows = readRows(options.baseline);
    const candidateRows = readRows(options.candidate);
    const result = evolutionGate({
      ...gateOptions(options),
      baselineRows,
      candidateRows,
    });
    if (options.record) {
      result.library = recordDecision({
        root: options["library-dir"] ?? DEFAULT_LIBRARY_DIR,
        namespace: namespaceFromOptions(options),
        bundleHash: hashDecisionInputs(baselineRows, candidateRows),
        gate: result,
      });
    }
    printJson(result);
    if (!result.approved) process.exitCode = 1;
    return;
  }
  if (command === "prompt-gate") {
    if (!options.profiles) return fail("prompt-gate needs --profiles <profiles.json>");
    const profiles = JSON.parse(readFileSync(resolve(options.profiles), "utf8"));
    const minModels = numberOption(options, "min-models");
    const result = crossModelPromptGate(profiles, {
      ...gateOptions(options),
      ...(minModels !== undefined ? { minModels } : {}),
    });
    printJson(result);
    if (!result.approved) process.exitCode = 1;
    return;
  }
  if (command === "decomposition-gate") {
    const maxOverhead = numberOption(options, "max-overhead");
    const result = decompositionGate({
      ...gateOptions(options),
      ...(maxOverhead !== undefined ? { maxCacheWeightedOverhead: maxOverhead } : {}),
      baselineRows: readRows(options.baseline),
      candidateRows: readRows(options.candidate),
    });
    printJson(result);
    if (!result.enabled) process.exitCode = 1;
    return;
  }
  fail(`unknown command "${command}"\n${USAGE}`);
}

try {
  main();
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
