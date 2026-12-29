---
name: unity-game-production
description: "Use when PIGUI creates or extends a Unity game: bootstrap a free-only project on the default agent stack, gather CC0 assets, generate models/sprites/SFX/particles deterministically, assemble and test in Unity via MCP, review visuals, and produce a verified WebGL release build."
---

# Unity Game Production

Use this skill for agent-driven Unity game work where the result must stay free, reproducible, and reviewed instead of becoming generic AI slop.

## Default stack for every new project

All new projects use the combined PIGUI agent stack in `references/agent-stack.md`: the optimized Noobik WebGL/GamePush stack plus our free-asset/QA automation. Read it before bootstrap or gameplay changes. Existing projects with their own `.ai-memory/STACK.md` keep their local stack (never edit Noobik VS Monsters from here).

The agent stack fixes: Unity `6000.3.24f1`, URP `17.3.0` (Renderer2D for 2D, Forward for 3D), uGUI + TMP static atlases, LitMotion `2.0.2`, UniTask `2.5.11` (no runtime coroutines), VContainer `1.19.0` with Project → Scene scopes, ZString `2.6.0`, MemoryPack `1.21.4` + GamePush save field `saveDataBase64`, old Input Manager (`activeInputHandler: 0`, no Input System), custom camera, Unity Audio + AudioMixer, `UnityEngine.Pool.ObjectPool<T>`, GamePush SDK `2.02.0`, ProBuilder. WebGL High-stripping release build is the required proof; Windows capture is dev-only.

## Imported craft skills (Apache-2.0)

Selected upstream skills from `gamedev-skills/awesome-gamedev-agent-skills` @ `2edd54a2` are installed in `.agents/skills/` with mandatory PIGUI overrides in each `SKILL.md` (see `docs/third-party/awesome-gamedev-agent-skills/UPSTREAM.md`, `LICENSE`, `NOTICE` and `.agents/skills/THIRD_PARTY_NOTICES.md`).

- Use for Unity work: `unity-build-size`, `unity-animation`, `unity-physics`, `unity-scriptableobjects`, `unity-tilemap-2d`; `unity-navmesh` only with opt-in `com.unity.ai.navigation` package approval.
- Shared craft/workflow: `game-loop`, `web-game-playtest`, `create-game-assets`, `shader-programming`, `audio-design`, `game-ui-ux`, `game-feel`, `input-systems`, `save-systems`, `camera-systems`, `game-visuals`, `game-docs`, `performance-optimization`.
- Priority: project `AGENTS.md` + this skill + `references/agent-stack.md` override any upstream advice in imported skills. Conflicting upstream skills (`unity-input-system`, Addressables/headless-CI, FMOD/Wwise, paid AI generation, coroutines, PlayerPrefs saves) are not imported or are explicitly disabled by their PIGUI override blocks. Do not edit the Noobik VS Monsters stack.

## Tool search triggers (when all skills are deferred)

If PIGUI exposes skills through `tool_search` / On demand, their descriptions are hidden from the system prompt. The project `AGENTS.md` must tell the model to call `tool_search("unity game production")` or exact `tool_search("skill_unity_game_production")`, load `skill_unity_game_production`, and read `references/agent-stack.md`. Use the task triggers there for imported skills (`skill_game_loop`, `skill_web_game_playtest`, `skill_unity_build_size`, `skill_unity_mcp_orchestrator`, `skill_unity_animation`, `skill_unity_physics`, `skill_unity_scriptableobjects`, `skill_unity_tilemap_2d`, `skill_unity_navmesh`, etc.). If `tool_search` misses, read `.agents/skills/<name>/SKILL.md` directly; if Manual only, use `/skill:<name>`.

## Start a new game project

Run the bootstrap from the PIGUI repository; it creates a standalone Unity project (default `6000.3.24f1`) with pinned packages (including URP/uGUI, old Input Manager), `unity-game-production` skill, `agent-stack.md`, root `AGENTS.md`, `Tools/GamePipeline`, `GameDesign/`, and the reusable `GameKit` starter. Then complete the stack activation checklist from `agent-stack.md` (MemoryPack/GamePush/URP assets/AudioMixer/scopes) before gameplay:

```powershell
node scripts/unity-game-pipeline/bootstrap-unity-project.mjs `
  --target "G:\Unity Projects\MyGame" `
  --title "My Game" `
  --unity "G:\UnityHub\6000.3.24f1\Editor\Unity.exe" `
  --git-init
```

