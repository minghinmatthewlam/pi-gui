import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { createContractsTemplate, createIntakeAnswersTemplate } from "../contracts-template.mjs";
import {
  applyIntake,
  getGameflowStatus,
  gameNext,
  runCheckpoint,
  runFinal,
  runGate,
  validateStyleGate,
} from "../gameflow.mjs";
import {
  buildCapturesSidecar,
  buildPerfReport,
  collectStartupBundleSize,
  hashBuildDirectory,
  resolveBuildDir,
  validateCapturesSidecar,
  validateVerifyReport,
} from "../game-browser-common.mjs";
import { registerAssets } from "../register-asset.mjs";
import { encodePng } from "../generate-sprites.mjs";

function writeJson(root, relativePath, value) {
  const absolute = join(root, relativePath);
  mkdirSync(join(absolute, ".."), { recursive: true });
  writeFileSync(absolute, JSON.stringify(value, null, 2));
}

function baseProject() {
  const root = mkdtempSync(join(tmpdir(), "pigui-gameflow-"));
  writeJson(root, "GameDesign/style-bible.json", {
    version: 1,
    title: "Flow Test",
    theme: "",
    genre: "",
    mood: "",
    motifs: { allowed: [], forbidden: [] },
    palette: ["#0E161B", "#243642", "#2A9D8F", "#E9C46A", "#E76F51", "#F2EAD9"],
    camera: { projection: "perspective", position: [0, 14, 10], lookAt: [0, 0, 0], fov: 45 },
    budgets: { modelTriangles: 5000, textureSize: 1024, spriteSize: 128, sfxSeconds: 0.8 },
    licenseAllowlist: ["CC0-1.0", "OFL-1.1"],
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
    },
    anchors: [],
    assetPolicy: {
      requireUiContract: true,
      requireExternalResources: true,
      requireFitMetadata: true,
    },
  });
  writeJson(root, "GameDesign/asset-manifest.json", { version: 1, assets: [] });
  writeJson(root, "GameDesign/contracts.json", createContractsTemplate());
  writeFileSync(join(root, "GameDesign/intake.md"), "# Intake\n", "utf8");
  writeFileSync(join(root, "GameDesign/decisions.md"), "# decisions\n", "utf8");
  writeJson(root, "GameDesign/intake-answers.json", createIntakeAnswersTemplate());
  return root;
}

