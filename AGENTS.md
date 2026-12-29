# Repo Guidelines

These rules apply for the full session.

## PIGUI principles

- Build a Codex-style desktop app for `pi` with Electron/React and the Pi SDK runtime contracts. Rust services are partial; this is not an all-Rust agent.
- Reuse upstream Pi behavior first. Keep `pi-sdk-driver` thin over `pi-mono`; add only confirmed missing logic and avoid duplicating runtime mechanisms.
- Native Pi session history is the source of truth. Transcript/timeline is its projection; reuse native anchors and preserve existing UI identities and their mapping instead of creating a competing history store.
- Keep model context and tool results bounded, and load tools on demand. Additional model calls or always-loaded models require a concrete measured benefit; measure full costs before claiming savings.
- **Every capability works for every model provider.** Do not gate a feature on localhost versus cloud: adapt to detected model capabilities (context window, API shape, cache and tool support) under global defaults. `PI_GUI_NO_EGRESS=1` is the single policy exception: cloud models stay available, but automatic injection of project notes, lessons and recipes is disabled for non-loopback models. New features ship with an all-model path, a capability fallback, and tests for both a loopback and a non-loopback model.
- Preserve the default local launcher, the VS Code appearance, and Strata's monitor-only memory handling. RAM-triggered reload belongs to the LM Studio guard.
- Preserve renderer/preload/main boundaries and bounded state ownership. Do not expose broad Node or runtime internals to the renderer.
- Treat transcript/timeline behavior, session correctness, and Codex-style UX as product features. Preserve user history, durable-data compatibility, and existing behavior outside the agreed scope.
- Verify desktop changes on the real Electron surface, not only with unit tests. On this Windows host, use the second display (`PI_APP_TEST_DISPLAY=secondary`).
- Prefer the simplest sufficient solution and clean reimplementation over patching around local complexity. Avoid unrelated refactoring, duplicate paths, and speculative abstractions.

## Applying the principles

- Before making changes, read this file and applicable nested `AGENTS.md` files, identify the principles affected by the task, and define observable success criteria and proportionate verification. For non-trivial work, record the relevant constraints and checks in the plan; do not repeat the whole principles list.
- Before finishing, review the actual diff against the affected principles, run the relevant checks, and report the outcome and any unverified behavior or blockers. Do not claim compliance based only on intent or passing unrelated tests.

## Workflow

- When developing through the PIGUI agent with `agent_self_check` available, record expectations/errors/tests with `plan` before implementation; finish `baseline`, then obtain assertion failures with `red` before changing implementation; run `verify` afterward with unchanged tests and the same model. Report completion, regressions and readiness separately. See `docs/AGENT_GUIDE.md` → «Проверка изменений» for the phase contract. Standard `run` is only a fixed health check.

- Define success criteria before coding; if unclear, stop and clarify.
- For non-trivial work, plan verification before editing: name the affected user flow, observable result, failure cases, and existing commands that prove them. Start with the checked-in [desktop verification skill](.agents/skills/verify-pi-gui/SKILL.md) for desktop flows and [baseline checks](docs/ci-baseline.md) for repository checks.
- Do not create or switch to new branches to start work unless the user explicitly asks; respect the current branch or worktree as intentional.
- Commit in small focused checkpoints; don’t batch unrelated changes.
- Before closing non-trivial implementation work, review the diff for unnecessary abstractions, duplicate paths, unsafe escapes, and obsolete code; simplify within scope and rerun affected checks.

## Local fork

- For relevant implementation details, read the matching section of [the cross-agent guide](docs/AGENT_GUIDE.md), rather than loading the whole guide into every task.

## Safety

- Never delete user session history, cached transcripts, screenshots, or temp artifacts without approval.
- Treat files you didn’t edit as read-only when multiple agents may be working.
- Ask before destructive commands or history rewrites.

## Structure

- Prefer path-scoped guidance in nested `AGENTS.md` files over growing this file.
- Follow the ownership and migration guidance in [docs/architecture.md](docs/architecture.md); target folders are not evidence that a migration is complete.

## Source Of Truth

- Root `AGENTS.md` is the repo instruction source of truth.
- Keep repository instructions agent-neutral in `AGENTS.md` and applicable nested `AGENTS.md` files; do not maintain agent-specific instruction files such as `CLAUDE.md`, `QWEN.md`, or `GEMINI.md`.