It resolves packages once in batchmode during creation (so the project opens cleanly), then the Editor is opened live and packages are never resolved with batchmode again. If planning files (`GameDesign/TZ.md`, `references/`, `intake-answers.json`) already exist, pass `--allow-planning` to preserve them. The starter `Assets/Game/GameKit/` has its own asmdef folders: `GameProgress`, storage-agnostic `GameSettings`, `SceneQuality`, `GameBuild`, and `GameKit` tests. Put game-specific code in `Assets/Game/Scripts/Runtime`, `Assets/Game/Editor`, and `Assets/Game/Tests/...` with the game's own asmdefs — never put two asmdef files in one folder.

## Sources and style continuity

- Use the approved free sources catalog: `references/sources-catalog.md` — audio, UI/icons, fonts, references, shaders, VFX, 3D characters/animations, 2D, PBR textures and free tools. **Voice/dialogue sources are excluded.** Audacity is installed on the workstation for manual audio preparation; `https://sounds.spriters-resource.com/` is a user-approved, manual-only source (fan-ripped game audio, not CC0/CC-BY).
- Mandatory asset workflow: load craft skills (`game-ui-ux`, `audio-design`, `game-visuals`, `create-game-assets`) before UI/audio/visual work. Search at least 2 free sources and log at least 3 candidates/rejections per gap in `GameDesign/asset-gaps.md` BEFORE choosing `generate`; never write "внешние паки не требуются". `generate-sprites.mjs`/`generate-sfx.mjs` are placeholder-only (`source.placeholder=true`) and must not ship as final UI/SFX. Real downloaded CC0/OFL/MIT/ISC/Apache/CC-BY resources or restyled derivatives are required for production; store 4+ real target-style anchors (no legacy template anchors).
- When a style-matching asset is missing, follow `references/style-continuity.md`: style lock in `style-bible.json`, `GameDesign/asset-gaps.md`, and the rescue ladder **search → restyle/derive → generate in style → substitute/scope cut → explicit user-approved exception**. Never silently mix styles.

## Order

- **Local-model operating card:** run `node Tools/GamePipeline/gameflow.mjs status` / `next` and execute only the next phase; fill `intake-answers.json` including the user's real quote/timestamp in `confirmation` and run `apply-intake` (refuses without it); fill `style.audioContract` + `audioProfile`/cue `role` (one sound family) and `uiContract.elementSemantics`/`paletteRules` (semantic icons + 2 reference PNGs in `GameDesign/references/`), run `check-audio-contract.mjs` and `check-ui-contract.mjs` + `check-ui-coherence.mjs`; keep reference-only files in `GameDesign/references/` (never anchors); commit with `checkpoint`; record real EditMode/PlayMode/build metrics in `GameDesign/unity-evidence.json` and run `check-unity-evidence.mjs --project . --write-perf-report`; finish ONLY with fresh green `gameflow.mjs final` (not partial checks). Unity final scans `Assets/**/*.cs|uss|uxml` and skips web-only `@font-face`/captures-sidecar/npm checks.
- **Intake first (mandatory):** before writing TZ/contracts/code, read `references/contracts.md`, ask the user the mandatory intake questions (genre/theme/mood, gameplay/screen-flow, UI references/tone, audio style/cues, scope) and WAIT for answers. Fill `GameDesign/intake-answers.json` including `confirmation: { confirmedByUser: true, userQuote, confirmedAt }` with the user's real quote and run `node Tools/GamePipeline/gameflow.mjs apply-intake` (`askedTopics` covers genre/theme/mood/gameplay/screen-flow/ui/audio/scope, `userConfirmed: true`, `summary`); `apply-intake` refuses without the explicit confirmation and never invents it. Never invent answers; do not implement until the user confirms. Then fill all contract sections and run `check-game-contracts.mjs --project .`.

1. Read the game brief and write/approve `GameDesign/style-bible.json` (palette, camera, budgets, license allowlist; mandatory `styleId`/`traits`/`gapPolicy`, `theme`, `genre`, `mood`, `motifs.allowed`/`forbidden`, and `uiContract` per `references/style-continuity.md`). Every asset must match style + theme + genre simultaneously; free outliers from another theme/genre/style are rejected. `uiContract` requires 2+ real UI references with takeaways, downloaded OFL `fontAsset`, `iconPack`, palette roles from `style.palette`, concrete `layout`, and anti-slop `forbidden` rules.
2. Search approved free sources first (`references/sources-catalog.md`) with `Tools/GamePipeline/asset-broker.mjs`; log ≥2 sources and ≥3 candidates/rejections per gap with concrete style/theme/genre constraints and mismatch reasons in `GameDesign/asset-gaps.md` (semicolon-separated) before generating anything:
   - Poly Haven: textures/materials, HDRI (`kind hdri`), models (`kind model`, reads glTF include files);
   - ambientCG: CC0 materials (`kind material`);
   - Kenney: CC0 packs (`kind pack`, search downloads signed ZIP and extracts under `Assets/`);
   - Sketchfab: optional, token-gated (`SKETCHFAB_API_TOKEN` from process env only).
     Downloads are cached in `Library/AssetCache` by default (`--cache <dir>` overrides); fetch writes the manifest entry with SHA-256, license, author, and provider URL. Never pass tokens on the command line or store them in the repo/manifest/logs.
