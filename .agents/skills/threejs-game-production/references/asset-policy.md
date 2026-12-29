# Asset policy for universal Three.js web games

## Free-only sources and licenses

- Downloaded licenses allowed by default: `CC0-1.0`; `CC-BY-4.0`, `CC-BY-3.0`, `OFL-1.1`, `MIT`, `ISC`, `Apache-2.0` only with a non-empty `license.attribution`. Reject `Unknown`, `NC`, `ND`, and `SA` in this pipeline.
- Record every downloaded asset in `GameDesign/asset-manifest.json`: provider, URL, title, author, SPDX license, attribution (required for every non-CC0 license), SHA-256, bytes, local path under `public/assets/`.
- Record every generated asset: generator tool/version, source script, SHA-256, bytes, `Project-Internal`, and a preview where applicable.
- Allowed free sources with public APIs: Poly Haven (models, textures/materials, HDRI), ambientCG (materials), Kenney (CC0 ZIP packs — UI, icons, 2D, 3D, audio). Sketchfab is optional and authenticated (`SKETCHFAB_API_TOKEN` from process env only, CC0 filter only; never print or store the token).
- The asset broker stores downloads under `--dest-root public/assets` for web projects; local download cache is `Library/AssetCache` by default (`--cache` overrides).
- Web-specific import rules: model triangles within `style.budgets.modelTriangles`; textures ≤2048 and within `style.budgets.textureSize`; compressed formats (WebP/KTX2/GLB) are preferred for runtime, originals may stay in the manifest; audio WAV sources pass `check-assets` duration/peak/silence gates and are converted to OGG/Opus when appropriate.
- Visual QA (`check-visuals.mjs`) requires distinct non-empty PNG previews in the style palette with readable brightness and no magenta/missing-texture pixels; `contact-sheet.mjs` composes them for human review; `license-report.mjs` records downloaded obligations and generated provenance.
- Keep runtime assets under `public/assets/` or Vite imports; never depend on paid CDNs/asset services; never bundle secrets/tokens; do not ship huge CC0 packs that exceed the `dist`/memory budgets without explicit approval recorded in `GameDesign/decisions.md`.
- The style bible is the visual authority. Placeholder art, unlicensed internet images, and assets without provenance do not ship.
- Full approved free source catalog: `sources-catalog.md` (audio, UI/icons, fonts, references, shaders, VFX, 3D, 2D, PBR, tools). **Voice/dialogue is out of scope.** Audacity is available on the workstation for manual audio prep (trim/loop/loudness/export).
- Reference-only sources (ArtStation, Behance, Game UI Database, museum collections, Shadertoy ideas, etc.) must never enter `public/assets/` or the manifest as shippable assets; keep them as references in `GameDesign/decisions.md`/`style-bible.json`.
- `https://sounds.spriters-resource.com/` is a **user-approved manual-only exception**: free to access but fan-ripped game audio with rights held by original game owners, not CC0/CC-BY. Use only on explicit user instruction, never auto-download, record the source URL, and do not take voice/dialogue clips.

## UI art-direction contract (anti-slop)

- Before writing interface code load `game-ui-ux`, `create-game-assets`, and `game-visuals`. UI must not be improvised from system fonts, emoji/unicode icons, or generic dark panels.
- Fill `style-bible.json -> uiContract`: `references` are structured `{ source, title, takeaway }` objects (at least 2 real reference screens, e.g. Game UI Database / Interface In Game; reference-only, stored in `GameDesign/references/`, never anchors), `fontAsset` (manifest id of a downloaded font), `iconPack`, `paletteRoles` (`background`, `surface`, `text`, `primary`, `accent`, `danger` mapped to `style.palette` hex colors and actually used in CSS/DOM), `layout` (`menu`, `hud`, `cards` concrete compositions), and `forbidden` anti-slop rules.
- Register downloaded `font`/`icon`/`ui` assets in `asset-manifest.json` with provenance and `fit`; default production minimum is 4 downloaded assets including `audio`, `font`, `icon` and a visual/world asset.
- Connect the downloaded font via `@font-face`/`font-family` and reference downloaded icon/UI asset filenames in `src/` or `index.html`; never leave downloaded UI assets unused. Capture real-resolution `GameDesign/previews/ui-menu.png` and `ui-hud.png` ONLY via `game-capture.mjs` (`npm run game:capture`): it writes a `GameDesign/captures.json` sidecar with file sha256, build hash, loaded font/icon flags and console/network status. Manual/Pillow PNGs without a matching sidecar are rejected by `check:ui`. Reference-only images must never be copied into `GameDesign/previews/style-anchors/`.
- Run `node Tools/GamePipeline/check-ui-contract.mjs --project .` (or `npm run check:ui` / `npm run check:final` in web) before release. It fails missing/weak references, invalid or off-palette roles, empty layout, unused font/icons, missing previews, or a missing `uiContract`.
- Review UI screenshots side-by-side with references and anchors for typography, spacing, contrast, hierarchy, panel/button consistency, and theme fit.

