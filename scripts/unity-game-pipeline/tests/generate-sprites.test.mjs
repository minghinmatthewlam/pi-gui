import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { encodePng, generateSprites, writeSprites } from "../generate-sprites.mjs";
import { validateManifest } from "../asset-manifest.mjs";

const style = {
  version: 1,
  palette: ["#F2EAD9", "#243642", "#2A9D8F", "#E9C46A", "#E76F51"],
  camera: { position: [0, 12, -8], lookAt: [0, 0, 0], fov: 45 },
  budgets: { modelTriangles: 5000, textureSize: 1024, spriteSize: 128, sfxSeconds: 0.8 },
  licenseAllowlist: ["CC0-1.0", "CC-BY-4.0"],
};

function parsePngHeader(buffer) {
  assert.deepEqual(buffer.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  assert.equal(buffer.toString("ascii", 12, 16), "IHDR");
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
    bitDepth: buffer[24],
    colorType: buffer[25],
  };
}

test("PNG encoder writes RGBA IHDR and deterministic output", () => {
  const rgba = Buffer.alloc(2 * 2 * 4, 255);
  const png = encodePng(2, 2, rgba);
  const header = parsePngHeader(png);
  assert.equal(header.width, 2);
  assert.equal(header.height, 2);
  assert.equal(header.bitDepth, 8);
  assert.equal(header.colorType, 6);
  assert.deepEqual(png, encodePng(2, 2, rgba));
});

test("sprites have expected dimensions, transparent backgrounds and style colors", () => {
  const sprites = generateSprites();
  assert.deepEqual(Object.keys(sprites).sort(), [
    "card_back",
    "card_rune_moon",
    "card_rune_star",
    "card_rune_sun",
    "core_icon",
    "hazard_icon",
    "spark",
  ]);
  const sizes = {
    card_back: [128, 128],
    card_rune_sun: [128, 128],
    card_rune_moon: [128, 128],
    card_rune_star: [128, 128],
    core_icon: [64, 64],
    hazard_icon: [64, 64],
    spark: [32, 32],
  };
  for (const [name, sprite] of Object.entries(sprites)) {
    const header = parsePngHeader(sprite.png);
    assert.deepEqual([header.width, header.height], sizes[name]);
    assert.equal(sprite.rgba.length, sizes[name][0] * sizes[name][1] * 4);
    assert.equal(sprite.rgba[3], 0, `${name} corner is transparent`);
    assert.ok(
      sprite.rgba.some((v, i) => i % 4 === 3 && v > 0),
      `${name} is not empty`,
    );
    assert.ok(
      sprite.palette.some(
        (hex) =>
          sprite.rgba.includes(parseInt(hex.slice(1, 3), 16)) ||
          sprite.rgba.includes(parseInt(hex.slice(3, 5), 16)),
      ),
    );
  }
});

test("writeSprites writes files and valid manifest entries", () => {
  const root = mkdtempSync(join(tmpdir(), "pigui-sprites-"));
  try {
    const manifestPath = join(root, "GameDesign/asset-manifest.json");
    const entries = writeSprites({
      outDir: join(root, "Assets/Game/Sprites"),
      manifestPath,
      projectRoot: root,
    });
    assert.equal(entries.length, 7);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    assert.deepEqual(validateManifest(manifest, { projectRoot: root, style }), []);
    for (const entry of entries) {
      assert.equal(entry.kind, "sprite");
      assert.equal(entry.source.provider, "procedural-sprites");
      assert.equal(entry.source.placeholder, true);
      const png = readFileSync(join(root, entry.path));
      assert.equal(parsePngHeader(png).width, entry.width);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
