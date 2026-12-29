# {{TITLE}}

Universal web game scaffold: TypeScript strict + Vite + Three.js (WebGL2 baseline). No platform SDK is bound by default.

## Setup

```powershell
npm install
npx playwright install chromium
npm run dev
```

## Local-model operating card

Run `npm run game:status` / `npm run game:next` from the project root and do only the next phase (after CLI bootstrap, start or restart the agent session from the created project root so `AGENTS.md` and `.agents/skills/` are discovered). The only completion proof is a fresh green `npm run game:final` (capture + verify + all gates + git state); `npm run check` and `test:e2e` are partial checks, not final evidence. Commit each green phase with `npm run game:checkpoint -- "phase: ..."`. Local PIGUI metadata in `.pi/` is ignored and never committed.

## Commands

- `npm run game:status` / `npm run game:next` — phase status and one next action (no need to re-read all docs).
- `npm run game:apply-intake` — validates `GameDesign/intake-answers.json` including the user's real `confirmation: { confirmedByUser, userQuote, confirmedAt }` (refuses without it and never self-confirms), writes `contracts.json -> intake`, `style-bible.json` theme/genre/mood, `intake.md`, `decisions.md` approval.
- `npm run game:gate <intake|style|assets|gameplay|ui|evidence|final>` — phase gate; `game:gate final` is a read-only validation of existing final evidence and never rewrites `qa-evidence.md`.
- `npm run game:capture` — Playwright production-preview capture: real `ui-menu.png` / `ui-hud.png` + contract screenshots, `GameDesign/captures.json` sidecar, `GameDesign/perf-report.json`.
- `npm run game:verify` — Playwright contract runner: executes `gameplay.verifyFlows` (click/key/keyDown/keyUp/hold/waitFor/wait actions, expectPhase, rendered expectText for win/lose/credits/restart), saves a real screenshot per reached non-menu state (`GameDesign/previews/flow-<id>.png`), checks menu/controls copy, font/icon network load, AudioContext gesture unlock, visible volume controls for master/music/sfx, keyboard focus, viewports/overflow/touch targets, reduced-motion load; writes `GameDesign/verify-report.json` with the current `buildHash` and flow screenshot hashes.
- `npm run game:checkpoint -- "message"` — safe git commit checkpoint; stages source only (excludes generated evidence and `.pi/`) and refuses staged secret-like material.
- `npm run game:final` / `npm run check:final` — canonical final gate (requires scripts check/game:capture/game:verify; runs build, attribution, capture/verify, freshness checks for captures/verify/perf buildHash, assets/ui/contract gates, git state). Missing scripts are a hard failure, not skipped. It writes the evidence; use read-only `npm run game:gate final` as a standalone check afterwards if needed.
- `npm run asset:search` / `npm run asset:fetch` / `npm run asset:register` / `npm run asset:convert-audio` — wrappers with web `--dest-root public/assets` defaults.
- `npm run check` — typecheck + Vitest unit tests (`tests/unit`) + production build + `dist` bundle budget (partial dev check).
- `npm run test:e2e` — Playwright browser smoke that builds and serves `dist` via `vite preview`; writes `GameDesign/previews/web-start.png` and `web-collected.png`.
- `npm run format:check` / `npm run format` — Prettier.
- `npm run check:assets` — asset manifest hashes, licenses, dimensions, WAV budgets.
- `npm run check:production-assets` — final release gate: rejects generated-only/placeholder assets, requires downloaded external resources and search evidence in `GameDesign/asset-gaps.md`; run before claiming done.
- `npm run check:audio` — audio coherence gate: requires `style.audioContract` (single family, texture/instrumentation, forbidden traits, 2 sound references, requiredRoles, brightness/noise limits), `audioProfile { family, timbre, role, intent, loop }` on every audio asset, cue role coverage, measured WAV brightness/noise bounds and spread.
- `npm run check:ui` — runs `check-ui-contract` + `check-ui-coherence`: base UI contract (references, downloaded OFL font, icon pack, palette roles, layout, forbidden, used font/icons, previews + sidecar buildHash) plus semantic elements (`uiContract.elementSemantics`, downloaded icon `uiRole`, path/title keyword match, source references) and grounded palette (`paletteRules.referenceImages` real PNGs in `GameDesign/references/`, role colors near reference colors, contrast ratios, max saturation).
- `npm run check:ui-coherence` — standalone UI semantic/palette coherence gate.
- `npm run check:contracts` — validates user-confirmed intake and gameplay/screen-flow, audio cues, copy, feel, save, controls/accessibility, perf/QA evidence and attribution in `GameDesign/contracts.json`.
- `npm run check:final` — `check` + `check:assets` + `check:production-assets` + `check:ui` + `check:contracts`.

## Game contracts and intake