3. Generate what is missing deterministically only after documented search:
   - hard-surface 3D with `npx -y sculta-3d@0.4.7 eval --strict --critique` (record version and script in the manifest);
   - 2D sprites with deterministic `generate-sprites.mjs` are **placeholder-only** (`source.placeholder=true`) — replace with real CC0/OFL/restyled assets for production (local Aseprite MCP optional);
   - SFX with deterministic `generate-sfx.mjs` are **placeholder-only** (`source.placeholder=true`) — replace with real CC0/restyled/audacity-prepared sounds for production;
   - particles as Unity prefabs using generated textures.
4. Register every asset in `GameDesign/asset-manifest.json` (including `fit: { style, theme, genre }`) and run `check-assets.mjs`, `check-production-assets.mjs --project .`, `check-ui-contract.mjs --project .` and `check-game-contracts.mjs --project .` until all exit 0. Validation enforces hashes/bytes, licenses/author/attribution (non-CC0 needs attribution), generated previews, model/sprite/texture/audio budgets, real downloaded resources, no placeholder generators, search evidence in `asset-gaps.md`, 4+ real anchors, complete style identity (`theme`/`genre`/`mood`/`motifs.allowed`), and per-asset fit metadata. Production readiness requires the production asset gate to pass.
5. Use the existing `unity-mcp-skill` (CoplayDev MCP for Unity) to import assets, edit scripts/scenes, run EditMode/PlayMode tests, read console, and capture Game View evidence. The official CLI path works when MCP tools are not exposed as direct agent tools.
6. Prove behavior with real EditMode + PlayMode tests and a clean console; include `SceneQuality.Validate()` in a PlayMode test to catch missing materials, invalid/pink shaders, and non-finite transforms. Capture start/pause/win/lost (or feature-specific) screenshots. For stack projects the release proof is a High-stripping WebGL build plus browser run/screenshots; Windows capture is dev evidence only. Record real commands/counts/build output/metrics in `GameDesign/unity-evidence.json` and run `check-unity-evidence.mjs --project . --write-perf-report`; `gameflow gameplay|evidence|final` verify that evidence and write a fresh `perf-report.json` with matching `buildHash`.
7. Run the visual and anti-slop gates:
   - `check-ui-contract.mjs --project .` requires complete `uiContract`, downloaded font/icon assets referenced in Unity source under `Assets/` (`.cs`/`.uss`/`.uxml`; web projects require `@font-face`/`font-family`), palette role colors used in source, and real `GameDesign/previews/ui-menu.png`/`ui-hud.png`; never ship system-font/emoji-icon/improvised-dark-panel UI;
   - `check-game-contracts.mjs --project .` requires user-confirmed intake and complete gameplay/screen-flow, audio cues, copy, feel, save, controls/accessibility, perf/QA evidence and attribution contracts (`GameDesign/contracts.json`, `intake.md`, `qa-evidence.md`, `perf-report.json`, `ATTRIBUTION.md`);
   - `check-visuals.mjs` decodes PNGs and checks minimum size, brightness range, palette coverage, magenta/missing-shader pixels, unique colors, and distinct files;
   - `contact-sheet.mjs` composes the preview set into `GameDesign/previews/contact-sheet.png` for human review;
   - `license-report.mjs` writes `GameDesign/license-report.md` with downloaded obligations and generated sources.
8. Build the release target through the live Editor CLI. For stack projects this is WebGL with Brotli/WebGL2/ETC2/High stripping and `link.xml`; verify it in a browser and measure budgets on that build. Windows Standalone + capture driver is optional dev smoke only. Keep `runInBackground` at baseline and reset Editor test settings after PlayMode.

## Keep the Editor open during local tests and builds

Use the official Unity MCP CLI against the already-open Editor instead of closing it or launching `Unity.exe -batchmode` on the same project:

