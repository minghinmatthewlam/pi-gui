#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadManifest, resolveInsideProject } from "./asset-manifest.mjs";

function nonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function validReference(reference) {
  return (
    reference &&
    typeof reference === "object" &&
    !Array.isArray(reference) &&
    ["source", "title", "takeaway"].every((key) => nonEmpty(reference[key]))
  );
}

function normalize(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase();
}

/** Objective WAV features used to catch mismatched sound families and harsh/noisy outliers. */
export function analyzeAudioBuffer(buffer) {
  let channels = 0;
  let sampleRate = 0;
  let bits = 0;
  let dataOffset = -1;
  let dataSize = 0;
  for (let offset = 12; offset + 8 <= buffer.length;) {
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (id === "fmt ") {
      channels = buffer.readUInt16LE(offset + 8 + 2);
      sampleRate = buffer.readUInt32LE(offset + 8 + 4);
      bits = buffer.readUInt16LE(offset + 8 + 14);
    } else if (id === "data") {
      dataOffset = offset + 8;
      dataSize = Math.min(size, buffer.length - dataOffset);
      break;
    }
    offset += 8 + size + (size % 2);
  }
  if (dataOffset < 0 || channels < 1 || sampleRate < 1 || bits !== 16 || dataSize < 2) {
    throw new Error("audio must contain 16-bit PCM WAV data");
  }
  const frames = Math.floor(dataSize / (2 * channels));
  const samples = new Float64Array(frames);
  let peak = 0;
  let squareSum = 0;
  let crossings = 0;
  let previous = 0;
  for (let frame = 0; frame < frames; frame += 1) {
    let sum = 0;
    for (let channel = 0; channel < channels; channel += 1) {
      const offset = dataOffset + (frame * channels + channel) * 2;
      sum += buffer.readInt16LE(offset) / 32768;
    }
    const sample = sum / channels;
    samples[frame] = sample;
    peak = Math.max(peak, Math.abs(sample));
    squareSum += sample * sample;
    if (frame > 0 && ((previous <= 0 && sample > 0) || (previous >= 0 && sample < 0))) {
      crossings += 1;
    }
    previous = sample;
  }
  const rms = Math.sqrt(squareSum / Math.max(1, frames));
  const zeroCrossingRate = crossings / Math.max(1, frames - 1);

  const windowSize = Math.min(1024, frames);
  const start = Math.max(0, Math.floor((frames - windowSize) / 2));
  const magnitudes = [];
  let weightedFrequency = 0;
  let magnitudeSum = 0;
  let logSum = 0;
  const maxBin = Math.max(1, Math.min(256, Math.floor(windowSize / 2)));
  for (let bin = 1; bin <= maxBin; bin += 1) {
    let real = 0;
    let imaginary = 0;
    for (let i = 0; i < windowSize; i += 1) {
      const window = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / Math.max(1, windowSize - 1));
      const value = samples[start + i] * window;
      const angle = (2 * Math.PI * bin * i) / windowSize;
      real += value * Math.cos(angle);
      imaginary -= value * Math.sin(angle);
    }
    const magnitude = Math.sqrt(real * real + imaginary * imaginary) + 1e-12;
    magnitudes.push(magnitude);
    const frequency = (bin * sampleRate) / windowSize;
    weightedFrequency += frequency * magnitude;
    magnitudeSum += magnitude;
    logSum += Math.log(magnitude);
  }
  const centroidHz = magnitudeSum > 0 ? weightedFrequency / magnitudeSum : 0;
  const brightness = Math.min(1, Math.max(0, centroidHz / (sampleRate / 2)));
  const arithmeticMean = magnitudeSum / Math.max(1, magnitudes.length);
  const geometricMean = Math.exp(logSum / Math.max(1, magnitudes.length));
  const noise = Math.min(1, Math.max(0, geometricMean / Math.max(1e-12, arithmeticMean)));
  return {
    seconds: frames / sampleRate,
    channels,
    sampleRate,
    peak,
    rms,
    rmsDb: 20 * Math.log10(Math.max(1e-6, rms)),
    brightness: Number(brightness.toFixed(4)),
    noise: Number(noise.toFixed(4)),
    zeroCrossingRate: Number(zeroCrossingRate.toFixed(4)),
  };
}

export function analyzeWavFile(filePath) {
  return analyzeAudioBuffer(readFileSync(filePath));
}

