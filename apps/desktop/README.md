# Desktop App

Codex-style Electron shell for `pi`, with Playwright E2E coverage organized by test lane.

Windows is the primary desktop target. Pull-request and `main` CI run the Core suite on Linux under Xvfb; Windows release CI validates packaging. The Linux run does not establish native Windows OS-dialog behavior.

## Chats and projects

Editing a message or regenerating its response continues within the same chat;
earlier versions remain in its history tree. Use Fork explicitly to create another chat.
Projects appear once in the sidebar, including before their first chat.
New chats are named from their first message using the selected model: one short,
tool-free request, at most 800 source characters and 48 output tokens, with thinking off.
Manual names are preserved. If generation is unavailable, a short message preview is used.

After a completed or failed turn in a chat, the composer asks the same selected
model for a next step and how to verify it in two short sentences (at most
400 output characters; thinking off, no tools, at most 1024 output tokens — a ceiling
that leaves headroom for reasoning models, 20-second timeout). Generation waits 600 ms
and is cancelled by a queued follow-up or a new run; stopped turns and failed turns
without an assistant reply are skipped. A turn that finishes in a background chat still
generates its hint, which is kept for that chat and shown on return; typing a draft
does not hide it, and Tab appends the suggestion after a separating space when needed.
Only the latest user turn is summarized (at most 1600 characters, tool labels instead
of raw outputs, GitHub tokens redacted). Provider-reported usage is written to the app
log as `[composer-suggestion] usage`. If a reasoning model truncates before emitting
text, the request retries once with a 2048-token ceiling; empty or generic
acknowledgements such as `Ок,` get one corrective retry and are otherwise dropped. The
hint is ephemeral and is cleared on the next send or run start; Tab accepts it, Escape
dismisses it. There are no built-in deterministic hints: if generation fails or no
model is configured, the composer shows no suggestion. The feature can be disabled in
Settings → General → Composer suggestions; disabling it also cancels pending requests
and clears existing hints.

### Reconnects and provider errors

While a provider or network request fails transiently, the working status (where
Thinking / Waiting for the model appear) shows the reconnect attempt, for example
`Reconnecting 1/5` (`Подключение 1/5` in Russian), the failure category and the
countdown before the next attempt. Desktop sessions default to five attempts
with 1s, 2s, 4s, 8s and 10s backoff unless `retry` is configured in Pi settings.
Stop cancels a pending reconnect. Coverage includes DNS and connection failures,
timeouts, rate limits, overloaded providers, 5xx server errors, interrupted
response streams and raw Node/Chromium transport error codes. Failures that need
action (credentials, quota/billing, context limit, model unavailable) fail fast
with guidance in the composer instead of reconnecting in a loop.

## Computer Use

The current vision model can discover application windows by title or app name,
including minimized windows, when requested or when their UI helps the task. The deferred
`computer_use` tool requests approval for one exact window before operating it.
Desktop, taskbars and entire monitors are excluded. `release` frees the current
window so another can be selected with fresh approval. While active, a side vignette, agent cursor and Escape hint identify the
controlled window. Escape or Stop revokes access.

Native application windows use background input by default: clicks, drags, wheel,
text and keys are posted to the selected window and its focused child, and UI
Automation patterns activate elements, without activating the window or moving the
system pointer. The user can keep working in another window; covering or unfocusing the selected
window does not pause background input. A minimized window is still discoverable and
is not paused while it remains minimized, but visual capture and coordinate input
currently require restoring it first; explicit `input_mode: "system"` restores and
focuses it automatically. Applications that ignore posted messages can
opt in with `input_mode: "system"`, which focuses the selected window and uses the
real pointer and keyboard; in that mode covering it, minimizing it or focusing
another window pauses input while retaining the session. Closing/replacing the
target or leaving its originating chat revokes access. PiGUI input always leaves
the system pointer free. This is window-scoped host access, not the command sandbox.

