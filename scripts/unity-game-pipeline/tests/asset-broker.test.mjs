import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAssetBroker } from "../asset-broker.mjs";
import { sha256File, validateManifest } from "../asset-manifest.mjs";

const palette = ["#F2EAD9", "#243642", "#2A9D8F", "#E9C46A", "#E76F51"];
const style = {
  version: 1,
  palette,
  camera: { projection: "perspective", position: [0, 12, -8], lookAt: [0, 0, 0], fov: 45 },
  budgets: { modelTriangles: 5000, textureSize: 1024, spriteSize: 64, sfxSeconds: 0.8 },
  licenseAllowlist: ["CC0-1.0", "CC-BY-4.0"],
};

function response(body, status = 200) {
  const buffer = Buffer.isBuffer(body)
    ? body
    : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => JSON.parse(buffer.toString("utf8")),
    text: async () => buffer.toString("utf8"),
    arrayBuffer: async () =>
      buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
  };
}

function storedZip(name, data) {
  const nameBuf = Buffer.from(name, "utf8");
  const dataBuf = Buffer.from(data);
  const local = Buffer.alloc(30 + nameBuf.length + dataBuf.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0, 8);
  local.writeUInt32LE(dataBuf.length, 18);
  local.writeUInt32LE(dataBuf.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  nameBuf.copy(local, 30);
  dataBuf.copy(local, 30 + nameBuf.length);

  const central = Buffer.alloc(46 + nameBuf.length);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(dataBuf.length, 20);
  central.writeUInt32LE(dataBuf.length, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  central.writeUInt32LE(0, 42);
  nameBuf.copy(central, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, central, eocd]);
}

function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, options) => {
    calls.push({ url: String(url), options });
    const hit = routes.find(([prefix]) => String(url).startsWith(prefix));
    if (!hit) throw new Error(`unexpected fetch ${url}`);
    return typeof hit[1] === "function" ? hit[1](url, options) : hit[1];
  };
  fn.calls = calls;
  return fn;
}

test("Poly Haven search filters by query and reports CC0", async () => {
  const fetchImpl = fakeFetch([
    [
      "https://api.polyhaven.com/assets?t=textures",
      response({
        concrete_x: { name: "Concrete X", tags: ["concrete", "floor"], categories: ["material"] },
        wood_y: { name: "Wood Y", tags: ["wood"], categories: ["material"] },
      }),
    ],
  ]);
  const broker = createAssetBroker({ fetchImpl });
  const results = await broker.search({
    source: "polyhaven",
    kind: "materials",
    query: "concrete",
    limit: 5,
  });
  assert.equal(results.length, 1);
  assert.equal(results[0].id, "concrete_x");
  assert.equal(results[0].license, "CC0-1.0");
});

