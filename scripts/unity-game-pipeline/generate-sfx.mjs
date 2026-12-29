#!/usr/bin/env node
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadManifest, upsertAsset } from "./asset-manifest.mjs";

const SAMPLE_RATE = 44100;
const SFX = {
  collect: { seconds: 0.18, samples: Math.round(0.18 * SAMPLE_RATE) },
  hit: { seconds: 0.22, samples: Math.round(0.22 * SAMPLE_RATE) },
  win: { seconds: 0.5, samples: Math.round(0.5 * SAMPLE_RATE) },
  lose: { seconds: 0.45, samples: Math.round(0.45 * SAMPLE_RATE) },
  flip: { seconds: 0.12, samples: Math.round(0.12 * SAMPLE_RATE) },
  match: { seconds: 0.35, samples: Math.round(0.35 * SAMPLE_RATE) },
  mismatch: { seconds: 0.28, samples: Math.round(0.28 * SAMPLE_RATE) },
};

function envelope(t, seconds, attack = 0.006) {
  const attackGain = Math.min(1, t / attack);
  const decay = Math.pow(Math.max(0, 1 - t / seconds), 1.5);
  return attackGain * decay;
}

function rawSamples(name) {
  const spec = SFX[name];
  if (!spec) throw new Error(`unknown SFX: ${name}`);
  const out = new Float64Array(spec.samples);
  let phase = 0;
  let seed =
    name === "hit"
      ? 0x1234567
      : name === "win"
        ? 0x2468ace
        : name === "mismatch"
          ? 0x7654321
          : 0x13579bd;
  const notes = [523.25, 659.25, 783.99];
  for (let i = 0; i < spec.samples; i += 1) {
    const t = i / SAMPLE_RATE;
    const u = i / spec.samples;
    let value = 0;
    if (name === "collect") {
      const freq = 660 + 660 * u;
      phase += (2 * Math.PI * freq) / SAMPLE_RATE;
      value = Math.sin(phase) * 0.36 * envelope(t, spec.seconds);
    } else if (name === "hit") {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const noise = (seed / 0x100000000) * 2 - 1;
      phase += (2 * Math.PI * 110) / SAMPLE_RATE;
      value = (Math.sin(phase) * 0.42 + noise * 0.2) * Math.exp(-t * 17) * Math.min(1, t / 0.004);
    } else if (name === "win") {
      const noteIndex = Math.min(2, Math.floor(i / (spec.samples / 3)));
      const noteStart = (noteIndex * spec.samples) / 3;
      const localT = (i - noteStart) / SAMPLE_RATE;
      phase += (2 * Math.PI * notes[noteIndex]) / SAMPLE_RATE;
      value = Math.sin(phase) * 0.34 * envelope(localT, spec.seconds / 3);
    } else if (name === "flip") {
      const freq = 560 + 420 * u;
      phase += (2 * Math.PI * freq) / SAMPLE_RATE;
      value = Math.sin(phase) * 0.3 * envelope(t, spec.seconds, 0.004);
    } else if (name === "match") {
      const noteIndex = u < 0.5 ? 0 : 1;
      const localT = u < 0.5 ? t : t - spec.seconds / 2;
      phase += (2 * Math.PI * (noteIndex === 0 ? 523.25 : 783.99)) / SAMPLE_RATE;
      value =
        (Math.sin(phase) + Math.sin(phase * 1.5) * 0.35) *
        0.3 *
        envelope(localT, spec.seconds / 2, 0.006);
    } else if (name === "mismatch") {
      const freq = 330 - 150 * u;
      phase += (2 * Math.PI * freq) / SAMPLE_RATE;
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const noise = (seed / 0x100000000) * 2 - 1;
      value = (Math.sin(phase) * 0.34 + noise * 0.08) * envelope(t, spec.seconds, 0.005);
    } else {
      const freq = 392 - 196 * u;
      phase += (2 * Math.PI * freq) / SAMPLE_RATE;
      value = Math.sin(phase) * 0.36 * envelope(t, spec.seconds, 0.01);
    }
    out[i] = value;
  }
  let peak = 0;
  for (const sample of out) peak = Math.max(peak, Math.abs(sample));
  const scale = peak > 0.85 ? 0.85 / peak : 1;
  for (let i = 0; i < out.length; i += 1) out[i] *= scale;
  return out;
}

export function synthesizeSfx(name) {
  const spec = SFX[name];
  if (!spec) throw new Error(`unknown SFX: ${name}`);
  const samples = rawSamples(name);
  const dataSize = spec.samples * 2;
  const wav = Buffer.alloc(44 + dataSize);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(36 + dataSize, 4);
  wav.write("WAVE", 8, "ascii");
  wav.write("fmt ", 12, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(SAMPLE_RATE, 24);
  wav.writeUInt32LE(SAMPLE_RATE * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < spec.samples; i += 1) {
    const value = Math.max(-1, Math.min(1, samples[i]));
    wav.writeInt16LE(Math.round(value * 32767), 44 + i * 2);
  }
  return wav;
}

function insideProject(projectRoot, target, label) {
  const root = resolve(projectRoot);
  const abs = resolve(root, target);
  const rel = relative(root, abs);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`${label} escapes project root`);
  }
  return abs;
}

export function writeSfx({ outDir, manifestPath, projectRoot }) {
  if (!projectRoot) throw new Error("projectRoot is required");
  const root = resolve(projectRoot);
  const dir = insideProject(root, outDir, "outDir");
  mkdirSync(dir, { recursive: true });
  let manifest;
  if (existsSync(manifestPath)) manifest = loadManifest(manifestPath);
  else {
    mkdirSync(dirname(resolve(manifestPath)), { recursive: true });
    manifest = { version: 1, assets: [] };
  }
  const entries = [];
  for (const name of Object.keys(SFX)) {
    const wav = synthesizeSfx(name);
    const filePath = insideProject(root, `${relative(root, dir)}/${name}.wav`, "sfx file");
    writeFileSync(filePath, wav);
    const entry = {
      id: `audio/${name}`,
      kind: "audio",
      path: relative(root, filePath).replaceAll("\\", "/"),
      sha256: createHash("sha256").update(wav).digest("hex"),
      bytes: wav.length,
      source: {
        type: "generated",
        provider: "procedural-sfx",
        url: null,
        placeholder: true,
      },
      license: { spdx: "Project-Internal", author: "PIGUI game pipeline", attribution: "" },
      generator: {
        tool: "procedural-sfx",
        version: "1",
        script: "Tools/GamePipeline/generate-sfx.mjs",
      },
      seconds: SFX[name].seconds,
    };
    upsertAsset(manifest, entry);
    entries.push(entry);
  }
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return entries;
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
    for (const key of ["out", "manifest"]) if (!args[key]) throw new Error(`--${key} is required`);
    const projectRoot = resolve(args.project ?? process.cwd());
    const entries = writeSfx({
      outDir: resolve(args.out),
      manifestPath: resolve(args.manifest),
      projectRoot,
    });
    console.log(
      `OK: wrote ${entries.length} placeholder SFX files (replace before production; not final assets)`,
    );
  } catch (error) {
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
