#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  loadManifest,
  readWavInfo,
  resolveInsideProject,
  sha256File,
  upsertAsset,
  validateManifest,
} from "./asset-manifest.mjs";
import { decodePng } from "./check-visuals.mjs";

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith("--")) continue;
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) args[key.slice(2)] = true;
    else {
      args[key.slice(2)] = value;
      i += 1;
    }
  }
  return args;
}

export function registerAssets({ projectRoot, manifestPath, stylePath, inputPath }) {
  const root = resolve(projectRoot);
  const input = JSON.parse(readFileSync(resolve(root, inputPath), "utf8"));
  const descriptors = Array.isArray(input)
    ? input
    : Array.isArray(input.assets)
      ? input.assets
      : [input];
  const manifest = existsSync(manifestPath)
    ? loadManifest(manifestPath)
    : { version: 1, assets: [] };
  const style =
    stylePath && existsSync(stylePath) ? JSON.parse(readFileSync(stylePath, "utf8")) : {};
  const errors = [];
  for (const descriptor of descriptors) {
    if (!descriptor || typeof descriptor !== "object" || !descriptor.id || !descriptor.path) {
      errors.push("each descriptor needs id and path");
      continue;
    }
    let absolute;
    try {
      absolute = resolveInsideProject(root, descriptor.path);
    } catch (error) {
      errors.push(`${descriptor.id}: ${error.message}`);
      continue;
    }
    const entry = { ...descriptor };
    delete entry.file;
    entry.path = relative(root, absolute).replaceAll("\\", "/");
    entry.bytes = existsSync(absolute) ? readFileSync(absolute).length : 0;
    try {
      entry.sha256 = sha256File(absolute);
    } catch (error) {
      errors.push(`${descriptor.id}: ${error.message}`);
      continue;
    }
    if ((entry.kind === "sprite" || entry.kind === "icon") && (!entry.width || !entry.height)) {
      try {
        const image = decodePng(readFileSync(absolute));
        entry.width = image.width;
        entry.height = image.height;
      } catch {
        // validation below reports missing dimensions
      }
    }
    if (entry.kind === "audio" && !entry.seconds) {
      try {
        const wav = readWavInfo(absolute);
        entry.seconds = Number(wav.seconds.toFixed(3));
      } catch {
        // validation below reports invalid audio
      }
    }
    if (!Array.isArray(entry.source?.tags) && entry.source) entry.source = { ...entry.source };
    upsertAsset(manifest, entry);
  }
  errors.push(...validateManifest(manifest, { projectRoot: root, style }));
  if (errors.length === 0) {
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  }
  return { ok: errors.length === 0, errors, registered: descriptors.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (!args.input) throw new Error("--input <descriptors.json> is required");
    const projectRoot = resolve(args.project ?? ".");
    const result = registerAssets({
      projectRoot,
      manifestPath: resolve(
        args.manifest ?? resolve(projectRoot, "GameDesign/asset-manifest.json"),
      ),
      stylePath: resolve(args.style ?? resolve(projectRoot, "GameDesign/style-bible.json")),
      inputPath: args.input,
    });
    if (!result.ok) {
      for (const error of result.errors) console.error(`ERROR: ${error}`);
      process.exitCode = 1;
    } else {
      console.log(`OK: registered ${result.registered} asset(s) with sha256/bytes`);
    }
  } catch (error) {
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
