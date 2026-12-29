# Game Contracts & Intake Workflow

Every production game project keeps machine-readable contracts in `GameDesign/contracts.json` and a human-readable intake log in `GameDesign/intake.md` / `GameDesign/decisions.md`. The gate `Tools/GamePipeline/check-game-contracts.mjs` validates them together with `GameDesign/style-bible.json`, `GameDesign/asset-manifest.json`, source code, screenshots, `GameDesign/perf-report.json`, QA evidence and `ATTRIBUTION.md`.

## 1. Mandatory intake before TZ/code (ask the user)

Before writing the TZ, filling contracts, or implementing gameplay/UI/audio, the agent must ask the user and **wait for answers** about:

1. **Genre / theme / mood** — genre, setting/theme, mood, audience, visual tone, forbidden motifs (gore, humor, modern/sci-fi, etc.).
2. **Gameplay / screen-flow** — core player verbs, win/lose/restart, target session length, required states/screens (`menu`, `playing`, `paused`, `gameover`, `victory`, settings, etc.) and transitions.
3. **UI** — 2–3 reference screens (Game UI Database / Interface In Game etc; references only), font/icon/UI-kit preferences, must-have screens, forbidden UI clichés. The confirmed choice fills `style-bible.json -> uiContract`.
4. **Audio** — sound style/timbre, required cues (music, ambient, footsteps, actions, hurt, win/lose, UI), mute/volume expectations, licensing constraints.
5. **Scope / platform** — target devices/viewports, must-have features, stretch vs out-of-scope, explicit exceptions.

Record the user's answers in `GameDesign/contracts.json -> intake` (preferably by filling `GameDesign/intake-answers.json` with the explicit confirmation block and running `gameflow.mjs apply-intake`):

```json
{
  "askedTopics": ["genre", "theme", "mood", "gameplay", "screen-flow", "ui", "audio", "scope"],
  "userConfirmed": true,
  "summary": "User-confirmed summary of the answers...",
  "confirmation": {
    "confirmedByUser": true,
    "userQuote": "Exact quote of the user's confirmation",
    "confirmedAt": "2026-01-01T00:00:00.000Z"
  }
}
```

Also log the questions/answers in `GameDesign/intake.md` and `GameDesign/decisions.md`. Never invent the user's answers; do not start implementation until `userConfirmed` is true and the user's intake approval is recorded in `GameDesign/decisions.md`. `apply-intake` refuses without `confirmation.confirmedByUser: true`, a non-empty `userQuote` and `confirmedAt`, and never sets confirmation itself; the gate requires the quote to appear in `decisions.md`. Small implementation defaults can be chosen only after the intake topics are answered.

## 2. Contract sections in `GameDesign/contracts.json`

- **gameplay** — `title`, `coreVerbs` (≥2), `states` (must include `menu`, `playing`, `gameover`), `transitions` (valid states + trigger; every declared state must be reachable from `menu`), `winCondition`, `loseCondition`, `restart`, `targetSessionSeconds > 0`. Web projects additionally need runtime `verifyFlows` (see Three.js contracts.md); Unity relies on real EditMode/PlayMode evidence in `GameDesign/unity-evidence.json`.
- **audio** — `autoplayUnlock: true`, `volumeControls` includes `master`/`music`/`sfx`, `cues: [{ id, intent, assetId, bus: music|sfx|ui|ambient, loop }]`. Every cue must reference a non-placeholder `audio` asset in the manifest and appear in source/AudioService; real downloaded audio is required by the production asset gate. Test gesture unlock, mute/volume persistence.
- **copy** — `language`, `title` (matches `style-bible.title`), `tone`, `requiredStrings` for `menu`/`win`/`lose`/`controls`/`credits` (each string must be referenced in Unity source under `Assets/`; web projects additionally assert win/lose/credits in runtime `verifyFlows`), `forbidden` strings (default `TODO`, `lorem ipsum`, `{{TITLE}}`). No placeholder copy or banned strings in UI/README.
- **feel** — `events: [{ id, feedback: ["sfx:<cueId>", "vfx:..."], reducedMotion }]`. Every event must be referenced in gameplay code, include an `sfx` cue and a second channel, and define a reduced-motion fallback.
- **save** — `version`, `storage`, `key` (must appear in source), `fields` (non-empty object), `reset: true`, `migration`, `corruptionFallback`. Unit/e2e tests cover corruption fallback, reset and reload persistence.
- **controls** — `devices`, `inputMap` (`action`/`keys`), `focusManagement`, `touchTargetPx >= 44`, `viewports` (desktop + mobile), `reducedMotion: true`. E2E covers keyboard-only navigation, focus/Escape behavior, and viewport screenshots.
- **perfQa** — `browser`, numeric `metrics` (`frameMs`, `heapMB`, `drawCalls`, `triangles`, `initialBundleBytes`), `buildDir` (optional; defaults to `dist/`, `Builds/WebGL/`, `Build/WebGL/`, `build/`, or `Build/`), `screenshots` (≥2 real rendered PNG files under `GameDesign/previews/`, at least 64x64), `perfReport` (JSON with `avgFrameMs`, `drawCalls`, `triangles`, `heapMB`, `initialBundleBytes` and the 64-char `buildHash` matching the current build; Unity perf report is written from `GameDesign/unity-evidence.json` by `check-unity-evidence.mjs --write-perf-report`; frame overage requires `deviationReason` recorded/approved in `GameDesign/decisions.md`), `verifyReport` (web only), and `evidence` (`GameDesign/qa-evidence.md`; `gameflow final` writes `Final gate status: PASS|FAIL`). The gate measures the actual startup bundle bytes on disk against `initialBundleBytes`.
- **attribution** — `file` exists and contains `license.attribution` for every non-CC0 asset in the manifest; `includeInCredits: true`.

