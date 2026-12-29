#!/usr/bin/env node
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { deflateSync } from "node:zlib";
import { loadManifest, upsertAsset } from "./asset-manifest.mjs";

export const SPRITE_PALETTE = ["#F2EAD9", "#243642", "#2A9D8F", "#E9C46A", "#E76F51"];
const SPRITES = {
  core_icon: { width: 64, height: 64 },
  hazard_icon: { width: 64, height: 64 },
  spark: { width: 32, height: 32 },
  card_back: { width: 128, height: 128 },
  card_rune_sun: { width: 128, height: 128 },
  card_rune_moon: { width: 128, height: 128 },
  card_rune_star: { width: 128, height: 128 },
};

function crcTable() {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
}
const CRC_TABLE = crcTable();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([length, typeBuf, data, crc]);
}

export function encodePng(width, height, rgba) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error("PNG dimensions must be positive integers");
  }
  if (rgba.length !== width * height * 4) throw new Error("PNG rgba length mismatch");
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const scanlines = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + width * 4);
    scanlines[rowStart] = 0;
    rgba.copy(scanlines, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(scanlines, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const colorCache = new Map();
function color(hex) {
  if (!colorCache.has(hex)) {
    colorCache.set(hex, [
      parseInt(hex.slice(1, 3), 16),
      parseInt(hex.slice(3, 5), 16),
      parseInt(hex.slice(5, 7), 16),
      255,
    ]);
  }
  return colorCache.get(hex);
}

function put(rgba, width, height, x, y, rgbaColor) {
  const ix = Math.round(x);
  const iy = Math.round(y);
  if (ix < 0 || iy < 0 || ix >= width || iy >= height) return;
  const offset = (iy * width + ix) * 4;
  rgba[offset] = rgbaColor[0];
  rgba[offset + 1] = rgbaColor[1];
  rgba[offset + 2] = rgbaColor[2];
  rgba[offset + 3] = rgbaColor[3];
}

function disc(rgba, width, height, cx, cy, radius, rgbaColor, innerRadius = -1) {
  const r2 = radius * radius;
  const inner2 = innerRadius >= 0 ? innerRadius * innerRadius : -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const dx = x - cx;
      const dy = y - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 <= r2 && (inner2 < 0 || d2 >= inner2)) put(rgba, width, height, x, y, rgbaColor);
    }
  }
}

function diamond(rgba, width, height, cx, cy, radius, rgbaColor) {
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (Math.abs(x - cx) + Math.abs(y - cy) <= radius) put(rgba, width, height, x, y, rgbaColor);
    }
  }
}

function roundedCard(rgba, width, height, fill, border) {
  const left = 4;
  const right = width - 5;
  const top = 4;
  const bottom = height - 5;
  const radius = 16;
  for (let y = top; y <= bottom; y += 1) {
    for (let x = left; x <= right; x += 1) {
      const dx =
        x < left + radius ? left + radius - x : x > right - radius ? x - (right - radius) : 0;
      const dy =
        y < top + radius ? top + radius - y : y > bottom - radius ? y - (bottom - radius) : 0;
      if (dx * dx + dy * dy > radius * radius) continue;
      const onBorder = x <= left + 4 || x >= right - 4 || y <= top + 4 || y >= bottom - 4;
      put(rgba, width, height, x, y, onBorder ? border : fill);
    }
  }
}

