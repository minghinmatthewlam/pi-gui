#!/usr/bin/env node
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { inflateSync } from "node:zlib";

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function decodePng(buffer) {
  if (buffer.length < 33 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE))
    throw new Error("invalid PNG signature");
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette = null;
  const idat = [];
  let offset = 8;
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString("ascii");
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (offset + 12 + length > buffer.length) throw new Error("truncated PNG chunk");
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === "PLTE") palette = data;
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    offset += 12 + length;
  }
  if (!width || !height) throw new Error("PNG has no IHDR");
  if (interlace !== 0) {
    throw new Error(
      `unsupported PNG format: depth=${bitDepth} color=${colorType} interlace=${interlace}`,
    );
  }
  const unfilterRows = (stride, bytesPerPixel) => {
    const raw = inflateSync(Buffer.concat(idat));
    if (raw.length < (stride + 1) * height) throw new Error("PNG image data is truncated");
    const rows = Buffer.alloc(stride * height);
    let prev = Buffer.alloc(stride);
    for (let y = 0; y < height; y += 1) {
      const rowStart = y * (stride + 1);
      const filter = raw[rowStart];
      const row = raw.subarray(rowStart + 1, rowStart + 1 + stride);
      const out = rows.subarray(y * stride, (y + 1) * stride);
      for (let i = 0; i < stride; i += 1) {
        const left = i >= bytesPerPixel ? out[i - bytesPerPixel] : 0;
        const up = prev[i];
        const upLeft = i >= bytesPerPixel ? prev[i - bytesPerPixel] : 0;
        let value = row[i];
        if (filter === 1) value = (value + left) & 0xff;
        else if (filter === 2) value = (value + up) & 0xff;
        else if (filter === 3) value = (value + Math.floor((left + up) / 2)) & 0xff;
        else if (filter === 4) value = (value + paeth(left, up, upLeft)) & 0xff;
        else if (filter !== 0) throw new Error(`unsupported PNG filter ${filter}`);
        out[i] = value;
      }
      prev = out;
    }
    return rows;
  };

  if (colorType === 2 || colorType === 6) {
    if (bitDepth !== 8) {
      throw new Error(
        `unsupported PNG format: depth=${bitDepth} color=${colorType} interlace=${interlace}`,
      );
    }
    const channels = colorType === 6 ? 4 : 3;
    const stride = width * channels;
    const pixels = unfilterRows(stride, channels);
    return { width, height, channels, pixels };
  }

  if (colorType === 3) {
    if (![1, 2, 4, 8].includes(bitDepth)) {
      throw new Error(`unsupported indexed PNG bit depth: depth=${bitDepth} color=${colorType}`);
    }
    if (!palette || palette.length < 3 || palette.length % 3 !== 0) {
      throw new Error("indexed PNG is missing a valid PLTE chunk");
    }
    const stride = Math.ceil((width * bitDepth) / 8);
    const rows = unfilterRows(stride, 1);
    const paletteEntries = Math.floor(palette.length / 3);
    const mask = (1 << bitDepth) - 1;
    const pixels = Buffer.alloc(width * height * 3);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const bitIndex = x * bitDepth;
        const byte = rows[y * stride + (bitIndex >> 3)];
        const shift = 8 - bitDepth - (bitIndex & 7);
        const index = (byte >> shift) & mask;
        if (index >= paletteEntries) {
          throw new Error(`indexed PNG pixel references missing palette entry ${index}`);
        }
        const offset = (y * width + x) * 3;
        pixels[offset] = palette[index * 3];
        pixels[offset + 1] = palette[index * 3 + 1];
        pixels[offset + 2] = palette[index * 3 + 2];
      }
    }
    return { width, height, channels: 3, pixels };
  }

  throw new Error(
    `unsupported PNG format: depth=${bitDepth} color=${colorType} interlace=${interlace}`,
  );
}

function paletteRgb(palette) {
  return palette.map((hex) => [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ]);
}