```powershell
uvx --from mcpforunityserver==10.3.0 unity-mcp status
uvx --from mcpforunityserver==10.3.0 unity-mcp editor console --clear
uvx --from mcpforunityserver==10.3.0 unity-mcp editor tests --mode EditMode --async --failed-only
uvx --from mcpforunityserver==10.3.0 unity-mcp editor tests --mode PlayMode --async --failed-only
# read job_id from the JSON output, then poll until resultState is Passed/Failed:
uvx --from mcpforunityserver==10.3.0 unity-mcp -f json editor poll-test <job_id> --failed-only
uvx --from mcpforunityserver==10.3.0 unity-mcp editor console --type error --count 10
uvx --from mcpforunityserver==10.3.0 unity-mcp build run --target windows64 --output "<Project>/Builds/Windows/Game.exe"
uvx --from mcpforunityserver==10.3.0 unity-mcp build status <build-job-id>
uvx --from mcpforunityserver==10.3.0 unity-mcp code execute -f Tools/GamePipeline/reset-editor-settings.cs
```

Rules learned on this host:

- Wait until Unity finishes compiling/importing after script or asset edits before starting a test job. Editing while tests run triggers a domain reload and kills the PlayMode Test Runner (NullReference in `PlayModeRunTask`). Use `code execute` with `AssetDatabase.Refresh(ForceSynchronousImport)` if a newly added file has no `.meta` yet.
- Launch Unity with a quoted project path when it contains spaces: `Start-Process Unity.exe -ArgumentList '-projectPath "G:\Unity Projects\MyGame"'`.
- PlayMode tests load the game scene additively and unload only that scene in `[UnityTearDown]`; never replace the user's active scene with `LoadSceneMode.Single` in tests run from the open Editor.
- A failed PlayMode run can leave `Assets/InitTestScene*.unity`; return to the main scene via the Editor menu, remove the temporary scene asset, and rerun after compilation is complete.
- On MCP v10.3.0 a live PlayMode run may persist `EditorSettings.enterPlayModeOptions = DisableDomainReload`. Reset it with `code execute -f Tools/GamePipeline/reset-editor-settings.cs` while the Editor stays open; do not hand-edit settings under a running Editor.
- Do not run `Unity.exe -batchmode -runTests` on the same project while its Editor is open. Batchmode is only for a separate clean clone or CI agent (and for one-time package resolution during bootstrap before the live Editor opens).
- `unity-mcp raw` loses quotes in PowerShell; use `code execute -f <file.cs>` for C# snippets and menu commands via `editor menu`.
- Keep `runInBackground` at project baseline; MCP/Test Framework must not leave persistent project-setting diffs after tests.

## Free-only rules

- No paid asset packs, subscriptions, or generation APIs.
- Never call Unity MCP `generate_model`, `generate_image`, or `generate_audio`; they require paid providers (`tripo`, `meshy`, `fal`, `openrouter`).
- Unity Asset Store is not an unattended source (no public API and manual/account constraints).
- Sketchfab downloads require a token from the process environment only; never write tokens or credentials into the repository, manifest, or logs.
- Read `references/asset-policy.md` before adding an asset source.

## Agent stack and legacy boundary

- New projects: follow `references/agent-stack.md` strictly (DI scopes, UniTask + CancellationToken, uGUI+TMP, old Input Manager, URP, GamePush/MemoryPack save, ObjectPool, LitMotion/ZString rules, WebGL settings/budgets).
- Existing projects keep their own stack; do not modify `Noobik VS Monsters` from this skill.
- `AgentArenaSlice` and `LumenMemory` are legacy automation proofs (Input System, UI Toolkit, coroutines, Built-in Standard, Windows capture). Reuse their asset/QA automation ideas, never their old stack choices.

## Anti-slop gate

- One approved palette/camera/silhouette language plus matching theme and genre; reject assets that clash by style, theme, or genre even if they are free. Every final asset carries `fit: { style, theme, genre }`.
- UI follows `uiContract`: real reference takeaways, downloaded OFL font and real icons actually used in code, palette roles from `style.palette`, concrete layout, and `ui-menu.png`/`ui-hud.png` screenshots; no system fonts, emoji icons, or generic dark panels.
- `GameDesign/contracts.json` covers intake, gameplay/screen-flow, audio, copy, feel, save, controls/accessibility, perfQa and attribution; fill it after user intake confirmation and keep `check-game-contracts.mjs` green.
- Every downloaded/generated asset has provenance, license, SHA-256, and required attribution in the manifest.
- No missing materials, pink shaders, empty previews, placeholder art, clipped audio, or unreadable gameplay from the fixed camera.
- A real built-player screenshot set plus contact sheet is mandatory; unit tests alone do not prove visual quality.
- Keep each slice small and prove reusability with a second genre. Existing proofs: `AgentArenaSlice` (3D top-down arena) and `LumenMemory` (2D memory grid with pause/settings/save/audio/particles, built only from bootstrap + pipeline).
