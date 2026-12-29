import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { synthesizeSfx, writeSfx } from "../generate-sfx.mjs";
import { validateManifest } from "../asset-manifest.mjs";

const style = {
  version: 1,
  palette: ["#F2EAD9", "#243642", "#2A9D8F", "#E9C46A", "#E76F51"],
  camera: { position: [0, 12, -8], lookAt: [0, 0, 0], fov: 45 },
  budgets: { modelTriangles: 5000, textureSize: 1024, spriteSize: 64, sfxSeconds: 0.8 },
  licenseAllowlist: ["CC0-1.0", "CC-BY-4.0"],
};

const durations = {
  collect: 0.18,
  hit: 0.22,
  win: 0.5,
  lose: 0.45,
  flip: 0.12,
  match: 0.35,
  mismatch: 0.28,
};

function parseWav(buffer) {
  assert.equal(buffer.toString("ascii", 0, 4), "RIFF");
  assert.equal(buffer.toString("ascii", 8, 12), "WAVE");
  assert.equal(buffer.readUInt16LE(20), 1);
  assert.equal(buffer.readUInt16LE(22), 1);
  assert.equal(buffer.readUInt32LE(24), 44100);
  assert.equal(buffer.readUInt16LE(34), 16);
  const dataStart = buffer.indexOf(Buffer.from("data"), 0, "ascii");
  const dataSize = buffer.readUInt32LE(dataStart + 4);
  const samples = [];
  for (let offset = dataStart + 8; offset < dataStart + 8 + dataSize; offset += 2) {
    samples.push(buffer.readInt16LE(offset));
  }
  return { sampleRate: buffer.readUInt32LE(24), samples, dataSize };
}

test("synthesized SFX have valid WAV headers, exact sample counts and safe peaks", () => {
  for (const [name, seconds] of Object.entries(durations)) {
    const samples = Math.round(seconds * 44100);
    const wav = synthesizeSfx(name);
    const parsed = parseWav(wav);
    assert.equal(parsed.sampleRate, 44100);
    assert.equal(parsed.samples.length, samples, name);
    assert.equal(parsed.dataSize, samples * 2);
    const peak = Math.max(...parsed.samples.map((s) => Math.abs(s))) / 32768;
    assert.ok(peak > 0.05, `${name} must not be silent`);
    assert.ok(peak < 0.98, `${name} peak ${peak} must be below 0.98`);
  }
});

test("synthesis is deterministic and fixed seeds produce identical bytes", () => {
  for (const name of Object.keys(durations)) {
    assert.deepEqual(synthesizeSfx(name), synthesizeSfx(name));
  }
  assert.throws(() => synthesizeSfx("unknown"), /unknown SFX/);
});

test("writeSfx writes all files and upserts valid manifest entries", () => {
  const root = mkdtempSync(join(tmpdir(), "pigui-sfx-"));
  try {
    const manifestPath = join(root, "GameDesign/asset-manifest.json");
    const entries = writeSfx({
      outDir: join(root, "Assets/Game/Audio"),
      manifestPath,
      projectRoot: root,
    });
    assert.equal(entries.length, 7);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    assert.deepEqual(validateManifest(manifest, { projectRoot: root, style }), []);
    for (const entry of entries) {
      assert.equal(entry.kind, "audio");
      assert.equal(entry.source.provider, "procedural-sfx");
      assert.equal(entry.source.placeholder, true);
      assert.equal(entry.generator.version, "1");
      const wav = readFileSync(join(root, entry.path));
      assert.equal(
        parseWav(wav).samples.length,
        Math.round(durations[entry.id.split("/")[1]] * 44100),
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
