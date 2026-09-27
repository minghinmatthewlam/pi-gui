# Contributing to pi-gui

Thanks for your interest in improving pi-gui. This guide covers local setup, the
test lanes, and what "done" means for a change.

> Localization: the desktop UI ships English (`en`) and Simplified Chinese
> (`zh-CN`). See [Localization](#localization) before adding user-visible copy.

## Prerequisites

- Node 20+
- [pnpm](https://pnpm.io), managed through `corepack`; `pnpm-lock.yaml` is the
  authoritative lockfile

```bash
corepack enable
pnpm install
```

## Development loop

```bash
pnpm dev         # run the desktop app (electron-vite, hot reload)
pnpm typecheck   # type-check all workspaces
pnpm lint        # lint all workspaces
pnpm build       # build all workspaces
```

`pnpm dev` rebuilds the shared workspace packages up front and keeps them in watch
mode, so Node-side package changes are picked up without a manual rebuild.

## Testing

Desktop end-to-end tests run against a real Electron build using a Playwright +
Electron harness, split into lanes:

- `core` — the default lane, runs on `pnpm test`.
- `live` — exercises live agent runs; needs working `pi` provider auth locally.
- `native` — foreground/OS-integration behaviors (open folder, paste, attachments).

```bash
pnpm test                                        # each workspace's tests (desktop: core lane)
pnpm --filter @pi-gui/desktop run test:e2e:all   # core + live + native
```

macOS is the source of truth for desktop UI verification. Linux is supported for
packaging and manual validation. See [`apps/desktop/README.md`](./apps/desktop/README.md)
for the full lane list and platform-specific packaging notes.

## Expectations for a change

- **Verify on the real surface.** Desktop changes should be confirmed on the actual
  Electron app, not only via unit tests. Transcript/timeline behavior, session
  correctness, and Codex-style UX are treated as product features.
- **Keep the renderer/main/preload boundary tight.** Don't widen the renderer's Node
  access; route through the typed IPC surface.
- **Keep `pi-sdk-driver` thin.** Prefer adapting upstream `pi` behavior over forking
  or reimplementing it.
- **Make focused commits.** One logical change per commit so the diff is easy to
  review.

Repo-wide conventions live in [`AGENTS.md`](./AGENTS.md) (the root `CLAUDE.md` is a
symlink to it). Path-scoped guidance lives in nested `AGENTS.md` files.

## Localization

The desktop UI is localized with `i18next` + `react-i18next`. English (`en`) is
the source language and Simplified Chinese (`zh-CN`) is the second locale.

- **Never hard-code user-visible copy.** Add a key to
  `apps/desktop/src/i18n/resources.ts` and render it through `useTranslation()`
  (renderer) or `mainT()` (Electron main process).
- **Keep English values byte-identical when migrating existing copy.** The
  Playwright suites locate elements by English text and run with
  `PI_APP_LOCALE=en`, so changing an English value breaks them.
- `zhCN` is typed as `typeof en`, and a unit test compares every key path and
  interpolation placeholder between locales — adding an English key without its
  `zh-CN` counterpart fails `pnpm typecheck` or `pnpm test:desktop-unit`.
- The language picker offers "follow system" plus every locale that has
  resources; shipping a translation is what makes a language selectable.
- Text produced by the **main process** must not be translated where it is
  created: rows are persisted and must re-render in whatever language is active
  later. Ship `labelParts` (dictionary key + params) and let the renderer resolve
  it — see `apps/desktop/src/timeline-labels.ts`. Strings shown once and never
  stored (menu items, native dialogs, OS notifications) may use `mainT()`
  directly.
- Copy that is part of the agent-facing surface (tool descriptions and tool
  results handed back to the model) must stay English; translating it changes
  model behavior.

## Pull requests

- Describe what changed and how you verified it.
- Make sure `pnpm typecheck`, `pnpm lint`, and the relevant test lane pass.
- Keep unrelated changes out of the PR.

## License

By contributing, you agree that your contributions are licensed under the
[MIT License](./LICENSE).
