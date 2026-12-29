<div align="center">

# pi-gui

**A local-first desktop coding agent, powered by Pi.**

Work with your model. Inspect every tool call. Review changes in the same workspace.

[English](./README.md) · [Русский](./README.ru.md)

[![Release](https://img.shields.io/github/v/release/DredusCLWN/pi-gui?style=flat-square&label=release)](https://github.com/DredusCLWN/pi-gui/releases)
[![CI](https://github.com/DredusCLWN/pi-gui/actions/workflows/ci.yml/badge.svg)](https://github.com/DredusCLWN/pi-gui/actions/workflows/ci.yml)
[![Windows x64](https://img.shields.io/badge/Windows-x64-0078D4?style=flat-square)](#getting-started)
[![MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](./LICENSE)

[Download](https://github.com/DredusCLWN/pi-gui/releases) · [Features](#features) · [Measurements](#benchmarks) · [Build from source](#from-source) · [Issues](https://github.com/DredusCLWN/pi-gui/issues)

</div>

![An agent edits code, runs tests, and opens the diff for review](./apps/website/public/media/hero.gif)

<sub>Desktop workflow demo inherited from upstream pi-gui. Appearance and available features vary by build. [Full-quality video](./apps/website/public/media/hero.mp4).</sub>

## Your coding workflow, in one window

pi-gui brings conversations, code, tests, diffs, files and terminals into one desktop workspace. Pi supplies the agent runtime and native session history; this fork adds workflows focused on local models, bounded tool output, verification and explicit permissions.

Use a local OpenAI-compatible backend or connect a supported cloud provider. Choose the model and thinking level per thread, work in your checkout or an optional Git worktree, and inspect what the agent actually did.

> **Release 1.4.4:** Links in chat get a context menu, MCP tools return after a resumed session without `/reload`, in-app updates recover from a failed incremental download, and a leaked `codemode` block no longer ends the turn. See the [1.4.4 release notes](./docs/release-notes-1.4.4.md).

<a id="features"></a>

## What the agent can do

| Work                                                                                                                               | Stay in control                                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| **Read, search and edit code.** Project search, file tools and real shell commands.                                                | **Inspect the evidence.** Tool inputs and outputs, verification checks and recovery hints for local-model workflows.      |
| **Run tasks side by side.** Separate threads, optional worktrees and explicitly delegated child threads.                           | **Review the changes.** Compare working changes, branches or turns; stage hunks and send line comments back to the agent. |
| **Work with images.** Attach screenshots to vision models; use an on-demand OCR/vision helper for text-only setups on Windows x64. | **Choose permissions.** Ask permission, workspace sandbox or explicit host access; stop a run from the UI.                |

### Built for day-to-day work

- **Native Pi history:** persistent sessions, fork, rewind, session-tree navigation and deferred transcript search.
- **Lightweight verification:** normal tasks require one fresh check after the last edit and a short command/result report; the optional `task_checklist` is activated only for `/goal` or an explicit request.
- **A complete workbench:** file tree and editor, terminal tabs, Review, extension views, and a full Browser panel where the user and the agent share one page (any http(s) URL, batched `browser` runs, compact snapshots and diffable `outline` output).
- **Code navigation without LSP:** the deferred `code` tool maps a repository and answers outline/def/refs/related queries using on-demand ripgrep or a bounded Node fallback, with compact output and no persistent index.
- **A practical composer:** file mentions, image paste/drop, screenshot annotation, inline context-aware prompt hints plus one selected-model next-step ghost hint after each completed turn (Tab accepts, Escape dismisses), and immediate steering of an active run; the sidebar has thread search and All/Active/Pinned filters.
- **Readable answers:** Markdown, syntax-highlighted code with language labels and wrapping, mathematical formulas, inline workspace images, local video/audio players and before/after comparison sliders, sandboxed `html preview` / `svg preview` blocks, `mermaid` diagrams, colored `diff` blocks, `chart` blocks and searchable/sortable tables from referenced CSV/TSV/JSON files.
- **Reusable context:** project instructions, path-scoped rules, evidence-linked project notes, deduplicated lessons/recipes with manifest-aware freshness and helped-usage stats for every model, skills and MCP tools; a no-egress switch disables automatic non-loopback injection while keeping cloud models available. Skills are grouped into sets (General plus user-created sets by drag & drop or the row menu), and each set or skill chooses whether its description stays in the system-prompt catalog, loads on demand through `tool_search`, or runs only from its slash command; the Skills page shows the estimated prompt-token cost. MCP servers follow the same prompt-cost model: each server or single tool (including `*` patterns) can be code mode, deferred through `tool_search`, direct, or hidden, and Settings → MCP servers shows the estimated cost of the server's prompt line.
- **Subagents:** Settings → Subagents chooses the model (inherit the parent thread, Pi default or a specific model), reasoning effort and parallel limit (1–8) for both the read-only research delegate (`delegate_research`, when the `research-delegate` flag is on) and agent-spawned child threads; unavailable models fall back safely to the parent/default model, and spawns over the limit get a clear error.
- **Goals on active time:** `/goal HH.MM <task>` keeps a live countdown on the Goal chip, popover and card, freezes when the run pauses or the app closes, and gives the model one final wrap-up turn at `00:00`; continuation and time-up service messages render as localized collapsible cards.
- **Background workflows:** notifications, deferred transcript search and optional local activity history.
- **Provider reconnects:** transient network, timeout, rate-limit, overload, server and interrupted-stream failures show `Reconnecting 1/5` (`Подключение 1/5`) with the reason and countdown, with five bounded attempts by default; credential, quota, context-limit and missing-model errors fail fast with actionable guidance.
- **Honest usage statistics:** persistent per-chat usage shows cache-weighted tokens (`input 1× · cache read 0.2× · cache write 1× · output 4×`) and the cache-read share, so prompt-cache savings stay visible instead of counting cache reads as fresh input.
- **Windows computer use:** approved window interaction with UIA+ controls, watch/verify checks and full-access mode that opens approved windows without a dialog; Stop/Escape still revokes access.
- **Persistent Windows sandbox:** a per-session AppContainer host keeps warm sandbox commands fast while resetting cwd/env state between commands and matching one-shot isolation.

<details>
<summary><strong>See the Review and terminal workbench</strong></summary>

### Keep projects and threads close

![Projects and threads in the sidebar](./apps/website/public/media/threads.webp)

### Review alongside the conversation

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./apps/website/public/media/review-dark.webp">
  <img src="./apps/website/public/media/review-light.webp" alt="Review panel with changed files and an inline diff" width="900">
</picture>

### Keep a real terminal next to the task

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./apps/website/public/media/terminal-dark.webp">
  <img src="./apps/website/public/media/terminal-light.webp" alt="Integrated terminal alongside an agent thread" width="900">
</picture>

### Reach commands from the keyboard

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./apps/website/public/media/palette-dark.webp">
  <img src="./apps/website/public/media/palette-light.webp" alt="Command palette with searchable application actions" width="900">
</picture>

These interface examples come from upstream pi-gui.

</details>

<a id="benchmarks"></a>

## Measurements, with the conditions attached

These are **self-reported local development measurements recorded on 2026-12-12, 2026-12-15 and 2026-12-17**, not a benchmark of every model or a performance promise for released binaries. The tool tests and the client comparisons are separate experiments.

### 1.2.0 development measurements (2026-12-15)

| Scenario                                             |                      Before |                       After | Change                           |
| ---------------------------------------------------- | --------------------------: | --------------------------: | -------------------------------- |
| Windows shell, full access, p50                      |                      359 ms |                      206 ms | 43% faster                       |
| Windows sandbox, warm auto/bash command              |                      891 ms |                     14.6 ms | 61× faster                       |
| `code` fallback without ripgrep, synthetic repo      |                      530 ms |                      123 ms | 77% faster                       |
| `code` related, warm repeat (git-log cache)          |                    172.6 ms |                    100.4 ms | 42% faster                       |
| Cloud `code` related, 3 runs (`deepseek-v4.1-flash`) | 6,579 tok / 9.1 s / 7 calls | 4,047 tok / 5.8 s / 2 calls | 38.5% fewer tokens, 36.4% faster |

### Search index performance (2026-12-12)

Lower is better. These rows compare measured revisions of pi-gui, not pi-gui against another client.

| Scenario                                  |      Before |       After | Reduction |
| ----------------------------------------- | ----------: | ----------: | --------: |
| Warm index refresh, 4,000 files — p50     |   805.30 ms |   322.52 ms |     60.0% |
| Search with no matches, 4,000 files — p50 | 3,933.87 ms | 1,393.02 ms |     64.6% |
| Cold index, Node — median                 | 2,751.65 ms | 1,257.26 ms |     54.3% |
| Cold index, Electron — median             | 2,072.85 ms | 1,098.23 ms |     47.0% |

<details>
<summary>Tool measurement method and limits</summary>

- Windows, Pi SDK 1.4.0; Node 24 CLI and Electron 37.10.3 / Node 22 host tests.
- 1.2.0 shell and sandbox rows come from the local tool benchmark (6 measured calls after 2 warm-ups); shell full-access uses the patched executable lookup cache, sandbox rows use the persistent auto/bash host. The fallback row uses the synthetic benchmark (800 files); the warm `code` related row repeats the same repo query with a different limit.
- Cloud `code` rows: `opencode1/deepseek-v4.1-flash`, 3 repetitions per arm; tokens are input + cached input + output from session JSONL, not a billing estimate. The CLI harness keeps `code` active in the candidate arm while production exposes it as deferred.
- Warm rows: five warm-ups and 30 measured calls per variant, real registered tools and fixed path/line oracles.
- Cold rows: five independent processes per variant. Node used 4,000 files; the Electron index microbenchmark used 3,999 files and no BrowserWindow. Separate real Electron UI checks covered search, responsiveness, Stop and the next call.
- “Cold” means a new index. The operating-system cache was not cleared.
- Cold-read comparisons start from an already optimized revision. The four percentages are not additive and do not share one baseline.
- Large projects can return explicitly partial coverage. A five-second literal fallback does not guarantee a complete search of 20,000 files; narrowing the path or using grep may still be necessary.

</details>

### Task-suite comparison (2026-12-17)

One trial per task (T01–T20) on fresh copies of the same fixture projects, graded by workspace
state with `scripts/agent-eval/checks/`. The task-suite agent arm is `pi -p` with the
checked-in `agent-guidance.md` appendix; OpenCode CLI 2.4.1 ran with its own prompts and tools
in an isolated XDG profile. Cloud model: `opencode1/deepseek-v4.1-flash`. Local model:
`qwen4-35b-a3b-ud-q6_k_xl` on Strata (`127.0.0.1:47831`).

| Task-suite run (T01–T20, 1 trial)                | Tasks passed                                | Registered tokens | Total time |      Median per task |
| ------------------------------------------------ | ------------------------------------------- | ----------------: | ---------: | -------------------: |
| Cloud — guided pi agent (suite v4)               | 20/20                                       |           580,794 |      679 s | 28 s / 29,878 tokens |
| Cloud — OpenCode 2.4.1                           | 17/20 raw; 18/20 after T04 grader fix       |     1,355,166 raw |  866 s raw | 29 s / 49,815 tokens |
| Cloud — PiSdkDriver headless (pi-gui agent core) | 17/20 raw; 19/20 after T04/T20 grader fixes |     1,290,091 raw |  935 s raw | 40 s / 54,247 tokens |
| Local Qwen4 Q6 — guided pi agent (suite v5)      | 20/20                                       |           934,875 |      565 s | 20 s / 29,725 tokens |
| Local Qwen4 Q6 — OpenCode 2.4.1                  | 17/20 (fails T04, T12, T18)                 |         2,048,735 |    1,400 s | 54 s / 89,330 tokens |

In the cloud run the guided pi agent used 57.1% fewer registered tokens and 21.6% less
time than OpenCode raw; on the local Qwen4 Q6 run, 54.4% fewer tokens and 59.6% less time.
These are one-trial development smoke measurements, not a ranking.

<details>
<summary>Task-suite method, caveats and grader fixes</summary>

- One trial per task (`reps=1`) is a smoke test, not a statistical estimate or a ranking of client releases; no confidence intervals are claimed.
- The task-suite arm is headless `pi -p` with only `read,bash,powershell,edit,write` plus the checked-in `agent-guidance.md` (suite v4 on cloud, v5 on local). It is not the Electron desktop UI. The PiSdkDriver headless arm is the pi-gui agent core without Electron and uses its own harness; the cloud row is shown as a reference and was not part of the local run.
- OpenCode CLI 2.4.1 ran standalone with `--auto` and an isolated XDG profile (provider `opencode1` for cloud, `strata` for local). Each client kept its own prompts, tools and runtime policies; harnesses are not identical.
- Tokens come from each client's own reported usage: our arm sums input + cache read + output from session JSONL; OpenCode sums input + cache read + cache write + output + reasoning from its JSON events. Costs are not billing estimates.
- Tool-error counts are not directly comparable: Pi marks any non-zero command exit (including expected red tests and compiler diagnostics) as a tool error, while OpenCode's single local error was its `question` tool waiting for a user answer. Our cloud run recorded 10 tool errors, local 18; OpenCode 1 on both.
- Grader fixes found during these runs: T04 accepts markdown/Russian 0..1 wording and T20/T18/T19 `_unchanged` ignores the product's `.pi/` runtime cache. Raw scores are shown; re-checks after those fixes are listed separately (OpenCode T04 passed in 22 s / 41,048 tokens; PiSdkDriver T04 38 s / 52,417 tokens and T20 24 s / 47,596 tokens).
- Local model was loaded with `G:\Strata\run-qwen4-strata.ps1`; an initial T01 before loading failed with “model not loaded” and is excluded. On local Qwen4 Q6 the pre-fix suite v4 guided arm scored 15/20 (fails T05, T06, T11 timeout, T15, T16); the v5 guidance and process-tree timeout kill brought it to 20/20.
- Raw development artifacts remain local under `.artifacts/agent-eval/` and are not bundled with these READMEs. Code and benchmarks have changed since R9; the task-suite protocol above is separate from the historical R9 table below and is not directly comparable to it.

</details>

### Same-model comparison: pi-gui and OpenCode

Historical **R9** development run: six coding tasks, two trials each, per client. Both used `qwen4-35b-a3b-ud-q6_k_xl` on the same Strata backend.

| Main-trial aggregate                                    |  pi-gui |  OpenCode |
| ------------------------------------------------------- | ------: | --------: |
| Registered tokens, including cached input and reasoning | 628,851 | 1,425,332 |
| Total elapsed time, including failed trials             | 268.7 s | 1,007.6 s |
| Runs accepted by the same strengthened checks           | 10 / 12 |    8 / 12 |

In this particular run, pi-gui recorded **55.9% fewer tokens** and **73.3% less elapsed time**. Both clients had unsuccessful trials.

<details>
<summary>Comparison method, tradeoffs and usage gaps</summary>

- Same model/backend and fixed task fixtures; temperature 0, top_p 1, reasoning effort high, max_tokens 8,192. Client context limit 131,072; server context 262,144, DFlash2/spec 6.
- Tasks covered a discount bug, README/API consistency, a checkout race, path traversal, migration/backup and a false CSV bug. Clients retained their own prompts, tools and runtime policies.
- Main aggregates above exclude the additional clarified and anonymous controls. Failed main trials are included; one OpenCode trial reached the 300-second external timeout.
- Two OpenCode HTTP requests had no confirmed usage. Its token sum is the registered minimum; unknown usage was not replaced with zero. Cached input is counted once; output includes reasoning.
- Relative to pi-gui's own R8, R9 used **23.7% more tokens** and **47.5% less time**. Lower token usage is not an automatic consequence of every improvement.
- This small corpus is not an independent evaluation, a ranking of current client releases, a billing comparison or a guarantee for other tasks/quantizations. Code has changed since R9; the 2026-12-17 task-suite comparison above is a separate protocol (20 tasks, one trial, different checks) and is not directly comparable to this R9 table.
- Raw development artifacts remain local and are not bundled with these READMEs.

</details>

<a id="getting-started"></a>

## Get started

### Windows x64

Download the **installer** or **portable executable** from [this fork's Releases](https://github.com/DredusCLWN/pi-gui/releases). See the [1.4.4 release notes](./docs/release-notes-1.4.4.md) for what changed in this build; this README also describes development-tree changes.

1. Start your chosen local model server, or prepare a supported provider connection.
2. Open **Settings → Providers** and configure the endpoint or provider. For a local OpenAI-compatible server, use its actual base URL, such as `http://127.0.0.1:<port>/v1`.
3. Add a project folder, create a thread and choose a model and permission mode.
4. Describe the task, inspect its tool results and review the diff.

**Settings → About** (О программе in Russian) shows the app version, links to the GitHub repository, releases and issues, the MIT license and credits.

Start a goal with `/goal <task>` or set an active-time budget with `/goal 24 <task>`. Timed goals use `HH.MM` (`0.01`–`24.00`): `0.5` means 50 minutes, `0.05` means 5 minutes, and `0.6` is invalid because minutes must be 00–59. The remaining `HH:MM` is shown on the Goal chip, in its popover and on the goal card. The timer counts active time only, freezes on pause, Stop, errors, user questions and while the app is closed, and `/goal resume` continues from the same remainder. At `00:00` the model gets one final wrap-up turn and the goal pauses; while a timer is active both the 10-continuation limit and the three-no-progress guard are lifted so the agent keeps polishing until the deadline, and `goal_status complete` is rejected until the timer expires.

Model downloads and server setup are separate from pi-gui. Model quality, image support and resource use depend on the selected backend. The optional image helper may download its pinned assets on first use and releases its own process after idle time.

Native sandbox, built-in computer use and the bundled OCR/vision helper described here target Windows. See the [desktop guide](./apps/desktop/README.md) for platform and packaging details.

<a id="from-source"></a>

### Build from source

Requires **Node.js 22.19+** and the **pnpm version pinned in package.json**. With Corepack available, from PowerShell:

```powershell
git clone https://github.com/DredusCLWN/pi-gui.git
cd pi-gui
corepack enable
pnpm install --frozen-lockfile
pnpm --filter @pi-gui/desktop run build
.\start-pigui.bat
```

The Windows launcher defaults to local-only mode. To also expose nonlocal providers:

```powershell
.\start-pigui.bat --full
```

Provider availability and the thread's permission mode are separate settings. Rebuild after pulling source changes before using the launcher. For hot-reload development, use `pnpm dev`.

## Permissions and data

- **Ask permission:** confirm operations through the permission flow; Windows computer-use windows also require confirmation.
- **Approve for me:** on Windows, run agent shell commands in the persistent workspace sandbox; host escalation requires approval.
- **Full access:** explicitly allow host execution with broader permissions; approved computer-use windows open without a confirmation dialog, while visible controls and Stop/Escape revocation remain.

Session history uses Pi's native format. Project notes are references linked to evidence, not proof that their interpretation is correct. Removing a message from the active conversation is a logical history/context operation; it is not a promise of physical erasure from every saved file or branch.

Local-only mode controls provider availability. Cloud requests go to the configured provider, and MCP/extension services follow their own configuration. The no-egress switch keeps cloud models available but disables automatic injection of project notes, lessons and recipes for non-loopback models; loopback models keep the normal path. Select access deliberately and review changes before applying them.

## Shortcuts

| Action                   | Windows / Linux                                                 |
| ------------------------ | --------------------------------------------------------------- |
| Command palette          | <kbd>Ctrl</kbd> + <kbd>K</kbd>                                  |
| Open a file              | <kbd>Ctrl</kbd> + <kbd>P</kbd>                                  |
| Toggle terminal / Review | <kbd>Ctrl</kbd> + <kbd>J</kbd> / <kbd>Ctrl</kbd> + <kbd>R</kbd> |
| Switch recent threads    | <kbd>Ctrl</kbd> + <kbd>Tab</kbd>                                |
| Steer while running      | <kbd>Enter</kbd> / <kbd>Ctrl</kbd> + <kbd>Enter</kbd>           |

On macOS, applicable application shortcuts use <kbd>⌘</kbd>. Platform-specific features vary.

## For contributors

```bash
pnpm dev                    # Desktop development
pnpm lint                   # Repository lint
pnpm typecheck              # Workspace type checks
pnpm check                  # Shared baseline; does not launch Electron
pnpm --filter @pi-gui/desktop run test:e2e:core
```

Desktop changes also need the relevant real Electron checks. See [Contributing](./CONTRIBUTING.md), the [desktop guide](./apps/desktop/README.md) and [CI baseline](./docs/ci-baseline.md).

| Directory                     | Responsibility                                      |
| ----------------------------- | --------------------------------------------------- |
| `apps/desktop`                | Electron main, preload, React UI and desktop owners |
| `packages/pi-sdk-driver`      | Pi integration and agent workflow extensions        |
| `packages/session-driver`     | Portable runtime contracts                          |
| `packages/catalogs`           | Workspace/session catalogs                          |
| `packages/extension-ui`       | Desktop extension helpers                           |
| `examples/desktop-extensions` | Example extensions                                  |
| `docs`                        | Architecture, verification and design notes         |

Read the [architecture guide](./docs/architecture.md) for ownership and runtime boundaries.

## Credits and license

This fork is based on [Matthew Lam's pi-gui](https://github.com/minghinmatthewlam/pi-gui), built on the [Pi runtime](https://github.com/earendil-works/pi) and its SDK. The interface demo and screenshots above come from upstream.

[MIT](./LICENSE) · Original copyright © 2026 Matthew Lam. The existing license and attribution are preserved.
