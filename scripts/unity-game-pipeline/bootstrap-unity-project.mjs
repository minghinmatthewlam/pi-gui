#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  ATTRIBUTION_TEMPLATE,
  createContractsTemplate,
  createIntakeAnswersTemplate,
  createUnityEvidenceTemplate,
  INTAKE_TEMPLATE,
  QA_EVIDENCE_TEMPLATE,
  REFERENCES_README,
} from "./contracts-template.mjs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "..", "..");
const TEMPLATE_DIR = join(SCRIPT_DIR, "templates", "unity-project");
const STARTER_ASSETS = join(SCRIPT_DIR, "templates", "unity-starter", "Assets");
const THIRD_PARTY_DOCS = join(REPO_ROOT, "docs", "third-party", "awesome-gamedev-agent-skills");
const PROJECT_SKILLS = [
  "unity-game-production",
  "game-loop",
  "web-game-playtest",
  "unity-build-size",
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
  "unity-animation",
  "unity-physics",
  "unity-scriptableobjects",
  "unity-tilemap-2d",
  "unity-navmesh",
  "unity-mcp-skill",
];

const DEFAULT_STYLE = {
  version: 1,
  title: "Game",
  palette: ["#F2EAD9", "#243642", "#2A9D8F", "#E9C46A", "#E76F51"],
  camera: { projection: "perspective", position: [0, 12, -8], lookAt: [0, 0, 0], fov: 45 },
  budgets: {
    modelTriangles: 5000,
    textureSize: 1024,
    spriteSize: 128,
    sfxSeconds: 0.8,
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

function planningEntriesOnly(projectRoot) {
  const top = readdirSync(projectRoot);
  if (top.some((name) => name !== "GameDesign")) return false;
  const gameDesign = join(projectRoot, "GameDesign");
  if (!existsSync(gameDesign)) return false;
  const allowed = new Set(["TZ.md", "references", "intake-answers.json", "previews"]);
  return readdirSync(gameDesign).every((name) => allowed.has(name));
}

export function bootstrapProject({
  target,
  title,
  unity,
  resolvePackages = false,
  gitInit = false,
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
    STARTER_ASSETS,
    THIRD_PARTY_DOCS,
    join(REPO_ROOT, ".agents", "skills", "THIRD_PARTY_NOTICES.md"),
    ...PROJECT_SKILLS.map((name) => join(REPO_ROOT, ".agents", "skills", name)),
  ]) {
    if (!existsSync(required)) fail(`missing bootstrap source: ${required}`);
  }
  mkdirSync(projectRoot, { recursive: true });

  for (const name of PROJECT_SKILLS) {
    cpSync(
      join(REPO_ROOT, ".agents", "skills", name),
      join(projectRoot, ".agents", "skills", name),
      { recursive: true },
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
  cpSync(STARTER_ASSETS, join(projectRoot, "Assets"), { recursive: true });
  cpSync(join(TEMPLATE_DIR, "ProjectSettings"), join(projectRoot, "ProjectSettings"), {
    recursive: true,
  });
  mkdirSync(join(projectRoot, "Packages"), { recursive: true });
  cpSync(
    join(TEMPLATE_DIR, "Packages", "manifest.json"),
    join(projectRoot, "Packages", "manifest.json"),
  );
  cpSync(join(TEMPLATE_DIR, ".gitignore"), join(projectRoot, ".gitignore"));

  const toolsDir = join(projectRoot, "Tools", "GamePipeline");
  mkdirSync(toolsDir, { recursive: true });
  for (const entry of readdirSync(SCRIPT_DIR, { withFileTypes: true })) {
    if (
      entry.name === "templates" ||
      entry.name === "tests" ||
      entry.name === "__pycache__" ||
      entry.name === "bootstrap-unity-project.mjs" ||
      entry.name === "contracts-template.mjs"
    )
      continue;
    cpSync(join(SCRIPT_DIR, entry.name), join(toolsDir, entry.name), { recursive: true });
  }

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
  const style = { ...DEFAULT_STYLE, title };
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
    `# ${title} decisions\n\n- Bootstrapped from PIGUI unity-game-pipeline.\n- Unity: 6000.3.24f1.\n- Stack: .agents/skills/unity-game-production/references/agent-stack.md (PIGUI automation + optimized Noobik stack); apply the stack activation checklist before gameplay.\n- Free-only: CC0/CC-BY/OFL/MIT/ISC/Apache only; no paid providers or Asset Store automation.\n- Asset workflow: search free sources first and log candidates in GameDesign/asset-gaps.md; generate-sprites/generate-sfx output is placeholder-only and cannot ship in production.\n- Keep the local Unity Editor open; run tests/build through unity-mcp against the live Editor; run check-production-assets before claiming release readiness.\n`,
    "utf8",
  );
  writeFileSync(
    join(gameDesign, "asset-gaps.md"),
    `# ${title} — Asset Gaps\n\nFill \`style-bible.json\` theme, genre, mood and motifs.allowed BEFORE search. Every final asset must match style + theme + genre and carry \`fit: { style, theme, genre }\` in \`asset-manifest.json\`. Every \`generate\` row needs at least 2 real sources in "Что искали", at least 3 candidates/rejections in "Кандидаты/отказы" (separate items with \`;\`) and concrete style/theme/genre constraints. Rejection reasons must explain style, theme or genre mismatch. Never write "внешние паки не требуются".\n\n| ID | Нужный ассет | Ограничения стиля / тематики / жанра | Что искали (источники/запросы) | Кандидаты/отказы | Решение | Лицензия/происхождение | Превью | Статус |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |\n`,
    "utf8",
  );
  writeFileSync(
    join(gameDesign, "contracts.json"),
    `${JSON.stringify(createContractsTemplate(), null, 2)}\n`,
    "utf8",
  );
  writeFileSync(
    join(gameDesign, "unity-evidence.json"),
    `${JSON.stringify(createUnityEvidenceTemplate(), null, 2)}\n`,
    "utf8",
  );
  writeFileSync(join(gameDesign, "intake.md"), INTAKE_TEMPLATE, "utf8");
  writeFileSync(join(gameDesign, "qa-evidence.md"), QA_EVIDENCE_TEMPLATE, "utf8");
  writeFileSync(join(projectRoot, "ATTRIBUTION.md"), ATTRIBUTION_TEMPLATE, "utf8");
  writeFileSync(
    join(projectRoot, "AGENTS.md"),
    `# ${title} — Agent Context\n\n## Local-model operating card (read first)\n\n- Do NOT read every doc at once. Run \`node Tools/GamePipeline/gameflow.mjs status\` / \`next\` and execute ONLY the next phase.\n- Intake before TZ/code: ask the user the questions in \`GameDesign/intake.md\` (genre/theme/mood, gameplay/screen-flow, UI refs+tone, audio cues/style, scope), fill \`GameDesign/intake-answers.json\` INCLUDING the user's real confirmation quote/timestamp in \`confirmation\`, then run \`node Tools/GamePipeline/gameflow.mjs apply-intake\`. Without the quote apply-intake refuses.\n- Keep one structured source (\`contracts.json\`, \`style-bible.json\`, \`asset-manifest.json\`) via helpers; references live in \`GameDesign/references/\` ONLY (never style-anchors).\n- Load craft skills directly from \`.agents/skills/<name>/SKILL.md\` (Catalog or direct read); do not rely on deferred tool_search.\n- Commit each green phase with \`node Tools/GamePipeline/gameflow.mjs checkpoint --message \"phase: ...\"\`.\n- Audio/UI coherence: fill \`style.audioContract\` + \`audioProfile { family, timbre, role, intent, loop }\` on every audio asset + cue \`role\`; fill \`uiContract.elementSemantics\` (semantic icon assets with \`uiRole\` and matching path/title keywords) and \`paletteRules.referenceImages\` (2 real PNGs in \`GameDesign/references/\`); reference icon/UI assets from Unity source. Run \`check-audio-contract.mjs\` and \`check-ui-coherence.mjs\`; \`gameflow final\` runs both.\n- Do NOT claim done without a fresh green \`node Tools/GamePipeline/gameflow.mjs final\` (all gates + git state); real previews/capture, no Pillow fake UI images.
- Unity runtime proof: run real EditMode/PlayMode tests and the High-stripping WebGL build through unity-mcp, capture ui-menu.png/ui-hud.png, record real commands/counts/build output/metrics in \`GameDesign/unity-evidence.json\`, then run \`node Tools/GamePipeline/check-unity-evidence.mjs --project . --write-perf-report\`. The web-only @font-face/npm/captures sidecar checks are skipped for Unity; source checks read Assets/**/*.cs|uss|uxml.\n\n- Engine: Unity 6000.3.24f1 (pinned).\n- Run the agent from this project root so project \`.agents/skills/\` and this file are discovered (Pi searches skills from cwd upward).\n- Default stack: \`.agents/skills/unity-game-production/references/agent-stack.md\` — read before changing packages, code, scenes, saves, render/UI/input, or build settings.\n- Asset policy: \`.agents/skills/unity-game-production/references/asset-policy.md\` (free-only + provenance).\n- Workflow: \`.agents/skills/unity-game-production/SKILL.md\`; pipeline tools live in \`Tools/GamePipeline/\`.\n- Imported craft skills live in \`.agents/skills/\` with PIGUI adaptation overrides; Apache-2.0 attribution is in \`docs/third-party/awesome-gamedev-agent-skills/\` and \`.agents/skills/THIRD_PARTY_NOTICES.md\`.\n- Project decisions/overrides: \`GameDesign/decisions.md\`.\n- Release proof requires a High-stripping WebGL build and passing production asset gate; Windows capture is dev-only. Keep the live Unity Editor open; edit scenes/prefabs through Unity MCP.\n\n## Mandatory intake before TZ/code (ask the user)\n\nBefore writing TZ, contracts, or code, ask the user and WAIT for answers about:\n1. genre, theme/setting, mood, target audience and tone;\n2. gameplay/screen-flow: core verbs, win/lose/restart, target session length, required states/screens and transitions;\n3. UI: 2-3 reference screens (Game UI Database / Interface In Game etc), font/icon/UI-kit preferences, must-have screens and forbidden clichés (fills style-bible uiContract);\n4. audio: style/timbre, required cues/music/ambience, mute/volume expectations;\n5. scope: target devices/viewports, must-have features, out of scope.\n\nRecord answers in \`GameDesign/contracts.json -> intake\` (\`askedTopics\` must include genre, theme, mood, gameplay, screen-flow, ui, audio, scope; \`userConfirmed: true\`; \`summary\`; \`confirmation: { confirmedByUser: true, userQuote, confirmedAt }\`), \`GameDesign/intake.md\` and \`GameDesign/decisions.md\` via \`node Tools/GamePipeline/gameflow.mjs apply-intake\`. Do not invent user answers and do not start implementation until the user confirms. Then fill gameplay, audio, copy, feel, save, controls, perfQa and attribution in \`GameDesign/contracts.json\`, record EditMode/PlayMode/WebGL build metrics in \`GameDesign/unity-evidence.json\`, and run \`node Tools/GamePipeline/check-game-contracts.mjs --project .\` and \`node Tools/GamePipeline/check-unity-evidence.mjs --project . --write-perf-report\`.\n\n## Mandatory asset workflow (anti-slop)\n\n1. Before UI, audio, or model work load craft skills: \`tool_search("skill_game_ui_ux")\`, \`tool_search("skill_audio_design")\`, \`tool_search("skill_game_visuals")\`, \`tool_search("skill_create_game_assets")\`; if deferred tool search misses, read their \`.agents/skills/<name>/SKILL.md\` directly. Use fonts/icons/UI references from \`sources-catalog.md\`, not improvised generic panels.\n2. Fill \`style-bible.json\` \`theme\`, \`genre\`, \`mood\`, \`motifs.allowed/forbidden\` and \`traits\`; select every asset by style AND theme AND genre (reject free assets from another theme/genre/style). Search real free resources FIRST with \`Tools/GamePipeline/asset-broker.mjs\` and the approved catalog (Poly Haven, ambientCG, Kenney CC0 packs, plus catalog sources). Log at least 2 sources, at least 3 candidates/rejections per gap with concrete style/theme/genre constraints and mismatch reasons in \`GameDesign/asset-gaps.md\` (semicolon-separated) before choosing \`generate\`. Every final asset in \`asset-manifest.json\` needs fit metadata \`fit: { style, theme, genre }\` explaining the match.\n3. \`generate-sprites.mjs\` and \`generate-sfx.mjs\` produce PLACEHOLDER assets only (\`source.placeholder=true\`); never ship them as final UI/SFX in a production project. Replace placeholders with downloaded CC0/OFL/MIT/CC-BY assets or restyled derivatives, and record real style anchors in \`GameDesign/previews/style-anchors/\` (at least 4).\n4. Run \`node Tools/GamePipeline/check-production-assets.mjs --project .\` and \`node Tools/GamePipeline/check-ui-contract.mjs --project .\` before claiming release readiness. The asset gate rejects generated-only/placeholder manifests and missing search evidence; real downloaded external assets (including audio, font, icon, visual/world) are required unless an explicit user-approved exception is recorded.\n5. UI must not be improvised: fill \`style-bible.json -> uiContract\` with at least 2 real UI references (Game UI Database / Interface In Game etc with concrete takeaways), the downloaded OFL \`fontAsset\` id, \`iconPack\`, \`paletteRoles\` using style palette hex colors, concrete \`layout.menu/hud/cards\`, and anti-slop \`forbidden\` rules. Load game-ui-ux/game-visuals/create-game-assets before UI coding; use the downloaded font via @font-face and real icon/UI assets (no system font, no emoji/unicode icons, no generic dark panels). Capture \`GameDesign/previews/ui-menu.png\` and \`ui-hud.png\`; \`check-ui-contract.mjs\` fails if the font/icons are not actually referenced or previews are missing.\n\n## Tool search triggers (all skills may be deferred)\n\nPIGUI may expose skills through tool_search (Tool search / On demand), so descriptions are hidden from the system prompt. Do not guess the stack from memory.\n\n1. Before Unity game work call tool_search with "unity game production" or exact tool name "skill_unity_game_production".\n2. Load the returned skill tool skill_unity_game_production, or read .agents/skills/unity-game-production/SKILL.md directly if the deferred tool is unavailable.\n3. Read .agents/skills/unity-game-production/references/agent-stack.md first, then asset-policy.md, sources-catalog.md and style-continuity.md as needed.\n\nTask triggers (use exact skill_<slug> if a fuzzy query misses):\n- game loop -> skill_game_loop\n- web game playtest -> skill_web_game_playtest\n- unity build size -> skill_unity_build_size\n- unity mcp orchestrator -> skill_unity_mcp_orchestrator (path .agents/skills/unity-mcp-skill/SKILL.md)\n- unity animation -> skill_unity_animation\n- unity physics -> skill_unity_physics\n- unity scriptableobjects -> skill_unity_scriptableobjects\n- unity tilemap 2d -> skill_unity_tilemap_2d\n- unity navmesh -> skill_unity_navmesh (requires opt-in package approval)\n- create game assets -> skill_create_game_assets\n- shader programming -> skill_shader_programming\n- audio design -> skill_audio_design\n- game ui ux -> skill_game_ui_ux\n- game feel -> skill_game_feel\n- input systems -> skill_input_systems\n- save systems -> skill_save_systems\n- camera systems -> skill_camera_systems\n- game visuals -> skill_game_visuals\n- game docs -> skill_game_docs\n- performance optimization -> skill_performance_optimization\n\nIf tool_search returns nothing, read .agents/skills/<name>/SKILL.md directly with read; if a skill is Manual only use /skill:<name>. Project AGENTS.md and the Unity stack override imported skills; never modify the Noobik VS Monsters stack.\n`,
    "utf8",
  );

  const settingsPath = join(projectRoot, "ProjectSettings", "ProjectSettings.asset");
  let settings = readFileSync(settingsPath, "utf8");
  settings = settings.replace(/^  productName:.*$/m, `  productName: ${title}`);
  settings = settings.replace(/^  companyName:.*$/m, "  companyName: PIGUI");
  settings = settings.replace(/^  runInBackground:.*$/m, "  runInBackground: 0");
  settings = settings.replace(/^  activeInputHandler:.*$/m, "  activeInputHandler: 0");
  writeFileSync(settingsPath, settings, "utf8");

  const buildSettingsPath = join(projectRoot, "ProjectSettings", "EditorBuildSettings.asset");
  let buildSettings = readFileSync(buildSettingsPath, "utf8");
  buildSettings = buildSettings.replace(
    /  m_Scenes:[\s\S]*?(?=\n  m_configObjects:)/,
    "  m_Scenes: []",
  );
  writeFileSync(buildSettingsPath, buildSettings, "utf8");

  mkdirSync(join(projectRoot, "Assets", "Game", "Scenes"), { recursive: true });
  mkdirSync(join(projectRoot, "Logs"), { recursive: true });

  if (gitInit) {
    const git = spawnSync("git", ["init", projectRoot], { encoding: "utf8" });
    if (git.status !== 0) fail(`git init failed: ${git.stderr || git.stdout}`);
  }

  if (resolvePackages) {
    if (!unity) fail("--unity is required when package resolution is enabled");
    const log = join(projectRoot, "Logs", "bootstrap-resolve.log");
    const result = spawnSync(
      unity,
      ["-batchmode", "-nographics", "-quit", "-projectPath", projectRoot, "-logFile", log],
      { encoding: "utf8" },
    );
    if (result.status !== 0)
      fail(`Unity package resolution failed (exit ${result.status}); see ${log}`);
  }
  return {
    projectRoot,
    title,
    unity: unity ?? null,
    resolved: resolvePackages,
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
    const result = bootstrapProject({
      target: args.target,
      title: args.title,
      unity: args.unity,
      resolvePackages: Boolean(args.unity) && !args["skip-resolve"],
      gitInit: Boolean(args["git-init"]),
      allowPlanning: Boolean(args["allow-planning"]),
    });
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
