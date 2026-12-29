#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  ATTRIBUTION_TEMPLATE,
  createContractsTemplate,
  createIntakeAnswersTemplate,
  INTAKE_TEMPLATE,
  QA_EVIDENCE_TEMPLATE,
  REFERENCES_README,
} from "../unity-game-pipeline/contracts-template.mjs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "..", "..");
const TEMPLATE_DIR = join(SCRIPT_DIR, "templates", "web-project");
const UNITY_PIPELINE_DIR = resolve(SCRIPT_DIR, "..", "unity-game-pipeline");
const SKILL_DIR = join(REPO_ROOT, ".agents", "skills", "threejs-game-production");
const THIRD_PARTY_DOCS = join(REPO_ROOT, "docs", "third-party", "awesome-gamedev-agent-skills");
const PROJECT_SKILLS = [
  "threejs-game-production",
  "game-loop",
  "web-game-playtest",
  "threejs-scene-setup",
  "threejs-gltf-loading",
  "threejs-materials-lighting",
  "create-game-assets",
  "shader-programming",
  "audio-design",
  "game-ui-ux",
  "game-feel",
  "input-systems",
  "save-systems",
  "camera-systems",
  "game-visuals",
  "game-docs",
  "performance-optimization",
];

const SHARED_TOOLS = [
  "asset-broker.mjs",
  "asset-manifest.mjs",
  "check-assets.mjs",
  "check-game-contracts.mjs",
  "check-production-assets.mjs",
  "check-ui-contract.mjs",
  "check-visuals.mjs",
  "contact-sheet.mjs",
  "convert-audio.py",
  "check-audio-contract.mjs",
  "check-ui-coherence.mjs",
  "game-browser-common.mjs",
  "game-capture.mjs",
  "game-platform.mjs",
  "game-verify.mjs",
  "gameflow.mjs",
  "generate-sfx.mjs",
  "generate-sprites.mjs",
  "license-report.mjs",
  "register-asset.mjs",
  "check-unity-evidence.mjs",
];

const DEFAULT_STYLE = {
  version: 1,
  title: "Game",
  palette: ["#F2EAD9", "#243642", "#2A9D8F", "#E9C46A", "#E76F51"],
  camera: { projection: "perspective", position: [0, 2.7, 6.2], lookAt: [0, 0.85, 0], fov: 50 },
  budgets: {
    modelTriangles: 15000,
    textureSize: 2048,
    spriteSize: 256,
    sfxSeconds: 1.0,
    audioPeak: 0.98,
  },
  theme: "",
  genre: "",
  mood: "",
  motifs: { allowed: [], forbidden: [] },
  uiContract: {
    references: [],
    fontAsset: "",
    iconPack: "",
    paletteRoles: {
      background: "",
      surface: "",
      text: "",
      primary: "",
      accent: "",
      danger: "",
    },
    layout: { menu: "", hud: "", cards: "" },
    forbidden: ["system-font", "emoji-icons", "generic-dark-panels"],
    elementSemantics: {
      requiredRoles: ["start", "pause", "mute"],
      elements: [],
    },
    paletteRules: {
      rationale: "",
      maxSaturation: 0.85,
      textContrast: 4.5,
      uiContrast: 3,
      paletteMatchTolerance: 60,
      referenceImages: [],
    },
  },
  audioContract: {
    direction: "",
    family: "",
    mood: "",
    texture: [],
    instrumentation: [],
    forbidden: [],
    references: [],
    requiredRoles: [],
    brightnessRange: [0.02, 0.45],
    maxBrightnessSpread: 0.2,
    maxNoiseSpread: 0.35,
  },
  licenseAllowlist: ["CC0-1.0", "CC-BY-4.0", "CC-BY-3.0", "OFL-1.1", "MIT", "ISC", "Apache-2.0"],
  anchors: [],
  assetPolicy: {
    requireExternalResources: true,
    requireFitMetadata: true,
    requireUiContract: true,
    minUiReferences: 2,
    requireUiPreviews: true,
    approvedFitExceptions: [],
    minDownloadedAssets: 4,
    requiredDownloadedKinds: ["audio", "font", "icon"],
    requiredDownloadedKindGroups: [["sprite", "model", "texture", "material", "hdri", "ui"]],
    forbidPlaceholderGenerators: ["procedural-sprites", "procedural-sfx"],
    approvedPlaceholderAssets: [],
    requireSearchEvidence: true,
    minSearchSources: 2,
    minSearchCandidates: 3,
    requireAnchors: true,
    minAnchors: 4,
  },
};

