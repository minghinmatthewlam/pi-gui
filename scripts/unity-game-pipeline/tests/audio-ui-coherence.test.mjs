import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { deflateSync } from "node:zlib";
import { synthesizeSfx } from "../generate-sfx.mjs";
import { encodePng } from "../generate-sprites.mjs";
import { analyzeAudioBuffer, validateAudioContract } from "../check-audio-contract.mjs";
import { decodePng } from "../check-visuals.mjs";
import { validateUiCoherence } from "../check-ui-coherence.mjs";

function makeWav({ sampleRate = 22050, seconds = 0.18, noise = false } = {}) {
  const frames = Math.floor(sampleRate * seconds);
  const data = Buffer.alloc(frames * 2);
  for (let i = 0; i < frames; i += 1) {
    const t = i / sampleRate;
    const sample = noise
      ? (Math.sin(i * 12.9898) * 43758.5453) % 1
      : Math.sin(2 * Math.PI * 440 * t) * 0.6;
    data.writeInt16LE(Math.max(-1, Math.min(1, sample)) * 28000, i * 2);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function audioFixture() {
  const root = mkdtempSync(join(tmpdir(), "pigui-audio-contract-"));
  mkdirSync(join(root, "public/assets/audio"), { recursive: true });
  const wav = synthesizeSfx("collect");
  writeFileSync(join(root, "public/assets/audio/pickup.wav"), wav);
  writeFileSync(join(root, "public/assets/audio/win.wav"), wav);
  const style = {
    audioContract: {
      direction: "soft analog lighthouse tension",
      family: "lighthouse-analog",
      mood: "lonely and tense",
      texture: ["soft", "analog"],
      instrumentation: ["muted synth", "wooden ticks"],
      forbidden: ["chiptune", "metal"],
      references: [
        { source: "Freesound", title: "Soft UI ticks", takeaway: "short dry ticks" },
        { source: "Kenney", title: "Interface Sounds", takeaway: "clean soft confirmations" },
      ],
      requiredRoles: ["pickup", "win"],
      brightnessRange: [0, 1],
      maxBrightnessSpread: 0.25,
      maxNoiseSpread: 0.35,
    },
  };
  const profile = {
    family: "lighthouse-analog",
    timbre: "soft",
    intent: "soft pickup confirmation for the lighthouse HUD",
    loop: false,
  };
  const manifest = {
    version: 1,
    assets: [
      {
        id: "audio/pickup",
        kind: "audio",
        path: "public/assets/audio/pickup.wav",
        source: { type: "downloaded", title: "Soft pickup", provider: "kenney" },
        audioProfile: { ...profile, role: "pickup" },
      },
      {
        id: "audio/win",
        kind: "audio",
        path: "public/assets/audio/win.wav",
        source: { type: "downloaded", title: "Soft win", provider: "kenney" },
        audioProfile: { ...profile, role: "win", intent: "warm soft win confirmation" },
      },
    ],
  };
  const contracts = {
    audio: {
      cues: [
        { id: "pickup", role: "pickup", assetId: "audio/pickup", bus: "sfx", intent: "pickup" },
        { id: "win", role: "win", assetId: "audio/win", bus: "sfx", intent: "win" },
      ],
    },
  };
  return { root, style, manifest, contracts };
}

test("audio contract accepts a coherent family and rejects mixed/mismatched sound sets", () => {
  const f = audioFixture();
  try {
    const result = validateAudioContract(f.style, f.manifest, f.contracts, f.root);
    assert.equal(result.ok, true, result.errors.join("\n"));

    const wrongFamily = structuredClone(f.manifest);
    wrongFamily.assets[1].audioProfile.family = "8-bit-arcade";
    const familyErrors = validateAudioContract(f.style, wrongFamily, f.contracts, f.root);
    assert.equal(familyErrors.ok, false);
    assert.match(familyErrors.errors.join("\n"), /audioProfile\.family must match/);

    const wrongTimbre = structuredClone(f.manifest);
    wrongTimbre.assets[1].audioProfile.timbre = "orchestral";
    const timbreErrors = validateAudioContract(f.style, wrongTimbre, f.contracts, f.root);
    assert.equal(timbreErrors.ok, false);
    assert.match(timbreErrors.errors.join("\n"), /audioProfile\.timbre must be one of/);

    const forbidden = structuredClone(f.manifest);
    forbidden.assets[1].audioProfile.intent = "retro chiptune blip";
    const forbiddenErrors = validateAudioContract(f.style, forbidden, f.contracts, f.root);
    assert.equal(forbiddenErrors.ok, false);
    assert.match(forbiddenErrors.errors.join("\n"), /forbidden trait "chiptune"/);

    const wrongRole = structuredClone(f.contracts);
    wrongRole.audio.cues[1].role = "pickup";
    const roleErrors = validateAudioContract(f.style, f.manifest, wrongRole, f.root);
    assert.equal(roleErrors.ok, false);
    assert.match(roleErrors.errors.join("\n"), /must cover required audio role "win"/);

    const unused = structuredClone(f.manifest);
    unused.assets.push({
      ...unused.assets[0],
      id: "audio/unused",
      path: "public/assets/audio/pickup.wav",
      audioProfile: { ...unused.assets[0].audioProfile, role: "pickup" },
    });
    const unusedErrors = validateAudioContract(f.style, unused, f.contracts, f.root);
    assert.equal(unusedErrors.ok, false);
    assert.match(unusedErrors.errors.join("\n"), /not referenced by any contract audio cue/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("audio contract rejects mixed brightness/noise outliers and out-of-range WAVs", () => {
  const f = audioFixture();
  try {
    const tone = analyzeAudioBuffer(makeWav({ noise: false }));
    const noisy = analyzeAudioBuffer(makeWav({ noise: true }));
    assert.ok(
      Math.abs(tone.brightness - noisy.brightness) > 0.05 ||
        Math.abs(tone.noise - noisy.noise) > 0.1,
      `fixture WAVs should differ objectively: ${JSON.stringify({ tone, noisy })}`,
    );
    writeFileSync(join(f.root, "public/assets/audio/win.wav"), makeWav({ noise: true }));
    const style = structuredClone(f.style);
    style.audioContract.maxBrightnessSpread = 0.02;
    style.audioContract.maxNoiseSpread = 0.02;
    const result = validateAudioContract(style, f.manifest, f.contracts, f.root);
    assert.equal(result.ok, false);
    const errors = result.errors.join("\n");
    assert.match(errors, /brightness spread|noise spread/);

    style.audioContract.brightnessRange = [0.9, 1];
    const outOfRange = validateAudioContract(style, f.manifest, f.contracts, f.root);
    assert.equal(outOfRange.ok, false);
    assert.match(outOfRange.errors.join("\n"), /outside audioContract\.brightnessRange/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

const PALETTE = {
  background: "#0E161B",
  surface: "#243642",
  text: "#F2EAD9",
  primary: "#2A9D8F",
  accent: "#E9C46A",
  danger: "#E76F51",
};

function palettePng(colors) {
  const width = 96;
  const height = 96;
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const hex = colors[Math.floor((x / width) * colors.length) % colors.length];
      const offset = (y * width + x) * 4;
      rgba[offset] = parseInt(hex.slice(1, 3), 16);
      rgba[offset + 1] = parseInt(hex.slice(3, 5), 16);
      rgba[offset + 2] = parseInt(hex.slice(5, 7), 16);
      rgba[offset + 3] = 255;
    }
  }
  return encodePng(width, height, rgba);
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const payload = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(payload), 0);
  return Buffer.concat([length, payload, crc]);
}

function indexedPalettePng(colors, width = 96, height = 96, bitDepth = 4) {
  const palette = Buffer.alloc(colors.length * 3);
  colors.forEach((hex, index) => {
    palette[index * 3] = parseInt(hex.slice(1, 3), 16);
    palette[index * 3 + 1] = parseInt(hex.slice(3, 5), 16);
    palette[index * 3 + 2] = parseInt(hex.slice(5, 7), 16);
  });
  const stride = Math.ceil((width * bitDepth) / 8);
  const raw = Buffer.alloc((stride + 1) * height);
  const perByte = 8 / bitDepth;
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const colorIndex = Math.floor((x / width) * colors.length) % colors.length;
      const byteIndex = Math.floor(x / perByte);
      const shift = 8 - bitDepth - (x % perByte) * bitDepth;
      raw[rowStart + 1 + byteIndex] |= colorIndex << shift;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = bitDepth;
  ihdr[9] = 3;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("PLTE", palette),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function uiFixture() {
  const root = mkdtempSync(join(tmpdir(), "pigui-ui-coherence-"));
  mkdirSync(join(root, "public/assets/icons"), { recursive: true });
  mkdirSync(join(root, "GameDesign/references"), { recursive: true });
  mkdirSync(join(root, "src"), { recursive: true });
  const png = palettePng(Object.values(PALETTE));
  writeFileSync(join(root, "public/assets/icons/play-icon.png"), png);
  writeFileSync(join(root, "public/assets/icons/pause-icon.png"), png);
  writeFileSync(join(root, "GameDesign/references/ui-ref-1.png"), png);
  writeFileSync(join(root, "GameDesign/references/ui-ref-2.png"), png);
  writeFileSync(
    join(root, "src/index.html"),
    `<main style="background:#0E161B;color:#F2EAD9"><img src="/assets/icons/play-icon.png" data-ui-role="start" /><img src="/assets/icons/pause-icon.png" data-ui-role="pause" /><span>#243642 #2A9D8F #E9C46A #E76F51</span></main>`,
  );
  const style = {
    uiContract: {
      paletteRoles: PALETTE,
      elementSemantics: {
        requiredRoles: ["start", "pause"],
        elements: [
          {
            role: "start",
            screen: "menu",
            label: "Play",
            meaning: "starts a new game run",
            iconAsset: "icon/play",
          },
          {
            role: "pause",
            screen: "playing",
            label: "Pause",
            meaning: "pauses the active run",
            iconAsset: "icon/pause",
          },
        ],
      },
      paletteRules: {
        rationale: "Warm cream and muted sea-glass accents match the lonely lighthouse mood",
        maxSaturation: 0.85,
        textContrast: 4.5,
        uiContrast: 3,
        referenceImages: [
          { file: "GameDesign/references/ui-ref-1.png", takeaway: "framed lighthouse menu" },
          { file: "GameDesign/references/ui-ref-2.png", takeaway: "muted teal HUD" },
        ],
      },
    },
  };
  const manifest = {
    version: 1,
    assets: [
      {
        id: "icon/play",
        kind: "icon",
        path: "public/assets/icons/play-icon.png",
        title: "Play button icon",
        source: { type: "downloaded", provider: "kenney" },
        uiRole: "start",
      },
      {
        id: "icon/pause",
        kind: "icon",
        path: "public/assets/icons/pause-icon.png",
        title: "Pause button icon",
        source: { type: "downloaded", provider: "kenney" },
        uiRole: "pause",
      },
    ],
  };
  const contracts = { gameplay: { states: ["menu", "playing"] } };
  return { root, style, manifest, contracts };
}

test("UI coherence accepts grounded semantic icons and palette, rejects semantic/color slop", () => {
  const f = uiFixture();
  try {
    const result = validateUiCoherence(f.style, f.manifest, f.contracts, f.root);
    assert.equal(result.ok, true, result.errors.join("\n"));
    assert.equal(result.stats.elements, 2);

    const wrongIcon = structuredClone(f.manifest);
    wrongIcon.assets[1].path = "public/assets/icons/settings-gear.png";
    wrongIcon.assets[1].title = "Settings gear icon";
    wrongIcon.assets[1].uiRole = "settings";
    const semantic = validateUiCoherence(f.style, wrongIcon, f.contracts, f.root);
    assert.equal(semantic.ok, false);
    const semanticErrors = semantic.errors.join("\n");
    assert.match(semanticErrors, /uiRole must equal "pause"/);
    assert.match(semanticErrors, /does not semantically match role "pause"/);

    const wrongRole = structuredClone(f.style);
    wrongRole.uiContract.elementSemantics.elements =
      wrongRole.uiContract.elementSemantics.elements.filter((element) => element.role !== "pause");
    const coverage = validateUiCoherence(wrongRole, f.manifest, f.contracts, f.root);
    assert.equal(coverage.ok, false);
    assert.match(coverage.errors.join("\n"), /must include an element for required role "pause"/);

    const offPalette = structuredClone(f.style);
    offPalette.uiContract.paletteRoles.accent = "#3366CC";
    writeFileSync(
      join(f.root, "src/index.html"),
      `${readFileSync(join(f.root, "src/index.html"), "utf8")} #3366CC`,
    );
    const palette = validateUiCoherence(offPalette, f.manifest, f.contracts, f.root);
    assert.equal(palette.ok, false);
    assert.match(palette.errors.join("\n"), /accent #3366CC is not grounded/);

    const badContrast = structuredClone(f.style);
    badContrast.uiContract.paletteRoles.text = "#111111";
    writeFileSync(
      join(f.root, "src/index.html"),
      `${readFileSync(join(f.root, "src/index.html"), "utf8")} #111111`,
    );
    const contrast = validateUiCoherence(badContrast, f.manifest, f.contracts, f.root);
    assert.equal(contrast.ok, false);
    assert.match(contrast.errors.join("\n"), /contrast .* is below textContrast/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("UI coherence accepts indexed palette PNG references and rejects loose palette tolerance", () => {
  const f = uiFixture();
  try {
    const indexed = indexedPalettePng(Object.values(PALETTE));
    const decoded = decodePng(indexed);
    assert.equal(decoded.width, 96);
    assert.equal(decoded.height, 96);
    assert.equal(decoded.channels, 3);
    writeFileSync(join(f.root, "GameDesign/references/ui-ref-1.png"), indexed);
    writeFileSync(join(f.root, "GameDesign/references/ui-ref-2.png"), indexed);
    const result = validateUiCoherence(f.style, f.manifest, f.contracts, f.root);
    assert.equal(result.ok, true, result.errors.join("\n"));

    const loose = structuredClone(f.style);
    loose.uiContract.paletteRules.paletteMatchTolerance = 90;
    const looseResult = validateUiCoherence(loose, f.manifest, f.contracts, f.root);
    assert.equal(looseResult.ok, false);
    assert.match(looseResult.errors.join("\n"), /paletteMatchTolerance must be within \[20, 75\]/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("UI coherence rejects neon saturation, missing reference files and Unity source without icons", () => {
  const f = uiFixture();
  try {
    const neon = structuredClone(f.style);
    neon.uiContract.paletteRoles.accent = "#FF00FF";
    writeFileSync(
      join(f.root, "src/index.html"),
      `${readFileSync(join(f.root, "src/index.html"), "utf8")} #FF00FF`,
    );
    const neonResult = validateUiCoherence(neon, f.manifest, f.contracts, f.root);
    assert.equal(neonResult.ok, false);
    assert.match(neonResult.errors.join("\n"), /saturation .* exceeds paletteRules\.maxSaturation/);

    const badRef = structuredClone(f.style);
    badRef.uiContract.paletteRules.referenceImages[0].file = "GameDesign/previews/ref.png";
    const refResult = validateUiCoherence(badRef, f.manifest, f.contracts, f.root);
    assert.equal(refResult.ok, false);
    assert.match(refResult.errors.join("\n"), /must live under GameDesign\/references\//);

    rmSync(join(f.root, "GameDesign/references/ui-ref-2.png"));
    const missingRef = validateUiCoherence(f.style, f.manifest, f.contracts, f.root);
    assert.equal(missingRef.ok, false);
    assert.match(missingRef.errors.join("\n"), /referenceImages\[1\]\.file/);

    const unityRoot = mkdtempSync(join(tmpdir(), "pigui-ui-coherence-unity-"));
    try {
      mkdirSync(join(unityRoot, "Assets/Game/Scripts"), { recursive: true });
      mkdirSync(join(unityRoot, "GameDesign/references"), { recursive: true });
      const png = palettePng(Object.values(PALETTE));
      writeFileSync(join(unityRoot, "GameDesign/references/ui-ref-1.png"), png);
      writeFileSync(join(unityRoot, "GameDesign/references/ui-ref-2.png"), png);
      writeFileSync(
        join(unityRoot, "Assets/Game/Scripts/Hud.cs"),
        `public class Hud { string icons = "play-icon.png pause-icon.png"; string colors = "#0E161B #243642 #F2EAD9 #2A9D8F #E9C46A #E76F51"; }`,
      );
      const unityManifest = structuredClone(f.manifest);
      for (const asset of unityManifest.assets) {
        asset.path = asset.path.replace("public/assets/icons/", "Assets/Icons/");
      }
      const result = validateUiCoherence(f.style, unityManifest, f.contracts, unityRoot);
      assert.equal(result.ok, true, result.errors.join("\n"));
    } finally {
      rmSync(unityRoot, { recursive: true, force: true });
    }
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});
