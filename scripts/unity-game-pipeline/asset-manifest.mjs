import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

export const ASSET_KINDS = new Set([
  "model",
  "material",
  "texture",
  "hdri",
  "sprite",
  "audio",
  "particle",
  "pack",
  "font",
  "icon",
  "ui",
]);

export const DOWNLOAD_LICENSES = [
  "CC0-1.0",
  "CC-BY-4.0",
  "CC-BY-3.0",
  "OFL-1.1",
  "MIT",
  "ISC",
  "Apache-2.0",
];

export function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

export function readWavInfo(filePath) {
  const buffer = readFileSync(filePath);
  if (
    buffer.length < 44 ||
    buffer.toString("ascii", 0, 4) !== "RIFF" ||
    buffer.toString("ascii", 8, 12) !== "WAVE"
  ) {
    throw new Error("not a RIFF/WAVE file");
  }
  const channels = buffer.readUInt16LE(22);
  const sampleRate = buffer.readUInt32LE(24);
  let bits = 16;
  let dataOffset = -1;
  let dataSize = 0;
  for (let offset = 12; offset + 8 <= buffer.length;) {
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (id === "fmt ") bits = buffer.readUInt16LE(offset + 8 + 14);
    if (id === "data") {
      dataOffset = offset + 8;
      dataSize = Math.min(size, buffer.length - dataOffset);
      break;
    }
    offset += 8 + size + (size % 2);
  }
  if (dataOffset < 0 || channels < 1 || sampleRate < 1 || bits !== 16 || dataSize < 2) {
    throw new Error("WAV must contain 16-bit PCM data");
  }
  const frames = Math.floor(dataSize / (2 * channels));
  let peak = 0;
  for (let offset = dataOffset; offset + 1 < dataOffset + dataSize; offset += 2) {
    peak = Math.max(peak, Math.abs(buffer.readInt16LE(offset)) / 32768);
  }
  return { seconds: frames / sampleRate, peak, channels, sampleRate };
}

export function loadManifest(filePath) {
  const parsed = JSON.parse(readFileSync(filePath, "utf8"));
  if (
    !parsed ||
    typeof parsed !== "object" ||
    parsed.version !== 1 ||
    !Array.isArray(parsed.assets)
  ) {
    throw new Error(`${filePath}: expected { "version": 1, "assets": [] }`);
  }
  return parsed;
}

export function validateStyle(style) {
  const errors = [];
  if (!style || typeof style !== "object") return ["style bible must be an object"];
  if (style.version !== 1) errors.push("style.version must be 1");
  if (!Array.isArray(style.palette) || style.palette.length === 0) {
    errors.push("style.palette must be a non-empty array");
  } else {
    for (const color of style.palette) {
      if (typeof color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(color)) {
        errors.push(`style palette color must be #RRGGBB, got ${JSON.stringify(color)}`);
      }
    }
  }
  const camera = style.camera;
  if (!camera || typeof camera !== "object") {
    errors.push("style.camera is required");
  } else {
    for (const key of ["position", "lookAt"]) {
      const value = camera[key];
      if (
        !Array.isArray(value) ||
        value.length !== 3 ||
        !value.every((n) => typeof n === "number" && Number.isFinite(n))
      ) {
        errors.push(`style.camera.${key} must be three finite numbers`);
      }
    }
    if (typeof camera.fov !== "number" || camera.fov <= 0 || camera.fov >= 180) {
      errors.push("style.camera.fov must be between 0 and 180");
    }
  }
  const budgets = style.budgets;
  if (!budgets || typeof budgets !== "object") {
    errors.push("style.budgets is required");
  } else {
    for (const key of ["modelTriangles", "textureSize", "spriteSize", "sfxSeconds"]) {
      if (typeof budgets[key] !== "number" || budgets[key] <= 0) {
        errors.push(`style.budgets.${key} must be > 0`);
      }
    }
  }
  if (!Array.isArray(style.licenseAllowlist) || style.licenseAllowlist.length === 0) {
    errors.push("style.licenseAllowlist must be non-empty");
  }
  return errors;
}

