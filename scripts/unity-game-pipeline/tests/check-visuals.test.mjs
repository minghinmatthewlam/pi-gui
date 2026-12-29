import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { analyzeImage, decodePng, validateVisuals } from "../check-visuals.mjs";
import { encodePng } from "../generate-sprites.mjs";

const style = { palette: ["#F2EAD9", "#243642", "#2A9D8F", "#E9C46A", "#E76F51"] };

function patternedPng(seed = 0) {
  const width = 128;
  const height = 120;
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      const band = Math.floor((x + seed * 7 + y) / 12) % 5;
      const hex = style.palette[band];
      rgba[offset] = parseInt(hex.slice(1, 3), 16);
      rgba[offset + 1] = parseInt(hex.slice(3, 5), 16);
      rgba[offset + 2] = parseInt(hex.slice(5, 7), 16);
      rgba[offset + 3] = 255;
    }
  }
  return encodePng(width, height, rgba);
}

test("PNG decoder round-trips encoded RGBA and measures stats", () => {
  const png = patternedPng(0);
  const decoded = decodePng(png);
  assert.equal(decoded.width, 128);
  assert.equal(decoded.height, 120);
  assert.equal(decoded.channels, 4);
  const stats = analyzeImage(png, style.palette);
  assert.equal(stats.width, 128);
  assert.ok(stats.paletteCoverage > 0.99);
  assert.ok(stats.meanBrightness > 0.1 && stats.meanBrightness < 0.9);
  assert.ok(stats.uniqueColors >= 5);
  assert.equal(stats.magentaRatio, 0);
});

test("visual validator accepts a set of distinct palette images", () => {
  const root = mkdtempSync(join(tmpdir(), "pigui-visuals-"));
  try {
    for (const [name, seed] of [
      ["a.png", 0],
      ["b.png", 1],
      ["c.png", 2],
    ]) {
      writeFileSync(join(root, name), patternedPng(seed));
    }
    assert.deepEqual(
      validateVisuals({ dir: root, names: ["a.png", "b.png", "c.png"], style, minUnique: 5 }),
      [],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("visual validator rejects missing, dark, magenta and duplicate images", () => {
  const root = mkdtempSync(join(tmpdir(), "pigui-visuals-bad-"));
  try {
    const width = 128;
    const height = 120;
    const black = Buffer.alloc(width * height * 4);
    for (let i = 3; i < black.length; i += 4) black[i] = 255;
    const magenta = Buffer.alloc(width * height * 4);
    for (let i = 0; i < magenta.length; i += 4) {
      magenta[i] = 255;
      magenta[i + 1] = 0;
      magenta[i + 2] = 255;
      magenta[i + 3] = 255;
    }
    writeFileSync(join(root, "black.png"), encodePng(width, height, black));
    writeFileSync(join(root, "magenta.png"), encodePng(width, height, magenta));
    writeFileSync(join(root, "dup.png"), patternedPng(0));
    const errors = validateVisuals({
      dir: root,
      names: ["missing.png", "black.png", "magenta.png", "dup.png"],
      style,
      minDistinct: 4,
    });
    assert.ok(errors.some((e) => e.includes("missing.png: missing")));
    assert.ok(errors.some((e) => e.includes("black.png: too dark")));
    assert.ok(errors.some((e) => e.includes("magenta.png: magenta")));
    assert.ok(errors.some((e) => e.includes("expected 4 distinct")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
