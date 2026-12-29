---
name: threejs-game-production
description: "Use when PIGUI creates or extends a universal web game with TypeScript + Vite + Three.js: scaffold the project, reuse free CC0/deterministic asset automation, build a Three.js scene, and verify with unit, build, and Playwright browser checks."
---

# Three.js Game Production

Default stack for new universal web games. Read `references/agent-stack.md` and `references/asset-policy.md` before bootstrap or gameplay changes. Unity/Unity MCP is not used here; this is a separate browser runtime stack.

## Imported craft skills (Apache-2.0)

Selected upstream skills from `gamedev-skills/awesome-gamedev-agent-skills` @ `2edd54a2` are installed in `.agents/skills/` with mandatory PIGUI overrides in each `SKILL.md` (see `docs/third-party/awesome-gamedev-agent-skills/UPSTREAM.md`, `LICENSE`, `NOTICE` and `.agents/skills/THIRD_PARTY_NOTICES.md`).

- Use for Three.js work: `threejs-scene-setup`, `threejs-gltf-loading`, `threejs-materials-lighting` (adapted to our pinned `three 0.188.0`, Vite bundling, WebGL2 baseline and `GameLoop`).
- Shared craft/workflow: `web-game-playtest`, `game-loop`, `create-game-assets`, `shader-programming`, `audio-design`, `game-ui-ux`, `game-feel`, `input-systems`, `save-systems`, `camera-systems`, `game-visuals`, `game-docs`, `performance-optimization`.
- Mandatory for final UI/audio/visuals: load `game-ui-ux`, `audio-design`, `game-visuals`, and `create-game-assets` before building those parts; if skills are deferred, use exact `tool_search("skill_<slug>")` or read their `SKILL.md` directly. Do not improvise generic system-font UI or synth-beep SFX as final assets.
- Priority: project `AGENTS.md` + this skill + `references/agent-stack.md` override any upstream advice in imported skills. Unity-only imported skills are not used in web projects; paid AI generation, FMOD/Wwise, new Input System, voice/dialogue are excluded. Do not edit the Noobik VS Monsters stack.

## Tool search triggers (when all skills are deferred)

If PIGUI exposes skills through `tool_search` / On demand, their descriptions are hidden from the system prompt. The project `AGENTS.md` must tell the model to call `tool_search("threejs game production")` or exact `tool_search("skill_threejs_game_production")`, load `skill_threejs_game_production`, and read `references/agent-stack.md`. Use the task triggers there for imported skills (`skill_web_game_playtest`, `skill_game_loop`, `skill_threejs_scene_setup`, `skill_threejs_gltf_loading`, `skill_threejs_materials_lighting`, `skill_create_game_assets`, `skill_shader_programming`, etc.). If `tool_search` misses, read `.agents/skills/<name>/SKILL.md` directly; if Manual only, use `/skill:<name>`.

## Start a new project

Run the web bootstrap from the PIGUI repository:

```powershell
node scripts/web-game-pipeline/bootstrap-web-game.mjs `
  --target "G:\Web Projects\MyGame" `
  --title "My Game" `
  --git-init
```

It creates a self-contained universal web project: TypeScript strict + Vite + Three.js (`WebGLRenderer` / WebGL2 baseline), Vitest unit tests, Playwright smoke test, `AGENTS.md` (local-model operating card), `.agents/skills/threejs-game-production/`, `GameDesign/{contracts.json,intake.md,intake-answers.json,references/,previews/}`, shared `Tools/GamePipeline/` tools (`gameflow`, `game-capture`, `game-verify`, asset wrappers), and a small playable Three.js starter. It does not bind to Yandex Games/GamePush or any other platform SDK. If planning files (`GameDesign/TZ.md`, `references/`, `intake-answers.json`) already exist, pass `--allow-planning` to preserve them instead of moving/deleting.

Then run `npm install` in the project (not during PIGUI self-tests), then:

```powershell
npm run dev          # local dev server
npm run check        # typecheck + vitest + production build + bundle budget check
npm run test:e2e     # Playwright smoke + screenshots into GameDesign/previews/
```

## Sources and style continuity

- Use the approved free sources catalog: `references/sources-catalog.md` — audio, UI/icons, fonts, references, shaders, VFX, 3D characters/animations, 2D, PBR textures and free tools. **Voice/dialogue sources are excluded.** Audacity is installed on the workstation for manual audio preparation; `https://sounds.spriters-resource.com/` is a user-approved, manual-only source (fan-ripped game audio, not CC0/CC-BY).
- When a style-matching asset is missing, follow `references/style-continuity.md`: style lock in `style-bible.json`, `GameDesign/asset-gaps.md`, and the rescue ladder **search → restyle/derive → generate in style → substitute/scope cut → explicit user-approved exception**. Never silently mix styles.