## Fit contract: style + theme + genre

- Every final asset (UI, font, icon, sprite, model, texture, audio, VFX) must match the game's **style, theme, and genre simultaneously**. A free/CC0 asset from another theme, genre, or mood is rejected even if technically valid.
- Before asset work fill `GameDesign/style-bible.json`: `styleId`, `traits`, `theme`, `genre`, `mood`, `motifs.allowed`, `motifs.forbidden`. Empty `theme`/`genre`/`mood` or empty `motifs.allowed` fail the production gate.
- Search queries and candidate reviews must combine style + theme + genre keywords. In `GameDesign/asset-gaps.md` the required column is `Ограничения стиля / тематики / жанра`; candidate rejections must state the style/theme/genre mismatch.
- Every asset entry in `GameDesign/asset-manifest.json` needs `fit: { "style": "...", "theme": "...", "genre": "..." }` explaining why it fits. `check-production-assets.mjs` rejects missing or empty fit fields; manual review still checks silhouette, mood, motifs, UI tone, and audio timbre against anchors.
- Only explicit user-approved exceptions may skip fit metadata via `style-bible.json -> assetPolicy.approvedFitExceptions` plus a `decisions.md` record.

## Mandatory search-first workflow (no placeholder shipping)

- **Search before generating.** For every missing visual, UI, font, icon, model, or audio asset, search at least 2 approved free sources and evaluate at least 3 candidates/rejections against style + theme + genre before choosing `generate` or `substitute`. Record the sources, candidates, mismatch reasons, and decision in `GameDesign/asset-gaps.md` using `;` as the item separator.
- A row whose status/solution is `generate` must list at least 2 real sources in `Что искали` and at least 3 candidates/rejections in `Кандидаты/отказы`. Generator scripts are not search results, and `внешние паки не требуются` / `not required` is invalid evidence.
- `generate-sprites.mjs` and `generate-sfx.mjs` produce **placeholder assets only** and mark them `source.placeholder = true`. They may be used for early prototyping, but must not ship as final UI/SFX; replace them with downloaded external assets or restyled derivatives in the target style.
- Before any UI/audio/model work, load the relevant craft skills (`game-ui-ux`, `audio-design`, `game-visuals`, `create-game-assets`, `web-game-playtest`). Use real fonts/icons/UI references from `sources-catalog.md` and approved free assets — do not improvise generic system-font panels as final interface art.
- Store 4–8 approved anchors in `GameDesign/previews/style-anchors/` using real target-style captures/assets; never reuse legacy template icons or `legacy-template-anchors/`.
- `style-bible.json` contains `assetPolicy` for production readiness:
  - `requireExternalResources: true`
  - `minDownloadedAssets: 3`
  - `requiredDownloadedKinds: ["audio"]`
  - `requiredDownloadedKindGroups: [["sprite","icon","model","texture","material","hdri","font"]]`
  - `requireFitMetadata: true`, `approvedFitExceptions: []`
  - `forbidPlaceholderGenerators: ["procedural-sprites","procedural-sfx"]`
  - `approvedPlaceholderAssets: []` (only explicit user-approved exceptions)
  - `requireSearchEvidence: true`, `minSearchSources: 2`, `minSearchCandidates: 3`
  - `requireAnchors: true`, `minAnchors: 4`
- Run `node Tools/GamePipeline/check-production-assets.mjs --project .` (or `npm run check:production-assets`) before claiming a production-ready slice. It fails generated-only/placeholder manifests, missing downloaded resources, weak search logs, missing/legacy anchors, incomplete style identity, and missing/incomplete per-asset `fit` metadata. `npm run check:final` runs it together with `npm run check` and `npm run check:assets`.
- Imported third-party craft skills are Apache-2.0; keep their LICENSE/NOTICE and PIGUI adaptation override blocks; when upstream guidance conflicts with our stack/asset policy, PIGUI rules win (`docs/third-party/awesome-gamedev-agent-skills/UPSTREAM.md`).
