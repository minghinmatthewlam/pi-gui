#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadManifest, validateManifest } from "./asset-manifest.mjs";
import { decodePng } from "./check-visuals.mjs";
import { validateCapturesSidecar } from "./game-browser-common.mjs";
import { detectProjectPlatform } from "./game-platform.mjs";

export const PALETTE_ROLES = ["background", "surface", "text", "primary", "accent", "danger"];
export const UI_LAYOUT_KEYS = ["menu", "hud", "cards"];
export const UI_PREVIEW_FILES = [
  "GameDesign/previews/ui-menu.png",
  "GameDesign/previews/ui-hud.png",
];
const SOURCE_EXTENSIONS = new Set([".css", ".html", ".ts", ".tsx", ".js", ".jsx", ".mjs"]);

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

function validReference(reference) {
  return (
    reference &&
    typeof reference === "object" &&
    !Array.isArray(reference) &&
    ["source", "title", "takeaway"].every(
      (key) => typeof reference[key] === "string" && reference[key].trim().length > 0,
    )
  );
}

export function validateUiContract(style, manifest) {
  const errors = [];
  const policy = style?.assetPolicy ?? {};
  if (policy.requireUiContract === false) return errors;
  const contract = style?.uiContract;
  if (!contract || typeof contract !== "object" || Array.isArray(contract)) {
    return [
      "style.uiContract is required for production UI readiness (references, fontAsset, iconPack, paletteRoles, layout, forbidden)",
    ];
  }
  const minReferences = Number.isInteger(policy.minUiReferences) ? policy.minUiReferences : 2;
  const references = Array.isArray(contract.references) ? contract.references : [];
  const validReferences = references.filter(validReference);
  if (validReferences.length < minReferences) {
    errors.push(
      `style.uiContract.references requires at least ${minReferences} real UI references (Game UI Database / Interface In Game etc) with concrete takeaways; found ${validReferences.length}`,
    );
  }

  const assets = Array.isArray(manifest?.assets) ? manifest.assets : [];
  const fontAsset = assets.find((asset) => asset?.id === contract.fontAsset);
  if (
    typeof contract.fontAsset !== "string" ||
    !contract.fontAsset.trim() ||
    !fontAsset ||
    fontAsset.kind !== "font" ||
    fontAsset.source?.type !== "downloaded"
  ) {
    errors.push(
      "style.uiContract.fontAsset must reference a downloaded font asset in asset-manifest.json",
    );
  }

  if (typeof contract.iconPack !== "string" || !contract.iconPack.trim()) {
    errors.push("style.uiContract.iconPack must name the downloaded icon/UI icon pack");
  }
  const iconAssets = assets.filter(
    (asset) =>
      asset?.source?.type === "downloaded" && (asset.kind === "icon" || asset.kind === "ui"),
  );
  if (iconAssets.length === 0) {
    errors.push(
      "style.uiContract requires at least one downloaded icon or ui asset in asset-manifest.json",
    );
  }

  const roles = contract.paletteRoles;
  const palette = new Set(
    (Array.isArray(style.palette) ? style.palette : []).map((color) => String(color).toLowerCase()),
  );
  for (const role of PALETTE_ROLES) {
    const color = roles?.[role];
    if (typeof color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(color)) {
      errors.push(`style.uiContract.paletteRoles.${role} must be a #RRGGBB color`);
    } else if (!palette.has(color.toLowerCase())) {
      errors.push(
        `style.uiContract.paletteRoles.${role} must use a color from style.palette (got ${color})`,
      );
    }
  }

  const layout = contract.layout;
  for (const key of UI_LAYOUT_KEYS) {
    if (typeof layout?.[key] !== "string" || !layout[key].trim()) {
      errors.push(`style.uiContract.layout.${key} must describe the concrete layout/composition`);
    }
  }

  if (
    !Array.isArray(contract.forbidden) ||
    contract.forbidden.length === 0 ||
    contract.forbidden.some((item) => typeof item !== "string" || !item.trim())
  ) {
    errors.push(
      "style.uiContract.forbidden must list explicit anti-slop rules (e.g. system-font, emoji-icons)",
    );
  }
  return errors;
}

