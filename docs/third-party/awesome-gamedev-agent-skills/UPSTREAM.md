# Upstream: awesome-gamedev-agent-skills

- Repository: https://github.com/gamedev-skills/awesome-gamedev-agent-skills
- Pinned commit: `2edd54a2af7234030770e862b155057df79988be`
- Release at import: `3.1.0`
- License: Apache-2.0 (`LICENSE`), NOTICE preserved verbatim (`NOTICE`)
- Imported: selected skills only; every imported `SKILL.md` carries a
  `PIGUI adaptation (mandatory override)` section.

## Imported skills

| PIGUI skill                  | Upstream path                                   | Adaptation                                                                                                                                                              |
| ---------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `game-loop`                  | `skills/workflows/game-loop`                    | Runs under PIGUI stack; WebGL/release proof and free-only rules win; pause/cap loops; no paid AI providers.                                                             |
| `web-game-playtest`          | `skills/web-engines/web-game-playtest`          | Used with our Playwright preview server / Unity WebGL build; screenshots go to `GameDesign/previews/`; state via DOM or explicit debug hook.                            |
| `unity-build-size`           | `skills/unity/unity-build-size`                 | Target Unity `6000.3.24f1` WebGL; use `references/platform-web.md`; Disk Size LTO note applies; no Addressables.                                                        |
| `threejs-scene-setup`        | `skills/web-engines/threejs-scene-setup`        | Our stack pins `three 0.188.0` + Vite + WebGL2 baseline; `GameLoop`/custom camera; WebGPU/import-map/OrbitControls only opt-in.                                         |
| `threejs-gltf-loading`       | `skills/web-engines/threejs-gltf-loading`       | Same pinned Three.js stack; local decoders under `public/assets`; validate with our module budgets.                                                                     |
| `threejs-materials-lighting` | `skills/web-engines/threejs-materials-lighting` | URP-like PBR budgets for universal web; post-processing opt-in; style palette wins.                                                                                     |
| `create-game-assets`         | `skills/disciplines/create-game-assets`         | Free-only catalog and deterministic generators only; AI-generation/paid-provider handoff is disabled; use our manifest/QA/style-continuity.                             |
| `shader-programming`         | `skills/disciplines/shader-programming`         | Map to Unity URP Shader Graph/HLSL and Three.js `ShaderMaterial`; no Shadertoy copying; WebGL fillrate budgets.                                                         |
| `audio-design`               | `skills/disciplines/audio-design`               | Map to Unity AudioMixer and Web Audio; FMOD/Wwise and voice/dialogue ducking excluded; Audacity available for manual prep.                                              |
| `game-ui-ux`                 | `skills/disciplines/game-ui-ux`                 | Map examples to uGUI+TMP (Unity) and DOM/CSS (Three.js); old Input Manager/pointer input; accessibility rules kept.                                                     |
| `game-feel`                  | `skills/disciplines/game-feel`                  | LitMotion timings, UniTask/timestamp logic (no runtime coroutines), no DOTween/Cinemachine.                                                                             |
| `input-systems`              | `skills/disciplines/input-systems`              | Unity uses old Input Manager (`activeInputHandler: 0`); no new Input System; Three.js uses DOM/Pointer wrappers; action mapping/deadzones/buffering kept.               |
| `save-systems`               | `skills/disciplines/save-systems`               | Unity canonical save is GamePush `saveDataBase64` + MemoryPack; Three.js localStorage/IndexedDB; use atomic/version/migration/round-trip patterns, never replace stack. |
| `camera-systems`             | `skills/disciplines/camera-systems`             | No Cinemachine; custom camera MonoBehaviour / Three.js camera; follow/deadzone/look-ahead patterns kept.                                                                |
| `game-visuals`               | `skills/disciplines/game-visuals`               | URP/Three.js rendering choices within our WebGL performance budgets; no paid assets; palette/style-bible wins.                                                          |
| `game-docs`                  | `skills/workflows/game-docs`                    | Sync with `GameDesign/decisions.md`, `style-bible.json`, `asset-gaps.md`; don't overwrite project docs.                                                                 |
| `performance-optimization`   | `skills/disciplines/performance-optimization`   | Measure on release WebGL/Three.js production build; budgets from agent-stack; Godot `frame_stats.gd` not applicable.                                                    |
| `unity-animation`            | `skills/unity/unity-animation`                  | Unity `6000.3.24f1` URP; no new packages; runtime async via UniTask when needed.                                                                                        |
| `unity-physics`              | `skills/unity/unity-physics`                    | Unity `6000.3.24f1`; Fixed Timestep 0.02; collision matrix minimal.                                                                                                     |
| `unity-scriptableobjects`    | `skills/unity/unity-scriptableobjects`          | SO for config/data only; VContainer owns DI and mutable state scopes; no static mutable state.                                                                          |
| `unity-tilemap-2d`           | `skills/unity/unity-tilemap-2d`                 | 2D Unity projects use URP Renderer2D; built-in 2D tilemap packages already in template.                                                                                 |
| `unity-navmesh`              | `skills/unity/unity-navmesh`                    | Requires opt-in `com.unity.ai.navigation` package (not in default template); install only with user approval.                                                           |

## Deliberately not imported

- **Other engines:** Godot, Unreal, Roblox, Phaser, PixiJS, Ebitengine, LÖVE, pygame, Bevy, Defold — not our engine stacks.
- **`unity-input-system`:** directly conflicts with the fixed old Input Manager / `activeInputHandler: 0`.
- **`unity-build-pipeline` and `unity-csharp-scripting`:** their Addressables/headless-CI/coroutine patterns conflict with PIGUI stack; useful fragments are already covered by `agent-stack.md`, `unity-build-size`, and our live-MCP workflow.
- **`dialogue-systems`, `visual-novel`:** voice/dialogue was explicitly excluded by the user.
- **`steam-publish`, `game-jam`, `prototype-fast`, genres, `router`:** optional/out of current scope; our two production skills remain the entrypoints. Can be imported later on request.
- **`unity-input-system`, FMOD/Wwise, paid AI handoff:** forbidden by the fixed stack / free-only policy.
