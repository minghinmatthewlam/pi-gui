#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadManifest } from "./asset-manifest.mjs";

function cell(value) {
  return String(value ?? "")
    .replaceAll("|", "\\|")
    .replace(/\r?\n/g, " ");
}

export function renderLicenseReport(manifest) {
  const assets = [...manifest.assets].sort((a, b) => a.id.localeCompare(b.id));
  const lines = [
    "# Asset License Report",
    "",
    "Generated from `GameDesign/asset-manifest.json`.",
    "",
    "| Asset | Kind | Provider | License | Author | Attribution | Source |",
    "|---|---|---|---|---|---|---|",
  ];
  for (const asset of assets) {
    const source =
      asset.source?.type === "downloaded"
        ? asset.source.url
        : `${asset.generator?.tool ?? asset.source?.provider} ${asset.generator?.version ?? ""}`.trim();
    lines.push(
      `| ${cell(asset.id)} | ${cell(asset.kind)} | ${cell(asset.source?.provider)} | ${cell(asset.license?.spdx)} | ${cell(asset.license?.author)} | ${cell(asset.license?.attribution || "-")} | ${cell(source)} |`,
    );
  }
  lines.push("", "## Downloaded obligations", "");
  const downloaded = assets.filter((asset) => asset.source?.type === "downloaded");
  if (downloaded.length === 0) lines.push("- None.");
  for (const asset of downloaded) {
    lines.push(
      `- **${asset.id}** — ${asset.license.spdx}; ${asset.license.author}.${asset.license.attribution ? ` Attribution: ${asset.license.attribution}.` : ""} Source: ${asset.source.url}`,
    );
  }
  lines.push("", "## Generated assets", "");
  const generated = assets.filter((asset) => asset.source?.type === "generated");
  if (generated.length === 0) lines.push("- None.");
  for (const asset of generated) {
    lines.push(
      `- **${asset.id}** — ${asset.license.spdx}; ${asset.generator.tool} ${asset.generator.version}; script: ${asset.generator.script ?? "n/a"}.`,
    );
  }
  return `${lines.join("\n")}\n`;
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

export function renderAttributionReport(manifest) {
  const assets = [...manifest.assets]
    .filter(
      (asset) => asset.license?.spdx !== "CC0-1.0" && asset.license?.spdx !== "Project-Internal",
    )
    .sort((a, b) => a.id.localeCompare(b.id));
  const lines = [
    "# Attribution",
    "",
    "Generated from `GameDesign/asset-manifest.json` by `license-report.mjs`.",
    "",
  ];
  if (assets.length === 0) {
    lines.push(
      "- No third-party attribution required (all assets are CC0-1.0 or Project-Internal).",
      "",
    );
  } else {
    for (const asset of assets) {
      lines.push(
        `- **${cell(asset.id)}** — ${cell(asset.license?.spdx)}; author: ${cell(asset.license?.author)}; attribution: ${cell(asset.license?.attribution || "(missing)")}; source: ${cell(asset.source?.url || "n/a")}`,
      );
    }
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

export function runLicenseReport(argv) {
  const args = parseArgs(argv);
  if (!args.manifest) throw new Error("--manifest is required");
  const manifest = loadManifest(resolve(args.manifest));
  const report = renderLicenseReport(manifest);
  if (args.out) {
    writeFileSync(resolve(args.out), report, "utf8");
    console.log(`OK: wrote ${args.out}`);
  } else {
    process.stdout.write(report);
  }
  if (args.attribution) {
    writeFileSync(resolve(args.attribution), renderAttributionReport(manifest), "utf8");
    console.log(`OK: wrote ${args.attribution}`);
  }
  return { ok: true, report };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    runLicenseReport(process.argv.slice(2));
  } catch (error) {
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
