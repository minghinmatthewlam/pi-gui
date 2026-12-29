import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { generateSprites } from "../generate-sprites.mjs";
import { synthesizeSfx } from "../generate-sfx.mjs";
import { checkProductionAssets } from "../check-production-assets.mjs";

const styleBase = {
  version: 1,
  title: "Production Gate",
  theme: "dark-fantasy arena",
  genre: "top-down roguelike shooter",
  mood: "tense arcade",
  motifs: { allowed: ["lantern", "rune", "stone"], forbidden: ["sci-fi"] },
  palette: ["#F2EAD9", "#243642", "#2A9D8F", "#E9C46A", "#E76F51"],
  camera: { projection: "perspective", position: [0, 2.7, 6.2], lookAt: [0, 0.85, 0], fov: 50 },
  budgets: { modelTriangles: 5000, textureSize: 1024, spriteSize: 128, sfxSeconds: 0.8 },
  licenseAllowlist: ["CC0-1.0", "CC-BY-4.0", "OFL-1.1", "ISC", "MIT", "Apache-2.0"],
  uiContract: {
    references: [
      {
        source: "Game UI Database",
        title: "Resident Evil HUD",
        takeaway: "corner health + minimal inventory",
      },
      {
        source: "Interface In Game",
        title: "Darkest Dungeon menu",
        takeaway: "framed panels and bold display type",
      },
    ],
    fontAsset: "font/test-display",
    iconPack: "Kenney UI Pack",
    paletteRoles: {
      background: "#243642",
      surface: "#F2EAD9",
      text: "#F2EAD9",
      primary: "#2A9D8F",
      accent: "#E9C46A",
      danger: "#E76F51",
    },
    layout: {
      menu: "centered framed title card with side action rail",
      hud: "top-left vitals, top-right inventory, bottom interact prompt",
      cards: "3-column framed choice cards with real icon sprites",
    },
    forbidden: ["system-font", "emoji-icons", "generic-dark-panels"],
  },
};

const goodGaps = `# Asset Gaps

| ID | Нужный ассет | Ограничения стиля / тематики / жанра | Что искали (источники/запросы) | Кандидаты/отказы | Решение | Лицензия/происхождение | Превью | Статус |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
`;

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function writeAsset(root, relativePath, buffer) {
  const absolute = join(root, relativePath);
  mkdirSync(join(absolute, ".."), { recursive: true });
  writeFileSync(absolute, buffer);
  return { path: relativePath, sha256: sha256(buffer), bytes: buffer.length };
}

function makeFixture({ anchors = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "pigui-production-assets-"));
  mkdirSync(join(root, "GameDesign/previews/style-anchors"), { recursive: true });
  const style = {
    ...styleBase,
    anchors: anchors
      ? ["01-menu.png", "02-combat.png", "03-levelup.png", "04-horde.png"].map(
          (name) => `GameDesign/previews/style-anchors/${name}`,
        )
      : [],
  };
  writeFileSync(join(root, "GameDesign/style-bible.json"), JSON.stringify(style, null, 2));
  writeFileSync(join(root, "GameDesign/asset-gaps.md"), goodGaps);
  const spritePng = generateSprites().card_back.png;
  if (anchors) {
    for (const anchor of style.anchors) writeAsset(root, anchor, spritePng);
  }
  return { root, style, spritePng };
}

function downloadedAudio(root, buffer = synthesizeSfx("collect")) {
  const file = writeAsset(root, "public/assets/audio/coin.wav", buffer);
  return {
    id: "audio/coin",
    kind: "audio",
    ...file,
    seconds: 0.18,
    source: {
      type: "downloaded",
      provider: "kenney",
      title: "Interface Sounds",
      url: "https://kenney.nl/assets/interface-sounds",
    },
    license: { spdx: "CC0-1.0", author: "Kenney", attribution: "" },
    fit: {
      style: "matches palette and chunky retro audio timbre",
      theme: "ember pickup in a dark-fantasy arena",
      genre: "top-down roguelike arcade SFX",
    },
  };
}

