#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadManifest, validateManifest } from "./asset-manifest.mjs";

export function parseArgs(argv) {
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

export function runCheck(argv) {
  const args = parseArgs(argv);
  for (const key of ["manifest", "style", "project"]) {
    if (!args[key]) throw new Error(`--${key} is required`);
  }
  const manifest = loadManifest(resolve(args.manifest));
  const style = JSON.parse(readFileSync(resolve(args.style), "utf8"));
  const errors = validateManifest(manifest, { projectRoot: resolve(args.project), style });
  if (errors.length > 0) {
    for (const error of errors) console.error(`ERROR: ${error}`);
    return { ok: false, errors };
  }
  console.log(`OK: ${manifest.assets.length} assets verified`);
  return { ok: true, errors: [] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = runCheck(process.argv.slice(2)).ok ? 0 : 1;
  } catch (error) {
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
