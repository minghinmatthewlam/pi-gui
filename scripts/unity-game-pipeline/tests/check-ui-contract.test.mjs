import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { encodePng, generateSprites } from "../generate-sprites.mjs";
import { checkUiContract } from "../check-ui-contract.mjs";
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
          (Math.floor((x + seed * 13) / 28) + Math.floor((y + seed * 7) / 22)) % palette.length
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

function makeUiFixture() {
  const root = mkdtempSync(join(tmpdir(), "pigui-ui-contract-"));
  const style = {
    version: 1,
    title: "UI Contract",
    theme: "abandoned lighthouse night shift",
    genre: "top-down survival horror",
    mood: "lonely and tense",
    motifs: { allowed: ["lantern", "fog", "rust"], forbidden: ["neon cyberpunk"] },
    palette: ["#0E161B", "#243642", "#2A9D8F", "#E9C46A", "#E76F51", "#F2EAD9"],
    camera: { projection: "perspective", position: [0, 14, 10], lookAt: [0, 0, 0], fov: 45 },
    budgets: { modelTriangles: 5000, textureSize: 1024, spriteSize: 128, sfxSeconds: 0.8 },
    licenseAllowlist: ["CC0-1.0", "OFL-1.1"],
    uiContract: {
      references: [
        {
          source: "Game UI Database",
          title: "horror HUD",
          takeaway: "corner vitals and minimal inventory",
        },
        {
          source: "Interface In Game",
          title: "framed menu",
          takeaway: "bold display type and restrained borders",
        },
      ],
      fontAsset: "font/lighthouse-display",
      iconPack: "Kenney UI Pack",
      paletteRoles: {
        background: "#0E161B",
        surface: "#243642",
        text: "#F2EAD9",
        primary: "#2A9D8F",
        accent: "#E9C46A",
        danger: "#E76F51",
      },
      layout: {
        menu: "framed title card with lighthouse beam motif",
        hud: "top-left vitals, top-right objective, bottom interaction prompt",
        cards: "three framed identifier cards with icon sprites",
      },
      forbidden: ["system-font", "emoji-icons", "generic-dark-panels"],
    },
  };
  mkdirSync(join(root, "GameDesign"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ scripts: { "game:capture": "node Tools/GamePipeline/game-capture.mjs" } }),
  );
  writeFileSync(join(root, "GameDesign/style-bible.json"), JSON.stringify(style, null, 2));
  const fontFile = writeAsset(
    root,
    "public/assets/fonts/lighthouse-display.woff2",
    Buffer.from("wOF2-lighthouse"),
  );
  const fontEntry = {
    id: "font/lighthouse-display",
    kind: "font",
    ...fontFile,
    source: {
      type: "downloaded",
      provider: "google-fonts",
      title: "Lighthouse Display",
      url: "https://fonts.google.com/specimen/Lighthouse",
    },
    license: {
      spdx: "OFL-1.1",
      author: "Font Author",
      attribution: "OFL-1.1 Font Author",
    },
    fit: {
      style: "condensed display face fits the low-poly pixel style",
      theme: "maritime horror signage",
      genre: "survival horror UI typography",
    },
  };
  const iconPng = generateSprites().core_icon.png;
  const iconFile = writeAsset(root, "public/assets/sprites/hud-lantern.png", iconPng);
  const iconEntry = {
    id: "icon/hud-lantern",
    kind: "icon",
    ...iconFile,
    width: 128,
    height: 128,
    source: {
      type: "downloaded",
      provider: "kenney",
      title: "UI Pack",
      url: "https://kenney.nl/assets/ui-pack",
    },
    license: { spdx: "CC0-1.0", author: "Kenney", attribution: "" },
    fit: {
      style: "chunky pixel-friendly icon silhouette",
      theme: "lantern motif for the lighthouse",
      genre: "survival horror HUD icon",
    },
  };
  writeFileSync(
    join(root, "GameDesign/asset-manifest.json"),
    JSON.stringify({ version: 1, assets: [fontEntry, iconEntry] }, null, 2),
  );
  mkdirSync(join(root, "GameDesign/previews"), { recursive: true });
  mkdirSync(join(root, "dist"), { recursive: true });
  writeFileSync(join(root, "dist/index.html"), "<!doctype html><title>UI Contract</title>");
  const buildHash = hashBuildDirectory(join(root, "dist"));
  const menuPng = previewPng(0);
  const hudPng = previewPng(1);
  writeFileSync(join(root, "GameDesign/previews/ui-menu.png"), menuPng);
  writeFileSync(join(root, "GameDesign/previews/ui-hud.png"), hudPng);
  writeFileSync(
    join(root, "GameDesign/captures.json"),
    JSON.stringify(
      {
        version: 1,
        generatedBy: "game-capture",
        capturedAt: new Date().toISOString(),
        browser: "Chromium",
        viewport: { width: 1280, height: 720 },
        buildHash,
        fontLoaded: true,
        iconLoaded: true,
        consoleErrors: [],
        requestFailures: [],
        errors: [],
        ok: true,
        captures: [
          {
            file: "GameDesign/previews/ui-menu.png",
            phase: "menu",
            sha256: sha256(menuPng),
            bytes: menuPng.length,
            width: 160,
            height: 120,
          },
          {
            file: "GameDesign/previews/ui-hud.png",
            phase: "playing",
            sha256: sha256(hudPng),
            bytes: hudPng.length,
            width: 160,
            height: 120,
          },
        ],
      },
      null,
      2,
    ),
  );
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(
    join(root, "src/style.css"),
    `@font-face {\n  font-family: "Lighthouse Display";\n  src: url("/assets/fonts/lighthouse-display.woff2") format("woff2");\n}\n:root {\n  --bg: #0E161B;\n  --surface: #243642;\n  --text: #F2EAD9;\n  --primary: #2A9D8F;\n  --accent: #E9C46A;\n  --danger: #E76F51;\n}\n.hud { font-family: "Lighthouse Display", serif; color: var(--text); background: var(--bg); }\n`,
  );
  writeFileSync(
    join(root, "src/ui.ts"),
    `export const lanternIcon = "/assets/sprites/hud-lantern.png";\n`,
  );
  return { root, style };
}