Before TZ or code, ask the user the mandatory intake questions in `GameDesign/intake.md` (genre/theme/mood, gameplay/screen-flow, UI references/tone, audio style/cues, scope), fill `GameDesign/intake-answers.json` including the user's real confirmation quote/timestamp, and run `npm run game:apply-intake`. Then fill gameplay (including runtime `verifyFlows` for every state and win/lose/credits), audio, copy, feel, save, controls, perfQa/verifyReport and attribution contracts in `GameDesign/contracts.json`. UI references are structured `{source,title,takeaway}` objects and reference files live in `GameDesign/references/` (never in style anchors); keep 2 real UI reference PNGs (RGB/RGBA or indexed palette PNG) there for `paletteRules.referenceImages` (palette match tolerance must stay within [20, 75]). Sound cues need `role` matching `style.audioContract.requiredRoles` and audio assets need `audioProfile { family, timbre, role, intent, loop }` from the same family/texture. Interactive UI controls need `data-ui-role` matching `uiContract.elementSemantics` so `game:verify` can prove the right icon/label is visible. `npm run check:contracts` fails unconfirmed/unquoted intake, missing verifyFlows coverage, placeholder/unknown audio cues, missing copy strings, missing feel mappings, unused save keys, touch targets <44px, stale/missing verify-report/perf buildHash, or missing non-CC0 attribution; `npm run check:audio` and `npm run check:ui` enforce coherence and run in `game:final`.

## Asset pipeline

**Search free resources before generating.** Fill `style-bible.json` `theme`, `genre`, `mood` and `motifs.allowed/forbidden` first; select every asset by style AND theme AND genre (reject free assets from another theme/genre/style). Log at least 2 real sources and at least 3 candidates/rejections per gap in `GameDesign/asset-gaps.md` with concrete style/theme/genre constraints and mismatch reasons (semicolon-separated). Every final asset in `asset-manifest.json` needs `fit: { style, theme, genre }` explaining why it matches. `generate-sprites.mjs` and `generate-sfx.mjs` are placeholder-only and marked `source.placeholder=true`; replace them with real CC0/OFL/MIT/CC-BY assets or restyled derivatives before release. Accepted licenses: `CC0-1.0`, `CC-BY-4.0`, `CC-BY-3.0`, `OFL-1.1`, `MIT`, `ISC`, `Apache-2.0`; non-CC0 assets need `license.attribution`.

**UI art direction:** do not ship system-font/emoji-icon/generic-dark-panel UI. Fill `style-bible.json -> uiContract` from at least 2 structured references (Game UI Database / Interface In Game `{source,title,takeaway}`), register a downloaded OFL font and real icon/UI assets in the manifest, reference them via `@font-face` and asset paths in `src/`, apply palette role hex colors, and capture real `GameDesign/previews/ui-menu.png` / `ui-hud.png` ONLY via `npm run game:capture` (Pillow/manual previews are rejected by `check:ui` via `captures.json` sidecar hashes).

Shared free-only tools are in `Tools/GamePipeline/`:

```powershell
# search approved free sources first (Poly Haven / ambientCG / Kenney CC0 packs, etc.)
node Tools/GamePipeline/asset-broker.mjs search --source kenney --kind packs --query "UI" --project . --limit 5
node Tools/GamePipeline/asset-broker.mjs fetch --source kenney --kind pack --id ui-pack --dest public/assets/kenney/ui-pack --dest-root public/assets --manifest GameDesign/asset-manifest.json --project .
node Tools/GamePipeline/asset-broker.mjs search --source polyhaven --kind models --query "crate" --project . --limit 5
node Tools/GamePipeline/asset-broker.mjs fetch --source polyhaven --kind model --id <id> --dest public/assets/models/<Name> --dest-root public/assets --manifest GameDesign/asset-manifest.json --project .
# placeholders only (do not ship in production without real replacements):
node Tools/GamePipeline/generate-sprites.mjs --project . --out public/assets/sprites --manifest GameDesign/asset-manifest.json
node Tools/GamePipeline/check-assets.mjs --project . --manifest GameDesign/asset-manifest.json --style GameDesign/style-bible.json
node Tools/GamePipeline/check-production-assets.mjs --project .
node Tools/GamePipeline/check-ui-contract.mjs --project .
node Tools/GamePipeline/check-game-contracts.mjs --project .
node Tools/GamePipeline/check-visuals.mjs --dir GameDesign/previews --style GameDesign/style-bible.json --names web-start.png,web-collected.png
node Tools/GamePipeline/contact-sheet.mjs --dir GameDesign/previews --names web-start.png,web-collected.png --out GameDesign/previews/contact-sheet.png
node Tools/GamePipeline/license-report.mjs --manifest GameDesign/asset-manifest.json --out GameDesign/license-report.md
```

Agent instructions and stack live in `AGENTS.md` and `.agents/skills/threejs-game-production/`.
