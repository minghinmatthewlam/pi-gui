import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import ts from "typescript";
import { bootstrapWebProject } from "../bootstrap-web-game.mjs";

import { checkWebBuild } from "../check-web-build.mjs";

function run(command, args, cwd) {
  return spawnSync(command, args, { cwd, encoding: "utf8" });
}

test("web bootstrap creates a self-contained TS + Vite + Three.js project", () => {
  const root = mkdtempSync(join(tmpdir(), "pigui-web-bootstrap-"));
  const target = join(root, "My Web Game");
  try {
    const result = bootstrapWebProject({
      target,
      title: "My Web Game",
      gitInit: false,
      installPackages: false,
    });
    assert.equal(result.projectRoot, target);
    assert.match(result.nextStep, /Start or restart the agent session from/);
    assert.match(readFileSync(join(target, ".gitignore"), "utf8"), /^\.pi\/$/m);
    const pkg = JSON.parse(readFileSync(join(target, "package.json"), "utf8"));
    assert.equal(pkg.name, "my-web-game");
    assert.equal(pkg.type, "module");
    assert.equal(pkg.engines.node, ">=22.12.0");
    assert.equal(pkg.dependencies.three, "0.188.0");
    assert.equal(pkg.devDependencies["@types/three"], "0.188.0");
    assert.equal(pkg.devDependencies["@playwright/test"], "1.66.1");
    assert.equal(pkg.devDependencies.typescript, "5.9.3");
    assert.equal(pkg.devDependencies.vite, "8.4.5");
    assert.equal(pkg.devDependencies.vitest, "5.1.2");
    assert.match(pkg.scripts["check:build"], /check-web-build\.mjs/);
    assert.match(pkg.scripts.check, /npm run check:build/);
    assert.match(pkg.scripts["check:assets"], /check-assets\.mjs/);
    assert.match(pkg.scripts["check:production-assets"], /check-production-assets\.mjs/);
    assert.match(pkg.scripts["check:ui"], /check-ui-contract\.mjs/);
    assert.match(pkg.scripts["check:ui"], /check-ui-coherence\.mjs/);
    assert.match(pkg.scripts["check:ui-coherence"], /check-ui-coherence\.mjs/);
    assert.match(pkg.scripts["check:audio"], /check-audio-contract\.mjs/);
    assert.match(pkg.scripts["check:contracts"], /check-game-contracts\.mjs/);
    assert.match(pkg.scripts["game:final"], /gameflow\.mjs final/);
    assert.match(pkg.scripts["check:final"], /gameflow\.mjs final/);
    assert.match(pkg.scripts["game:status"], /gameflow\.mjs status/);
    assert.match(pkg.scripts["game:next"], /gameflow\.mjs next/);
    assert.match(pkg.scripts["game:capture"], /game-capture\.mjs/);
    assert.match(pkg.scripts["game:verify"], /game-verify\.mjs/);
    assert.match(pkg.scripts["game:checkpoint"], /gameflow\.mjs checkpoint/);
    assert.match(pkg.scripts["asset:fetch"], /--dest-root public\/assets/);
    assert.match(pkg.scripts["asset:register"], /register-asset\.mjs/);
    const tsconfig = JSON.parse(readFileSync(join(target, "tsconfig.json"), "utf8"));
    assert.equal(tsconfig.compilerOptions.strict, true);
    assert.equal(tsconfig.compilerOptions.noUncheckedIndexedAccess, true);
    assert.match(readFileSync(join(target, "index.html"), "utf8"), /<title>My Web Game<\/title>/);
    assert.match(readFileSync(join(target, "README.md"), "utf8"), /^# My Web Game/m);
    assert.ok(existsSync(join(target, "src/main.ts")));
    assert.ok(existsSync(join(target, "src/game/GameApp.ts")));
    assert.ok(existsSync(join(target, "src/game/GameLoop.ts")));
    assert.ok(existsSync(join(target, "src/game/GameState.ts")));
    assert.ok(existsSync(join(target, "tests/unit/game-state.test.ts")));
    assert.ok(existsSync(join(target, "tests/e2e/smoke.spec.ts")));
    assert.ok(existsSync(join(target, "playwright.config.ts")));
    assert.ok(existsSync(join(target, "vite.config.ts")));
    assert.ok(existsSync(join(target, "vitest.config.ts")));
    assert.match(
      readFileSync(join(target, "vitest.config.ts"), "utf8"),
      /include:\s*\["tests\/unit\/\*\*\/\*\.test\.ts"\]/,
      ".unit tests only",
    );
    assert.match(
      readFileSync(join(target, "playwright.config.ts"), "utf8"),
      /command:\s*"npm run build && npm run preview"/,
      "e2e builds dist before preview",
    );
    assert.ok(
      existsSync(join(target, ".agents/skills/threejs-game-production/references/agent-stack.md")),
    );
    assert.ok(
      existsSync(join(target, ".agents/skills/threejs-game-production/references/contracts.md")),
    );
    assert.ok(existsSync(join(target, ".agents/skills/game-loop/SKILL.md")));
    assert.ok(existsSync(join(target, ".agents/skills/threejs-scene-setup/SKILL.md")));
    assert.equal(existsSync(join(target, ".agents/skills/unity-animation/SKILL.md")), false);
    assert.ok(existsSync(join(target, ".agents/skills/THIRD_PARTY_NOTICES.md")));
    assert.ok(existsSync(join(target, "docs/third-party/awesome-gamedev-agent-skills/LICENSE")));
    assert.ok(existsSync(join(target, "docs/third-party/awesome-gamedev-agent-skills/NOTICE")));
    const agents = readFileSync(join(target, "AGENTS.md"), "utf8");
    assert.match(agents, /threejs-game-production\/references\/agent-stack\.md/);
    assert.match(agents, /npm run test:e2e/);
    assert.match(agents, /skill_threejs_game_production/);
    assert.match(agents, /skill_threejs_scene_setup/);
    assert.match(agents, /skill_web_game_playtest/);
    assert.match(agents, /skill_game_ui_ux/);
    assert.match(agents, /skill_audio_design/);
    assert.match(agents, /check:production-assets/);
    assert.match(agents, /placeholder/i);
    assert.match(agents, /asset-gaps\.md/);
    assert.match(agents, /uiContract/);
    assert.match(agents, /check:ui/);
    assert.match(agents, /Game UI Database/);
    assert.match(agents, /system font/i);
    assert.match(agents, /GameDesign\/contracts\.json/);
    assert.match(agents, /GameDesign\/intake\.md/);
    assert.match(agents, /ask the user/i);
    assert.match(agents, /screen-flow/);
    assert.match(agents, /userConfirmed/);
    assert.match(agents, /game:status/);
    assert.match(agents, /game:next/);
    assert.match(agents, /game:final/);
    assert.match(agents, /game:capture/);
    assert.match(agents, /GameDesign\/references/);
    assert.match(agents, /read \.agents\/skills\/<name>\/SKILL\.md/);
    assert.match(readFileSync(join(target, "GameDesign/decisions.md"), "utf8"), /universal web/);
    const gaps = readFileSync(join(target, "GameDesign/asset-gaps.md"), "utf8");
    assert.match(gaps, /Что искали/);
    assert.match(gaps, /Кандидаты/);
    assert.match(gaps, /Ограничения стиля \/ тематики \/ жанра/);
    assert.match(agents, /style.*theme.*genre/i);
    assert.match(agents, /fit metadata|fit \{style, theme, genre\}/i);
    for (const tool of [
      "asset-broker.mjs",
      "asset-manifest.mjs",
      "check-assets.mjs",
      "check-game-contracts.mjs",
      "check-production-assets.mjs",
      "check-ui-contract.mjs",
      "check-visuals.mjs",
      "contact-sheet.mjs",
      "convert-audio.py",
      "game-browser-common.mjs",
      "game-capture.mjs",
      "game-verify.mjs",
      "gameflow.mjs",
      "generate-sfx.mjs",
      "generate-sprites.mjs",
      "license-report.mjs",
      "register-asset.mjs",
      "check-web-build.mjs",
    ]) {
      assert.ok(existsSync(join(target, "Tools/GamePipeline", tool)), `${tool} copied`);
    }
    const style = JSON.parse(readFileSync(join(target, "GameDesign/style-bible.json"), "utf8"));
    assert.equal(style.title, "My Web Game");
    assert.equal(style.assetPolicy.requireExternalResources, true);
    assert.equal(style.assetPolicy.requireFitMetadata, true);
    assert.equal(
      style.assetPolicy.forbidPlaceholderGenerators.includes("procedural-sprites"),
      true,
    );
    assert.equal(style.theme, "");
    assert.equal(style.genre, "");
    assert.equal(style.mood, "");
    assert.deepEqual(style.motifs, { allowed: [], forbidden: [] });
    assert.deepEqual(style.uiContract.references, []);
    assert.equal(style.uiContract.fontAsset, "");
    assert.ok(style.uiContract.forbidden.includes("system-font"));
    assert.equal(style.assetPolicy.requireUiContract, true);
    assert.ok(style.assetPolicy.requiredDownloadedKinds.includes("font"));
    assert.ok(style.assetPolicy.requiredDownloadedKinds.includes("icon"));
    assert.deepEqual(style.anchors, []);
    assert.ok(existsSync(join(target, "GameDesign/contracts.json")));
    assert.ok(existsSync(join(target, "GameDesign/intake.md")));
    assert.ok(existsSync(join(target, "GameDesign/intake-answers.json")));
    assert.ok(existsSync(join(target, "GameDesign/qa-evidence.md")));
    assert.ok(existsSync(join(target, "GameDesign/references/README.md")));
    assert.ok(existsSync(join(target, "Tools/GamePipeline/check-unity-evidence.mjs")));
    assert.ok(existsSync(join(target, "Tools/GamePipeline/game-platform.mjs")));
    assert.ok(existsSync(join(target, "Tools/GamePipeline/check-audio-contract.mjs")));
    assert.ok(existsSync(join(target, "Tools/GamePipeline/check-ui-coherence.mjs")));
    const scaffoldContracts = JSON.parse(
      readFileSync(join(target, "GameDesign/contracts.json"), "utf8"),
    );
    assert.ok(Array.isArray(scaffoldContracts.gameplay.verifyFlows));
    assert.equal(scaffoldContracts.perfQa.verifyReport, "GameDesign/verify-report.json");
    assert.equal(
      JSON.parse(readFileSync(join(target, "GameDesign/intake-answers.json"), "utf8")).confirmation
        .confirmedByUser,
      false,
    );
    assert.ok(existsSync(join(target, "ATTRIBUTION.md")));
    const contracts = JSON.parse(readFileSync(join(target, "GameDesign/contracts.json"), "utf8"));
    assert.equal(contracts.version, 1);
    assert.equal(contracts.intake.userConfirmed, false);
    assert.deepEqual(contracts.intake.askedTopics, []);
    assert.ok(Array.isArray(contracts.audio.cues));
    const intake = readFileSync(join(target, "GameDesign/intake.md"), "utf8");
    assert.match(intake, /Gameplay/);
    assert.match(intake, /UI/);
    assert.match(intake, /Audio|audio/);
    assert.match(intake, /screen-flow|screen flow/i);
    assert.deepEqual(
      JSON.parse(readFileSync(join(target, "GameDesign/asset-manifest.json"), "utf8")),
      { version: 1, assets: [] },
    );

    for (const relativePath of [
      "src/main.ts",
      "src/game/GameApp.ts",
      "src/game/GameLoop.ts",
      "src/game/GameState.ts",
      "tests/unit/game-state.test.ts",
      "tests/e2e/smoke.spec.ts",
      "vite.config.ts",
      "vitest.config.ts",
      "playwright.config.ts",
    ]) {
      const source = readFileSync(join(target, relativePath), "utf8");
      const transpiled = ts.transpileModule(source, {
        fileName: relativePath,
        reportDiagnostics: true,
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      });
      const errors = (transpiled.diagnostics ?? []).filter(
        (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error,
      );
      assert.deepEqual(
        errors.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")),
        [],
        `${relativePath} has TS syntax diagnostics`,
      );
    }

    const program = ts.createProgram(
      [join(target, "src/game/GameState.ts"), join(target, "src/game/GameLoop.ts")],
      {
        strict: true,
        noUncheckedIndexedAccess: true,
        noUnusedLocals: true,
        noUnusedParameters: true,
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
        types: [],
        noEmit: true,
        skipLibCheck: true,
      },
    );
    const semanticDiagnostics = ts
      .getPreEmitDiagnostics(program)
      .filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error);
    assert.deepEqual(
      semanticDiagnostics.map((diagnostic) =>
        ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
      ),
      [],
      "pure starter modules must typecheck under strict TS",
    );

    const assetCheck = run(
      process.execPath,
      [
        "Tools/GamePipeline/check-assets.mjs",
        "--project",
        ".",
        "--manifest",
        "GameDesign/asset-manifest.json",
        "--style",
        "GameDesign/style-bible.json",
      ],
      target,
    );
    assert.equal(assetCheck.status, 0, assetCheck.stderr || assetCheck.stdout);
    assert.match(assetCheck.stdout, /OK: 0 assets verified/);
    const productionGate = run(
      process.execPath,
      ["Tools/GamePipeline/check-production-assets.mjs", "--project", "."],
      target,
    );
    assert.equal(productionGate.status, 1, "fresh scaffold is not production-ready");
    assert.match(productionGate.stderr, /downloaded external assets/i);
    assert.match(productionGate.stderr, /style\.anchors/i);
    const contractsGate = run(
      process.execPath,
      ["Tools/GamePipeline/check-game-contracts.mjs", "--project", "."],
      target,
    );
    assert.equal(contractsGate.status, 1, "fresh scaffold has unconfirmed intake/contracts");
    assert.match(contractsGate.stderr, /contracts\.intake\.userConfirmed/);

    const sprites = run(
      process.execPath,
      [
        "Tools/GamePipeline/generate-sprites.mjs",
        "--project",
        ".",
        "--out",
        "public/assets/sprites",
        "--manifest",
        "GameDesign/asset-manifest.json",
      ],
      target,
    );
    assert.equal(sprites.status, 0, sprites.stderr || sprites.stdout);
    const sfx = run(
      process.execPath,
      [
        "Tools/GamePipeline/generate-sfx.mjs",
        "--project",
        ".",
        "--out",
        "public/assets/audio",
        "--manifest",
        "GameDesign/asset-manifest.json",
      ],
      target,
    );
    assert.equal(sfx.status, 0, sfx.stderr || sfx.stdout);
    const assetCheckAfter = run(
      process.execPath,
      [
        "Tools/GamePipeline/check-assets.mjs",
        "--project",
        ".",
        "--manifest",
        "GameDesign/asset-manifest.json",
        "--style",
        "GameDesign/style-bible.json",
      ],
      target,
    );
    assert.equal(assetCheckAfter.status, 0, assetCheckAfter.stderr || assetCheckAfter.stdout);
    assert.match(assetCheckAfter.stdout, /OK: 14 assets verified/);
    const manifest = JSON.parse(
      readFileSync(join(target, "GameDesign/asset-manifest.json"), "utf8"),
    );
    assert.equal(manifest.assets.length, 14);
    assert.ok(manifest.assets.every((asset) => asset.path.startsWith("public/assets/")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("web bootstrap preserves planning files with allowPlanning and rejects unsafe non-empty targets", () => {
  const root = mkdtempSync(join(tmpdir(), "pigui-web-planning-"));
  const target = join(root, "Planned Game");
  try {
    mkdirSync(join(target, "GameDesign/references"), { recursive: true });
    writeFileSync(join(target, "GameDesign/TZ.md"), "# Saved TZ\n");
    writeFileSync(join(target, "GameDesign/references/ref.png"), "ref");
    const answers = {
      genre: "horror",
      theme: "lighthouse",
      mood: "tense",
      gameplay: "escape",
      screenFlow: "menu -> playing -> gameover",
      ui: "ref",
      audio: "ambient",
      scope: "web",
      summary: "saved answers",
    };
    writeFileSync(join(target, "GameDesign/intake-answers.json"), JSON.stringify(answers));
    assert.throws(
      () => bootstrapWebProject({ target, title: "Planned Game", allowPlanning: false }),
      /allow-planning/,
    );
    bootstrapWebProject({ target, title: "Planned Game", allowPlanning: true });
    assert.equal(readFileSync(join(target, "GameDesign/TZ.md"), "utf8"), "# Saved TZ\n");
    assert.equal(readFileSync(join(target, "GameDesign/references/ref.png"), "utf8"), "ref");
    assert.equal(
      JSON.parse(readFileSync(join(target, "GameDesign/intake-answers.json"), "utf8")).summary,
      "saved answers",
    );
    assert.ok(existsSync(join(target, "GameDesign/contracts.json")));
    assert.ok(existsSync(join(target, "Tools/GamePipeline/gameflow.mjs")));

    const unsafe = join(root, "Unsafe");
    mkdirSync(join(unsafe, "GameDesign"), { recursive: true });
    writeFileSync(join(unsafe, "GameDesign/style-bible.json"), "{}");
    assert.throws(
      () => bootstrapWebProject({ target: unsafe, title: "Unsafe", allowPlanning: true }),
      /not empty/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("web bootstrap refuses a non-empty target and missing required args", () => {
  const root = mkdtempSync(join(tmpdir(), "pigui-web-bootstrap-busy-"));
  try {
    assert.throws(
      () => bootstrapWebProject({ target: join(root, "x"), title: "", installPackages: false }),
      /title is required/,
    );
    bootstrapWebProject({ target: join(root, "ok"), title: "Ok", installPackages: false });
    assert.throws(
      () =>
        bootstrapWebProject({ target: join(root, "ok"), title: "Again", installPackages: false }),
      /not empty/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("check-web-build validates dist presence, bundle and total budgets", () => {
  const root = mkdtempSync(join(tmpdir(), "pigui-web-build-"));
  try {
    const dist = join(root, "dist");
    const missing = checkWebBuild({ distDir: dist });
    assert.equal(missing.ok, false);
    assert.match(missing.errors[0], /missing/);

    mkdirSync(join(dist, "assets"), { recursive: true });
    writeFileSync(
      join(dist, "index.html"),
      '<script type="module" src="./assets/app.js"></script>',
    );
    writeFileSync(join(dist, "assets/app.js"), "console.log('ok');\n");
    const ok = checkWebBuild({ distDir: dist });
    assert.equal(ok.ok, true);
    assert.equal(ok.stats.files, 2);
    assert.ok(ok.stats.initialBytes > 0);

    writeFileSync(join(dist, "assets/big.css"), "x".repeat(200));
    const tooBig = checkWebBuild({ distDir: dist, maxInitialBytes: 100 });
    assert.equal(tooBig.ok, false);
    assert.match(tooBig.errors.join("\n"), /exceeds budget/);

    writeFileSync(join(dist, "index.html"), "<html></html>");
    assert.match(checkWebBuild({ distDir: dist }).errors.join("\n"), /no script tag/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
