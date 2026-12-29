#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { decodePng } from "./check-visuals.mjs";
import { encodePng } from "./generate-sprites.mjs";

export function renderContactSheet({ dir, names, out, columns = 2, cellWidth = 640 }) {
  if (!dir || !out || !Array.isArray(names) || names.length === 0) {
    throw new Error("dir, names and out are required");
  }
  if (!Number.isInteger(columns) || columns < 1)
    throw new Error("columns must be a positive integer");
  if (!Number.isInteger(cellWidth) || cellWidth < 8)
    throw new Error("cellWidth must be at least 8");
  const decoded = names.map((name) => {
    const filePath = resolve(dir, name);
    if (!existsSync(filePath)) throw new Error(`missing contact-sheet input: ${name}`);
    return decodePng(readFileSync(filePath));
  });
  const first = decoded[0];
  const cellHeight = Math.max(1, Math.round((cellWidth * first.height) / first.width));
  const rows = Math.ceil(decoded.length / columns);
  const width = columns * cellWidth;
  const height = rows * cellHeight;
  const canvas = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    canvas[i * 4] = 18;
    canvas[i * 4 + 1] = 24;
    canvas[i * 4 + 2] = 30;
    canvas[i * 4 + 3] = 255;
  }
  decoded.forEach((image, index) => {
    const col = index % columns;
    const row = Math.floor(index / columns);
    for (let y = 0; y < cellHeight; y += 1) {
      const sy = Math.min(image.height - 1, Math.floor((y * image.height) / cellHeight));
      for (let x = 0; x < cellWidth; x += 1) {
        const sx = Math.min(image.width - 1, Math.floor((x * image.width) / cellWidth));
        const source = (sy * image.width + sx) * image.channels;
        const target = ((row * cellHeight + y) * width + col * cellWidth + x) * 4;
        canvas[target] = image.pixels[source];
        canvas[target + 1] = image.pixels[source + 1];
        canvas[target + 2] = image.pixels[source + 2];
        canvas[target + 3] = image.channels === 4 ? image.pixels[source + 3] : 255;
      }
    }
  });
  const png = encodePng(width, height, canvas);
  mkdirSync(dirname(resolve(out)), { recursive: true });
  writeFileSync(resolve(out), png);
  return { width, height, png };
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
    if (!args.dir || !args.names || !args.out)
      throw new Error("--dir, --names and --out are required");
    const names = args.names
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean);
    const result = renderContactSheet({
      dir: resolve(args.dir),
      names,
      out: resolve(args.out),
      columns: Number(args.columns ?? 2),
      cellWidth: Number(args["cell-width"] ?? 640),
    });
    console.log(`OK: wrote ${args.out} (${result.width}x${result.height}, ${names.length} images)`);
  } catch (error) {
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