Existing contracts also remain required: `style-bible.json` style/theme/genre/mood/motifs, `uiContract`, `assetPolicy`, `anchors`, production asset/search evidence and UI contract (`check-production-assets.mjs`, `check-ui-contract.mjs`).

### Audio/UI coherence (both platforms)

- `style.audioContract` + `audioProfile` on every audio asset + `role` on every cue are enforced by `check-audio-contract.mjs`: one family, texture palette, forbidden traits, 2 structured sound references, required role coverage, measured WAV brightness/noise bounds and max spread (mixing pixel/8-bit blips with orchestral/noisy sounds fails).
- `style.uiContract.elementSemantics` + `paletteRules` are enforced by `check-ui-coherence.mjs`: semantic roles with downloaded icon assets (`uiRole` + path/title keyword match), source references, 2 real reference PNGs under `GameDesign/references/` grounding every palette role color, contrast thresholds and max saturation (neon/over-saturated UI fails). See the Three.js `references/contracts.md` for the exact schema/keywords.
- Unity scans `Assets/**/*.cs|uss|uxml` for icon/palette references instead of `data-ui-role` DOM checks; the coherence gates run in `gameflow assets|ui|final` (including `check-audio-contract.mjs` and `check-ui-coherence.mjs`).

## 3. Local-model workflow and gates

For local models do not read every reference at once. Run:

```powershell
node Tools/GamePipeline/gameflow.mjs status
node Tools/GamePipeline/gameflow.mjs next
node Tools/GamePipeline/gameflow.mjs apply-intake
node Tools/GamePipeline/gameflow.mjs gate <intake|style|assets|gameplay|ui|evidence|final>
node Tools/GamePipeline/gameflow.mjs checkpoint --message "phase: message"  # source only; excludes generated evidence/.pi and blocks secrets
node Tools/GamePipeline/gameflow.mjs gate final  # read-only validation of existing final evidence
node Tools/GamePipeline/gameflow.mjs final
```

Web projects additionally have npm wrappers (`game:status`, `game:next`, `game:apply-intake`, `game:gate`, `game:capture`, `game:verify`, `game:checkpoint`, `game:final` / `check:final`); `game:final` requires those scripts and fails instead of skipping missing steps. Unity projects have no npm scripts: `gameflow` detects Unity by `ProjectSettings/ProjectSettings.asset` / `Assets/Game`, scans `Assets/**/*.cs|uss|uxml` for UI/copy/audio/save references, skips web-only `@font-face` and captures sidecar checks, and uses `check-unity-evidence.mjs --write-perf-report` to validate `GameDesign/unity-evidence.json` (real EditMode passed/failed, PlayMode passed/failed, High-stripping WebGL build output, measured metrics, previews) and write a fresh perf report with `buildHash`. `gameflow gameplay|evidence|final` use this Unity evidence path. Completion for a project with a user-confirmed `GameDesign/contracts.json` requires a fresh successful final gate; a partial check/unit test is not enough (unconfirmed bootstrap skeletons are not forced to run final before intake). Reference-only files live in `GameDesign/references/` and can never be anchors. Web UI previews are accepted only with a matching `GameDesign/captures.json` sidecar from `game:capture` whose `buildHash` matches the current build; fake Pillow previews must not be used.

The gate fails unconfirmed intake, invalid/empty sections, unknown states/transitions, placeholder/unknown audio cues, missing copy strings or banned placeholders, unmapped feel events, unused save keys, touch targets below 44px, missing screenshots/perf report/evidence, over-budget metrics without a documented deviation, and missing non-CC0 attribution. Gates are a minimum bar — screenshots, audio and gameplay still need human review for taste and fun.
