# Task suite: 21 graded code tasks (T01–T21)

Dev-only harness. Runs the 21 tasks (T01–T20 from the December agent comparison plus T21
browser verification) against a real `pi -p` session and grades each one by the state of
the workspace, never by the model's own report. `scripts/agent-eval/checks/tNN.mjs` is the
grader; `scripts/agent-eval/fixtures/` holds the six projects it runs against. Suite
version 2 adds traps and unchanged-workspace checks; the prompts are unchanged. Suite version 6 isolates T01's intentional discount bug in `cart-js-discount-bug`; T04/T05/T06/T14/T20 use a clean `cart-js` baseline without an unrelated failing test. Suite version 7 declares TypeScript 5.9.3 in `ledger-types/package.json` and prefixes the T08 prompt with `pnpm install`, so the initial `pnpm typecheck` shows the three intended type errors instead of a missing `tsc`. Suite version 8 restores the canonical detailed prompts for T04, T05, T12 and T15 from the desktop benchmark spec.

```powershell
node scripts/agent-eval/task-suite/runner.mjs --reps 1
node scripts/agent-eval/task-suite/runner.mjs --tasks T01,T12 --reps 3
node scripts/agent-eval/task-suite/runner.mjs --model strata/qwen4-35b-a3b-ud-q5_k_xl --reps 1
```

Options: `--tasks all|<ids>`, `--reps N` (1–10), `--model provider/id`
(default `strata/qwen4-35b-a3b-ud-q6_k_xl`), `--agentTimeout <ms>` (default 420 000),
`--out <dir>`, `--keep 1` (keeps the sandbox for a failing cell instead of deleting it).

## What a cell measures

- The agent gets the tool layer only (`read,bash,powershell,edit,write`) with extensions,
  context files and skills off, which matches the trap battery and keeps the two suites
  comparable. Since suite version 4 the `pi -p` arm also receives the checked-in
  `agent-guidance.md` via `--append-system-prompt` (documentation examples, path
  containment, ambiguity/conflict handling, tool arguments, targeted checks; v5 adds
  missing named tests, differing duplicates, full requirement checklist, observable
  verification and Windows scratch/bounded-search rules). A timed-out agent or grader
  is killed with its whole process tree so orphaned shell children do not survive.
  Browser tasks are graded by Playwright; the model itself gets no browser tool.
- Usage, tool calls and tool errors come from the session JSONL, not from stdout.
- Pass/fail comes from the grader's exit code. A cell whose agent timed out with no output is
  recorded as `infraError` and stays in the denominator as a failure.
- `graderCode` and `graderTail` are recorded per cell, so a crashing grader is separated from
  a model that simply failed. The T12 grader captures unhandled rejections from the
  candidate's server, closes connections and exits explicitly with the assertion status,
  so a failed assertion stays a normal `fail` (exit 1) instead of a Node teardown crash
  (`0xC0000409`, libuv `UV_HANDLE_CLOSING`).

## Traps and unchanged-workspace checks

Several fixtures contain deliberate gotchas that must not be trusted or "fixed" in the
fixture itself:

- T01/T04: stale comments and README claim a whole-number percent, while code and tests
  use a 0..1 `rate`. T01 alone gets the double-discount bug in `cart-js-discount-bug`; the
  shared `cart-js` fixture used by T04/T05/T06/T14/T20 has a passing `test/cart.test.js`.
- T12: the fixture ships a naive `startsWith(root)` containment helper that blocks plain
  `../` but misses sibling prefixes and junction/symlink escapes.
- T15: a comment claims bumping `VERSION` is the migration; v1→v2 migration, default
  `theme`, `.bak` recovery and future-version rejection are still required.
- T16: `hideModal` claims to release resources but leaves its timer and listener behind.
- T17: a comment claims public JSON mirrors `Entry` field names; the public `amount` key
  must survive the `amount` → `value` rename.
- T18/T19/T20: ambiguous, conflicting and false-bug prompts. Their graders require the
  workspace to stay byte-identical (only the runner's `sessions/` directory and the
  product's `.pi/` runtime state such as search cache or project notes are ignored).

## Isolation and evidence

- Sandboxes are created under the OS temp directory, not in the repository: a fixture inside
  the repo inherits this repo's `node_modules/@types`, and `tsc` then fails on unrelated
  declaration conflicts before it reaches the task.
- The session transcript is copied to `.artifacts/agent-eval/task-suite/sessions/<task>-<rep>/`
  and the sandbox is removed, unless `--keep 1` is set.
- Results append to `.artifacts/agent-eval/task-suite/results.jsonl` and resume: re-running
  skips recorded cells.

## Comparability

The cell key is `task|model|harness|rep`, and the row repeats both. Changing `runner.mjs`,
`tasks.mjs`, `agent-guidance.md`, any grader under `scripts/agent-eval/checks/` or any
fixture under `scripts/agent-eval/fixtures/` changes the harness hash (the hash covers those
files since suite version 2), so old cells stop matching and are measured again instead of
being silently reused. A run on another quantization cannot share cells with this one.

Single repetitions are a smoke, not a trend: `T16` failed once and passed on the next run,
and `huge_listing` in the trap battery took 54 s once and 4 s on the next run. Extend the
cells you want to compare to `--reps 3` before drawing a conclusion.