export function validateAudioContract(style, manifest, contracts, projectRoot = ".") {
  const workspaceRoot = resolve(projectRoot);
  const errors = [];
  const stats = { audioAssets: 0, cues: 0, brightnessSpread: 0, features: {} };
  const contract = style?.audioContract;
  if (!contract || typeof contract !== "object" || Array.isArray(contract)) {
    return {
      ok: false,
      errors: [
        "style.audioContract is required (direction, family, texture, instrumentation, forbidden, references, requiredRoles, brightnessRange, maxBrightnessSpread)",
      ],
      stats,
    };
  }
  for (const key of ["direction", "family", "mood"]) {
    if (!nonEmpty(contract[key])) errors.push(`style.audioContract.${key} is required`);
  }
  for (const key of ["texture", "instrumentation"]) {
    if (
      !Array.isArray(contract[key]) ||
      contract[key].length < 2 ||
      contract[key].some((item) => !nonEmpty(item))
    ) {
      errors.push(`style.audioContract.${key} must list at least 2 non-empty descriptors`);
    }
  }
  if (
    !Array.isArray(contract.forbidden) ||
    contract.forbidden.length === 0 ||
    contract.forbidden.some((item) => !nonEmpty(item))
  ) {
    errors.push("style.audioContract.forbidden must list at least one forbidden sound trait");
  }
  const references = Array.isArray(contract.references) ? contract.references : [];
  if (references.length < 2 || references.some((reference) => !validReference(reference))) {
    errors.push(
      "style.audioContract.references needs at least 2 structured { source, title, takeaway } sound references",
    );
  }
  const requiredRoles = Array.isArray(contract.requiredRoles)
    ? contract.requiredRoles.filter(nonEmpty)
    : [];
  if (
    requiredRoles.length < 2 ||
    new Set(requiredRoles.map(normalize)).size !== requiredRoles.length
  ) {
    errors.push("style.audioContract.requiredRoles must list at least 2 unique cue roles");
  }
  const brightnessRange = contract.brightnessRange;
  const rangeOk =
    Array.isArray(brightnessRange) &&
    brightnessRange.length === 2 &&
    brightnessRange.every((value) => typeof value === "number" && Number.isFinite(value)) &&
    brightnessRange[0] >= 0 &&
    brightnessRange[1] <= 1 &&
    brightnessRange[0] < brightnessRange[1];
  if (!rangeOk) {
    errors.push("style.audioContract.brightnessRange must be [min, max] within 0..1");
  }
  if (
    typeof contract.maxBrightnessSpread !== "number" ||
    !(contract.maxBrightnessSpread > 0) ||
    contract.maxBrightnessSpread > 1
  ) {
    errors.push("style.audioContract.maxBrightnessSpread must be within (0, 1]");
  }
  if (
    contract.maxNoiseSpread !== undefined &&
    (typeof contract.maxNoiseSpread !== "number" ||
      !(contract.maxNoiseSpread > 0) ||
      contract.maxNoiseSpread > 1)
  ) {
    errors.push("style.audioContract.maxNoiseSpread must be within (0, 1]");
  }

  const family = normalize(contract.family);
  const textures = new Set((contract.texture ?? []).map(normalize));
  const roles = new Set(requiredRoles.map(normalize));
  const forbiddenTokens = (contract.forbidden ?? []).map(normalize).filter(Boolean);
  const assets = Array.isArray(manifest?.assets) ? manifest.assets : [];
  const audioAssets = assets.filter((asset) => asset?.kind === "audio");
  if (audioAssets.length === 0) {
    errors.push("asset-manifest.json must contain at least one audio asset for the audio contract");
  }
  const featuresById = new Map();
  const brightnessValues = [];
  const noiseValues = [];
  for (const asset of audioAssets) {
    const label = asset?.id ?? "(audio)";
    stats.audioAssets += 1;
    if (asset?.source?.placeholder === true) {
      errors.push(`${label}: placeholder audio cannot satisfy the audio contract`);
    }
    const profile = asset?.audioProfile;
    if (!profile || typeof profile !== "object" || Array.isArray(profile)) {
      errors.push(`${label}: audioProfile is required ({ family, timbre, role, intent, loop })`);
      continue;
    }
    if (!nonEmpty(profile.family) || normalize(profile.family) !== family) {
      errors.push(
        `${label}: audioProfile.family must match style.audioContract.family "${contract.family}" (got ${JSON.stringify(profile.family)})`,
      );
    }
    if (!nonEmpty(profile.timbre) || !textures.has(normalize(profile.timbre))) {
      errors.push(
        `${label}: audioProfile.timbre must be one of audioContract.texture [${(contract.texture ?? []).join(", ")}] (got ${JSON.stringify(profile.timbre)})`,
      );
    }
    if (!nonEmpty(profile.role) || !roles.has(normalize(profile.role))) {
      errors.push(
        `${label}: audioProfile.role must be one of audioContract.requiredRoles [${requiredRoles.join(", ")}] (got ${JSON.stringify(profile.role)})`,
      );
    }
    if (!nonEmpty(profile.intent)) {
      errors.push(`${label}: audioProfile.intent must explain the sound's musical/functional role`);
    }
    if (typeof profile.loop !== "boolean") {
      errors.push(`${label}: audioProfile.loop must be a boolean`);
    }
    const descriptor = [
      asset.path,
      asset.title,
      asset.source?.title,
      profile.intent,
      profile.timbre,
      profile.family,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    for (const token of forbiddenTokens) {
      if (descriptor.includes(token)) {
        errors.push(`${label}: sound metadata mentions forbidden trait "${token}"`);
      }
    }
    try {
      const absolute = resolveInsideProject(workspaceRoot, asset.path);
      const features = analyzeWavFile(absolute);
      featuresById.set(asset.id, features);
      stats.features[asset.id] = features;
      brightnessValues.push(features.brightness);
      noiseValues.push(features.noise);
      if (rangeOk) {
        if (features.brightness < brightnessRange[0] || features.brightness > brightnessRange[1]) {
          errors.push(
            `${label}: measured brightness ${features.brightness} is outside audioContract.brightnessRange [${brightnessRange[0]}, ${brightnessRange[1]}]`,
          );
        }
      }
    } catch (error) {
      errors.push(`${label}: cannot analyze audio: ${error.message}`);
    }
  }
  if (brightnessValues.length > 0) {
    const spread = Math.max(...brightnessValues) - Math.min(...brightnessValues);
    stats.brightnessSpread = Number(spread.toFixed(4));
    if (
      typeof contract.maxBrightnessSpread === "number" &&
      spread > contract.maxBrightnessSpread + 1e-9
    ) {
      errors.push(
        `audio assets mix incompatible timbres: brightness spread ${stats.brightnessSpread} exceeds maxBrightnessSpread ${contract.maxBrightnessSpread}`,
      );
    }
  }
  if (noiseValues.length > 0 && typeof contract.maxNoiseSpread === "number") {
    const spread = Math.max(...noiseValues) - Math.min(...noiseValues);
    if (spread > contract.maxNoiseSpread + 1e-9) {
      errors.push(
        `audio assets mix tonal and noisy textures: noise spread ${spread.toFixed(4)} exceeds maxNoiseSpread ${contract.maxNoiseSpread}`,
      );
    }
  }

  const cues = Array.isArray(contracts?.audio?.cues) ? contracts.audio.cues : [];
  stats.cues = cues.length;
  if (cues.length === 0) errors.push("contracts.audio.cues must define cues for requiredRoles");
  const coveredRoles = new Set();
  const referencedAssets = new Set();
  for (const [index, cue] of cues.entries()) {
    const label = `contracts.audio.cues[${index}]`;
    if (!cue || typeof cue !== "object") {
      errors.push(`${label} must be an object`);
      continue;
    }
    if (!nonEmpty(cue.role) || !roles.has(normalize(cue.role))) {
      errors.push(
        `${label}.role must be one of audioContract.requiredRoles [${requiredRoles.join(", ")}]`,
      );
    } else {
      coveredRoles.add(normalize(cue.role));
    }
    const asset = audioAssets.find((item) => item?.id === cue.assetId);
    if (!asset) {
      errors.push(`${label}.assetId must reference an audio asset in asset-manifest.json`);
      continue;
    }
    referencedAssets.add(asset.id);
    if (
      nonEmpty(cue.role) &&
      nonEmpty(asset.audioProfile?.role) &&
      normalize(cue.role) !== normalize(asset.audioProfile.role)
    ) {
      errors.push(
        `${label}.role "${cue.role}" does not match asset ${asset.id} audioProfile.role "${asset.audioProfile.role}"`,
      );
    }
  }
  for (const role of requiredRoles) {
    if (!coveredRoles.has(normalize(role))) {
      errors.push(`contracts.audio.cues must cover required audio role "${role}"`);
    }
  }
  for (const asset of audioAssets) {
    if (asset?.id && !referencedAssets.has(asset.id)) {
      errors.push(`${asset.id}: audio asset is not referenced by any contract audio cue`);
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

export function runCheckAudioContract(argv) {
  const args = parseArgs(argv);
  if (!args.project) throw new Error("--project is required");
  const projectRoot = resolve(args.project);
  const manifestPath = resolve(
    args.manifest ?? resolve(projectRoot, "GameDesign/asset-manifest.json"),
  );
  const stylePath = resolve(args.style ?? resolve(projectRoot, "GameDesign/style-bible.json"));
  const contractsPath = resolve(
    args.contracts ?? resolve(projectRoot, "GameDesign/contracts.json"),
  );
  const style = JSON.parse(readFileSync(stylePath, "utf8"));
  const result = validateAudioContract(
    style,
    loadManifest(manifestPath),
    JSON.parse(readFileSync(contractsPath, "utf8")),
    projectRoot,
  );
  if (!result.ok) {
    for (const error of result.errors) console.error(`ERROR: ${error}`);
    return result;
  }
  console.log(
    `OK: audio contract verified (${result.stats.audioAssets} audio assets, ${result.stats.cues} cues, brightness spread ${result.stats.brightnessSpread})`,
  );
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = runCheckAudioContract(process.argv.slice(2)).ok ? 0 : 1;
  } catch (error) {
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