## Order

- **Local-model operating card:** run `npm run game:status` / `npm run game:next` and execute only the next phase; fill `intake-answers.json` including the user's real quote/timestamp in `confirmation` and run `npm run game:apply-intake` (refuses without the quote); fill `style.audioContract` + `audioProfile` roles and render sounds from one family (`npm run check:audio`), fill `uiContract.elementSemantics` + `paletteRules` grounded in 2 reference PNGs and mark controls with `data-ui-role` (`npm run check:ui`, runtime checked by `game:verify`); use `game:capture`/`game:verify` for real screenshots/sidecar and runtime `verifyFlows` (never Pillow/manual previews); commit with `game:checkpoint`; finish ONLY with fresh green `npm run game:final` (requires scripts check/game:capture/game:verify, fresh buildHash and coherence gates). Reference-only files stay in `GameDesign/references/`, never anchors.
- **Intake first (mandatory):** before writing TZ/contracts/code, read `references/contracts.md`, ask the user the mandatory intake questions (genre/theme/mood, gameplay/screen-flow, UI references/tone, audio style/cues, scope) and WAIT for answers. Record them via `GameDesign/intake-answers.json` including `confirmation: { confirmedByUser: true, userQuote, confirmedAt }` and `npm run game:apply-intake` (`askedTopics` covers genre/theme/mood/gameplay/screen-flow/ui/audio/scope, `userConfirmed: true`, `summary`); never invent answers. Then fill all contract sections (including runtime `verifyFlows` + `verifyReport`) and run `check-game-contracts.mjs` / `npm run check:contracts`.