export function resolveInsideProject(projectRoot, relPath) {
  if (typeof relPath !== "string" || !relPath.trim()) throw new Error("path is required");
  if (
    isAbsolute(relPath) ||
    /^[A-Za-z]:/.test(relPath) ||
    relPath.startsWith("/") ||
    relPath.startsWith("\\")
  ) {
    throw new Error(`path must be relative to the project: ${relPath}`);
  }
  const root = realpathSync(resolve(projectRoot));
  const candidate = resolve(root, relPath);
  const beforeReal = relative(root, candidate);
  if (!beforeReal || beforeReal.startsWith("..") || isAbsolute(beforeReal)) {
    throw new Error(`path escapes project root: ${relPath}`);
  }
  const real = realpathSync(candidate);
  const relReal = relative(root, real);
  if (!relReal || relReal.startsWith("..") || isAbsolute(relReal)) {
    throw new Error(`path resolves outside project root: ${relPath}`);
  }
  return real;
}

function validateEntry(entry, context) {
  const errors = [];
  const styleAllowlist = context.style?.licenseAllowlist ?? DOWNLOAD_LICENSES;
  if (!entry || typeof entry !== "object" || Array.isArray(entry))
    return ["asset entry must be an object"];
  const label = typeof entry.id === "string" && entry.id ? entry.id : "(missing id)";
  if (typeof entry.id !== "string" || !entry.id.trim()) errors.push("asset id is required");
  if (!ASSET_KINDS.has(entry.kind))
    errors.push(`${label}: unknown kind ${JSON.stringify(entry.kind)}`);
  if (typeof entry.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
    errors.push(`${label}: sha256 must be 64 lowercase hex characters`);
  }
  if (!Number.isInteger(entry.bytes) || entry.bytes <= 0)
    errors.push(`${label}: bytes must be a positive integer`);

  let resolved;
  try {
    resolved = resolveInsideProject(context.projectRoot, entry.path);
    if (!statSync(resolved).isFile()) errors.push(`${label}: path is not a file: ${entry.path}`);
  } catch (error) {
    errors.push(`${label}: ${error.message}`);
  }
  if (resolved) {
    try {
      if (statSync(resolved).size <= 0) errors.push(`${label}: file is empty`);
      if (entry.bytes !== statSync(resolved).size) errors.push(`${label}: bytes mismatch`);
      if (entry.sha256 !== sha256File(resolved)) errors.push(`${label}: sha256 mismatch`);
    } catch (error) {
      errors.push(`${label}: cannot hash file: ${error.message}`);
    }
  }

  const budgets = context.style?.budgets;
  if (entry.kind === "model") {
    if (!Number.isInteger(entry.triangles) || entry.triangles < 1) {
      errors.push(`${label}: model requires positive triangles`);
    } else if (budgets?.modelTriangles && entry.triangles > budgets.modelTriangles) {
      errors.push(
        `${label}: triangles ${entry.triangles} exceeds budget ${budgets.modelTriangles}`,
      );
    }
  }
  if (entry.kind === "sprite" || entry.kind === "icon") {
    if (
      !Number.isInteger(entry.width) ||
      !Number.isInteger(entry.height) ||
      entry.width < 1 ||
      entry.height < 1
    ) {
      errors.push(`${label}: ${entry.kind} requires positive width and height`);
    } else if (budgets?.spriteSize && Math.max(entry.width, entry.height) > budgets.spriteSize) {
      errors.push(
        `${label}: ${entry.kind} ${entry.width}x${entry.height} exceeds budget ${budgets.spriteSize}`,
      );
    }
  }
  if (
    (entry.kind === "texture" || entry.kind === "material" || entry.kind === "hdri") &&
    (entry.width !== undefined || entry.height !== undefined)
  ) {
    if (!Number.isInteger(entry.width) || !Number.isInteger(entry.height)) {
      errors.push(`${label}: image dimensions must be integers`);
    } else if (budgets?.textureSize && Math.max(entry.width, entry.height) > budgets.textureSize) {
      errors.push(
        `${label}: texture ${entry.width}x${entry.height} exceeds budget ${budgets.textureSize}`,
      );
    }
  }
  if (entry.kind === "audio" && resolved) {
    if (typeof entry.seconds !== "number" || !(entry.seconds > 0)) {
      errors.push(`${label}: audio requires positive seconds`);
    }
    try {
      const wav = readWavInfo(resolved);
      if (Math.abs(wav.seconds - entry.seconds) > 0.02) {
        errors.push(
          `${label}: seconds ${entry.seconds} does not match WAV ${wav.seconds.toFixed(3)}`,
        );
      }
      const maxSeconds = budgets?.sfxSeconds ?? 2;
      if (wav.seconds > maxSeconds)
        errors.push(`${label}: audio ${wav.seconds.toFixed(3)}s exceeds budget ${maxSeconds}s`);
      const maxPeak = budgets?.audioPeak ?? 0.98;
      if (wav.peak < 0.01) errors.push(`${label}: audio is silent (peak ${wav.peak.toFixed(3)})`);
      if (wav.peak > maxPeak)
        errors.push(`${label}: audio peak ${wav.peak.toFixed(3)} exceeds budget ${maxPeak}`);
    } catch (error) {
      errors.push(`${label}: invalid WAV: ${error.message}`);
    }
  }

  const source = entry.source;
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    errors.push(`${label}: source is required`);
  } else if (source.type !== "downloaded" && source.type !== "generated") {
    errors.push(`${label}: source.type must be downloaded or generated`);
  } else if (typeof source.provider !== "string" || !source.provider.trim()) {
    errors.push(`${label}: source.provider is required`);
  }

  const license = entry.license;
  if (!license || typeof license !== "object" || Array.isArray(license)) {
    errors.push(`${label}: license is required`);
  } else {
    if (typeof license.spdx !== "string" || !license.spdx.trim()) {
      errors.push(`${label}: license.spdx is required`);
    } else if (source?.type === "downloaded" && !styleAllowlist.includes(license.spdx)) {
      errors.push(`${label}: license ${license.spdx} is not allowed`);
    }
    if (source?.type === "downloaded") {
      if (typeof license.author !== "string" || !license.author.trim()) {
        errors.push(`${label}: downloaded asset requires license.author`);
      }
      if (
        license.spdx !== "CC0-1.0" &&
        (typeof license.attribution !== "string" || !license.attribution.trim())
      ) {
        errors.push(`${label}: ${license.spdx} requires license.attribution`);
      }
      if (typeof source?.url !== "string") {
        errors.push(`${label}: downloaded asset requires source.url`);
      } else {
        try {
          const url = new URL(source.url);
          if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("protocol");
        } catch {
          errors.push(`${label}: source.url must be http(s)`);
        }
      }
    }
    if (source?.type === "generated") {
      if (source.placeholder !== undefined && typeof source.placeholder !== "boolean") {
        errors.push(`${label}: source.placeholder must be a boolean`);
      }
      const generator = entry.generator;
      if (
        !generator ||
        typeof generator !== "object" ||
        typeof generator.tool !== "string" ||
        !generator.tool.trim() ||
        typeof generator.version !== "string" ||
        !generator.version.trim()
      ) {
        errors.push(`${label}: generated asset requires generator.tool and generator.version`);
      }
    }
  }

  if (entry.preview !== undefined) {
    try {
      const p = resolveInsideProject(context.projectRoot, entry.preview);
      if (statSync(p).size <= 0) errors.push(`${label}: preview is empty`);
    } catch (error) {
      errors.push(`${label}: preview ${error.message}`);
    }
  } else if (source?.type === "generated" && entry.kind === "model") {
    errors.push(`${label}: generated model requires a preview`);
  }
  return errors;
}

export function validateManifest(manifest, context) {
  const errors = [];
  if (
    !manifest ||
    typeof manifest !== "object" ||
    manifest.version !== 1 ||
    !Array.isArray(manifest.assets)
  ) {
    return ['manifest must be { "version": 1, "assets": [] }'];
  }
  if (!context?.projectRoot) errors.push("projectRoot is required");
  if (context?.style) errors.push(...validateStyle(context.style).map((e) => `style: ${e}`));
  const seen = new Set();
  for (const entry of manifest.assets) {
    if (entry && typeof entry.id === "string") {
      if (seen.has(entry.id)) errors.push(`duplicate asset id: ${entry.id}`);
      seen.add(entry.id);
    }
    errors.push(...validateEntry(entry, context));
  }
  return errors;
}

export function upsertAsset(manifest, entry) {
  if (!manifest || manifest.version !== 1 || !Array.isArray(manifest.assets)) {
    throw new Error("invalid manifest");
  }
  if (!entry || typeof entry.id !== "string" || !entry.id.trim())
    throw new Error("asset entry needs id");
  const index = manifest.assets.findIndex((item) => item.id === entry.id);
  if (index >= 0) manifest.assets[index] = entry;
  else manifest.assets.push(entry);
  return manifest;
}
