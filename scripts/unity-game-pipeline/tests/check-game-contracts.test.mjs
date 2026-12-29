import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { synthesizeSfx } from "../generate-sfx.mjs";
import { encodePng } from "../generate-sprites.mjs";
import { checkGameContracts } from "../check-game-contracts.mjs";
import { hashBuildDirectory } from "../game-browser-common.mjs";

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function writeAsset(root, relativePath, buffer) {
  const absolute = join(root, relativePath);
  mkdirSync(join(absolute, ".."), { recursive: true });
  writeFileSync(absolute, buffer);
  return { path: relativePath, sha256: sha256(buffer), bytes: buffer.length };
}

function writeJson(root, relativePath, value) {
  const absolute = join(root, relativePath);
  mkdirSync(join(absolute, ".."), { recursive: true });
  writeFileSync(absolute, JSON.stringify(value, null, 2));
}

function previewPng(seed) {
  const width = 160;
  const height = 120;
  const palette = [
    [14, 22, 27],
    [36, 54, 66],
    [42, 157, 143],
    [233, 196, 106],
    [231, 111, 81],
  ];
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const color =
        palette[
          (Math.floor((x + seed * 17) / 32) + Math.floor((y + seed * 11) / 24)) % palette.length
        ];
      const offset = (y * width + x) * 4;
      rgba[offset] = color[0];
      rgba[offset + 1] = color[1];
      rgba[offset + 2] = color[2];
      rgba[offset + 3] = 255;
    }
  }
  return encodePng(width, height, rgba);
}

function makeContracts() {
  return {
    version: 1,
    intake: {
      askedTopics: ["genre", "theme", "mood", "gameplay", "screen-flow", "ui", "audio", "scope"],
      userConfirmed: true,
      summary: "User confirmed tense top-down horror arcade in an abandoned lighthouse.",
      confirmation: {
        confirmedByUser: true,
        userQuote: "Confirmed tense top-down horror arcade",
        confirmedAt: "2026-01-01T00:00:00.000Z",
      },
    },
    gameplay: {
      title: "Test Game",
      coreVerbs: ["move", "shoot", "dash"],
      states: ["menu", "playing", "paused", "gameover", "victory"],
      transitions: [
        { from: "menu", to: "playing", trigger: "start" },
        { from: "playing", to: "paused", trigger: "pause" },
        { from: "paused", to: "playing", trigger: "resume" },
        { from: "playing", to: "gameover", trigger: "hp <= 0" },
        { from: "playing", to: "victory", trigger: "clear final wave" },
        { from: "gameover", to: "menu", trigger: "restart" },
        { from: "victory", to: "menu", trigger: "restart" },
      ],
      winCondition: "clear the final wave",
      loseCondition: "hp reaches zero",
      restart: "restart run with fresh state",
      targetSessionSeconds: 180,
      verifyFlows: [
        {
          id: "start",
          expectPhase: "playing",
          actions: [{ type: "click", selector: "[data-testid=start]" }],
        },
        {
          id: "pause",
          expectPhase: "paused",
          actions: [
            { type: "click", selector: "[data-testid=start]" },
            { type: "key", key: "Escape" },
          ],
        },
        {
          id: "gameover",
          expectPhase: "gameover",
          actions: [
            { type: "click", selector: "[data-testid=start]" },
            { type: "click", selector: "[data-testid=lose]" },
          ],
          expectText: ["Game Over"],
        },
        {
          id: "victory",
          expectPhase: "victory",
          actions: [
            { type: "click", selector: "[data-testid=start]" },
            { type: "click", selector: "[data-testid=win]" },
          ],
          expectText: ["Victory", "Made with free assets"],
        },
        {
          id: "restart",
          restart: true,
          expectPhase: "playing",
          actions: [
            { type: "click", selector: "[data-testid=start]" },
            { type: "click", selector: "[data-testid=lose]" },
            { type: "click", selector: "[data-testid=restart]" },
          ],
        },
      ],
    },
    audio: {
      autoplayUnlock: true,
      volumeControls: ["master", "music", "sfx"],
      cues: [
        {
          id: "pickup",
          intent: "collectible ember pickup",
          assetId: "audio/collect",
          bus: "sfx",
          loop: false,
        },
      ],
    },
    copy: {
      language: "en",
      title: "Test Game",
      tone: "tense arcade",
      requiredStrings: {
        menu: ["Play"],
        win: ["Victory"],
        lose: ["Game Over"],
        controls: ["WASD to move"],
        credits: ["Made with free assets"],
      },
      forbidden: ["TODO", "lorem ipsum", "{{TITLE}}"],
    },
    feel: {
      events: [
        {
          id: "pickup",
          feedback: ["sfx:pickup", "vfx:spark burst"],
          reducedMotion: "static icon pulse without particles",
        },
      ],
    },
    save: {
      version: 1,
      storage: "localStorage",
      key: "test-game.save.v1",
      fields: { bestScore: 0 },
      reset: true,
      migration: "v1 initial schema; no migration yet",
      corruptionFallback: "reset to defaults",
    },
    controls: {
      devices: ["keyboard-mouse"],
      inputMap: [
        { action: "move", keys: ["KeyW", "KeyA", "KeyS", "KeyD"] },
        { action: "shoot", keys: ["Mouse0"] },
      ],
      focusManagement: "visible focus ring, modal focus trap, Escape closes overlays",
      touchTargetPx: 44,
      viewports: [
        { width: 1280, height: 720 },
        { width: 390, height: 844 },
      ],
      reducedMotion: true,
    },
    perfQa: {
      browser: "Chromium",
      metrics: {
        frameMs: 16.7,
        heapMB: 256,
        drawCalls: 150,
        triangles: 500000,
        initialBundleBytes: 5242880,
      },
      screenshots: ["ui-menu.png", "ui-hud.png"],
      perfReport: "GameDesign/perf-report.json",
      verifyReport: "GameDesign/verify-report.json",
      evidence: "GameDesign/qa-evidence.md",
    },
    attribution: {
      file: "ATTRIBUTION.md",
      includeInCredits: true,
    },
  };
}