/** Removes comments so a font/icon/copy mention in a comment cannot satisfy a gate. */
function stripSourceComments(source, extension) {
  const isMarkup = extension === ".html" || extension === ".uxml";
  const isCss = extension === ".css" || extension === ".uss";
  const preserveStrings = !isMarkup && !isCss;
  let output = "";
  let index = 0;
  while (index < source.length) {
    if (isMarkup && source.startsWith("<!--", index)) {
      const end = source.indexOf("-->", index + 4);
      if (end < 0) break;
      index = end + 3;
      continue;
    }
    if (source.startsWith("/*", index)) {
      const end = source.indexOf("*/", index + 2);
      if (end < 0) break;
      index = end + 2;
      continue;
    }
    if (preserveStrings && source.startsWith("//", index)) {
      const end = source.indexOf("\n", index + 2);
      if (end < 0) break;
      output += "\n";
      index = end + 1;
      continue;
    }
    const char = source[index];
    if (char === '"' || char === "'" || char === "`") {
      const quote = char;
      output += char;
      index += 1;
      while (index < source.length) {
        const current = source[index];
        output += current;
        index += 1;
        if (current === "\\" && index < source.length) {
          output += source[index];
          index += 1;
          continue;
        }
        if (current === quote) break;
      }
      continue;
    }
    output += char;
    index += 1;
  }
  return output;
}