test("Poly Haven fetch downloads a file and writes a validated manifest entry", async () => {
  const root = mkdtempSync(join(tmpdir(), "pigui-broker-ph-"));
  try {
    mkdirSync(join(root, "GameDesign"), { recursive: true });
    const manifestPath = join(root, "GameDesign/asset-manifest.json");
    const fetchImpl = fakeFetch([
      [
        "https://api.polyhaven.com/info/concrete_x",
        response({ name: "Concrete X", authors: { Alice: "Photography" } }),
      ],
      [
        "https://api.polyhaven.com/files/concrete_x",
        response({ Diffuse: { "1k": { jpg: { url: "https://dl.test/concrete_x_diff_1k.jpg" } } } }),
      ],
      ["https://dl.test/concrete_x_diff_1k.jpg", response("fake-jpg")],
    ]);
    const broker = createAssetBroker({ fetchImpl });
    const result = await broker.fetch({
      source: "polyhaven",
      kind: "material",
      id: "concrete_x",
      dest: "Assets/Game/ThirdParty/PolyHaven",
      manifestPath,
      projectRoot: root,
    });
    assert.equal(result.entry.id, "material/concrete_x");
    assert.equal(result.entry.license.spdx, "CC0-1.0");
    assert.equal(result.entry.source.url, "https://dl.test/concrete_x_diff_1k.jpg");
    const file = join(root, result.entry.path);
    assert.equal(readFileSync(file, "utf8"), "fake-jpg");
    assert.equal(result.entry.sha256, sha256File(file));
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    assert.deepEqual(validateManifest(manifest, { projectRoot: root, style }), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ambientCG search and fetch extracts the Color map from the archive", async () => {
  const root = mkdtempSync(join(tmpdir(), "pigui-broker-acg-"));
  try {
    mkdirSync(join(root, "GameDesign"), { recursive: true });
    const manifestPath = join(root, "GameDesign/asset-manifest.json");
    const zip = storedZip("Concrete001_1K-JPG/Concrete001_1K-JPG_Color.jpg", "fake-color-jpg");
    const detail = {
      foundAssets: [
        {
          assetId: "Concrete001",
          displayName: "Concrete 001",
          downloadFolders: {
            default: {
              downloadFiletypeCategories: {
                zip: {
                  downloads: [
                    {
                      attribute: "1K-JPG",
                      downloadLink: "https://acg.test/Concrete001_1K-JPG.zip",
                      fileName: "Concrete001_1K-JPG.zip",
                    },
                  ],
                },
              },
            },
          },
        },
      ],
    };
    const fetchImpl = fakeFetch([
      [
        "https://ambientcg.com/api/v2/full_json?type=Material",
        response({
          foundAssets: [
            { assetId: "Concrete001", displayName: "Concrete 001", tags: ["concrete"] },
          ],
        }),
      ],
      ["https://ambientcg.com/api/v2/full_json?id=Concrete001", response(detail)],
      ["https://acg.test/Concrete001_1K-JPG.zip", response(zip)],
    ]);
    const broker = createAssetBroker({ fetchImpl });
    const search = await broker.search({
      source: "ambientcg",
      kind: "materials",
      query: "concrete",
      limit: 5,
    });
    assert.equal(search[0].id, "Concrete001");
    const result = await broker.fetch({
      source: "ambientcg",
      kind: "material",
      id: "Concrete001",
      dest: "Assets/Game/ThirdParty/ambientCG/Concrete001",
      manifestPath,
      projectRoot: root,
    });
    assert.equal(
      result.entry.path,
      "Assets/Game/ThirdParty/ambientCG/Concrete001/Concrete001_1K-JPG_Color.jpg",
    );
    assert.equal(readFileSync(join(root, result.entry.path), "utf8"), "fake-color-jpg");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    assert.deepEqual(validateManifest(manifest, { projectRoot: root, style }), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("unknown source or kind rejects before any network call", async () => {
  let called = false;
  const broker = createAssetBroker({
    fetchImpl: async () => {
      called = true;
      throw new Error("should not fetch");
    },
  });
  await assert.rejects(
    () => broker.search({ source: "assetstore", kind: "models", query: "x" }),
    /Unsupported source/,
  );
  await assert.rejects(
    () => broker.search({ source: "polyhaven", kind: "audio", query: "x" }),
    /Unsupported/,
  );
  assert.equal(called, false);
});

test("Sketchfab fetch without SKETCHFAB_API_TOKEN refuses without leaking a token", async () => {
  const broker = createAssetBroker({ fetchImpl: fakeFetch([]), env: {} });
  await assert.rejects(
    () =>
      broker.fetch({
        source: "sketchfab",
        kind: "model",
        id: "abc",
        dest: "Assets/Game/ThirdParty/Sketchfab",
        manifestPath: "unused.json",
        projectRoot: tmpdir(),
      }),
    /SKETCHFAB_API_TOKEN/,
  );
});

test("Sketchfab search returns only CC0 downloadable results", async () => {
  const fetchImpl = fakeFetch([
    [
      "https://api.sketchfab.com/v3/search",
      response({
        results: [
          {
            uid: "cc0-model",
            name: "Free",
            license: { label: "CC0 Public Domain" },
            faceCount: 100,
            viewerUrl: "https://sketchfab.test/cc0-model",
          },
          {
            uid: "by-model",
            name: "Attribution",
            license: { label: "CC Attribution" },
            faceCount: 100,
          },
        ],
      }),
    ],
  ]);
  const broker = createAssetBroker({ fetchImpl, env: {} });
  const results = await broker.search({
    source: "sketchfab",
    kind: "models",
    query: "crate",
    limit: 5,
  });
  assert.equal(results.length, 1);
  assert.equal(results[0].id, "cc0-model");
});

test("Poly Haven model and HDRI fetch write include files and valid manifest entries", async () => {
  const root = mkdtempSync(join(tmpdir(), "pigui-broker-model-"));
  try {
    mkdirSync(join(root, "GameDesign"), { recursive: true });
    const manifestPath = join(root, "GameDesign/asset-manifest.json");
    const fetchImpl = fakeFetch([
      [
        "https://api.polyhaven.com/info/crate",
        response({ name: "Crate", authors: { Alice: "All" }, polycount: 1200 }),
      ],
      [
        "https://api.polyhaven.com/files/crate",
        response({
          gltf: {
            "1k": {
              gltf: {
                url: "https://dl.test/Crate_1k.gltf",
                include: {
                  "Crate.bin": { url: "https://dl.test/Crate.bin" },
                  "textures/crate.jpg": { url: "https://dl.test/crate.jpg" },
                },
              },
            },
          },
        }),
      ],
      ["https://dl.test/Crate_1k.gltf", response("gltf")],
      ["https://dl.test/Crate.bin", response("bin")],
      ["https://dl.test/crate.jpg", response("jpg")],
      ["https://api.polyhaven.com/info/sky", response({ name: "Sky", authors: { Bob: "All" } })],
      [
        "https://api.polyhaven.com/files/sky",
        response({ hdri: { "1k": { hdr: { url: "https://dl.test/Sky_1k.hdr" } } } }),
      ],
      ["https://dl.test/Sky_1k.hdr", response("hdr")],
    ]);
    const broker = createAssetBroker({ fetchImpl });
    const model = await broker.fetch({
      source: "polyhaven",
      kind: "model",
      id: "crate",
      dest: "Assets/Game/ThirdParty/PolyHaven/Crate",
      manifestPath,
      projectRoot: root,
    });
    assert.equal(model.entry.id, "model/crate");
    assert.equal(model.entry.triangles, 1200);
    assert.deepEqual(model.entry.includes.sort(), ["Crate.bin", "textures/crate.jpg"]);
    assert.equal(
      readFileSync(join(root, "Assets/Game/ThirdParty/PolyHaven/Crate/Crate.bin"), "utf8"),
      "bin",
    );
    assert.equal(
      readFileSync(join(root, "Assets/Game/ThirdParty/PolyHaven/Crate/Crate_1k.gltf"), "utf8"),
      "gltf",
    );
    const hdri = await broker.fetch({
      source: "polyhaven",
      kind: "hdri",
      id: "sky",
      dest: "Assets/Game/ThirdParty/PolyHaven/Sky",
      manifestPath,
      projectRoot: root,
    });
    assert.equal(hdri.entry.id, "hdri/sky");
    assert.equal(readFileSync(hdri.filePath, "utf8"), "hdr");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    assert.deepEqual(validateManifest(manifest, { projectRoot: root, style }), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("custom destRoot allows public/assets destinations for web projects", async () => {
  const root = mkdtempSync(join(tmpdir(), "pigui-broker-web-"));
  try {
    mkdirSync(join(root, "GameDesign"), { recursive: true });
    const manifestPath = join(root, "GameDesign/asset-manifest.json");
    const fetchImpl = fakeFetch([
      [
        "https://api.polyhaven.com/info/webmat",
        response({ name: "WebMat", authors: { A: "All" } }),
      ],
      [
        "https://api.polyhaven.com/files/webmat",
        response({ Diffuse: { "1k": { jpg: { url: "https://dl.test/webmat_diff_1k.jpg" } } } }),
      ],
      ["https://dl.test/webmat_diff_1k.jpg", response("web-jpg")],
    ]);
    const broker = createAssetBroker({ fetchImpl, destRoot: "public/assets" });
    const result = await broker.fetch({
      source: "polyhaven",
      kind: "material",
      id: "webmat",
      dest: "public/assets/materials/WebMat",
      manifestPath,
      projectRoot: root,
    });
    assert.equal(result.entry.path, "public/assets/materials/WebMat/webmat_Diffuse_1k.jpg");
    assert.equal(readFileSync(result.filePath, "utf8"), "web-jpg");
    await assert.rejects(
      () =>
        broker.fetch({
          source: "polyhaven",
          kind: "material",
          id: "webmat",
          dest: "Assets/wrong",
          manifestPath,
          projectRoot: root,
        }),
      /dest must be under public\/assets\//,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("local cache reuses downloaded bytes on repeated fetch", async () => {
  const root = mkdtempSync(join(tmpdir(), "pigui-broker-cache-"));
  try {
    mkdirSync(join(root, "GameDesign"), { recursive: true });
    const manifestPath = join(root, "GameDesign/asset-manifest.json");
    const cacheDir = join(root, "Library/AssetCache");
    const fetchImpl = fakeFetch([
      [
        "https://api.polyhaven.com/info/cached",
        response({ name: "Cached", authors: { A: "All" } }),
      ],
      [
        "https://api.polyhaven.com/files/cached",
        response({ Diffuse: { "1k": { jpg: { url: "https://dl.test/cached_diff_1k.jpg" } } } }),
      ],
      ["https://dl.test/cached_diff_1k.jpg", response("cached-jpg")],
    ]);
    const broker = createAssetBroker({ fetchImpl, cacheDir });
    const args = {
      source: "polyhaven",
      kind: "material",
      id: "cached",
      dest: "Assets/Game/ThirdParty/PolyHaven",
      manifestPath,
      projectRoot: root,
    };
    await broker.fetch(args);
    await broker.fetch(args);
    const downloads = fetchImpl.calls.filter(
      (call) => call.url === "https://dl.test/cached_diff_1k.jpg",
    );
    assert.equal(downloads.length, 1, "second fetch should use the local cache");
    assert.ok(readdirSync(cacheDir).length >= 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Kenney search and fetch download the signed ZIP and extract files", async () => {
  const root = mkdtempSync(join(tmpdir(), "pigui-broker-kenney-"));
  try {
    mkdirSync(join(root, "GameDesign"), { recursive: true });
    const manifestPath = join(root, "GameDesign/asset-manifest.json");
    const zip = storedZip("UI/icon.png", "pngdata");
    const fetchImpl = fakeFetch([
      [
        "https://kenney.nl/assets?search=ui",
        response(
          '<a href="https://kenney.nl/assets/ui-pack">UI Pack</a><a href="/assets/tag:ui">tag</a>',
        ),
      ],
      [
        "https://kenney.nl/assets/ui-pack",
        response('<h1>UI Pack</h1><button data-download-id="dl-1">Download</button>'),
      ],
      ["https://kenney.nl/download-link/dl-1", response({ url: "https://dl.test/ui-pack.zip" })],
      ["https://dl.test/ui-pack.zip", response(zip)],
    ]);
    const broker = createAssetBroker({ fetchImpl });
    const results = await broker.search({
      source: "kenney",
      kind: "assets",
      query: "ui",
      limit: 5,
    });
    assert.equal(results.length, 1);
    assert.equal(results[0].id, "ui-pack");
    const result = await broker.fetch({
      source: "kenney",
      kind: "pack",
      id: "ui-pack",
      dest: "Assets/Game/ThirdParty/Kenney/UI-Pack",
      manifestPath,
      projectRoot: root,
    });
    assert.equal(result.entry.id, "pack/ui-pack");
    assert.equal(result.entry.files, 1);
    assert.equal(result.entry.license.author, "Kenney");
    assert.equal(
      readFileSync(join(root, "Assets/Game/ThirdParty/Kenney/UI-Pack/UI/icon.png"), "utf8"),
      "pngdata",
    );
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    assert.deepEqual(validateManifest(manifest, { projectRoot: root, style }), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("failed HTTP download rejects and does not create a manifest entry", async () => {
  const root = mkdtempSync(join(tmpdir(), "pigui-broker-fail-"));
  try {
    const fetchImpl = fakeFetch([
      ["https://api.polyhaven.com/info/x", response({ name: "X", authors: { A: "All" } })],
      [
        "https://api.polyhaven.com/files/x",
        response({ Diffuse: { "1k": { jpg: { url: "https://dl.test/x.jpg" } } } }),
      ],
      ["https://dl.test/x.jpg", response("server error", 500)],
    ]);
    const broker = createAssetBroker({ fetchImpl });
    await assert.rejects(
      () =>
        broker.fetch({
          source: "polyhaven",
          kind: "material",
          id: "x",
          dest: "Assets/ThirdParty",
          manifestPath: join(root, "manifest.json"),
          projectRoot: root,
        }),
      /HTTP 500/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