function downloadedFont(root) {
  const file = writeAsset(
    root,
    "public/assets/fonts/test-display.woff2",
    Buffer.from("wOF2-test-font"),
  );
  return {
    id: "font/test-display",
    kind: "font",
    ...file,
    source: {
      type: "downloaded",
      provider: "google-fonts",
      title: "Test Display",
      url: "https://fonts.google.com/specimen/Test",
    },
    license: { spdx: "OFL-1.1", author: "Test Author", attribution: "OFL-1.1 Test Author" },
    fit: {
      style: "condensed OFL display face matches style anchors",
      theme: "maritime horror signage",
      genre: "survival horror UI typography",
    },
  };
}

function downloadedSprite(root, spritePng, id, kind = "sprite") {
  const name = id.replace("/", "-");
  const file = writeAsset(root, `public/assets/sprites/${name}.png`, spritePng);
  return {
    id,
    kind,
    ...file,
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
      style: "chunky pixel-friendly UI shape and palette",
      theme: "runic dark-fantasy interface",
      genre: "top-down arcade HUD icon",
    },
  };
}

function generatedCustomSprite(root, spritePng) {
  const file = writeAsset(root, "public/assets/sprites/custom.png", spritePng);
  return {
    id: "sprite/custom",
    kind: "sprite",
    ...file,
    width: 128,
    height: 128,
    source: { type: "generated", provider: "aseprite", url: null, placeholder: false },
    license: { spdx: "Project-Internal", author: "Test project", attribution: "" },
    generator: { tool: "aseprite", version: "1", script: "Tools/make-sprite.lua" },
    fit: {
      style: "custom pixel silhouette matched to style anchors",
      theme: "arena enemy with rune motif",
      genre: "top-down roguelike enemy sprite",
    },
  };
}

function placeholderSprite(root, spritePng) {
  const file = writeAsset(root, "public/assets/sprites/core-icon.png", spritePng);
  return {
    id: "sprite/core-icon",
    kind: "sprite",
    ...file,
    width: 128,
    height: 128,
    source: { type: "generated", provider: "procedural-sprites", url: null, placeholder: true },
    license: { spdx: "Project-Internal", author: "PIGUI game pipeline", attribution: "" },
    generator: { tool: "procedural-sprites", version: "1" },
    fit: {
      style: "placeholder palette only",
      theme: "generic placeholder",
      genre: "prototype sprite",
    },
  };
}

function writeManifest(root, assets) {
  writeFileSync(
    join(root, "GameDesign/asset-manifest.json"),
    JSON.stringify({ version: 1, assets }, null, 2),
  );
}