Observations are text-first: start, observe, verify and finish return compact bounded
accessibility elements and metadata without a screenshot (at most 30 elements, labels up
to 80 characters, values up to 800 focused / 80 otherwise). Pass `include_image: true`
to attach a screenshot; optional `crop` captures one visible region and `max_edge` (default
768, range 64..2048) bounds the longest edge. Input results carry only changed/removed
elements relative to the frame the action was based on. Text-only models can work with the
compact elements and request the local vision helper only when an image is needed.
Use `action: "batch"` with `steps` (1–8 input steps: click, drag, type, key, scroll) to
run sequential inputs in one tool call and one provider round-trip. Every step is validated
against the captured frame before the first input and significant steps still request
approval; only the final frame and element delta are returned. For a batch of _different_
actions the provider round-trips drop from one per action to one per call.
Only the current observation image reaches the model; saved transcripts retain
the original results. This reduces repeated local vision work but does not impose
a CPU limit on the model backend.

Before input, Computer Use revalidates the target element or its visual area.
It waits for bounded visual stability after input and stops ineffective repeats
and short action cycles. A run allows 120 inputs and ten active minutes; user
pauses are excluded. The deadline also cancels a pending model request.

Use `verify` with an exact accessible element label and optional exact value.
`finish` rechecks that condition; without a successful check the result is
explicitly unverified. GUI evidence can back a matching `task_checklist` criterion;
later input invalidates it. Unavailable or truncated values do not prove exact text.
This verifies the stated UI condition, not every possible interpretation of a task.

Recognizable consequential actions (such as Send/Delete/Pay and Enter submissions)
require separate confirmation. A refusal blocks further GUI mutation in the current
run, including switching tools; exact declined command approvals remain remembered
by the existing permission policy. These checks do not classify every arbitrary
pixel click or isolate native applications from the host.

## Setup

Install workspace dependencies once:

```bash
corepack enable
pnpm install
```

Build the desktop app:

```bash
pnpm --filter @pi-gui/desktop build
```

Run the app in development:

```bash
pnpm --filter @pi-gui/desktop dev
```

`dev` now runs through `electron-vite`, so renderer edits hot-update in place and Electron `main` / `preload` changes trigger the appropriate reload or restart behavior automatically. The desktop dev launcher also rebuilds the shared workspace packages up front and keeps them in watch mode so Node-side package changes can be picked up without manual rebuilds.

Run the built app locally without packaging:

```bash
pnpm --filter @pi-gui/desktop preview
```

Package a Linux AppImage locally:

```bash
pnpm --filter @pi-gui/desktop run package:linux
```

Package Windows installers locally:

```bash
pnpm --filter @pi-gui/desktop run package:win
```

Unpacked Windows build (faster iteration):

```bash
pnpm --filter @pi-gui/desktop run package:win:dir
```

On Windows, `package:win*` routes through `scripts/package-windows.mjs`, which prefers the ASCII repo-local `tools/pnpm.cmd` shim and redirects `ELECTRON_BUILDER_CACHE` / `LOCALAPPDATA` into `.cache/` under the repo. This avoids electron-builder failures when `pnpm` lives under a non-ASCII `%USERPROFILE%` or when Developer Mode / elevation is unavailable for winCodeSign symlink extraction. Linux and Windows packaging retry GitHub 502/503/504 downloads of Electron and electron-builder binaries (including winCodeSign) up to three times. Cached binaries stay in `ELECTRON_BUILDER_CACHE` (default `.cache/electron-builder` in the repo). CI runners do not keep that cache across jobs, so the retry covers a 504 on a cold runner. Set `ELECTRON_MIRROR` if Electron downloads are flaky in your region.

The `live` lane mixes deterministic runtime integration with opt-in real-provider tests. Real-provider tests require usable provider authentication; deterministic extension tests can run without it.

## Test Lanes

Use the smallest lane that matches the changed surface.

- `core`
  Background-friendly Electron UI coverage. This is the default lane for renderer, sidebar, composer, persistence, settings, skills, and worktree UI behavior.

  ```bash
  pnpm --filter @pi-gui/desktop run test:e2e
  pnpm --filter @pi-gui/desktop run test:e2e:core
  ```

- `live`
  Runtime integration coverage, including local extension fixtures and opt-in real-provider tests. Inspect the selected spec and report skips: a green lane without real requests does not prove a provider conversation.

  ```bash
  pnpm --filter @pi-gui/desktop run test:e2e:live
  ```

- `native`
  OS-surface coverage such as folder pickers, image pickers, and real clipboard paste. The specs were authored for macOS runners (Accessibility/UI scripting) and are not runnable on Windows. This lane is foreground-only and can take focus.

  ```bash
  pnpm --filter @pi-gui/desktop run test:e2e:native
  ```