test("apply-intake records confirmed answers, style theme/mood/motifs and decisions approval", () => {
  const root = baseProject();
  try {
    const answers = {
      ...createIntakeAnswersTemplate(),
      title: "Flow Test",
      genre: "top-down survival horror",
      theme: "abandoned lighthouse night shift",
      mood: "lonely and tense",
      gameplay: "explore, collect fuses, escape the creature",
      screenFlow: "menu -> playing -> victory/gameover -> restart",
      ui: "No Man's Sky light translucent panels, OFL font, blue accent",
      audio: "CC0 ambient + footsteps + UI clicks",
      scope: "desktop and mobile browser, vertical slice",
      summary: "User confirmed the lighthouse survival horror slice.",
      motifs: { allowed: ["lantern", "fog"], forbidden: ["neon"] },
      confirmation: {
        confirmedByUser: true,
        userQuote: "Yes, build the lighthouse survival horror slice",
        confirmedAt: "2026-01-01T00:00:00.000Z",
      },
    };
    const result = applyIntake(root, answers);
    assert.equal(result.ok, true, result.errors.join("\n"));
    const contracts = JSON.parse(readFileSync(join(root, "GameDesign/contracts.json"), "utf8"));
    assert.equal(contracts.intake.userConfirmed, true);
    assert.deepEqual(contracts.intake.askedTopics, [
      "genre",
      "theme",
      "mood",
      "gameplay",
      "screen-flow",
      "ui",
      "audio",
      "scope",
    ]);
    const style = JSON.parse(readFileSync(join(root, "GameDesign/style-bible.json"), "utf8"));
    assert.equal(style.genre, "top-down survival horror");
    assert.deepEqual(style.motifs.allowed, ["lantern", "fog"]);
    assert.match(
      readFileSync(join(root, "GameDesign/decisions.md"), "utf8"),
      /User confirmed intake.*Yes, build the lighthouse survival horror slice/,
    );
    assert.match(readFileSync(join(root, "GameDesign/intake.md"), "utf8"), /lighthouse/);
    assert.equal(gameNext(root).phase, "style");

    const unconfirmed = baseProject();
    try {
      const rejected = applyIntake(unconfirmed, {
        ...answers,
        confirmation: { confirmedByUser: false, userQuote: "", confirmedAt: "" },
      });
      assert.equal(rejected.ok, false);
      assert.match(rejected.errors.join("\n"), /confirmation\.confirmedByUser/);
      const contracts = JSON.parse(
        readFileSync(join(unconfirmed, "GameDesign/contracts.json"), "utf8"),
      );
      assert.equal(contracts.intake.userConfirmed, false);
    } finally {
      rmSync(unconfirmed, { recursive: true, force: true });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("style gate requires structured references and palette roles, and next points to style", () => {
  const root = baseProject();
  try {
    const stylePath = join(root, "GameDesign/style-bible.json");
    const style = JSON.parse(readFileSync(stylePath, "utf8"));
    style.theme = "lighthouse";
    style.genre = "horror";
    style.mood = "tense";
    style.motifs.allowed = ["lantern"];
    style.uiContract.references = [
      "just a string",
      { source: "Game UI Database", title: "HUD", takeaway: "light panels" },
    ];
    style.uiContract.paletteRoles = {
      background: "#0E161B",
      surface: "#243642",
      text: "#F2EAD9",
      primary: "#2A9D8F",
      accent: "#E9C46A",
      danger: "#E76F51",
    };
    style.uiContract.layout = { menu: "framed menu", hud: "top HUD", cards: "cards" };
    writeFileSync(stylePath, JSON.stringify(style));
    assert.ok(validateStyleGate(root).some((error) => /references\[0\]/.test(error)));
    style.uiContract.references = [
      { source: "Game UI Database", title: "HUD", takeaway: "light panels" },
      { source: "Interface In Game", title: "Menu", takeaway: "bold type" },
    ];
    writeFileSync(stylePath, JSON.stringify(style));
    assert.deepEqual(validateStyleGate(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("gameflow checkpoint commits changed files and reports clean tree on repeat", () => {
  const root = baseProject();
  try {
    const init = spawnSync("git", ["init", root], { encoding: "utf8" });
    assert.equal(init.status, 0);
    mkdirSync(join(root, ".pi"), { recursive: true });
    writeFileSync(join(root, ".pi/project-notes.json"), "{}\n");
    mkdirSync(join(root, "GameDesign/previews"), { recursive: true });
    writeFileSync(join(root, "GameDesign/previews/ui-menu.png"), "preview\n");
    writeFileSync(join(root, "GameDesign/perf-report.json"), "{}\n");
    const result = runCheckpoint(root, "test: initial contract files");
    assert.equal(result.ok, true, result.errors?.join("\n"));
    const log = spawnSync("git", ["log", "--oneline", "-1"], { cwd: root, encoding: "utf8" });
    assert.match(log.stdout, /test: initial contract files/);
    const tracked = spawnSync("git", ["ls-files"], { cwd: root, encoding: "utf8" }).stdout;
    assert.doesNotMatch(tracked, /\.pi\//, "local PIGUI metadata must never be committed");
    assert.doesNotMatch(
      tracked,
      /GameDesign\/previews\//,
      "generated previews must not be committed",
    );
    assert.doesNotMatch(tracked, /GameDesign\/perf-report\.json/);
    const repeat = runCheckpoint(root, "noop");
    assert.equal(repeat.ok, true);
    assert.match(repeat.message, /nothing to commit/);
    const status = getGameflowStatus(root);
    assert.ok(status.phases.some((phase) => phase.phase === "final"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("gameflow checkpoint refuses staged secret material", () => {
  const root = baseProject();
  try {
    assert.equal(spawnSync("git", ["init", root], { encoding: "utf8" }).status, 0);
    const fakeToken = ["sk", "test1234567890abcdefghij"].join("-");
    writeFileSync(join(root, "secrets.txt"), `const TOKEN = '${fakeToken}';\n`);
    const result = runCheckpoint(root, "test: should not commit secret");
    assert.equal(result.ok, false);
    assert.match(result.errors.join("\n"), /possible secrets; refusing to commit/);
    const head = spawnSync("git", ["rev-parse", "--verify", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    });
    assert.notEqual(head.status, 0, "secret refusal must not create a commit");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("game:gate final validates existing evidence read-only and never rewrites qa-evidence", () => {
  const root = baseProject();
  try {
    assert.equal(spawnSync("git", ["init", root], { encoding: "utf8" }).status, 0);
    writeJson(root, "package.json", {
      scripts: {
        check: "echo check",
        "game:capture": "echo capture",
        "game:verify": "echo verify",
      },
    });
    writeFileSync(join(root, "README.md"), "# Temp game\n");
    mkdirSync(join(root, "Tools/GamePipeline"), { recursive: true });
    for (const tool of [
      "check-assets.mjs",
      "check-production-assets.mjs",
      "check-ui-contract.mjs",
      "check-ui-coherence.mjs",
      "check-audio-contract.mjs",
      "check-game-contracts.mjs",
      "license-report.mjs",
      "game-capture.mjs",
      "game-verify.mjs",
    ]) {
      writeFileSync(join(root, "Tools/GamePipeline", tool), "process.exit(0);\n");
    }
    mkdirSync(join(root, "dist"), { recursive: true });
    writeFileSync(join(root, "dist/index.html"), "<!doctype html><title>Temp</title>\n");
    const committed = runCheckpoint(root, "test: fixture source");
    assert.equal(committed.ok, true, committed.errors?.join("\n"));

    const buildHash = hashBuildDirectory(join(root, "dist"));
    mkdirSync(join(root, "GameDesign/previews"), { recursive: true });
    const png = encodePng(80, 80, Buffer.alloc(80 * 80 * 4, 255));
    writeFileSync(join(root, "GameDesign/previews/ui-menu.png"), png);
    writeFileSync(join(root, "GameDesign/previews/ui-hud.png"), png);
    const sha256 = createHash("sha256").update(png).digest("hex");
    writeJson(
      root,
      "GameDesign/captures.json",
      buildCapturesSidecar({
        viewport: { width: 1280, height: 720 },
        buildHash,
        phaseBefore: "menu",
        phaseAfter: "playing",
        startActionFound: true,
        fontLoaded: true,
        iconLoaded: true,
        captures: [
          { file: "GameDesign/previews/ui-menu.png", phase: "menu", sha256, bytes: png.length },
          { file: "GameDesign/previews/ui-hud.png", phase: "playing", sha256, bytes: png.length },
        ],
      }),
    );
    writeJson(root, "GameDesign/perf-report.json", {
      avgFrameMs: 8,
      drawCalls: 1,
      triangles: 1,
      heapMB: 1,
      buildHash,
    });
    writeJson(root, "GameDesign/verify-report.json", {
      ok: true,
      buildHash,
      checks: ["menu"],
      failures: [],
    });
    const passText = "# QA Evidence\n\nFinal gate status: PASS\n\nKEEP-READONLY\n";
    writeFileSync(join(root, "GameDesign/qa-evidence.md"), passText);
    writeFileSync(join(root, "ATTRIBUTION.md"), "# Attribution\n");

    const readOnlyPass = runGate(root, "final");
    assert.equal(readOnlyPass.ok, true, readOnlyPass.errors.join("\n"));
    assert.equal(readFileSync(join(root, "GameDesign/qa-evidence.md"), "utf8"), passText);

    const failText = "# QA Evidence\n\nFinal gate status: FAIL\n";
    writeFileSync(join(root, "GameDesign/qa-evidence.md"), failText);
    const readOnlyFail = runGate(root, "final");
    assert.equal(readOnlyFail.ok, false);
    assert.equal(
      readFileSync(join(root, "GameDesign/qa-evidence.md"), "utf8"),
      failText,
      "gate final must not overwrite qa-evidence.md",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("browser evidence helpers build perf/captures sidecars and reject tampered previews", () => {
  const root = baseProject();
  try {
    mkdirSync(join(root, "dist/assets"), { recursive: true });
    writeFileSync(join(root, "dist/index.html"), "<html></html>");
    writeFileSync(join(root, "dist/assets/app.js"), "console.log('x');");
    const bundle = collectStartupBundleSize(join(root, "dist"));
    assert.equal(bundle.count, 2);
    assert.ok(bundle.bytes > 0);
    const buildHash = hashBuildDirectory(join(root, "dist"));
    const perf = buildPerfReport({
      environment: "test",
      avgFrameMs: 8.123,
      p95FrameMs: 9.456,
      drawCalls: 3,
      triangles: 100,
      heapMB: 12.345,
      initialBundleBytes: bundle.bytes,
      buildHash,
    });
    assert.equal(perf.avgFrameMs, 8.12);
    assert.equal(perf.heapMB, 12.35);
    const png = encodePng(80, 80, Buffer.alloc(80 * 80 * 4, 255));
    mkdirSync(join(root, "GameDesign/previews"), { recursive: true });
    writeFileSync(join(root, "GameDesign/previews/ui-menu.png"), png);
    writeFileSync(join(root, "GameDesign/previews/ui-hud.png"), png);
    const hash = createHash("sha256").update(png).digest("hex");
    const sidecar = buildCapturesSidecar({
      viewport: { width: 1280, height: 720 },
      buildHash,
      phaseBefore: "menu",
      phaseAfter: "playing",
      startActionFound: true,
      fontLoaded: true,
      iconLoaded: true,
      captures: [
        { file: "GameDesign/previews/ui-menu.png", phase: "menu", sha256: hash, bytes: png.length },
        {
          file: "GameDesign/previews/ui-hud.png",
          phase: "playing",
          sha256: hash,
          bytes: png.length,
        },
      ],
    });
    writeJson(root, "GameDesign/captures.json", sidecar);
    assert.deepEqual(
      validateCapturesSidecar(root, [
        "GameDesign/previews/ui-menu.png",
        "GameDesign/previews/ui-hud.png",
      ]),
      [],
    );
    writeFileSync(
      join(root, "GameDesign/previews/ui-menu.png"),
      encodePng(80, 80, Buffer.alloc(80 * 80 * 4, 128)),
    );
    assert.match(
      validateCapturesSidecar(root, ["GameDesign/previews/ui-menu.png"]).join("\n"),
      /sha256 mismatch/,
    );
    writeFileSync(join(root, "dist/assets/app.js"), "console.log('changed');");
    const stale = validateCapturesSidecar(root, [
      "GameDesign/previews/ui-menu.png",
      "GameDesign/previews/ui-hud.png",
    ]);
    assert.match(stale.join("\n"), /stale.*buildHash/);
    writeFileSync(join(root, "GameDesign/verify-report.json"), "{}");
    assert.match(
      validateVerifyReport(root, hashBuildDirectory(join(root, "dist"))).join("\n"),
      /not green/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("gameflow evidence gate and final refuse missing scripts, empty steps and stale artifacts", () => {
  const root = baseProject();
  try {
    writeJson(root, "package.json", { scripts: {} });
    const evidence = runGate(root, "evidence");
    assert.equal(evidence.ok, false);
    assert.match(evidence.errors.join("\n"), /scripts\.game:capture/);
    mkdirSync(join(root, "Tools/GamePipeline"), { recursive: true });
    for (const tool of [
      "check-assets.mjs",
      "check-production-assets.mjs",
      "check-ui-contract.mjs",
      "check-ui-coherence.mjs",
      "check-audio-contract.mjs",
      "check-game-contracts.mjs",
      "license-report.mjs",
      "game-capture.mjs",
      "game-verify.mjs",
    ]) {
      writeFileSync(join(root, "Tools/GamePipeline", tool), "process.exit(0);\n");
    }
    const final = runFinal(root);
    assert.equal(final.ok, false);
    assert.ok(final.steps.some((step) => step.label === "web project scripts" && !step.ok));
    assert.match(final.steps.at(-1).output, /scripts\.check/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resolveBuildDir rejects sibling traversal and symlink escapes", () => {
  const root = baseProject();
  try {
    const sibling = `${root}-evil`;
    mkdirSync(join(root, "dist"), { recursive: true });
    mkdirSync(sibling, { recursive: true });
    writeFileSync(join(root, "dist/index.html"), "ok");
    assert.equal(
      resolveBuildDir(root, { perfQa: { buildDir: `../${basename(root)}-evil` } }),
      null,
    );
    assert.equal(resolveBuildDir(root, { perfQa: { buildDir: sibling } }), null);
    assert.equal(resolveBuildDir(root, { perfQa: { buildDir: "dist" } }), join(root, "dist"));
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(`${root}-evil`, { recursive: true, force: true });
  }
});

test("gameflow final refuses to silently pass when required pipeline tools are missing", () => {
  const root = baseProject();
  try {
    const result = runFinal(root);
    assert.equal(result.ok, false);
    assert.ok(result.steps.some((step) => /required pipeline tool is missing/.test(step.output)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("register-asset computes hashes/dimensions and writes a valid manifest entry", () => {
  const root = baseProject();
  try {
    const png = encodePng(16, 16, Buffer.alloc(16 * 16 * 4, 255));
    mkdirSync(join(root, "public/assets/icons"), { recursive: true });
    writeFileSync(join(root, "public/assets/icons/test-icon.png"), png);
    const descriptor = join(root, "asset.json");
    writeFileSync(
      descriptor,
      JSON.stringify({
        assets: [
          {
            id: "icon/test-icon",
            kind: "icon",
            path: "public/assets/icons/test-icon.png",
            source: {
              type: "downloaded",
              provider: "kenney",
              title: "UI Pack",
              url: "https://kenney.nl/assets/ui-pack",
            },
            license: { spdx: "CC0-1.0", author: "Kenney", attribution: "" },
            fit: { style: "pixel", theme: "lighthouse", genre: "horror" },
          },
        ],
      }),
    );
    const result = registerAssets({
      projectRoot: root,
      manifestPath: join(root, "GameDesign/asset-manifest.json"),
      stylePath: join(root, "GameDesign/style-bible.json"),
      inputPath: "asset.json",
    });
    assert.equal(result.ok, true, result.errors.join("\n"));
    const manifest = JSON.parse(readFileSync(join(root, "GameDesign/asset-manifest.json"), "utf8"));
    assert.equal(manifest.assets.length, 1);
    assert.equal(manifest.assets[0].width, 16);
    assert.equal(manifest.assets[0].bytes, png.length);
    assert.equal(manifest.assets[0].sha256.length, 64);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