function makeFixture() {
  const root = mkdtempSync(join(tmpdir(), "pigui-game-contracts-"));
  const style = {
    version: 1,
    title: "Test Game",
    theme: "abandoned lighthouse",
    genre: "top-down horror arcade",
    mood: "tense and lonely",
    motifs: { allowed: ["lantern"], forbidden: ["neon"] },
    palette: ["#0E161B", "#243642", "#2A9D8F", "#E9C46A", "#E76F51", "#F2EAD9"],
    camera: { projection: "perspective", position: [0, 14, 10], lookAt: [0, 0, 0], fov: 45 },
    budgets: { modelTriangles: 5000, textureSize: 1024, spriteSize: 128, sfxSeconds: 0.8 },
    licenseAllowlist: ["CC0-1.0", "OFL-1.1"],
  };
  writeJson(root, "GameDesign/style-bible.json", style);
  const wav = synthesizeSfx("collect");
  const audioFile = writeAsset(root, "public/assets/audio/collect.wav", wav);
  const audioEntry = {
    id: "audio/collect",
    kind: "audio",
    ...audioFile,
    seconds: 0.18,
    source: {
      type: "downloaded",
      provider: "kenney",
      title: "Interface Sounds",
      url: "https://kenney.nl/assets/interface-sounds",
    },
    license: { spdx: "CC0-1.0", author: "Kenney", attribution: "" },
    fit: { style: "retro SFX", theme: "lighthouse pickup", genre: "arcade" },
  };
  const fontFile = writeAsset(
    root,
    "public/assets/fonts/test-display.woff2",
    Buffer.from("wOF2-test-font"),
  );
  const fontEntry = {
    id: "font/test-display",
    kind: "font",
    ...fontFile,
    source: {
      type: "downloaded",
      provider: "google-fonts",
      title: "Test Display",
      url: "https://fonts.google.com/specimen/Test",
    },
    license: { spdx: "OFL-1.1", author: "Test Author", attribution: "OFL-1.1 Test Author" },
    fit: { style: "display face", theme: "maritime horror", genre: "horror UI" },
  };
  writeJson(root, "GameDesign/asset-manifest.json", {
    version: 1,
    assets: [audioEntry, fontEntry],
  });
  const contracts = makeContracts();
  writeJson(root, "GameDesign/contracts.json", contracts);
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(
    join(root, "src/ui.ts"),
    `export const title = "Test Game";
export const strings = ["Play", "Victory", "Game Over", "WASD to move", "Made with free assets"];
export const audioCue = "pickup";
export const feelEvent = "pickup";
export const saveKey = "test-game.save.v1";
`,
  );
  writeFileSync(join(root, "index.html"), "<!doctype html><title>Test Game</title>");
  writeFileSync(join(root, "README.md"), "# Test Game\n\nPipeline contract fixture.\n");
  mkdirSync(join(root, "GameDesign/previews"), { recursive: true });
  writeFileSync(join(root, "GameDesign/previews/ui-menu.png"), previewPng(0));
  writeFileSync(join(root, "GameDesign/previews/ui-hud.png"), previewPng(1));
  mkdirSync(join(root, "dist/assets"), { recursive: true });
  writeFileSync(
    join(root, "dist/index.html"),
    '<!doctype html><script src="./assets/index.js"></script>',
  );
  writeFileSync(join(root, "dist/assets/index.js"), "export const game = 'ready';\n");
  writeFileSync(
    join(root, "GameDesign/decisions.md"),
    '# Decisions\n\n## Intake\n\n- User confirmed all intake answers: "Confirmed tense top-down horror arcade".\n',
  );
  const buildHash = hashBuildDirectory(join(root, "dist"));
  writeJson(root, "GameDesign/perf-report.json", {
    environment: "Chromium production preview",
    avgFrameMs: 8,
    p95FrameMs: 9,
    drawCalls: 20,
    triangles: 1000,
    heapMB: 50,
    buildHash,
  });
  const flowScreenshots = ["playing", "paused", "gameover", "victory"].map((phase, index) => {
    const file = `GameDesign/previews/flow-${phase}.png`;
    const png = previewPng(index + 2);
    writeFileSync(join(root, file), png);
    return {
      flowId: phase,
      phase,
      file,
      sha256: sha256(png),
      bytes: png.length,
      width: 160,
      height: 120,
    };
  });
  writeJson(root, "GameDesign/verify-report.json", {
    ok: true,
    buildHash,
    checks: ["start"],
    failures: [],
    screenshots: flowScreenshots,
  });
  writeFileSync(join(root, "GameDesign/qa-evidence.md"), "# QA evidence\n\nE2E passed.\n");
  writeFileSync(
    join(root, "ATTRIBUTION.md"),
    "# Attribution\n\n- OFL-1.1 Test Author (Test Display)\n",
  );
  return { root, contracts };
}