- `production`
  Opt-in higher-fidelity smokes that stay out of the default fast lanes. Use these for real-auth `live` checks, packaged-app launch, and real open-panel coverage.

  ```bash
  pnpm --filter @pi-gui/desktop run test:core:auth-contract
  pnpm --filter @pi-gui/desktop run test:prod:packaged-smoke
  pnpm --filter @pi-gui/desktop run test:prod:open-folder-real
  ```

Run core, live, and native together (production, dev, and demo are separate):

```bash
pnpm --filter @pi-gui/desktop run test:e2e:all
```

## Marketing media

The root commands own published marketing outputs:

- `pnpm marketing:media` records the README and pi-gui.com media in
  `apps/website/public/media/`: the hero video and poster, and light and dark stills of the thread
  list, review, terminal and command palette. It runs
  [`scripts/product-media/capture.media.ts`](scripts/product-media/capture.media.ts), which drives
  a real agent run on Linux in its own 2x Xvfb display and records it with ffmpeg. The run
  needs `PI_GUI_MARKETING_PROVIDER`, `PI_GUI_MARKETING_MODEL` and `PI_APP_REAL_AUTH_SOURCE_DIR` (the
  pi agent directory holding `auth.json`); only the selected provider's saved credentials are
  copied, into a private temporary directory, and that copy is deleted afterwards. If pi refreshes an OAuth
  token during the run, the refreshed token is not written back, so a provider that rotates refresh
  tokens may ask you to sign in again; an API key avoids that. Install Inter and
  JetBrains Mono first so Linux captures use the intended fonts.
- `pnpm marketing:capture` writes the three Remotion inputs in
  `video/public/captures/`. The parallel-session capture starts two threads with initial prompts and
  requires both sessions to report `running` before recording or publishing the clip. The command
  submits real prompts, so it fails unless
  `PI_GUI_MARKETING_ALLOW_PROVIDER_ENV=1`, `PI_GUI_MARKETING_PROVIDER`, and
  `PI_GUI_MARKETING_MODEL` explicitly select the provider environment to use.
- `pnpm marketing:render` consumes those clips and renders `video/out/pi-showcase.mp4`.

[`scripts/marketing-assets.json`](../../scripts/marketing-assets.json) is the producer-to-consumer
manifest. Preserve existing media and capture evidence. For a proof run, set
`PI_GUI_MARKETING_STAGE_DIR` to an empty directory so capture commands write the same output tree
there without replacing tracked media. The product media capture scrubs ambient provider
credentials and retains its profile, workspaces and raw recording under
`.artifacts/marketing/product-media/`.
Showcase capture writes an empty auth file, does not copy ambient credentials, and retains its
synthetic profiles and frames under `.artifacts/marketing/showcase-captures/`.

Linux CI also validates packaging via:

```bash
pnpm --filter @pi-gui/desktop run package:linux
pnpm --dir apps/desktop run verify:packaged-runtime-deps:linux
```

Windows release CI validates packaging via:

```bash
pnpm --filter @pi-gui/desktop run package:win:dir
pnpm --dir apps/desktop run verify:packaged-runtime-deps:windows
```

## What A Passing Check Proves

`pnpm check` at the repository root proves the static/unit baseline described in [CI baseline](../../docs/ci-baseline.md), not Electron, provider, or native behavior. Core Electron specs can use fixtures and injected events. Report fixture-backed Electron, deterministic runtime integration, real-provider conversation, native OS, and packaged-artifact evidence separately.

For a visible send/stream/tool/restart journey without injected assistant events, use the checked-in [verify-pi-gui skill](../../.agents/skills/verify-pi-gui/SKILL.md). Its no-provider settings smoke proves navigation and preference persistence only. Missing auth blocks conversation proof; skipped specs are not passes.

## Focus And Foreground Rules

- `core` and most `live` scripts set `PI_APP_TEST_MODE=background` for you. Agents normally should not set that env var manually.
- `native` scripts set `PI_APP_TEST_MODE=foreground` for you and may steal focus.
- If a native test fails, rerun it with a clean foreground window before assuming the product is broken.
- The `native` lane relies on macOS Accessibility/UI scripting; it runs only on macOS machines and is not part of Windows verification.
- `production` open-panel coverage should be run with the app kept frontmost.