export function analyzeImage(buffer, palette, sampleStep = 0) {
  const image = decodePng(buffer);
  const colors = paletteRgb(palette);
  const pixels = image.pixels;
  const total = image.width * image.height;
  const step = sampleStep > 0 ? sampleStep : Math.max(1, Math.floor(total / 20000));
  let sampled = 0;
  let lumaSum = 0;
  let paletteHits = 0;
  let magenta = 0;
  let minX = image.width;
  let maxX = -1;
  let minY = image.height;
  let maxY = -1;
  const unique = new Set();
  for (let index = 0; index < total; index += step) {
    const offset = index * image.channels;
    const r = pixels[offset];
    const g = pixels[offset + 1];
    const b = pixels[offset + 2];
    sampled += 1;
    lumaSum += (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    unique.add(`${r >> 3},${g >> 3},${b >> 3}`);
    if (r > 180 && b > 180 && g < 100) magenta += 1;
    let best = Infinity;
    for (const [pr, pg, pb] of colors) {
      const distance = Math.abs(r - pr) + Math.abs(g - pg) + Math.abs(b - pb);
      if (distance < best) best = distance;
    }
    if (best <= 72) {
      paletteHits += 1;
      if (r > 24 || g > 24 || b > 24) {
        const x = index % image.width;
        const y = Math.floor(index / image.width);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return {
    width: image.width,
    height: image.height,
    meanBrightness: lumaSum / sampled,
    paletteCoverage: paletteHits / sampled,
    magentaRatio: magenta / sampled,
    uniqueColors: unique.size,
    paletteBounds: maxX >= minX ? [minX, minY, maxX, maxY] : null,
  };
}

export function validateVisuals({
  dir,
  names,
  style,
  minDistinct = names.length,
  minBrightness = 0.03,
  maxBrightness = 0.97,
  minPalette = 0.01,
  maxMagenta = 0.002,
  minUnique = 16,
}) {
  const errors = [];
  if (!dir) return ["dir is required"];
  if (!Array.isArray(names) || names.length === 0) return ["at least one image name is required"];
  const palette = style?.palette ?? [];
  if (palette.length === 0) return ["style palette is required"];
  const hashes = new Set();
  for (const name of names) {
    const filePath = join(resolve(dir), name);
    if (!existsSync(filePath)) {
      errors.push(`${name}: missing`);
      continue;
    }
    const buffer = readFileSync(filePath);
    try {
      const stats = analyzeImage(buffer, palette);
      hashes.add(createHash("sha256").update(buffer).digest("hex"));
      if (stats.width < 100 || stats.height < 100)
        errors.push(`${name}: too small ${stats.width}x${stats.height}`);
      if (stats.meanBrightness < minBrightness)
        errors.push(`${name}: too dark (${stats.meanBrightness.toFixed(3)})`);
      if (stats.meanBrightness > maxBrightness)
        errors.push(`${name}: too bright (${stats.meanBrightness.toFixed(3)})`);
      if (stats.paletteCoverage < minPalette)
        errors.push(
          `${name}: palette coverage ${stats.paletteCoverage.toFixed(4)} < ${minPalette}`,
        );
      if (stats.magentaRatio > maxMagenta)
        errors.push(`${name}: magenta/missing-shader pixels ${stats.magentaRatio.toFixed(4)}`);
      if (stats.uniqueColors < minUnique)
        errors.push(`${name}: too few colors (${stats.uniqueColors})`);
    } catch (error) {
      errors.push(`${name}: ${error.message}`);
    }
  }
  if (hashes.size < Math.min(minDistinct, names.length))
    errors.push(`expected ${minDistinct} distinct images, got ${hashes.size}`);
  return errors;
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

function numberArg(value, fallback) {
  return value === undefined ? fallback : Number(value);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (!args.dir || !args.style || !args.names)
      throw new Error("--dir, --style and --names are required");
    const style = JSON.parse(readFileSync(resolve(args.style), "utf8"));
    const names = args.names
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean);
    const errors = validateVisuals({
      dir: args.dir,
      names,
      style,
      minDistinct: numberArg(args["min-distinct"], names.length),
      minBrightness: numberArg(args["min-brightness"], 0.03),
      maxBrightness: numberArg(args["max-brightness"], 0.97),
      minPalette: numberArg(args["min-palette"], 0.01),
      maxMagenta: numberArg(args["max-magenta"], 0.002),
      minUnique: numberArg(args["min-unique"], 16),
    });
    if (errors.length > 0) {
      for (const error of errors) console.error(`ERROR: ${error}`);
      process.exitCode = 1;
    } else {
      console.log(`OK: ${names.length} images passed visual checks`);
    }
  } catch (error) {
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