0. Run from the project root so project `AGENTS.md` and `.agents/skills/` are discovered. Read `AGENTS.md`, `references/agent-stack.md`, `references/asset-policy.md`, `references/sources-catalog.md`; write/approve `GameDesign/style-bible.json` (palette, camera, budgets, licenses, `anchors`, `uiContract`, `assetPolicy`, `styleId`/`traits`/`gapPolicy`, and mandatory `theme`/`genre`/`mood`/`motifs.allowed`/`motifs.forbidden` per `style-continuity.md`). Fill `uiContract.references` with 2+ real Game UI Database/Interface In Game takeaways and use downloaded OFL font + icons instead of system fonts/emoji/generic dark panels.
1. Load craft skills before UI/audio/visual work (`game-ui-ux`, `audio-design`, `game-visuals`, `create-game-assets`). Select every asset by **style + theme + genre simultaneously**; reject free assets from another theme/genre/style. Search approved free resources FIRST via `Tools/GamePipeline/asset-broker.mjs` with `--dest-root public/assets` (Poly Haven models/HDRI/textures, ambientCG materials, Kenney CC0 packs) and catalog sources; log at least 2 sources and 3 candidates/rejections per gap with concrete style/theme/genre constraints and mismatch reasons in `GameDesign/asset-gaps.md`. Real fonts, icons, UI kits, models, and audio must come from downloaded CC0/OFL/MIT/ISC/Apache/CC-BY resources or restyled derivatives; every final manifest asset needs `fit: { style, theme, genre }`.
2. Only after documented search may you generate in style. `generate-sprites.mjs`/`generate-sfx.mjs` are placeholder-only (`source.placeholder=true`) and must be replaced before release; never ship them as final UI/SFX. Record 4+ real target-style anchors in `GameDesign/previews/style-anchors/`.
3. Keep provenance in `GameDesign/asset-manifest.json`; fill `GameDesign/contracts.json` and run `check-assets.mjs`, `check-production-assets.mjs` (`npm run check:production-assets`), `check-ui-contract.mjs` (`npm run check:ui`), `check-game-contracts.mjs` (`npm run check:contracts`), or `npm run check:final`; then `check-visuals.mjs`, `contact-sheet.mjs`, `license-report.mjs` from `Tools/GamePipeline/`. The production gate fails generated-only/placeholder manifests, missing search evidence, incomplete style identity/fit, or a missing `uiContract`; the UI gate fails unused downloaded font/icons, off-palette roles, weak references, or missing `ui-menu.png`/`ui-hud.png`.
4. Implement the game using the stack rules: strict TS, composition root `GameApp`, pure state modules, DOM/CSS HUD instead of a heavy framework, cached Three.js objects, zero per-frame allocations, clamped rAF delta, resize/visibility handling, explicit disposal, asset reuse/pooling.
5. Prove behavior with Vitest unit tests + Playwright browser smoke: no console/page errors, canvas visible, real click/keyboard interaction changes state, screenshots captured, production build checked by `check-web-build.mjs`.
6. Measure budgets on the production build in a real browser; record deviations in `GameDesign/decisions.md`. Never claim readiness from dev server, unit tests, or placeholder assets alone.
7. Review the diff for framework/platform drift, paid assets, placeholders, secrets, unused dependencies, and unrelated edits; commit focused checkpoints.

## Keep browser runtime proof real

- Use `npm run test:e2e` (Playwright config starts `vite preview`, opens Chromium, captures `GameDesign/previews/web-start.png` and `web-collected.png`, asserts console errors empty and score changes after clicking the canvas).
- Do not replace the smoke test with a stubbed unit test; the rendered WebGL canvas and real DOM interaction must be exercised.
- If Playwright browsers are not installed, run `npx playwright install chromium` in the project as a deliberate setup step and report it; do not claim browser verification without it.
- No token/credential is ever written to the repo, manifest, or logs; free-only asset policy applies.
- Final proof requires a fresh green `npm run game:final` (`check:final` alias): it requires scripts check/game:capture/game:verify, runs build, capture/verifyFlows in Chromium (including real flow-state screenshots and hold/keyDown/keyUp actions), freshness checks for captures/verify/perf buildHash, `check:production-assets`, `check:ui`, `check:contracts`, attribution and git state. Unfinished builds and stale sidecars/perf/verify reports are rejected. `npm run game:gate final` validates existing evidence read-only without rewriting `qa-evidence.md`; `npm run game:checkpoint` commits source only (no generated evidence/.pi) and refuses staged secrets. Run the agent from the project root (restart the session there after CLI bootstrap).

## Verification status of this scaffold

- Verified in PIGUI self-tests: bootstrap contract, strict TS semantic/syntax checks for the pure starter modules (`GameState`/`GameLoop`), shared asset tools (`generate-sprites`, `generate-sfx`, `check-assets`, `check-web-build`), and live CLI bootstrap + real Poly Haven fetch into `public/assets`.
- Not verified in PIGUI self-tests: `npm install`, `vite build`, and the Playwright Chromium run. The bootstrap intentionally does not install packages during self-tests, so browser runtime and production-bundle claims stay unverified until `npm install`, `npx playwright install chromium`, `npm run check`, and `npm run test:e2e` pass in the generated project.

## Free-only rules

No paid assets, subscriptions, or generation APIs. No Unity Asset Store scraping. Sketchfab stays optional/token-gated only via process env; never print tokens. Reuse the shared asset manifest/license/visual QA scripts.