## Playwright Vs Computer Use

Prefer the repo lanes first. They are deterministic, scriptable, and the right source of truth for normal development and CI.

- Use `core` when the behavior lives inside the Electron window and should stay background-friendly.
- Use `live` for runtime integration; select and enable real-provider specs when the behavior depends on an actual model run.
- Use `native` or `production` when the surface is a real OS dialog, picker, clipboard path, or packaged release artifact. On Windows, verify those surfaces manually or through Computer Use.

Use manual Computer Use smoke only as a complement, not a replacement.

- The reason to use Computer Use is product confidence, not determinism. It is useful when you want to see the real installed app behave correctly while minimizing disruption to the laptop.
- Keep Playwright as the primary regression signal. Computer Use should not replace lane coverage for `core`, `live`, `native`, or `production`, and it should not become a hidden repo dependency.
- Treat real open-folder and native file-picker checks in Computer Use as best-effort smoke coverage unless the workflow is explicitly being validated there.

## Targeted Commands

Use a targeted script while iterating.
Rerun the matching lane before closing for `core` and `live`.
For `native`, rerun the targeted native spec by default and expand to `test:e2e:native` only when the change touches shared native helpers, multiple native specs, or lane-wide native behavior.

```bash
pnpm --filter @pi-gui/desktop run test:core:worktrees
pnpm --filter @pi-gui/desktop run test:core:persistence
pnpm --filter @pi-gui/desktop run test:live:tool-calls
pnpm --filter @pi-gui/desktop run test:native:paste
pnpm --filter @pi-gui/desktop run test:native:open-folder
pnpm --filter @pi-gui/desktop run test:core:attach-image
pnpm --filter @pi-gui/desktop run test:core:auth-contract
pnpm --filter @pi-gui/desktop run test:prod:packaged-smoke
pnpm --filter @pi-gui/desktop run test:prod:applications-relaunch
pnpm --filter @pi-gui/desktop run test:prod:release-zip-smoke
pnpm --filter @pi-gui/desktop run test:prod:open-folder-real
```

For real-auth `live` specs, opt in explicitly:

```bash
PI_APP_REAL_AUTH=1 PI_APP_REAL_AUTH_SOURCE_DIR=/absolute/path/to/agent \
  pnpm --filter @pi-gui/desktop run test:e2e:runner -- apps/desktop/tests/live/submit-run.spec.ts

PI_APP_REAL_AUTH=1 PI_APP_REAL_AUTH_SOURCE_DIR=/absolute/path/to/agent \
  pnpm --filter @pi-gui/desktop run test:e2e:runner -- apps/desktop/tests/live/tool-calls.spec.ts
```

For dev-loop verification, use:

```bash
pnpm --filter @pi-gui/desktop run test:dev:reload
```

That spec launches the app in development mode, edits isolated probe modules for renderer/Electron/shared-package wiring, and proves the running window picks up the changes.

## Test Conventions

- Shared helpers live in [`tests/helpers/electron-app.ts`](./tests/helpers/electron-app.ts). Extend them instead of adding another Electron harness.
- Prefer real clicks, typing, keyboard shortcuts, and visible assertions.
- Avoid direct IPC shortcuts for visible behavior unless the user surface does not exist yet. If you must use one, document why the surface gap exists.
- `pasteTinyPng()` drives the renderer paste handler directly and is appropriate for background-safe coverage.
- `pasteTinyPngViaClipboard()` writes an image to the Electron clipboard and presses the platform paste shortcut. It belongs in foreground/native coverage.
- `tests/production/real-auth-contract.spec.ts` proves the default non-real-auth path still seeds a temporary fake-auth agent dir and keeps real-auth coverage opt-in.
- `tests/production/packaged-smoke.spec.ts` proves the packaged app bundle launches and can start a thread through the real UI.
- `tests/production/open-folder-real.spec.ts` proves the real OS open panel can add a workspace through the empty-state button.

## Lane Map

- `tests/core`: deterministic in-window behavior
- `tests/live`: deterministic runtime integration and opt-in real-provider behavior
- `tests/native`: OS-surface behavior (authored for macOS runners)
- `tests/production`: opt-in higher-fidelity smokes kept out of the default lane globs

Future agents should start by reading this file, `apps/desktop/tests/AGENTS.md`, and the scripts in `apps/desktop/package.json`.
