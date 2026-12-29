# Harness evolution (dev-only)

Offline loop for improving the agent harness without runtime self-editing, extra model calls in
user sessions, or model-weight changes. Everything here is a developer tool; the desktop runtime
never imports it.

## Loop

1. Run the benchmark (`scripts/agent-eval/micro-skill-bench/`) on `--split all` or
   `--split dev|heldout` with `--reps 3` and at least two models/profiles.
2. Export a compact, redacted bundle and optional proposer prompt:

   ```powershell
   node scripts/agent-eval/harness-evolution/cli.mjs bundle `
     --results .artifacts/agent-eval/micro-skill-bench/results.jsonl `
     --out .artifacts/agent-eval/harness-evolution/bundle.json `
     --prompt .artifacts/agent-eval/harness-evolution/proposer-prompt.txt `
     --benchmark micro-skill --executor pi --mode parallel --k 3 --seed 42 `
     --data-revision <dataset-or-checkout-revision> `
     --deny-pattern judge_verdict --deny-path "**/RUBRICS.json"
   ```

   Bundle rows are allowlisted, secrets and home paths are redacted, long details/traces are
   truncated, and the serialized UTF-8 bundle never exceeds `--max-bytes` (default 65536);
   trailing rows are omitted and counted in `omittedRows` when needed.

   - **Harness selection.** Append-ordered results default to the latest harness
     (`harnessSelection.mode="latest"`, `harnessSelection.omittedRows` counts older-harness
     rows). Use `--harness <hash>` to pick one explicit version or `--harness all` to keep
     several; contrasts include the harness in their pair key, so different harness versions
     are never averaged into one contrast. `runner.mjs` and `ab-cost.mjs` summaries also use
     the latest harness and report how many older-harness rows were ignored.

   - **Deny patterns and paths (leak tripwire).** `bundle` accepts repeatable
     `--deny-pattern` (literal, case-insensitive substring, or RegExp in the library API) and
     `--deny-path` (glob; a bare filename also matches its basename). Before writing anything it
     scans compacted row fields, contrast details, namespace values and keys; a match aborts with
     a non-zero exit code and an error naming only the row/field and the pattern, never the
     matched value. Defaults are empty so each benchmark can pass its own rubric/answer-key and
     grader-verdict markers; do not export evidence that contains them.
   - **Contrasts.** `bundle.contrasts` compares arms on the same `model|task/step|rep` key
     (baseline preferred from `off`/`control`/`base`, otherwise the first sorted arm): per-item
     accuracy/pooled/token/applied/helped deltas, changed bounded redacted `detail.before/after`,
     and a summary with `compared`, `improved`, `regressed`, `ties`, `failedToPassed`,
     `passedToFailed`, `omitted` and `trimmed`. Contrast items are capped by
     `--max-contrast-items` (default 24) and shrink under `--max-bytes` before rows are omitted.
   - **Namespace and provenance.** Explicit `--benchmark`, `--executor`, `--mode`, `--k`,
     `--seed` and `--data-revision` (or `options.namespace`) are recorded under `bundle.namespace`;
     omitted values stay `unknown` instead of being invented. Report the same identifiers, model
     ids and split with your results so runs stay comparable.

3. A proposer agent (outside user sessions) or a human reads the bundle/prompt and proposes a
   small harness patch. A human reviews and commits it; nothing auto-edits runtime state.
4. Validate a proposed patch manifest before running the gate:

   ```powershell
   node scripts/agent-eval/harness-evolution/cli.mjs validate-proposal `
     --manifest .artifacts/agent-eval/harness-evolution/proposal.json
   ```

   `surface.mjs` normalises relative paths (rejects `..`, absolute paths, NUL), enforces an
   allow/deny surface, per-file and total byte caps, parses `.json` content and rejects
   secret-like content. The default PIGUI surface allows driver src/test, `scripts/agent-eval/**`
   and `docs/**`; it denies `dist`, `node_modules`, lockfiles, `.env*`, `.pi`, keys and similar.
   Override with repeatable `--allow`/`--deny` and `--max-files`/`--max-file-bytes`/
   `--max-total-bytes`. This is a deterministic lint on the manifest, not a sandbox or a
   replacement for review and CI.

5. Re-run baseline and candidate with held-out tasks, `--reps 3`, on the same models, then gate:

   ```powershell
   node scripts/agent-eval/harness-evolution/cli.mjs gate `
     --baseline base.jsonl --candidate candidate.jsonl
   ```

   `evolutionGate` requires held-out rows, at least 3 reps per model/task, a shared model, a
   complete matrix without duplicate `model|task|arm|rep` keys or missing/mismatched cells (all
   model/task/rep cells present on both sides with the same arm row count), `promotionDecision`
   (pooled criterion rate, `minDelta 0.05`, exact sign-test `alpha 0.05`, `minPairs 4`) and a
   bounded full-cost increase (`maxCacheWeightedCostRatio 0.5` by default). Missing
   `cacheWeightedTokens` fails the full-cost accounting check. The result always carries
   `coverage` (`expectedCells`, `baselineCells`, `candidateCells`, `duplicates`, `missing`,
   `armMismatches`). Exit code 0 means approved; JSON reports paired deltas and raw/cache-weighted
   token cost. Add `--record --library-dir <dir>` plus the namespace flags to store an approved
   decision in the dev-only library.

6. Prompt changes go through the cross-model gate (`crossModelPromptGate` /
   `cli.mjs prompt-gate --profiles <profiles.json>`): at least 2 distinct models/profiles must
   each pass the held-out gate for a general improvement; promotions on a subset are reported
   as `modelSpecific` and are not approved as general.
7. Decomposition stays off by default. `decompositionGate` (also `cli.mjs decomposition-gate`)
   returns `enabled: true` only for an explicit opt-in experiment after the held-out gate passes
   and cache-weighted overhead stays within `maxCacheWeightedOverhead` (0.5 by default); full
   cost on every row is mandatory.

## Dev-only decision library (P3)

`cli.mjs gate ... --record [--library-dir <dir>]` records **approved** gate decisions under
`.artifacts/agent-eval/harness-evolution/` (or the given directory): `library.json` holds the
entry (deterministic id from namespace + input hash, namespace, bundle hash, metric, paired
statistics, cost, thresholds, redacted reason) and `INDEX.md` is regenerated grouped by
benchmark/executor. Repeating the same namespace + input hash updates the existing entry;
rejected gates are never written; namespace and reason are redacted and no raw result rows or
secrets are stored. This is a dev-only history for review, not a runtime memory store (runtime
notes remain `project-notes`/`lesson-facts`/`recipe-facts`).

## Why deny-patterns and provenance matter

Dev evidence can contain benchmark rubrics, grader verdicts or private paths. Keep them out of
proposer context with `--deny-pattern`/`--deny-path`, keep redaction on, and fix the selected
models, split, run mode and dataset/checkout revision in `bundle.namespace` and your report.
Benchmark executors may have unrestricted network access; block rubric/answer hosts at the
network level when a benchmark is public, and treat any bundle as potentially sensitive even
after redaction.

## Library API

- `bundle.mjs`: `redactText`, `buildEvalBundle`, `proposerPrompt`.
- `gates.mjs`: `evidenceViolations`, `evolutionGate`, `crossModelPromptGate`, `decompositionGate`.
- `surface.mjs`: `normalizeRelPath`, `createSurface`, `defaultPatchSurface`, `validateProposal`.
- `library.mjs`: `loadLibrary`, `recordDecision`, `libraryEntryId`, `hashDecisionInputs`.
- Unit and CLI tests: `node --test scripts/agent-eval/harness-evolution/evolution.test.mjs`.
