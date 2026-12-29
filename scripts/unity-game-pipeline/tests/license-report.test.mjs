import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  renderAttributionReport,
  renderLicenseReport,
  runLicenseReport,
} from "../license-report.mjs";

const manifest = {
  version: 1,
  assets: [
    {
      id: "model/core",
      kind: "model",
      source: { type: "generated", provider: "sculpta" },
      license: { spdx: "Project-Internal", author: "Arena Slice", attribution: "" },
      generator: { tool: "sculta-3d", version: "0.4.7", script: "Tools/GamePipeline/core.sculta" },
    },
    {
      id: "material/floor",
      kind: "material",
      source: { type: "downloaded", provider: "polyhaven", url: "https://example.test/floor.jpg" },
      license: { spdx: "CC-BY-4.0", author: "Alice", attribution: "Photo by Alice" },
    },
  ],
};

test("license report lists downloaded obligations and generated sources", () => {
  const report = renderLicenseReport(manifest);
  assert.match(report, /# Asset License Report/);
  assert.match(
    report,
    /\| material\/floor \| material \| polyhaven \| CC-BY-4\.0 \| Alice \| Photo by Alice \|/,
  );
  assert.match(report, /Attribution: Photo by Alice\./);
  assert.match(report, /sculta-3d 0\.4\.7/);
  assert.match(report, /script: Tools\/GamePipeline\/core\.sculta/);
});

test("attribution report lists non-CC0 obligations and CLI writes it", () => {
  const report = renderAttributionReport(manifest);
  assert.match(report, /Photo by Alice/);
  assert.match(report, /Alice/);
  assert.doesNotMatch(report, /sculta-3d/);
  const root = mkdtempSync(join(tmpdir(), "pigui-attribution-"));
  try {
    const manifestPath = join(root, "asset-manifest.json");
    const attributionPath = join(root, "ATTRIBUTION.md");
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const result = runLicenseReport([
      "--manifest",
      manifestPath,
      "--out",
      join(root, "license.md"),
      "--attribution",
      attributionPath,
    ]);
    assert.equal(result.ok, true);
    assert.match(readFileSync(attributionPath, "utf8"), /Photo by Alice/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("license report CLI writes output file", () => {
  const root = mkdtempSync(join(tmpdir(), "pigui-license-"));
  try {
    const manifestPath = join(root, "asset-manifest.json");
    const outPath = join(root, "license-report.md");
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const result = runLicenseReport(["--manifest", manifestPath, "--out", outPath]);
    assert.equal(result.ok, true);
    assert.match(readFileSync(outPath, "utf8"), /Downloaded obligations/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
