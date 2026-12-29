#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  loadManifest,
  resolveInsideProject,
  sha256File,
  validateManifest,
} from "./asset-manifest.mjs";
import { validateUiContract } from "./check-ui-contract.mjs";

export const DEFAULT_ASSET_POLICY = {
  requireExternalResources: true,
  requireFitMetadata: true,
  requireUiContract: true,
  approvedFitExceptions: [],
  minDownloadedAssets: 4,
  requiredDownloadedKinds: ["audio", "font", "icon"],
  requiredDownloadedKindGroups: [["sprite", "model", "texture", "material", "hdri", "ui"]],
  forbidPlaceholderGenerators: ["procedural-sprites", "procedural-sfx"],
  approvedPlaceholderAssets: [],
  requireSearchEvidence: true,
  minSearchSources: 2,
  minSearchCandidates: 3,
  requireAnchors: true,
  minAnchors: 4,
};

const PLACEHOLDER_SHORTCUT_PATTERN =
  /generate-sprites|generate-sfx|procedural-(?:sprites|sfx)|не требуются|не искали|not required|no search/i;

function readDecisions(projectRoot) {
  const path = join(projectRoot, "GameDesign/decisions.md");
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

function validatedApprovalIds(value, label, decisionsText, errors) {
  if (value === undefined) return new Set();
  if (!Array.isArray(value)) {
    errors.push(`${label} must be an array of asset ids with recorded decisions.md approval`);
    return new Set();
  }
  const approved = new Set();
  for (const item of value) {
    if (typeof item !== "string" || !item.trim()) {
      errors.push(
        `${label} entries must be non-empty asset id strings with recorded decisions.md approval`,
      );
      continue;
    }
    const id = item.trim();
    approved.add(id);
    if (!decisionsText.includes(id) || !/(approv|confirm|подтвержд|соглас)/i.test(decisionsText)) {
      errors.push(`${label} entry "${id}" requires a recorded approval in GameDesign/decisions.md`);
    }
  }
  return approved;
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

function splitItems(value) {
  return String(value ?? "")
    .split(/;\s*|\n+|<br\s*\/?>/i)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function parseAssetGaps(markdown) {
  const lines = String(markdown ?? "").split(/\r?\n/);
  const rows = [];
  let header = null;
  let columns = null;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (!trimmed.startsWith("|")) {
      header = null;
      columns = null;
      continue;
    }
    const cells = trimmed
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((cell) => cell.trim());
    if (cells.every((cell) => /^:?-{3,}:?$/.test(cell))) continue;
    if (!header) {
      header = cells;
      const find = (...patterns) => cells.findIndex((cell) => patterns.some((p) => p.test(cell)));
      const constraints = find(/ограничения/i, /constraints/i);
      columns = {
        id: find(/^id$/i, /^gap/i),
        constraints,
        constraintsHeader: constraints >= 0 ? (cells[constraints] ?? "") : "",
        search: find(/что искали/i, /searched/i, /search/i),
        candidates: find(/кандидаты/i, /candidates/i),
        solution: find(/решение/i, /solution/i, /decision/i),
        status: find(/статус/i, /status/i),
      };
      continue;
    }
    const get = (index) => (index >= 0 ? (cells[index] ?? "") : "");
    rows.push({
      id: get(columns.id) || `row-${rows.length + 1}`,
      constraints: get(columns.constraints),
      search: get(columns.search),
      candidates: get(columns.candidates),
      solution: get(columns.solution),
      status: get(columns.status),
      hasConstraintsColumn: columns.constraints >= 0,
      hasSearchColumn: columns.search >= 0,
      hasCandidatesColumn: columns.candidates >= 0,
    });
  }
  return { rows, columns };
}

function validateSearchEvidence(markdown, policy) {
  const errors = [];
  const { rows, columns } = parseAssetGaps(markdown);
  const constraintsHeader = columns?.constraintsHeader ?? "";
  const headerCoversFit =
    Boolean(columns && columns.constraints >= 0) &&
    /стил|style/i.test(constraintsHeader) &&
    /тематик|theme/i.test(constraintsHeader) &&
    /жанр|genre/i.test(constraintsHeader);
  let generatedRows = 0;
  let validatedGaps = 0;
  for (const row of rows) {
    const solution = row.solution.trim().toLowerCase();
    const status = row.status.trim().toLowerCase();
    const isGenerated = status.includes("generated") || /^generate\b/.test(solution);
    if (!isGenerated) continue;
    generatedRows += 1;
    const rowErrors = [];
    if (!row.hasSearchColumn) rowErrors.push("missing search column (Что искали / Searched)");
    if (!row.hasCandidatesColumn) {
      rowErrors.push("missing candidates column (Кандидаты / Candidates)");
    }
    if (!row.hasConstraintsColumn) {
      rowErrors.push("missing constraints column (Ограничения стиля / тематики / жанра)");
    } else if (!row.constraints.trim()) {
      rowErrors.push("constraints column must specify style, theme and genre requirements");
    }
    if (
      PLACEHOLDER_SHORTCUT_PATTERN.test(row.search) ||
      PLACEHOLDER_SHORTCUT_PATTERN.test(row.candidates)
    ) {
      rowErrors.push(
        "search log uses a generator/placeholder shortcut instead of documenting real free-source searches",
      );
    }
    const sources = splitItems(row.search);
    const candidates = splitItems(row.candidates);
    if (sources.length < policy.minSearchSources) {
      rowErrors.push(
        `requires at least ${policy.minSearchSources} search sources in "Что искали" (semicolon-separated, e.g. Kenney; OpenGameArt); got ${sources.length}`,
      );
    }
    if (candidates.length < policy.minSearchCandidates) {
      rowErrors.push(
        `requires at least ${policy.minSearchCandidates} search candidates in "Кандидаты/отказы" (semicolon-separated); got ${candidates.length}`,
      );
    }
    if (rowErrors.length > 0) {
      for (const error of rowErrors) errors.push(`${row.id}: ${error}`);
    } else {
      validatedGaps += 1;
    }
  }
  if (generatedRows > 0 && !headerCoversFit) {
    errors.push(
      "GameDesign/asset-gaps.md constraints column must explicitly cover style, theme and genre (Ограничения стиля / тематики / жанра)",
    );
  }
  return { errors, generatedRows, validatedGaps };
}

export function checkProductionAssets(options = {}) {
  const projectRoot = resolve(options.projectRoot ?? ".");
  const manifestPath = resolve(
    options.manifestPath ?? resolve(projectRoot, "GameDesign/asset-manifest.json"),
  );
  const stylePath = resolve(
    options.stylePath ?? resolve(projectRoot, "GameDesign/style-bible.json"),
  );
  const gapsPath = resolve(options.gapsPath ?? resolve(projectRoot, "GameDesign/asset-gaps.md"));
  const manifest = loadManifest(manifestPath);
  const style = JSON.parse(readFileSync(stylePath, "utf8"));
  const policy = {
    ...DEFAULT_ASSET_POLICY,
    ...(style.assetPolicy && typeof style.assetPolicy === "object" ? style.assetPolicy : {}),
  };
  const errors = validateManifest(manifest, { projectRoot, style });
  errors.push(...validateUiContract(style, manifest));
  const decisionsText = readDecisions(projectRoot);
  const assets = manifest.assets;
  if (policy.requireFitMetadata) {
    for (const key of ["theme", "genre", "mood"]) {
      if (typeof style[key] !== "string" || !style[key].trim()) {
        errors.push(
          `style.${key} is required for style/theme/genre asset selection (fill GameDesign/style-bible.json)`,
        );
      }
    }
    const motifs = style.motifs;
    if (
      !motifs ||
      typeof motifs !== "object" ||
      !Array.isArray(motifs.allowed) ||
      motifs.allowed.length === 0
    ) {
      errors.push(
        "style.motifs.allowed must list at least one allowed theme motif for style/theme/genre asset selection",
      );
    }
    if (
      motifs &&
      motifs.forbidden !== undefined &&
      (!Array.isArray(motifs.forbidden) ||
        motifs.forbidden.some((item) => typeof item !== "string" || !item.trim()))
    ) {
      errors.push("style.motifs.forbidden must be an array of non-empty strings");
    }
    const fitExceptions = validatedApprovalIds(
      policy.approvedFitExceptions,
      "style.assetPolicy.approvedFitExceptions",
      decisionsText,
      errors,
    );
    for (const asset of assets) {
      if (!asset || fitExceptions.has(asset.id)) continue;
      const fit = asset.fit;
      if (!fit || typeof fit !== "object" || Array.isArray(fit)) {
        errors.push(`${asset.id}: fit metadata required: { style, theme, genre }`);
        continue;
      }
      for (const key of ["style", "theme", "genre"]) {
        if (typeof fit[key] !== "string" || !fit[key].trim()) {
          errors.push(
            `${asset.id}: fit.${key} must explain why the asset matches the game's style, theme and genre`,
          );
        }
      }
    }
  }
  const downloaded = assets.filter((asset) => asset?.source?.type === "downloaded");
  const generated = assets.filter((asset) => asset?.source?.type === "generated");
  const forbidden = new Set(policy.forbidPlaceholderGenerators ?? []);
  const approvedPlaceholders = validatedApprovalIds(
    policy.approvedPlaceholderAssets,
    "style.assetPolicy.approvedPlaceholderAssets",
    decisionsText,
    errors,
  );
  const placeholders = assets.filter((asset) => {
    if (!asset || approvedPlaceholders.has(asset.id)) return false;
    return (
      asset.source?.placeholder === true ||
      forbidden.has(asset.generator?.tool) ||
      forbidden.has(asset.source?.provider)
    );
  });

  for (const asset of placeholders) {
    const tool = asset.generator?.tool ?? asset.source?.provider ?? "unknown generator";
    errors.push(
      `${asset.id}: placeholder asset cannot ship (${tool}); replace it with a downloaded/restyled free resource or explicitly approve it in style.assetPolicy.approvedPlaceholderAssets`,
    );
  }

  if (policy.requireExternalResources) {
    if (downloaded.length < policy.minDownloadedAssets) {
      errors.push(
        `at least ${policy.minDownloadedAssets} downloaded external assets required; found ${downloaded.length}`,
      );
    }
    const downloadedKinds = new Set(downloaded.map((asset) => asset.kind));
    for (const kind of policy.requiredDownloadedKinds ?? []) {
      if (!downloadedKinds.has(kind)) {
        errors.push(`required downloaded asset kind "${kind}" is missing`);
      }
    }
    for (const group of policy.requiredDownloadedKindGroups ?? []) {
      if (!group.some((kind) => downloadedKinds.has(kind))) {
        errors.push(`required downloaded asset group [${group.join(", ")}] is missing`);
      }
    }
  }

  let validatedGaps = 0;
  if (policy.requireSearchEvidence && generated.length > 0) {
    if (!existsSync(gapsPath)) {
      errors.push("GameDesign/asset-gaps.md is required when generated assets are present");
    } else {
      const gapResult = validateSearchEvidence(readFileSync(gapsPath, "utf8"), policy);
      errors.push(...gapResult.errors);
      validatedGaps = gapResult.validatedGaps;
      if (validatedGaps === 0) {
        errors.push(
          "generated assets require at least one generated gap row with documented search evidence in GameDesign/asset-gaps.md",
        );
      }
    }
  }

  if (policy.requireAnchors) {
    const anchors = Array.isArray(style.anchors) ? style.anchors : [];
    if (anchors.length < policy.minAnchors) {
      errors.push(
        `style.anchors requires at least ${policy.minAnchors} approved anchors; found ${anchors.length}`,
      );
    }
    if (style.anchors !== undefined && !Array.isArray(style.anchors)) {
      errors.push("style.anchors must be an array of project-relative image paths");
    }
    const referenceHashes = new Map();
    const referencesRoot = join(projectRoot, "GameDesign/references");
    const collectReferences = (dir) => {
      if (!existsSync(dir)) return;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) collectReferences(full);
        else if (entry.isFile()) {
          try {
            referenceHashes.set(sha256File(full), full);
          } catch {
            // unreadable reference is ignored here
          }
        }
      }
    };
    collectReferences(referencesRoot);
    for (const anchor of Array.isArray(style.anchors) ? style.anchors : []) {
      if (
        typeof anchor !== "string" ||
        anchor.includes("legacy-template-anchors") ||
        anchor.replaceAll("\\", "/").includes("GameDesign/references/")
      ) {
        errors.push(
          `${String(anchor)}: legacy/placeholder/reference-only anchor cannot be used; anchors must be approved game-style captures/assets`,
        );
        continue;
      }
      try {
        const absolute = resolveInsideProject(projectRoot, anchor);
        const hash = sha256File(absolute);
        if (referenceHashes.has(hash)) {
          errors.push(
            `${anchor}: reference-only file (matched in GameDesign/references/) cannot be used as a style anchor`,
          );
        }
      } catch (error) {
        errors.push(`anchor ${anchor}: ${error.message}`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    stats: {
      assets: assets.length,
      downloaded: downloaded.length,
      generated: generated.length,
      placeholders: placeholders.length,
      validatedGaps,
    },
  };
}

export function runCheckProduction(argv) {
  const args = parseArgs(argv);
  if (!args.project) throw new Error("--project is required");
  const result = checkProductionAssets({
    projectRoot: resolve(args.project),
    manifestPath: args.manifest ? resolve(args.manifest) : undefined,
    stylePath: args.style ? resolve(args.style) : undefined,
    gapsPath: args.gaps ? resolve(args.gaps) : undefined,
  });
  if (!result.ok) {
    for (const error of result.errors) console.error(`ERROR: ${error}`);
    return result;
  }
  console.log(
    `OK: production assets verified (${result.stats.downloaded} downloaded, ${result.stats.generated} generated, ${result.stats.validatedGaps} search gaps)`,
  );
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = runCheckProduction(process.argv.slice(2)).ok ? 0 : 1;
  } catch (error) {
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
