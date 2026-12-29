#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

function collectFiles(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...collectFiles(fullPath));
    else if (entry.isFile()) files.push(fullPath);
  }
  return files;
}

export function checkWebBuild({
  distDir,
  maxInitialBytes = 5 * 1024 * 1024,
  maxTotalBytes = 25 * 1024 * 1024,
}) {
  const errors = [];
  const root = resolve(distDir);
  const stats = { files: 0, totalBytes: 0, initialBytes: 0 };
  if (!existsSync(root)) {
    return { ok: false, errors: [`dist directory missing: ${root}`], stats };
  }
  const indexPath = join(root, "index.html");
  if (!existsSync(indexPath)) errors.push("dist/index.html is missing");
  else {
    const html = readFileSync(indexPath, "utf8");
    if (!/<script[^>]+src=/i.test(html)) errors.push("dist/index.html has no script tag");
  }
  const files = collectFiles(root);
  stats.files = files.length;
  let jsCssCount = 0;
  for (const file of files) {
    const size = statSync(file).size;
    const relativePath = relative(root, file).replaceAll("\\", "/");
    if (size <= 0) errors.push(`${relativePath}: empty file`);
    stats.totalBytes += size;
    const extension = extname(file).toLowerCase();
    if (extension === ".js" || extension === ".css") {
      stats.initialBytes += size;
      jsCssCount += 1;
    }
  }
  if (jsCssCount === 0) errors.push("dist has no JS/CSS bundle");
  if (stats.initialBytes > maxInitialBytes) {
    errors.push(
      `initial JS/CSS ${stats.initialBytes} bytes exceeds budget ${maxInitialBytes} bytes`,
    );
  }
  if (stats.totalBytes > maxTotalBytes) {
    errors.push(`dist total ${stats.totalBytes} bytes exceeds budget ${maxTotalBytes} bytes`);
  }
  return { ok: errors.length === 0, errors, stats };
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
    if (!args.dist) throw new Error("--dist is required");
    const toBytes = (value, fallbackMb) =>
      value === undefined ? fallbackMb * 1024 * 1024 : Math.round(Number(value) * 1024 * 1024);
    const result = checkWebBuild({
      distDir: resolve(args.dist),
      maxInitialBytes: toBytes(args["max-initial-mb"], 5),
      maxTotalBytes: toBytes(args["max-total-mb"], 25),
    });
    if (!result.ok) {
      for (const error of result.errors) console.error(`ERROR: ${error}`);
      process.exitCode = 1;
    } else {
      console.log(
        `OK: web build verified (${result.stats.files} files, initial=${result.stats.initialBytes}B, total=${result.stats.totalBytes}B)`,
      );
    }
  } catch (error) {
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
