#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadManifest, resolveInsideProject } from "./asset-manifest.mjs";
import { decodePng } from "./check-visuals.mjs";
import { collectUiSourceText } from "./check-ui-contract.mjs";

export const UI_ROLE_KEYWORDS = {
  start: /play|start|begin|new[ _-]?game|играть|старт/i,
  settings: /settings?|options?|gear|cog|config|настрой/i,
  pause: /pause|пауза/i,
  mute: /mute|sound|audio|speaker|volume|звук/i,
  health: /health|heart|life|hp|vital|здоров/i,
  inventory: /inventory|backpack|bag|item|slot|инвентар/i,
  restart: /restart|retry|replay|again|заново/i,
  credits: /credits?|about|info|титр/i,
  back: /back|return|назад/i,
  primary_action: /action|attack|interact|use|primary|главн/i,
};

const ROLE_KEYS = ["background", "surface", "text", "primary", "accent", "danger"];

function nonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function normalizePath(value) {
  return String(value ?? "")
    .replaceAll("\\", "/")
    .replace(/^\.\//, "");
}

function parseHex(hex) {
  if (typeof hex !== "string" || !/^#[0-9a-f]{6}$/i.test(hex)) return null;
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

function hsl([r, g, b]) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const light = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l: light };
  const delta = max - min;
  const saturation = max === 0 ? 0 : delta / max;
  let hue;
  if (max === rn) hue = ((gn - bn) / delta + (gn < bn ? 6 : 0)) * 60;
  else if (max === gn) hue = ((bn - rn) / delta + 2) * 60;
  else hue = ((rn - gn) / delta + 4) * 60;
  return { h: hue, s: saturation, l: light };
}

function luminance([r, g, b]) {
  const channel = (value) => {
    const normalized = value / 255;
    return normalized <= 0.03928 ? normalized / 12.92 : Math.pow((normalized + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(foregroundHex, backgroundHex) {
  const foreground = parseHex(foregroundHex);
  const background = parseHex(backgroundHex);
  if (!foreground || !background) return 0;
  const lighter = Math.max(luminance(foreground), luminance(background));
  const darker = Math.min(luminance(foreground), luminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

function sampleReferenceImage(absolutePath, label, errors) {
  try {
    const image = decodePng(readFileSync(absolutePath));
    if (image.width < 64 || image.height < 64) {
      errors.push(`${label} must be at least 64x64 pixels`);
      return [];
    }
    const total = image.width * image.height;
    const step = Math.max(1, Math.floor(total / 6000));
    const colors = [];
    for (let index = 0; index < total; index += step) {
      const offset = index * image.channels;
      if (image.channels === 4 && image.pixels[offset + 3] < 16) continue;
      colors.push([image.pixels[offset], image.pixels[offset + 1], image.pixels[offset + 2]]);
    }
    return colors;
  } catch (error) {
    errors.push(`${label} must be a real rendered PNG reference: ${error.message}`);
    return [];
  }
}

function colorDistance(a, b) {
  return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
}

export function validateUiCoherence(style, manifest, contracts, projectRoot = ".") {
  const root = resolve(projectRoot);
  const errors = [];
  const stats = { elements: 0, referenceImages: 0, minReferenceMatch: null };
  const contract = style?.uiContract;
  if (!contract || typeof contract !== "object" || Array.isArray(contract)) {
    return { ok: false, errors: ["style.uiContract is required for UI coherence"], stats };
  }
  const assets = Array.isArray(manifest?.assets) ? manifest.assets : [];
  const sourceText = collectUiSourceText(root);
  const states = Array.isArray(contracts?.gameplay?.states) ? contracts.gameplay.states : [];

  const semantics = contract.elementSemantics;
  if (!semantics || typeof semantics !== "object" || Array.isArray(semantics)) {
    errors.push(
      "style.uiContract.elementSemantics is required ({ requiredRoles, elements: [{ role, screen, label, meaning, iconAsset, selector? }] })",
    );
  } else {
    const requiredRoles = Array.isArray(semantics.requiredRoles)
      ? semantics.requiredRoles.filter(nonEmpty)
      : [];
    if (
      requiredRoles.length < 2 ||
      new Set(requiredRoles.map((role) => role.trim().toLowerCase())).size !== requiredRoles.length
    ) {
      errors.push(
        "style.uiContract.elementSemantics.requiredRoles must list at least 2 unique semantic roles",
      );
    }
    for (const role of requiredRoles) {
      if (!Object.hasOwn(UI_ROLE_KEYWORDS, role.trim().toLowerCase())) {
        errors.push(
          `style.uiContract.elementSemantics.requiredRoles has unsupported role "${role}" (use ${Object.keys(UI_ROLE_KEYWORDS).join(", ")})`,
        );
      }
    }
    if (!requiredRoles.some((role) => role.trim().toLowerCase() === "start")) {
      errors.push('style.uiContract.elementSemantics.requiredRoles must include "start"');
    }
    const elements = Array.isArray(semantics.elements) ? semantics.elements : [];
    if (elements.length < 2) {
      errors.push(
        "style.uiContract.elementSemantics.elements must define at least 2 semantic UI elements",
      );
    }
    const coveredRoles = new Set();
    for (const [index, element] of elements.entries()) {
      const label = `style.uiContract.elementSemantics.elements[${index}]`;
      if (!element || typeof element !== "object" || Array.isArray(element)) {
        errors.push(`${label} must be an object`);
        continue;
      }
      const role = nonEmpty(element.role) ? element.role.trim().toLowerCase() : "";
      if (!role || !Object.hasOwn(UI_ROLE_KEYWORDS, role)) {
        errors.push(`${label}.role must be one of ${Object.keys(UI_ROLE_KEYWORDS).join(", ")}`);
      } else if (!requiredRoles.some((required) => required.trim().toLowerCase() === role)) {
        errors.push(`${label}.role "${role}" is not listed in requiredRoles`);
      } else {
        coveredRoles.add(role);
      }
      if (!nonEmpty(element.screen)) {
        errors.push(`${label}.screen is required`);
      } else if (
        states.length > 0 &&
        !states.includes(element.screen) &&
        !["hud", "settings"].includes(element.screen)
      ) {
        errors.push(`${label}.screen "${element.screen}" is not a declared gameplay state`);
      }
      if (!nonEmpty(element.label)) errors.push(`${label}.label is required`);
      if (!nonEmpty(element.meaning) || element.meaning.trim().length < 6) {
        errors.push(
          `${label}.meaning must explain the element's semantic action (at least 6 chars)`,
        );
      } else if (
        normalizePath(element.label).toLowerCase() === normalizePath(element.meaning).toLowerCase()
      ) {
        errors.push(`${label}.meaning must describe the action, not repeat the label`);
      }
      if (element.selector !== undefined && !nonEmpty(element.selector)) {
        errors.push(`${label}.selector must be a non-empty selector when present`);
      }
      const iconAssetId = element.iconAsset;
      const asset = assets.find((item) => item?.id === iconAssetId);
      if (!nonEmpty(iconAssetId) || !asset) {
        errors.push(`${label}.iconAsset must reference an icon/ui asset in asset-manifest.json`);
        continue;
      }
      if (asset.kind !== "icon" && asset.kind !== "ui") {
        errors.push(`${label}.iconAsset ${iconAssetId} must have kind "icon" or "ui"`);
      }
      if (asset.source?.type !== "downloaded") {
        errors.push(`${label}.iconAsset ${iconAssetId} must be a downloaded asset`);
      }
      if (normalizePath(asset.uiRole) !== role) {
        errors.push(
          `${label}.iconAsset ${iconAssetId} uiRole must equal "${role}" (got ${JSON.stringify(asset.uiRole)})`,
        );
      }
      const keyword = UI_ROLE_KEYWORDS[role];
      const semanticsText = [
        asset.path,
        asset.title,
        asset.originalName,
        asset.source?.title,
        asset.semanticLabel,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (keyword && !keyword.test(semanticsText)) {
        errors.push(
          `${label}.iconAsset ${iconAssetId} path/title does not semantically match role "${role}" (expected keywords ${keyword.source})`,
        );
      }
      if (
        !sourceText.includes(basename(String(asset.path ?? ""))) &&
        !sourceText.includes(iconAssetId)
      ) {
        errors.push(`${label}.iconAsset ${iconAssetId} is not referenced by rendered source code`);
      }
      stats.elements += 1;
    }
    for (const required of requiredRoles) {
      const normalized = required.trim().toLowerCase();
      if (!coveredRoles.has(normalized)) {
        errors.push(
          `style.uiContract.elementSemantics.elements must include an element for required role "${required}"`,
        );
      }
    }
  }

  const paletteRules = contract.paletteRules;
  const paletteRoles = contract.paletteRoles ?? {};
  if (!paletteRules || typeof paletteRules !== "object" || Array.isArray(paletteRules)) {
    errors.push(
      "style.uiContract.paletteRules is required ({ rationale, maxSaturation, textContrast, uiContrast, referenceImages })",
    );
  } else {
    if (!nonEmpty(paletteRules.rationale)) {
      errors.push(
        "style.uiContract.paletteRules.rationale must explain the palette fit to mood/theme",
      );
    }
    const maxSaturation =
      typeof paletteRules.maxSaturation === "number" ? paletteRules.maxSaturation : 0.85;
    if (!(maxSaturation > 0) || maxSaturation > 0.95) {
      errors.push("style.uiContract.paletteRules.maxSaturation must be within (0, 0.95]");
    }
    const textContrast =
      typeof paletteRules.textContrast === "number" ? paletteRules.textContrast : 4.5;
    const uiContrast = typeof paletteRules.uiContrast === "number" ? paletteRules.uiContrast : 3;
    if (textContrast < 4.5) {
      errors.push("style.uiContract.paletteRules.textContrast must be >= 4.5");
    }
    if (uiContrast < 3) {
      errors.push("style.uiContract.paletteRules.uiContrast must be >= 3");
    }
    const referenceImages = Array.isArray(paletteRules.referenceImages)
      ? paletteRules.referenceImages
      : [];
    if (referenceImages.length < 2) {
      errors.push(
        "style.uiContract.paletteRules.referenceImages must list at least 2 real UI reference PNG files in GameDesign/references/ with takeaways",
      );
    }
    const tolerance =
      typeof paletteRules.paletteMatchTolerance === "number"
        ? paletteRules.paletteMatchTolerance
        : 50;
    if (!(tolerance >= 20) || tolerance > 75) {
      errors.push("style.uiContract.paletteRules.paletteMatchTolerance must be within [20, 75]");
    }
    const referenceColors = [];
    for (const [index, reference] of referenceImages.entries()) {
      const label = `style.uiContract.paletteRules.referenceImages[${index}]`;
      if (!reference || typeof reference !== "object" || !nonEmpty(reference.file)) {
        errors.push(`${label}.file is required`);
        continue;
      }
      if (!nonEmpty(reference.takeaway)) {
        errors.push(`${label}.takeaway is required`);
      }
      const relativeFile = normalizePath(reference.file);
      if (!relativeFile.startsWith("GameDesign/references/")) {
        errors.push(`${label}.file must live under GameDesign/references/ (got ${reference.file})`);
        continue;
      }
      let absolute;
      try {
        absolute = resolveInsideProject(root, relativeFile);
      } catch (error) {
        errors.push(`${label}.file: ${error.message}`);
        continue;
      }
      const colors = sampleReferenceImage(absolute, `${label}.file`, errors);
      if (colors.length > 0) {
        stats.referenceImages += 1;
        referenceColors.push(...colors);
      }
    }
    const roleRgb = new Map();
    for (const role of ROLE_KEYS) {
      const color = paletteRoles[role];
      const rgb = parseHex(color);
      if (!rgb) {
        errors.push(`style.uiContract.paletteRoles.${role} must be #RRGGBB`);
        continue;
      }
      roleRgb.set(role, rgb);
      const { s: saturation } = hsl(rgb);
      if (saturation > maxSaturation + 1e-9) {
        errors.push(
          `paletteRoles.${role} ${color} saturation ${saturation.toFixed(2)} exceeds paletteRules.maxSaturation ${maxSaturation} (neon/over-saturated UI)`,
        );
      }
      if (!sourceText.toLowerCase().includes(color.toLowerCase())) {
        errors.push(`paletteRoles.${role} ${color} is not used in source UI styles/DOM`);
      }
    }
    const pairs = [
      ["text", "background", textContrast, "textContrast"],
      ["text", "surface", textContrast, "textContrast"],
      ["primary", "background", uiContrast, "uiContrast"],
      ["accent", "background", uiContrast, "uiContrast"],
      ["danger", "background", uiContrast, "uiContrast"],
    ];
    for (const [foregroundRole, backgroundRole, minimum, ruleName] of pairs) {
      const foreground = paletteRoles[foregroundRole];
      const background = paletteRoles[backgroundRole];
      if (!parseHex(foreground) || !parseHex(background)) continue;
      const ratio = contrastRatio(foreground, background);
      if (ratio + 1e-9 < minimum) {
        errors.push(
          `paletteRoles.${foregroundRole} ${foreground} on ${backgroundRole} ${background} contrast ${ratio.toFixed(2)} is below ${ruleName} ${minimum}`,
        );
      }
    }
    if (referenceColors.length > 0) {
      let worstMatch = 0;
      for (const role of ROLE_KEYS) {
        const rgb = roleRgb.get(role);
        if (!rgb) continue;
        let best = Infinity;
        for (const reference of referenceColors) {
          const distance = colorDistance(rgb, reference);
          if (distance < best) best = distance;
          if (best === 0) break;
        }
        worstMatch = Math.max(worstMatch, best);
        if (best > tolerance) {
          errors.push(
            `paletteRoles.${role} ${paletteRoles[role]} is not grounded in the UI reference images (nearest sampled color distance ${best} > tolerance ${tolerance})`,
          );
        }
      }
      stats.minReferenceMatch = worstMatch;
    }
  }
  return { ok: errors.length === 0, errors, stats };
}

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

export function runCheckUiCoherence(argv) {
  const args = parseArgs(argv);
  if (!args.project) throw new Error("--project is required");
  const projectRoot = resolve(args.project);
  const manifestPath = resolve(
    args.manifest ?? join(projectRoot, "GameDesign/asset-manifest.json"),
  );
  const stylePath = resolve(args.style ?? join(projectRoot, "GameDesign/style-bible.json"));
  const contractsPath = resolve(args.contracts ?? join(projectRoot, "GameDesign/contracts.json"));
  const result = validateUiCoherence(
    JSON.parse(readFileSync(stylePath, "utf8")),
    loadManifest(manifestPath),
    JSON.parse(readFileSync(contractsPath, "utf8")),
    projectRoot,
  );
  if (!result.ok) {
    for (const error of result.errors) console.error(`ERROR: ${error}`);
    return result;
  }
  console.log(
    `OK: UI coherence verified (${result.stats.elements} semantic elements, ${result.stats.referenceImages} reference images, palette match distance ${result.stats.minReferenceMatch})`,
  );
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = runCheckUiCoherence(process.argv.slice(2)).ok ? 0 : 1;
  } catch (error) {
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