test("UI contract gate accepts a complete contract with used font, icon and previews", () => {
  const f = makeUiFixture();
  try {
    const result = checkUiContract({ projectRoot: f.root });
    assert.equal(result.ok, true, result.errors.join("\n"));
    assert.equal(result.stats.fontAsset, "font/lighthouse-display");
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("UI contract gate rejects unused font, emoji fallback and missing UI previews", () => {
  const f = makeUiFixture();
  try {
    writeFileSync(join(f.root, "src/style.css"), ".hud { font-family: system-ui, sans-serif; }\n");
    writeFileSync(join(f.root, "src/ui.ts"), `export const label = "🔦";\n`);
    rmSync(join(f.root, "GameDesign/previews/ui-hud.png"));
    const result = checkUiContract({ projectRoot: f.root });
    assert.equal(result.ok, false);
    const errors = result.errors.join("\n");
    assert.match(errors, /@font-face/);
    assert.match(errors, /downloaded font.*not referenced|font.*not referenced/i);
    assert.match(errors, /downloaded icon.*not referenced/i);
    assert.match(errors, /ui-hud\.png/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("UI contract gate rejects previews without a real capture sidecar", () => {
  const f = makeUiFixture();
  try {
    rmSync(join(f.root, "GameDesign/captures.json"));
    const result = checkUiContract({ projectRoot: f.root });
    assert.equal(result.ok, false);
    assert.match(result.errors.join("\n"), /captures\.json is missing/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("UI contract gate rejects text previews and comment-only font/icon references", () => {
  const f = makeUiFixture();
  try {
    writeFileSync(join(f.root, "GameDesign/previews/ui-menu.png"), "menu-png");
    writeFileSync(
      join(f.root, "src/style.css"),
      `/* @font-face { font-family: "Lighthouse Display"; src: url("/assets/fonts/lighthouse-display.woff2"); } */\n.hud { font-family: system-ui, sans-serif; }\n`,
    );
    writeFileSync(
      join(f.root, "src/ui.ts"),
      `// icon used below: "/assets/sprites/hud-lantern.png"\nexport const label = "x";\n`,
    );
    const result = checkUiContract({ projectRoot: f.root });
    assert.equal(result.ok, false);
    const errors = result.errors.join("\n");
    assert.match(errors, /ui-menu\.png.*real rendered PNG/);
    assert.match(errors, /downloaded font.*not referenced/);
    assert.match(errors, /@font-face/);
    assert.match(errors, /downloaded icon\/UI asset is not referenced/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("UI contract gate rejects stale sidecar buildHash and missing build output", () => {
  const f = makeUiFixture();
  try {
    writeFileSync(join(f.root, "dist/index.html"), "<!doctype html><title>UI Contract v2</title>");
    const stale = checkUiContract({ projectRoot: f.root });
    assert.equal(stale.ok, false);
    assert.match(stale.errors.join("\n"), /captures\.json is stale.*buildHash/);
    rmSync(join(f.root, "dist"), { recursive: true, force: true });
    const missing = checkUiContract({ projectRoot: f.root });
    assert.equal(missing.ok, false);
    assert.match(missing.errors.join("\n"), /current build output is missing/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("UI contract gate accepts a Unity project without web @font-face or captures sidecar", () => {
  const f = makeUiFixture();
  try {
    rmSync(join(f.root, "package.json"));
    rmSync(join(f.root, "src"), { recursive: true, force: true });
    rmSync(join(f.root, "GameDesign/captures.json"));
    rmSync(join(f.root, "dist"), { recursive: true, force: true });
    mkdirSync(join(f.root, "ProjectSettings"), { recursive: true });
    writeFileSync(join(f.root, "ProjectSettings/ProjectSettings.asset"), "productName: UI\n");
    mkdirSync(join(f.root, "Assets/Game/UI"), { recursive: true });
    writeFileSync(
      join(f.root, "Assets/Game/UI/Hud.uss"),
      `.hud { -unity-font-definition: url("lighthouse-display.woff2"); background-color: #0E161B; color: #F2EAD9; }\n.icon { background-image: url("hud-lantern.png"); border-color: #243642 #2A9D8F #E9C46A #E76F51; }\n`,
    );
    const result = checkUiContract({ projectRoot: f.root });
    assert.equal(result.ok, true, result.errors.join("\n"));
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("UI contract gate rejects invalid palette roles and a missing contract", () => {
  const f = makeUiFixture();
  try {
    const stylePath = join(f.root, "GameDesign/style-bible.json");
    const style = JSON.parse(JSON.stringify(f.style));
    style.uiContract.paletteRoles.accent = "#FF00FF";
    writeFileSync(stylePath, JSON.stringify(style));
    const badPalette = checkUiContract({ projectRoot: f.root });
    assert.equal(badPalette.ok, false);
    assert.match(badPalette.errors.join("\n"), /paletteRoles\.accent.*style\.palette/);

    delete style.uiContract;
    writeFileSync(stylePath, JSON.stringify(style));
    const missing = checkUiContract({ projectRoot: f.root });
    assert.equal(missing.ok, false);
    assert.match(missing.errors.join("\n"), /style\.uiContract is required/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});