function buildSprite(name) {
  const spec = SPRITES[name];
  if (!spec) throw new Error(`unknown sprite: ${name}`);
  const { width, height } = spec;
  const rgba = Buffer.alloc(width * height * 4);
  const cream = color(SPRITE_PALETTE[0]);
  const slate = color(SPRITE_PALETTE[1]);
  const teal = color(SPRITE_PALETTE[2]);
  const amber = color(SPRITE_PALETTE[3]);
  const danger = color(SPRITE_PALETTE[4]);
  if (name === "card_back") {
    roundedCard(rgba, width, height, slate, teal);
    diamond(rgba, width, height, 63.5, 63.5, 26, teal);
    diamond(rgba, width, height, 63.5, 63.5, 13, cream);
    disc(rgba, width, height, 63.5, 63.5, 6, amber);
  } else if (name === "card_rune_sun") {
    roundedCard(rgba, width, height, slate, amber);
    disc(rgba, width, height, 63.5, 63.5, 30, amber);
    disc(rgba, width, height, 63.5, 63.5, 18, cream);
    for (let angle = 0; angle < 8; angle += 1) {
      const a = (angle * Math.PI) / 4;
      for (let r = 36; r <= 46; r += 1) {
        put(rgba, width, height, 63.5 + Math.cos(a) * r, 63.5 + Math.sin(a) * r, amber);
      }
    }
  } else if (name === "card_rune_moon") {
    roundedCard(rgba, width, height, slate, teal);
    disc(rgba, width, height, 60, 63.5, 36, cream);
    disc(rgba, width, height, 74, 59, 30, slate);
    for (const [x, y] of [
      [90, 38],
      [96, 62],
      [88, 86],
    ])
      disc(rgba, width, height, x, y, 4, teal);
  } else if (name === "card_rune_star") {
    roundedCard(rgba, width, height, slate, cream);
    diamond(rgba, width, height, 63.5, 63.5, 42, danger);
    diamond(rgba, width, height, 63.5, 63.5, 26, amber);
    diamond(rgba, width, height, 63.5, 63.5, 10, cream);
    for (const [x, y] of [
      [26, 26],
      [101, 26],
      [26, 101],
      [101, 101],
    ])
      disc(rgba, width, height, x, y, 4, teal);
  } else if (name === "core_icon") {
    disc(rgba, width, height, 31.5, 31.5, 29, slate);
    disc(rgba, width, height, 31.5, 31.5, 24, teal);
    disc(rgba, width, height, 31.5, 31.5, 18, slate);
    diamond(rgba, width, height, 31.5, 31.5, 11, amber);
    diamond(rgba, width, height, 31.5, 31.5, 5, cream);
  } else if (name === "hazard_icon") {
    for (let y = 6; y <= 57; y += 1) {
      const half = (y - 6) * 0.49;
      for (let x = Math.round(31.5 - half); x <= Math.round(31.5 + half); x += 1) {
        put(rgba, width, height, x, y, danger);
      }
    }
    for (let y = 17; y <= 49; y += 1) {
      const half = (y - 17) * 0.39;
      for (let x = Math.round(31.5 - half); x <= Math.round(31.5 + half); x += 1) {
        put(rgba, width, height, x, y, slate);
      }
    }
    for (let y = 24; y <= 38; y += 1) {
      for (let x = 30; x <= 33; x += 1) put(rgba, width, height, x, y, cream);
    }
    for (let y = 42; y <= 45; y += 1) {
      for (let x = 30; x <= 33; x += 1) put(rgba, width, height, x, y, cream);
    }
  } else {
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const dx = x - 15.5;
        const dy = y - 15.5;
        const dist = Math.hypot(dx, dy);
        const glow = Math.max(0, 1 - dist / 15);
        const cross = Math.max(0, 1 - Math.abs(dx) / 2.2) * Math.max(0, 1 - Math.abs(dy) / 14);
        const bar = Math.max(0, 1 - Math.abs(dy) / 2.2) * Math.max(0, 1 - Math.abs(dx) / 14);
        const alpha = Math.min(1, glow * glow + cross * 0.9 + bar * 0.9);
        if (alpha <= 0.02) continue;
        const offset = (y * width + x) * 4;
        const mix = Math.min(1, glow + cross + bar);
        rgba[offset] = Math.round(255 * (1 - mix) + amber[0] * mix);
        rgba[offset + 1] = Math.round(245 * (1 - mix) + amber[1] * mix);
        rgba[offset + 2] = Math.round(220 * (1 - mix) + amber[2] * mix);
        rgba[offset + 3] = Math.round(255 * Math.min(1, alpha));
      }
    }
  }
  return {
    width,
    height,
    rgba,
    png: encodePng(width, height, rgba),
    palette: SPRITE_PALETTE,
  };
}

export function generateSprites() {
  return Object.fromEntries(Object.keys(SPRITES).map((name) => [name, buildSprite(name)]));
}

function insideProject(projectRoot, target, label) {
  const root = resolve(projectRoot);
  const abs = resolve(root, target);
  const rel = relative(root, abs);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`${label} escapes project root`);
  }
  return abs;
}

export function writeSprites({ outDir, manifestPath, projectRoot }) {
  if (!projectRoot) throw new Error("projectRoot is required");
  const root = resolve(projectRoot);
  const dir = insideProject(root, outDir, "outDir");
  mkdirSync(dir, { recursive: true });
  let manifest;
  if (existsSync(manifestPath)) manifest = loadManifest(manifestPath);
  else {
    mkdirSync(dirname(resolve(manifestPath)), { recursive: true });
    manifest = { version: 1, assets: [] };
  }
  const sprites = generateSprites();
  const entries = [];
  for (const [name, sprite] of Object.entries(sprites)) {
    const filePath = insideProject(root, `${relative(root, dir)}/${name}.png`, "sprite file");
    writeFileSync(filePath, sprite.png);
    const entry = {
      id: `sprite/${name.replaceAll("_", "-")}`,
      kind: "sprite",
      path: relative(root, filePath).replaceAll("\\", "/"),
      sha256: createHash("sha256").update(sprite.png).digest("hex"),
      bytes: sprite.png.length,
      width: sprite.width,
      height: sprite.height,
      source: {
        type: "generated",
        provider: "procedural-sprites",
        url: null,
        placeholder: true,
      },
      license: { spdx: "Project-Internal", author: "PIGUI game pipeline", attribution: "" },
      generator: {
        tool: "procedural-sprites",
        version: "1",
        script: "Tools/GamePipeline/generate-sprites.mjs",
      },
    };
    upsertAsset(manifest, entry);
    entries.push(entry);
  }
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return entries;
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith("--")) continue;
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`missing value for ${key}`);
    args[key.slice(2)] = value;
    i += 1;
  }
  return args;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = parseArgs(process.argv.slice(2));
    for (const key of ["out", "manifest"]) if (!args[key]) throw new Error(`--${key} is required`);
    const projectRoot = resolve(args.project ?? process.cwd());
    const entries = writeSprites({
      outDir: resolve(args.out),
      manifestPath: resolve(args.manifest),
      projectRoot,
    });
    console.log(
      `OK: wrote ${entries.length} placeholder sprites (replace before production; not final assets)`,
    );
  } catch (error) {
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