function fail(message) {
  throw new Error(message);
}

function slugify(title) {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "web-game";
}

function planningEntriesOnly(projectRoot) {
  const top = readdirSync(projectRoot);
  if (top.some((name) => name !== "GameDesign")) return false;
  const gameDesign = join(projectRoot, "GameDesign");
  if (!existsSync(gameDesign)) return false;
  const allowed = new Set(["TZ.md", "references", "intake-answers.json", "previews"]);
  return readdirSync(gameDesign).every((name) => allowed.has(name));
}

export function bootstrapWebProject({
  target,
  title,
  gitInit = false,
  installPackages = false,
  allowPlanning = false,
}) {
  if (!target) fail("target is required");
  if (!title || !title.trim()) fail("title is required");
  const projectRoot = resolve(target);
  if (existsSync(projectRoot) && readdirSync(projectRoot).length > 0) {
    if (!(allowPlanning && planningEntriesOnly(projectRoot))) {
      fail(
        `target directory is not empty: ${projectRoot} (pass --allow-planning to preserve GameDesign/TZ.md, references/, intake-answers.json)`,
      );
    }
  }
  for (const required of [
    TEMPLATE_DIR,
    SKILL_DIR,
    THIRD_PARTY_DOCS,
    join(REPO_ROOT, ".agents", "skills", "THIRD_PARTY_NOTICES.md"),
    ...SHARED_TOOLS.map((file) => join(UNITY_PIPELINE_DIR, file)),
    ...PROJECT_SKILLS.map((name) => join(REPO_ROOT, ".agents", "skills", name)),
  ]) {
    if (!existsSync(required)) fail(`missing bootstrap source: ${required}`);
  }
  mkdirSync(projectRoot, { recursive: true });

  cpSync(TEMPLATE_DIR, projectRoot, { recursive: true });
  for (const name of PROJECT_SKILLS) {
    cpSync(
      join(REPO_ROOT, ".agents", "skills", name),
      join(projectRoot, ".agents", "skills", name),
      {
        recursive: true,
      },
    );
  }
  cpSync(
    join(REPO_ROOT, ".agents", "skills", "THIRD_PARTY_NOTICES.md"),
    join(projectRoot, ".agents", "skills", "THIRD_PARTY_NOTICES.md"),
  );
  cpSync(
    THIRD_PARTY_DOCS,
    join(projectRoot, "docs", "third-party", "awesome-gamedev-agent-skills"),
    {
      recursive: true,
    },
  );

  const packagePath = join(projectRoot, "package.json");
  const pkg = JSON.parse(readFileSync(packagePath, "utf8"));
  pkg.name = slugify(title);
  writeFileSync(packagePath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
  for (const relativePath of ["index.html", "README.md"]) {
    const filePath = join(projectRoot, relativePath);
    if (!existsSync(filePath)) continue;
    writeFileSync(
      filePath,
      readFileSync(filePath, "utf8").replaceAll("{{TITLE}}", title.trim()),
      "utf8",
    );
  }

  const toolsDir = join(projectRoot, "Tools", "GamePipeline");
  mkdirSync(toolsDir, { recursive: true });
  for (const file of SHARED_TOOLS) {
    cpSync(join(UNITY_PIPELINE_DIR, file), join(toolsDir, file));
  }
  cpSync(join(SCRIPT_DIR, "check-web-build.mjs"), join(toolsDir, "check-web-build.mjs"));

  const gameDesign = join(projectRoot, "GameDesign");
  mkdirSync(join(gameDesign, "previews"), { recursive: true });
  mkdirSync(join(gameDesign, "references"), { recursive: true });
  writeFileSync(join(gameDesign, "references/README.md"), REFERENCES_README, "utf8");
  if (!existsSync(join(gameDesign, "intake-answers.json"))) {
    writeFileSync(
      join(gameDesign, "intake-answers.json"),
      `${JSON.stringify(createIntakeAnswersTemplate(), null, 2)}\n`,
      "utf8",
    );
  }
  const style = { ...DEFAULT_STYLE, title: title.trim() };
  writeFileSync(
    join(gameDesign, "style-bible.json"),
    `${JSON.stringify(style, null, 2)}\n`,
    "utf8",
  );
  writeFileSync(
    join(gameDesign, "asset-manifest.json"),
    `${JSON.stringify({ version: 1, assets: [] }, null, 2)}\n`,
    "utf8",
  );
  writeFileSync(
    join(gameDesign, "decisions.md"),
    `# ${title.trim()} decisions\n\n- Bootstrapped from PIGUI web-game-pipeline.\n- Runtime: universal web - TypeScript strict + Vite + Three.js (WebGL2 baseline), no platform SDK by default.\n- Stack: .agents/skills/threejs-game-production/references/agent-stack.md.\n- Free-only: CC0/CC-BY/OFL/MIT/ISC/Apache with provenance; assets registered in GameDesign/asset-manifest.json.\n- Asset workflow: search free sources first and log candidates in GameDesign/asset-gaps.md; generate-sprites/generate-sfx output is placeholder-only and cannot ship in production.\n- Production proof: npm run check + npm run test:e2e + npm run check:final (includes production asset gate).\n`,
    "utf8",
  );
  writeFileSync(
    join(gameDesign, "asset-gaps.md"),
    `# ${title.trim()} — Asset Gaps\n\nFill \`style-bible.json\` theme, genre, mood and motifs.allowed BEFORE search. Every final asset must match style + theme + genre and carry \`fit: { style, theme, genre }\` in \`asset-manifest.json\`. Every \`generate\` row needs at least 2 real sources in "Что искали", at least 3 candidates/rejections in "Кандидаты/отказы" (separate items with \`;\`) and concrete style/theme/genre constraints. Rejection reasons must explain style, theme or genre mismatch. Never write "внешние паки не требуются".\n\n| ID | Нужный ассет | Ограничения стиля / тематики / жанра | Что искали (источники/запросы) | Кандидаты/отказы | Решение | Лицензия/происхождение | Превью | Статус |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |\n`,
    "utf8",
  );
  writeFileSync(
    join(gameDesign, "contracts.json"),
    `${JSON.stringify(createContractsTemplate(), null, 2)}\n`,
    "utf8",
  );
  writeFileSync(join(gameDesign, "intake.md"), INTAKE_TEMPLATE, "utf8");
  writeFileSync(join(gameDesign, "qa-evidence.md"), QA_EVIDENCE_TEMPLATE, "utf8");
  writeFileSync(join(projectRoot, "ATTRIBUTION.md"), ATTRIBUTION_TEMPLATE, "utf8");
  writeFileSync(
    join(projectRoot, "AGENTS.md"),
    `# ${title.trim()} - Agent Context\n\n## Local-model operating card (read first)\n\n- Do NOT read every doc at once. Run \`npm run game:status\` / \`npm run game:next\` and execute ONLY the next phase.\n- Intake before TZ/code: ask the user the questions in \`GameDesign/intake.md\` (genre/theme/mood, gameplay/screen-flow, UI refs+tone, audio cues/style, scope), then fill \`GameDesign/intake-answers.json\` INCLUDING the user's real confirmation quote/timestamp in \`confirmation\` and run \`npm run game:apply-intake\` (without the quote apply-intake refuses).\n- Fill only one structured source (\`GameDesign/contracts.json\`, \`style-bible.json\`, \`asset-manifest.json\`) via the helpers; do not hand-edit five copies. References go to \`GameDesign/references/\` ONLY (never style-anchors).\n- UI/audio/gameplay craft skills: load \`game-ui-ux\`, \`audio-design\`, \`game-visuals\`, \`create-game-assets\` directly from \`.agents/skills/<name>/SKILL.md\` (or Catalog); do not rely on deferred tool_search.\n- Real previews only: run \`npm run game:capture\` / \`npm run game:verify\` (Playwright). Never generate ui-menu/ui-hud with Pillow or copy arbitrary PNGs; \`check:ui\` validates captures.json sidecar hashes.\n- Commit source with \`npm run game:checkpoint -- \"phase: ...\"\` after each green phase.\n- Do NOT claim done after \`npm run check\` / \`test:e2e\`. The ONLY completion proof is a fresh green \`npm run game:final\` (it requires scripts check/game:capture/game:verify, runs build, capture, verifyFlows runtime checks, gates, attribution and git checks). If final is red, continue.\n- Fill \`gameplay.verifyFlows\` in contracts.json with real click/key actions, expectPhase and expectText for every declared state and for win/lose/credits; \`game:verify\` executes them in Chromium and writes verify-report.json with the buildHash.\n\n- Runtime: universal web - TypeScript strict + Vite + Three.js (WebGL2 baseline), no platform SDK by default.\n- Run the agent from this project root so project \`.agents/skills/\` and this file are discovered (Pi searches skills from cwd upward).\n- Default stack: \`.agents/skills/threejs-game-production/references/agent-stack.md\` - read before changing dependencies, rendering, input, saves, or build.\n- Asset policy: \`.agents/skills/threejs-game-production/references/asset-policy.md\`.\n- Workflow: \`.agents/skills/threejs-game-production/SKILL.md\`; shared asset tools live in \`Tools/GamePipeline/\`.\n- Imported craft skills live in \`.agents/skills/\` with PIGUI adaptation overrides; Apache-2.0 attribution is in \`docs/third-party/awesome-gamedev-agent-skills/\` and \`.agents/skills/THIRD_PARTY_NOTICES.md\`.\n- Commands: \`npm run dev\`, \`npm run check\` (typecheck + unit + production build + bundle budget), \`npm run test:e2e\` (Playwright smoke + screenshots), \`npm run check:assets\`, \`npm run check:production-assets\`, \`npm run game:status\`, \`npm run game:next\`, \`npm run game:gate\`, \`npm run game:apply-intake\`, \`npm run game:capture\`, \`npm run game:verify\`, \`npm run game:checkpoint\`, \`npm run game:final\` (canonical final gate; also check:ui/check:contracts/check:assets available).\n- Audio/UI coherence: fill \`style.audioContract\` (family, texture, references, requiredRoles, brightness limits) + \`audioProfile { family, timbre, role, intent, loop }\` on every audio asset and \`role\` on cues; fill \`uiContract.elementSemantics\` with semantically matching downloaded icon assets (\`uiRole\`, path/title keywords) and \`paletteRules.referenceImages\` with 2 real PNGs in \`GameDesign/references/\`; mark rendered controls with \`data-ui-role\`. Run \`npm run check:audio\` and \`npm run check:ui\` (includes UI coherence); \`game:final\` runs both and runtime \`game:verify\` checks visible roles/labels/icons.\n- Free-only assets with provenance in \`GameDesign/asset-manifest.json\`; previews in \`GameDesign/previews/\`; decisions/overrides in \`GameDesign/decisions.md\`.\n- Production build, browser smoke, and \`npm run check:final\` are required before claiming done; \`node_modules/\` and \`dist/\` are generated.\n\n## Mandatory intake before TZ/code (ask the user)\n\nBefore writing TZ, contracts, or code, ask the user and WAIT for answers about:\n1. genre, theme/setting, mood, target audience and tone;\n2. gameplay/screen-flow: core verbs, win/lose/restart, target session length, required states/screens and transitions;\n3. UI: 2-3 reference screens (Game UI Database / Interface In Game etc), font/icon/UI-kit preferences, must-have screens and forbidden clichés (fills style-bible uiContract);\n4. audio: style/timbre, required cues/music/ambience, mute/volume expectations;\n5. scope: target devices/viewports, must-have features, out of scope.\n\nRecord answers in \`GameDesign/contracts.json -> intake\` (\`askedTopics\` must include genre, theme, mood, gameplay, screen-flow, ui, audio, scope; \`userConfirmed: true\`; \`summary\`; \`confirmation: { confirmedByUser: true, userQuote, confirmedAt }\`), \`GameDesign/intake.md\` and \`GameDesign/decisions.md\` via \`npm run game:apply-intake\`. Do not invent user answers and do not start implementation until the user confirms. Then fill gameplay (+ runtime \`verifyFlows\`), audio, copy, feel, save, controls, perfQa/verifyReport and attribution in \`GameDesign/contracts.json\` and run \`npm run check:contracts\` (included in \`npm run check:final\`).\n\n## Mandatory asset workflow (anti-slop)\n\n1. Before UI, audio, or model work load craft skills: \`tool_search("skill_game_ui_ux")\`, \`tool_search("skill_audio_design")\`, \`tool_search("skill_game_visuals")\`, \`tool_search("skill_create_game_assets")\`; if deferred tool search misses, read their \`.agents/skills/<name>/SKILL.md\` directly. Use fonts/icons/UI references from \`sources-catalog.md\`, not improvised generic panels.\n2. Fill \`style-bible.json\` \`theme\`, \`genre\`, \`mood\`, \`motifs.allowed/forbidden\` and \`traits\`; select every asset by style AND theme AND genre (reject free assets from another theme/genre/style). Search real free resources FIRST with \`Tools/GamePipeline/asset-broker.mjs\` and the approved catalog (Poly Haven, ambientCG, Kenney CC0 packs, plus catalog sources). Log at least 2 sources, at least 3 candidates/rejections per gap with concrete style/theme/genre constraints and mismatch reasons in \`GameDesign/asset-gaps.md\` (semicolon-separated) before choosing \`generate\`. Every final asset in \`asset-manifest.json\` needs fit metadata \`fit: { style, theme, genre }\` explaining the match.\n3. \`generate-sprites.mjs\` and \`generate-sfx.mjs\` produce PLACEHOLDER assets only (\`source.placeholder=true\`); never ship them as final UI/SFX in a production project. Replace placeholders with downloaded CC0/OFL/MIT/CC-BY assets or restyled derivatives, and record real style anchors in \`GameDesign/previews/style-anchors/\` (at least 4).\n4. A production project needs real downloaded external assets (defaults: at least 4, including audio, font, icon and a visual/world asset) unless an explicit user-approved exception is recorded. The gate \`npm run check:production-assets\` fails generated-only/placeholder manifests and missing search evidence.\n5. UI must not be improvised: fill \`style-bible.json -> uiContract\` with at least 2 real UI references (Game UI Database / Interface In Game etc with concrete takeaways), the downloaded OFL \`fontAsset\` id, \`iconPack\`, \`paletteRoles\` using style palette hex colors, concrete \`layout.menu/hud/cards\`, and anti-slop \`forbidden\` rules. Load game-ui-ux/game-visuals/create-game-assets before UI coding; use the downloaded font via @font-face and real icon/UI assets (no system font, no emoji/unicode icons, no generic dark panels). Capture \`GameDesign/previews/ui-menu.png\` and \`ui-hud.png\`; \`npm run check:ui\` fails if the font/icons are not actually referenced or previews are missing.\n\n## Tool search triggers (all skills may be deferred)\n\nPIGUI may expose skills through tool_search (Tool search / On demand), so descriptions are hidden from the system prompt. Do not guess the stack from memory.\n\n1. Before Three.js game work call tool_search with "threejs game production" or exact tool name "skill_threejs_game_production".\n2. Load the returned skill tool skill_threejs_game_production, or read .agents/skills/threejs-game-production/SKILL.md directly if the deferred tool is unavailable.\n3. Read .agents/skills/threejs-game-production/references/agent-stack.md first, then asset-policy.md, sources-catalog.md and style-continuity.md as needed.\n\nTask triggers (use exact skill_<slug> if a fuzzy query misses):\n- game loop -> skill_game_loop\n- web game playtest -> skill_web_game_playtest\n- threejs scene setup -> skill_threejs_scene_setup\n- threejs gltf loading -> skill_threejs_gltf_loading\n- threejs materials lighting -> skill_threejs_materials_lighting\n- create game assets -> skill_create_game_assets\n- shader programming -> skill_shader_programming\n- audio design -> skill_audio_design\n- game ui ux -> skill_game_ui_ux\n- game feel -> skill_game_feel\n- input systems -> skill_input_systems\n- save systems -> skill_save_systems\n- camera systems -> skill_camera_systems\n- game visuals -> skill_game_visuals\n- game docs -> skill_game_docs\n- performance optimization -> skill_performance_optimization\n\nIf tool_search returns nothing, read .agents/skills/<name>/SKILL.md directly with read; if a skill is Manual only use /skill:<name>. Unity-only skills are not used in web projects. Project AGENTS.md and the Three.js stack override imported skills; never modify the Noobik VS Monsters stack.\n`,
    "utf8",
  );

  if (gitInit) {
    const git = spawnSync("git", ["init", projectRoot], { encoding: "utf8" });
    if (git.status !== 0) fail(`git init failed: ${git.stderr || git.stdout}`);
  }
  if (installPackages) {
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    const result = spawnSync(npm, ["install"], {
      cwd: projectRoot,
      stdio: "inherit",
      shell: process.platform === "win32",
    });
    if (result.error || result.status !== 0) {
      fail(
        `npm install failed (${result.error?.message ?? `exit ${result.status}`}); project files were created — run manually: npm install --prefix \"${projectRoot}\"`,
      );
    }
  }
  return {
    projectRoot,
    title: title.trim(),
    installed: installPackages,
    nextStep: `Start or restart the agent session from ${projectRoot} so AGENTS.md and .agents/skills are loaded.`,
  };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith("--")) continue;
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) {
      args[key.slice(2)] = true;
    } else {
      args[key.slice(2)] = value;
      i += 1;
    }
  }
  return args;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (!args.target || !args.title) throw new Error("--target and --title are required");
    const result = bootstrapWebProject({
      target: args.target,
      title: args.title,
      gitInit: Boolean(args["git-init"]),
      installPackages: Boolean(args.install),
      allowPlanning: Boolean(args["allow-planning"]),
    });
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