test("game contracts gate accepts a complete, user-confirmed contract set", () => {
  const f = makeFixture();
  try {
    const result = checkGameContracts({ projectRoot: f.root });
    assert.equal(result.ok, true, result.errors.join("\n"));
    assert.equal(result.stats.intakeTopics, 8);
    assert.equal(result.stats.audioCues, 1);
    assert.equal(result.stats.feelEvents, 1);
    assert.equal(result.stats.screenshots, 2);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("game contracts gate requires user-confirmed intake topics before TZ", () => {
  const f = makeFixture();
  try {
    const contracts = structuredClone(f.contracts);
    contracts.intake.userConfirmed = false;
    contracts.intake.askedTopics = contracts.intake.askedTopics.filter(
      (topic) => topic !== "ui" && topic !== "audio",
    );
    writeJson(f.root, "GameDesign/contracts.json", contracts);
    const result = checkGameContracts({ projectRoot: f.root });
    assert.equal(result.ok, false);
    const errors = result.errors.join("\n");
    assert.match(errors, /intake\.userConfirmed/);
    assert.match(errors, /intake\.askedTopics.*"ui"/);
    assert.match(errors, /intake\.askedTopics.*"audio"/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("game contracts gate rejects broken gameplay, audio cue and feel links", () => {
  const f = makeFixture();
  try {
    const contracts = structuredClone(f.contracts);
    contracts.gameplay.states = contracts.gameplay.states.filter((state) => state !== "playing");
    contracts.gameplay.transitions.push({ from: "menu", to: "unknown", trigger: "x" });
    contracts.audio.cues[0].assetId = "audio/missing";
    contracts.feel.events[0].feedback = ["vfx:spark"];
    contracts.feel.events[0].reducedMotion = "";
    writeJson(f.root, "GameDesign/contracts.json", contracts);
    const result = checkGameContracts({ projectRoot: f.root });
    assert.equal(result.ok, false);
    const errors = result.errors.join("\n");
    assert.match(errors, /states must include "playing"/);
    assert.match(errors, /references unknown state/);
    assert.match(errors, /audio\.cues\[0\]\.assetId must reference an audio asset/);
    assert.match(errors, /feedback must include an sfx:<cueId>/);
    assert.match(errors, /reducedMotion is required/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("game contracts gate rejects copy placeholders, unused copy and bad save/controls", () => {
  const f = makeFixture();
  try {
    const contracts = structuredClone(f.contracts);
    contracts.copy.requiredStrings.win = ["Unrendered Win String"];
    contracts.copy.forbidden = ["TODO"];
    contracts.save.key = "different-unused-save-key";
    contracts.controls.touchTargetPx = 24;
    writeJson(f.root, "GameDesign/contracts.json", contracts);
    writeFileSync(
      join(f.root, "src/ui.ts"),
      `${readFileSync(join(f.root, "src/ui.ts"), "utf8")}\nconst debug = "TODO";\n`,
    );
    const result = checkGameContracts({ projectRoot: f.root });
    assert.equal(result.ok, false);
    const errors = result.errors.join("\n");
    assert.match(errors, /copy string for win is not rendered/);
    assert.match(errors, /forbidden string is still present.*TODO/);
    assert.match(errors, /save\.key is not referenced/);
    assert.match(errors, /touchTargetPx must be >= 44/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("game contracts gate rejects unreachable states, a tiny bundle budget and text previews", () => {
  const f = makeFixture();
  try {
    const contracts = structuredClone(f.contracts);
    contracts.gameplay.transitions = contracts.gameplay.transitions.filter(
      (transition) => transition.to !== "paused",
    );
    contracts.perfQa.metrics.initialBundleBytes = 1;
    writeJson(f.root, "GameDesign/contracts.json", contracts);
    writeFileSync(join(f.root, "GameDesign/previews/ui-menu.png"), "not-a-png");
    const result = checkGameContracts({ projectRoot: f.root });
    assert.equal(result.ok, false);
    const errors = result.errors.join("\n");
    assert.match(errors, /unreachable state\(s\).*paused/);
    assert.match(errors, /actual startup bundle \d+ bytes exceeds contract.*initialBundleBytes 1/);
    assert.match(errors, /real rendered PNG/i);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("game contracts gate requires recorded intake and deviation approval", () => {
  const f = makeFixture();
  try {
    rmSync(join(f.root, "GameDesign/decisions.md"));
    const contracts = structuredClone(f.contracts);
    contracts.intake.userConfirmed = "yes";
    writeJson(f.root, "GameDesign/contracts.json", contracts);
    const missing = checkGameContracts({ projectRoot: f.root });
    assert.equal(missing.ok, false);
    const missingErrors = missing.errors.join("\n");
    assert.match(missingErrors, /userConfirmed must be true/);
    assert.match(missingErrors, /decisions\.md must record the user's intake approval/);

    const approved = structuredClone(f.contracts);
    writeJson(f.root, "GameDesign/contracts.json", approved);
    writeFileSync(
      join(f.root, "GameDesign/decisions.md"),
      '# Decisions\n\n## Intake\n\n- User confirmed intake answers: "Confirmed tense top-down horror arcade".\n',
    );
    writeJson(f.root, "GameDesign/perf-report.json", {
      environment: "Chromium production preview",
      avgFrameMs: 30,
      p95FrameMs: 33,
      drawCalls: 20,
      triangles: 1000,
      heapMB: 50,
      deviationReason: "weak GPU profile approved",
      buildHash: hashBuildDirectory(join(f.root, "dist")),
    });
    const unrecordedDeviation = checkGameContracts({ projectRoot: f.root });
    assert.equal(unrecordedDeviation.ok, false);
    assert.match(
      unrecordedDeviation.errors.join("\n"),
      /deviation must be recorded.*decisions\.md/,
    );
    writeFileSync(
      join(f.root, "GameDesign/decisions.md"),
      '# Decisions\n\n## Intake\n\n- User confirmed intake answers: "Confirmed tense top-down horror arcade".\n- Approved deviation: weak GPU profile approved.\n',
    );
    assert.equal(checkGameContracts({ projectRoot: f.root }).ok, true);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("game contracts gate rejects missing perf evidence and incomplete attribution", () => {
  const f = makeFixture();
  try {
    rmSync(join(f.root, "GameDesign/previews/ui-hud.png"));
    writeJson(f.root, "GameDesign/perf-report.json", {
      environment: "Chromium production preview",
      avgFrameMs: 30,
      p95FrameMs: 33,
      drawCalls: 20,
      triangles: 1000,
      heapMB: 50,
      buildHash: hashBuildDirectory(join(f.root, "dist")),
    });
    writeFileSync(join(f.root, "ATTRIBUTION.md"), "# Attribution\n\nNo fonts listed.\n");
    const result = checkGameContracts({ projectRoot: f.root });
    assert.equal(result.ok, false);
    const errors = result.errors.join("\n");
    assert.match(errors, /perfQa screenshot is missing: GameDesign\/previews\/ui-hud\.png/);
    assert.match(errors, /avgFrameMs 30 exceeds contract 16\.7 without deviationReason/);
    assert.match(errors, /missing required attribution for font\/test-display/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("game contracts gate validates hold/key actions and requires flow-state screenshots", () => {
  const f = makeFixture();
  try {
    const contracts = structuredClone(f.contracts);
    contracts.gameplay.verifyFlows[1].actions.push(
      { type: "keyDown", key: "KeyW" },
      { type: "hold", key: "KeyW", ms: 400 },
      { type: "keyUp", key: "KeyW" },
    );
    writeJson(f.root, "GameDesign/contracts.json", contracts);
    assert.equal(checkGameContracts({ projectRoot: f.root }).ok, true);

    const badHold = structuredClone(f.contracts);
    badHold.gameplay.verifyFlows[1].actions.push({ type: "hold", key: "KeyW", ms: 0 });
    writeJson(f.root, "GameDesign/contracts.json", badHold);
    const holdResult = checkGameContracts({ projectRoot: f.root });
    assert.equal(holdResult.ok, false);
    assert.match(holdResult.errors.join("\n"), /ms must be within \(0, 120000\] for hold action/);

    writeJson(f.root, "GameDesign/contracts.json", f.contracts);
    const verify = JSON.parse(readFileSync(join(f.root, "GameDesign/verify-report.json"), "utf8"));
    verify.screenshots = verify.screenshots.filter((entry) => entry.phase !== "victory");
    writeJson(f.root, "GameDesign/verify-report.json", verify);
    const missingShot = checkGameContracts({ projectRoot: f.root });
    assert.equal(missingShot.ok, false);
    assert.match(missingShot.errors.join("\n"), /flow screenshot for phase "victory"/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("game contracts gate requires runtime verifyFlows coverage and fresh verify/perf buildHash", () => {
  const f = makeFixture();
  try {
    const noFlows = structuredClone(f.contracts);
    noFlows.gameplay.verifyFlows = [];
    writeJson(f.root, "GameDesign/contracts.json", noFlows);
    const missingFlows = checkGameContracts({ projectRoot: f.root });
    assert.equal(missingFlows.ok, false);
    assert.match(missingFlows.errors.join("\n"), /verifyFlows must define real browser flows/);

    writeJson(f.root, "GameDesign/contracts.json", f.contracts);
    writeJson(f.root, "GameDesign/verify-report.json", {
      ok: false,
      buildHash: "0".repeat(64),
      failures: ["flow victory failed"],
    });
    writeJson(f.root, "GameDesign/perf-report.json", {
      environment: "test",
      avgFrameMs: 8,
      drawCalls: 20,
      triangles: 1000,
      heapMB: 50,
      initialBundleBytes: 100,
      buildHash: "0".repeat(64),
    });
    const stale = checkGameContracts({ projectRoot: f.root });
    assert.equal(stale.ok, false);
    const errors = stale.errors.join("\n");
    assert.match(errors, /verify report is not green/);
    assert.match(errors, /verify report records failures/);
    assert.match(errors, /verify report is stale.*buildHash/);
    assert.match(errors, /perf report is stale.*buildHash/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});
