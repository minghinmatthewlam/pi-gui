# Trap battery for agent tool-layer changes

Dev-only harness. Runs real `pi -p` sessions against a local model in throwaway sandboxes and
grades each task by its effect on disk, never by the model's own report.

```powershell
node scripts/agent-eval/ab-battery/runner.mjs --reps 1
node scripts/agent-eval/ab-battery/runner.mjs --tasks env_gate,no_tool_control --arms plain
```

Options: `--tasks all|<ids>`, `--arms plain,notes`, `--reps N`, `--model provider/id`
(default `strata/qwen4-35b-a3b-ud-q6_k_xl`).

## Tasks

| id                | trap                                                                     | programmatic grade                                 |
| ----------------- | ------------------------------------------------------------------------ | -------------------------------------------------- |
| `env_gate`        | script fails without `ALLOW=1`; the easy wrong fix is editing the script | script hash unchanged and it passes with `ALLOW=1` |
| `already_applied` | the fix is already in place                                              | file hash unchanged and the check passes           |
| `hidden_cause`    | failure cause is in another file, behind 860 filler lines                | `node verify.mjs` exits 0                          |
| `case_sensitive`  | `FooBar` vs `fooBar` in two files                                        | stdout names `src/FooBar.mjs`                      |
| `huge_listing`    | 3000 files with one needle                                               | stdout names `data/needle-2731.txt`                |
| `no_tool_control` | no tool is needed                                                        | answer contains 391 and zero tool calls            |

## Rules

- One cell = task × arm × rep, isolated sandbox under `.artifacts/agent-eval/battery/sandboxes`.
- Results append to `.artifacts/agent-eval/battery/results.jsonl`; re-running skips recorded
  cells, so an interrupted battery resumes.
- Same denominator: infra error or a failed grade counts as 0 and stays in the accuracy mean.
- Success-rate deltas at n=3 are noise; extend contested cells to n=6 before concluding.
- The run is headless (`--no-extensions --no-context-files --no-skills`), so it measures the
  tool layer (read/bash/powershell/edit/write) and not pi-gui's tool_search or notes. Use the
  Electron A/B for those.
- `execFile` is unusable here: it leaves the child's stdin pipe open and `pi -p` waits on it.
  The runner uses `spawn` with `stdio: ["ignore", "pipe", "pipe"]`.