test("production gate rejects generated placeholders and unproven search", () => {
  const f = makeFixture();
  try {
    writeManifest(f.root, [placeholderSprite(f.root, f.spritePng)]);
    writeFileSync(
      join(f.root, "GameDesign/asset-gaps.md"),
      `${goodGaps}| GAP-001 | HUD icons | pixel style / rune theme / roguelike HUD | shared generate-sprites.mjs | внешние паки не требуются | generate: 7 sprites | Project-Internal | public/assets/sprites/*.png | generated |\n`,
    );
    const result = checkProductionAssets({ projectRoot: f.root });
    assert.equal(result.ok, false);
    assert.match(result.errors.join("\n"), /downloaded external assets/i);
    assert.match(result.errors.join("\n"), /placeholder asset cannot ship/i);

    writeFileSync(
      join(f.root, "GameDesign/style-bible.json"),
      JSON.stringify({ ...f.style, assetPolicy: { approvedPlaceholderAssets: true } }, null, 2),
    );
    const badApproval = checkProductionAssets({ projectRoot: f.root });
    assert.equal(badApproval.ok, false);
    assert.match(badApproval.errors.join("\n"), /approvedPlaceholderAssets must be an array/);

    writeFileSync(
      join(f.root, "GameDesign/style-bible.json"),
      JSON.stringify(
        { ...f.style, assetPolicy: { approvedPlaceholderAssets: ["sprite/core-icon"] } },
        null,
        2,
      ),
    );
    const unrecordedApproval = checkProductionAssets({ projectRoot: f.root });
    assert.equal(unrecordedApproval.ok, false);
    assert.match(
      unrecordedApproval.errors.join("\n"),
      /approvedPlaceholderAssets entry.*recorded approval/,
    );
    assert.match(result.errors.join("\n"), /GAP-001/);
    assert.match(result.errors.join("\n"), /at least 2 search sources/i);
    assert.match(result.errors.join("\n"), /at least 3 search candidates/i);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("production gate accepts real downloaded CC0 assets and valid anchors", () => {
  const f = makeFixture();
  try {
    const assets = [
      downloadedAudio(f.root),
      downloadedFont(f.root),
      downloadedSprite(f.root, f.spritePng, "sprite/ui-card"),
      downloadedSprite(f.root, generateSprites().core_icon.png, "icon/hud-core", "icon"),
    ];
    writeManifest(f.root, assets);
    const result = checkProductionAssets({ projectRoot: f.root });
    assert.equal(result.ok, true, result.errors.join("\n"));
    assert.equal(result.stats.downloaded, 4);
    assert.equal(result.stats.placeholders, 0);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("generated final assets require full search log and are accepted when evidence is present", () => {
  const f = makeFixture();
  try {
    const assets = [
      downloadedAudio(f.root),
      downloadedFont(f.root),
      downloadedSprite(f.root, f.spritePng, "sprite/ui-card"),
      downloadedSprite(f.root, generateSprites().core_icon.png, "icon/hud-core", "icon"),
      generatedCustomSprite(f.root, f.spritePng),
    ];
    writeManifest(f.root, assets);
    writeFileSync(
      join(f.root, "GameDesign/asset-gaps.md"),
      `${goodGaps}| GAP-001 | Enemy sprite | 32px pixel palette / dark-fantasy rune theme / top-down roguelike | Kenney; OpenGameArt | Kenney knight — wrong silhouette; OGA mage — wrong theme; itch.io pack — wrong genre and palette | generate: Aseprite custom sprite | Project-Internal, aseprite 1 | GameDesign/previews/gap-001.png | generated |\n`,
    );
    const valid = checkProductionAssets({ projectRoot: f.root });
    assert.equal(valid.ok, true, valid.errors.join("\n"));
    assert.equal(valid.stats.validatedGaps, 1);

    writeFileSync(
      join(f.root, "GameDesign/asset-gaps.md"),
      `${goodGaps}| GAP-001 | Enemy sprite | 32px palette / theme / genre | Kenney | Kenney knight — tried | generate: Aseprite custom sprite | Project-Internal | preview | generated |\n`,
    );
    const weak = checkProductionAssets({ projectRoot: f.root });
    assert.equal(weak.ok, false);
    assert.match(weak.errors.join("\n"), /GAP-001.*at least 3 search candidates/i);

    writeFileSync(
      join(f.root, "GameDesign/asset-gaps.md"),
      `# Asset Gaps\n\n| ID | Нужный ассет | Ограничения стиля | Что искали | Кандидаты/отказы | Решение | Лицензия/происхождение | Превью | Статус |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |\n| GAP-001 | Enemy sprite | 32px palette | Kenney; OpenGameArt | Kenney knight — wrong silhouette; OGA mage — wrong theme; itch.io pack — wrong genre | generate: Aseprite custom sprite | Project-Internal | preview | generated |\n`,
    );
    const oldHeader = checkProductionAssets({ projectRoot: f.root });
    assert.equal(oldHeader.ok, false);
    assert.match(oldHeader.errors.join("\n"), /style, theme and genre|тематики \/ жанра/i);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("production gate enforces the UI contract fields", () => {
  const f = makeFixture();
  try {
    writeManifest(f.root, [
      downloadedAudio(f.root),
      downloadedFont(f.root),
      downloadedSprite(f.root, f.spritePng, "sprite/ui-card"),
      downloadedSprite(f.root, generateSprites().core_icon.png, "icon/hud-core", "icon"),
    ]);
    const stylePath = join(f.root, "GameDesign/style-bible.json");
    const style = JSON.parse(readFileSync(stylePath, "utf8"));
    style.uiContract.references = ["one ref only"];
    style.uiContract.fontAsset = "font/missing";
    style.uiContract.paletteRoles.accent = "#000000";
    style.uiContract.layout.hud = "";
    style.uiContract.forbidden = [];
    writeFileSync(stylePath, JSON.stringify(style));
    const result = checkProductionAssets({ projectRoot: f.root });
    assert.equal(result.ok, false);
    const errors = result.errors.join("\n");
    assert.match(errors, /uiContract\.references/);
    assert.match(errors, /fontAsset must reference a downloaded font asset/);
    assert.match(errors, /paletteRoles\.accent/);
    assert.match(errors, /layout\.hud/);
    assert.match(errors, /forbidden/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("production gate requires style identity and fit metadata for every asset", () => {
  const f = makeFixture();
  try {
    const assets = [
      downloadedAudio(f.root),
      downloadedFont(f.root),
      downloadedSprite(f.root, f.spritePng, "sprite/ui-card"),
      downloadedSprite(f.root, generateSprites().core_icon.png, "icon/hud-core", "icon"),
    ];
    delete assets[0].fit;
    assets[2].fit.genre = "";
    writeManifest(f.root, assets);
    const stylePath = join(f.root, "GameDesign/style-bible.json");
    const style = JSON.parse(readFileSync(stylePath, "utf8"));
    style.theme = "";
    style.motifs = { allowed: [], forbidden: [] };
    writeFileSync(stylePath, JSON.stringify(style));
    const result = checkProductionAssets({ projectRoot: f.root });
    assert.equal(result.ok, false);
    const errors = result.errors.join("\n");
    assert.match(errors, /style\.theme/);
    assert.match(errors, /motifs\.allowed/);
    assert.match(errors, /audio\/coin: fit metadata required/);
    assert.match(errors, /sprite\/ui-card: fit\.genre/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("production gate rejects missing or legacy style anchors", () => {
  const f = makeFixture({ anchors: false });
  try {
    writeManifest(f.root, [
      downloadedAudio(f.root),
      downloadedFont(f.root),
      downloadedSprite(f.root, f.spritePng, "sprite/ui-card"),
      downloadedSprite(f.root, generateSprites().core_icon.png, "icon/hud-core", "icon"),
    ]);
    const missing = checkProductionAssets({ projectRoot: f.root });
    assert.equal(missing.ok, false);
    assert.match(missing.errors.join("\n"), /anchors/i);

    const style = JSON.parse(readFileSync(join(f.root, "GameDesign/style-bible.json"), "utf8"));
    style.anchors = [
      "GameDesign/previews/legacy-template-anchors/01-core-icon.png",
      "GameDesign/previews/legacy-template-anchors/02-hazard-icon.png",
      "GameDesign/previews/legacy-template-anchors/03-spark.png",
      "GameDesign/previews/legacy-template-anchors/04-rune-sun.png",
    ];
    writeFileSync(join(f.root, "GameDesign/style-bible.json"), JSON.stringify(style));
    const legacy = checkProductionAssets({ projectRoot: f.root });
    assert.equal(legacy.ok, false);
    assert.match(legacy.errors.join("\n"), /legacy|placeholder anchor/i);

    mkdirSync(join(f.root, "GameDesign/references"), { recursive: true });
    writeFileSync(join(f.root, "GameDesign/references/no-mans-sky.png"), f.spritePng);
    style.anchors = [
      "GameDesign/references/no-mans-sky.png",
      "GameDesign/previews/style-anchors/02-combat.png",
      "GameDesign/previews/style-anchors/03-levelup.png",
      "GameDesign/previews/style-anchors/04-horde.png",
    ];
    writeFileSync(join(f.root, "GameDesign/style-bible.json"), JSON.stringify(style));
    const reference = checkProductionAssets({ projectRoot: f.root });
    assert.equal(reference.ok, false);
    assert.match(reference.errors.join("\n"), /reference-only/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});