/** Validates that a preview is an actual rendered PNG, not a text placeholder. */
export function validateRenderedPng(absolutePath, label, errors) {
  if (!existsSync(absolutePath) || !statSync(absolutePath).isFile()) {
    errors.push(`${label} is required and must be a non-empty PNG file`);
    return;
  }
  if (statSync(absolutePath).size === 0) {
    errors.push(`${label} is required and must be a non-empty PNG file`);
    return;
  }
  try {
    const image = decodePng(readFileSync(absolutePath));
    if (image.width < 64 || image.height < 64) {
      errors.push(
        `${label} must be a rendered UI PNG of at least 64x64 pixels; got ${image.width}x${image.height}`,
      );
    }
  } catch (error) {
    errors.push(
      `${label} must be a real rendered PNG, not a text placeholder: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

const UNITY_SOURCE_EXTENSIONS = new Set([".cs", ".uxml", ".uss", ".shader", ".hlsl", ".cginc"]);

function collectTreeSourceText(dir, extensions, chunks) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (
        ["node_modules", "dist", "Library", "Temp", "obj", "Builds", "Build"].includes(entry.name)
      ) {
        continue;
      }
      collectTreeSourceText(full, extensions, chunks);
    } else if (entry.isFile() && extensions.has(extname(entry.name).toLowerCase())) {
      const extension = extname(entry.name).toLowerCase();
      chunks.push(stripSourceComments(readFileSync(full, "utf8"), extension));
    }
  }
}

export function collectUiSourceText(projectRoot) {
  const chunks = [];
  if (detectProjectPlatform(projectRoot) === "unity") {
    collectTreeSourceText(join(projectRoot, "Assets"), UNITY_SOURCE_EXTENSIONS, chunks);
    return chunks.join("\n");
  }
  const indexHtml = join(projectRoot, "index.html");
  if (existsSync(indexHtml)) {
    chunks.push(stripSourceComments(readFileSync(indexHtml, "utf8"), ".html"));
  }
  collectTreeSourceText(join(projectRoot, "src"), SOURCE_EXTENSIONS, chunks);
  return chunks.join("\n");
}

export function checkUiContract(options = {}) {
  const projectRoot = resolve(options.projectRoot ?? ".");
  const manifestPath = resolve(
    options.manifestPath ?? join(projectRoot, "GameDesign/asset-manifest.json"),
  );
  const stylePath = resolve(options.stylePath ?? join(projectRoot, "GameDesign/style-bible.json"));
  const platform = detectProjectPlatform(projectRoot);
  const manifest = loadManifest(manifestPath);
  const style = JSON.parse(readFileSync(stylePath, "utf8"));
  const errors = validateManifest(manifest, { projectRoot, style });
  errors.push(...validateUiContract(style, manifest));
  const assets = Array.isArray(manifest.assets) ? manifest.assets : [];
  const contract = style.uiContract ?? {};
  const fontAsset = assets.find((asset) => asset?.id === contract.fontAsset);
  const iconAssets = assets.filter(
    (asset) =>
      asset?.source?.type === "downloaded" && (asset.kind === "icon" || asset.kind === "ui"),
  );
  const sourceText = collectUiSourceText(projectRoot);
  const fontFaceMatches = [...sourceText.matchAll(/@font-face\s*\{([^}]*)\}/gi)];
  const fontFaceBlocks = fontFaceMatches.map((match) => match[1] ?? "");
  const outsideFontFaces = sourceText.replace(/@font-face\s*\{[^}]*\}/gi, "");
  const declaredFamilies = [];

  if (platform === "unity") {
    if (fontAsset?.path) {
      const fontFile = basename(fontAsset.path);
      if (!sourceText.includes(fontFile) && !sourceText.includes(String(fontAsset.id))) {
        errors.push(
          `downloaded font ${fontFile} is not referenced in Unity source (Assets/**/*.cs|uss|uxml); reference the font asset in a stylesheet or script`,
        );
      }
    }
    if (iconAssets.length > 0) {
      const usedIcon = iconAssets.some(
        (asset) =>
          asset?.path &&
          (sourceText.includes(basename(asset.path)) || sourceText.includes(String(asset.id))),
      );
      if (!usedIcon) {
        errors.push(
          "downloaded icon/UI asset is not referenced in Unity source (Assets/**/*.cs|uss|uxml)",
        );
      }
    }
  } else {
    if (fontAsset?.path) {
      const fontFile = basename(fontAsset.path);
      const matchingFaces = fontFaceBlocks.filter((block) => block.includes(fontFile));
      if (!sourceText.includes(fontFile) || matchingFaces.length === 0) {
        errors.push(
          `downloaded font ${fontFile} is not referenced in an @font-face rule in src/index.html; declare @font-face and use it in UI CSS`,
        );
      }
      for (const block of matchingFaces) {
        const family = /font-family\s*:\s*(['"]?)([^;'"}]+)\1/i.exec(block)?.[2]?.trim();
        if (!family) {
          errors.push(`@font-face for downloaded font ${fontFile} must declare font-family`);
        } else if (!declaredFamilies.includes(family)) {
          declaredFamilies.push(family);
        }
      }
    }
    if (fontFaceBlocks.length === 0) {
      errors.push("UI usage requires an @font-face declaration for the downloaded font");
    }
    const familyUsedOutside = declaredFamilies.some((family) => {
      const escaped = family.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`font-family\\s*:[^;{}]*${escaped}`, "i").test(outsideFontFaces);
    });
    if (declaredFamilies.length > 0 && !familyUsedOutside) {
      errors.push(
        `downloaded font family "${declaredFamilies[0]}" is not used by a font-family rule outside @font-face`,
      );
    }
    if (!/font-family\s*:/i.test(outsideFontFaces)) {
      errors.push("UI usage requires explicit font-family rules using the downloaded font");
    }
    if (iconAssets.length > 0) {
      const usedIcon = iconAssets.some(
        (asset) => asset?.path && sourceText.includes(basename(asset.path)),
      );
      if (!usedIcon) {
        errors.push(
          "downloaded icon/UI asset is not referenced in src/index.html; use real downloaded icons/panels instead of emoji or improvised shapes",
        );
      }
    }
  }
  for (const role of PALETTE_ROLES) {
    const color = contract.paletteRoles?.[role];
    if (
      typeof color === "string" &&
      color.length > 0 &&
      !sourceText.toLowerCase().includes(color.toLowerCase())
    ) {
      errors.push(
        `style.uiContract.paletteRoles.${role} ${color} is not used in src/ or index.html; apply the declared palette roles in UI CSS/DOM`,
      );
    }
  }
  if (style.assetPolicy?.requireUiPreviews !== false) {
    for (const preview of UI_PREVIEW_FILES) {
      validateRenderedPng(join(projectRoot, preview), `${preview} UI preview screenshot`, errors);
    }
    if (platform === "web") {
      errors.push(...validateCapturesSidecar(projectRoot, UI_PREVIEW_FILES));
    }
  }
  return {
    ok: errors.length === 0,
    errors,
    stats: {
      fontAsset: contract.fontAsset ?? null,
      references: Array.isArray(contract.references) ? contract.references.length : 0,
      iconAssets: iconAssets.length,
    },
  };
}

export function runCheckUi(argv) {
  const args = parseArgs(argv);
  if (!args.project) throw new Error("--project is required");
  const result = checkUiContract({
    projectRoot: resolve(args.project),
    manifestPath: args.manifest ? resolve(args.manifest) : undefined,
    stylePath: args.style ? resolve(args.style) : undefined,
  });
  if (!result.ok) {
    for (const error of result.errors) console.error(`ERROR: ${error}`);
    return result;
  }
  console.log(
    `OK: UI contract verified (font ${result.stats.fontAsset}, ${result.stats.references} references, ${result.stats.iconAssets} icon/UI assets)`,
  );
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = runCheckUi(process.argv.slice(2)).ok ? 0 : 1;
  } catch (error) {
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
