#!/usr/bin/env node
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { inflateRawSync } from "node:zlib";
import { loadManifest, upsertAsset } from "./asset-manifest.mjs";

const API_HEADERS = { "user-agent": "pi-gui-game-pipeline/1" };
const SAFE_ID = /^[A-Za-z0-9_-]+$/;

function insideProject(projectRoot, target, label) {
  const root = resolve(projectRoot);
  const abs = resolve(root, target);
  const rel = relative(root, abs);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`${label} escapes project root: ${target}`);
  }
  return abs;
}

function normalizeSearchKind(source, kind) {
  const value = String(kind ?? "").toLowerCase();
  if (source === "polyhaven") {
    if (value === "models") return "models";
    if (["textures", "texture", "materials", "material"].includes(value)) return "textures";
    if (["hdris", "hdri"].includes(value)) return "hdris";
  }
  if (source === "ambientcg" && ["materials", "material", "textures", "texture"].includes(value)) {
    return "Material";
  }
  if (source === "sketchfab" && value === "models") return "models";
  if (
    source === "kenney" &&
    ["assets", "packs", "pack", "models", "textures", "materials", "hdris", "audio"].includes(value)
  ) {
    return "assets";
  }
  throw new Error(`Unsupported ${source} kind: ${kind}`);
}

function normalizeFetchKind(source, kind) {
  const value = String(kind ?? "").toLowerCase();
  if (source === "polyhaven" && ["model", "models"].includes(value)) return "model";
  if (source === "polyhaven" && ["hdri", "hdris"].includes(value)) return "hdri";
  if (source === "polyhaven" && ["material", "materials", "texture", "textures"].includes(value)) {
    return value.startsWith("material") ? "material" : "texture";
  }
  if (source === "ambientcg" && ["material", "materials", "texture", "textures"].includes(value)) {
    return "material";
  }
  if (source === "sketchfab" && ["model", "models"].includes(value)) return "model";
  if (source === "kenney" && ["pack", "packs", "assets", "asset"].includes(value)) return "pack";
  throw new Error(`Unsupported ${source} kind: ${kind}`);
}

function textMatches(entry, query) {
  const haystack = [
    entry.id ?? entry.assetId ?? "",
    entry.name ?? entry.displayName ?? "",
    ...(entry.tags ?? []),
    ...(entry.categories ?? []),
    entry.description ?? "",
  ]
    .join(" ")
    .toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((token) => haystack.includes(token));
}

export function extractZipEntries(zip, matcher, maxBytes, maxTotalBytes = Infinity) {
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65557); i -= 1) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a readable ZIP archive");
  const entries = zip.readUInt16LE(eocd + 10);
  let offset = zip.readUInt32LE(eocd + 16);
  const results = [];
  let total = 0;
  for (let i = 0; i < entries; i += 1) {
    if (zip.readUInt32LE(offset) !== 0x02014b50) throw new Error("invalid ZIP central directory");
    const method = zip.readUInt16LE(offset + 10);
    const compressedSize = zip.readUInt32LE(offset + 20);
    const uncompressedSize = zip.readUInt32LE(offset + 24);
    const nameLen = zip.readUInt16LE(offset + 28);
    const extraLen = zip.readUInt16LE(offset + 30);
    const commentLen = zip.readUInt16LE(offset + 32);
    const localOffset = zip.readUInt32LE(offset + 42);
    const name = zip.toString("utf8", offset + 46, offset + 46 + nameLen);
    if (matcher(name) && !name.endsWith("/")) {
      if (uncompressedSize > maxBytes) throw new Error(`ZIP entry too large: ${name}`);
      const localNameLen = zip.readUInt16LE(localOffset + 26);
      const localExtraLen = zip.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + localNameLen + localExtraLen;
      const compressed = zip.subarray(dataStart, dataStart + compressedSize);
      let data;
      if (method === 0) data = Buffer.from(compressed);
      else if (method === 8) data = inflateRawSync(compressed, { maxOutputLength: maxBytes });
      else throw new Error(`unsupported ZIP compression method ${method}`);
      if (data.length > maxBytes) throw new Error(`ZIP entry too large: ${name}`);
      total += data.length;
      if (total > maxTotalBytes) throw new Error("ZIP archive exceeds total extraction limit");
      results.push({ name, data });
    }
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return results;
}

export function extractZipEntry(zip, matcher, maxBytes) {
  const files = extractZipEntries(zip, matcher, maxBytes);
  if (files.length === 0) throw new Error("ZIP archive does not contain the expected entry");
  return files[0];
}

export function createAssetBroker(options = {}) {
  const fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
  const env = options.env ?? process.env;
  const maxBytes = options.maxBytes ?? 64 * 1024 * 1024;
  const cacheDir = options.cacheDir ? resolve(options.cacheDir) : null;
  const destRoot = String(options.destRoot ?? "Assets")
    .replaceAll("\\", "/")
    .replace(/^\/+|\/+$/g, "");
  if (
    !destRoot ||
    destRoot.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new Error(`invalid destRoot: ${options.destRoot}`);
  }

  async function fetchResponse(url, init) {
    const response = await fetchImpl(url, { headers: API_HEADERS, ...init });
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
    return response;
  }

  async function fetchJson(url, init) {
    return (await fetchResponse(url, init)).json();
  }

  async function download(url, init, maxDownloadBytes = maxBytes) {
    const response = await fetchResponse(url, init);
    const length = Number(response.headers?.get?.("content-length") ?? 0);
    if (length > maxDownloadBytes)
      throw new Error(`download exceeds ${maxDownloadBytes} bytes: ${url}`);
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length === 0) throw new Error(`empty download: ${url}`);
    if (buffer.length > maxDownloadBytes)
      throw new Error(`download exceeds ${maxDownloadBytes} bytes: ${url}`);
    return buffer;
  }

  async function cachedDownload(url, init, maxDownloadBytes = maxBytes) {
    if (!cacheDir) return download(url, init, maxDownloadBytes);
    mkdirSync(cacheDir, { recursive: true });
    const key = createHash("sha256").update(String(url)).digest("hex");
    const cachedPath = join(cacheDir, key);
    if (existsSync(cachedPath)) {
      const cached = readFileSync(cachedPath);
      if (cached.length > 0 && cached.length <= maxDownloadBytes) return cached;
    }
    const buffer = await download(url, init, maxDownloadBytes);
    writeFileSync(cachedPath, buffer);
    return buffer;
  }

  function saveEntry(manifestPath, entry) {
    let manifest;
    if (existsSync(manifestPath)) manifest = loadManifest(manifestPath);
    else {
      mkdirSync(dirname(resolve(manifestPath)), { recursive: true });
      manifest = { version: 1, assets: [] };
    }
    const previous = manifest.assets.find((item) => item.id === entry.id);
    if (previous && previous.sha256 !== entry.sha256) {
      throw new Error(`Asset id conflict for ${entry.id}: existing file hash differs`);
    }
    upsertAsset(manifest, entry);
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  }

  async function search({ source, kind, query, limit = 10 }) {
    const count = Math.max(1, Math.min(100, Number(limit) || 10));
    const text = String(query ?? "").trim();
    if (source === "polyhaven") {
      const type = normalizeSearchKind(source, kind);
      const data = await fetchJson(`https://api.polyhaven.com/assets?t=${type}`);
      return Object.entries(data)
        .map(([id, entry]) => ({ id, ...entry }))
        .filter((entry) => textMatches(entry, text))
        .slice(0, count)
        .map((entry) => ({
          id: entry.id,
          name: entry.name ?? entry.id,
          source: "polyhaven",
          kind: type,
          license: "CC0-1.0",
          tags: entry.tags ?? [],
          authors: entry.authors ?? {},
          previewUrl: entry.thumbnail_url ?? null,
          polycount: entry.polycount ?? null,
        }));
    }
    if (source === "ambientcg") {
      normalizeSearchKind(source, kind);
      const url = `https://ambientcg.com/api/v2/full_json?type=Material&q=${encodeURIComponent(text)}&limit=${count}&include=downloadData`;
      const data = await fetchJson(url);
      return (data.foundAssets ?? []).slice(0, count).map((entry) => ({
        id: entry.assetId,
        name: entry.displayName ?? entry.assetId,
        source: "ambientcg",
        kind: "material",
        license: "CC0-1.0",
        tags: entry.tags ?? [],
        previewUrl: null,
      }));
    }
    if (source === "sketchfab") {
      normalizeSearchKind(source, kind);
      const url = `https://api.sketchfab.com/v3/search?type=models&downloadable=true&license=cc0&q=${encodeURIComponent(text)}&count=${count}`;
      const data = await fetchJson(url);
      return (data.results ?? [])
        .filter((entry) => /CC0/i.test(entry.license?.label ?? ""))
        .slice(0, count)
        .map((entry) => ({
          id: entry.uid,
          name: entry.name ?? entry.uid,
          source: "sketchfab",
          kind: "models",
          license: "CC0-1.0",
          tags: [],
          faceCount: entry.faceCount ?? null,
          previewUrl: entry.thumbnailUrl ?? null,
          viewerUrl: entry.viewerUrl ?? null,
        }));
    }
    if (source === "kenney") {
      normalizeSearchKind(source, kind);
      const html = await (
        await fetchResponse(`https://kenney.nl/assets?search=${encodeURIComponent(text)}`)
      ).text();
      const results = [];
      const seen = new Set();
      const linkPattern = /href=['"](?:https?:\/\/kenney\.nl)?\/assets\/([a-z0-9-]+)['"]/gi;
      for (const match of html.matchAll(linkPattern)) {
        const slug = match[1];
        if (seen.has(slug)) continue;
        seen.add(slug);
        results.push({
          id: slug,
          name: slug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
          source: "kenney",
          kind: "pack",
          license: "CC0-1.0",
          tags: [],
          pageUrl: `https://kenney.nl/assets/${slug}`,
        });
        if (results.length >= count) break;
      }
      return results;
    }
    throw new Error(`Unsupported source: ${source}`);
  }

  async function fetchAsset({
    source,
    kind,
    id,
    dest,
    manifestPath,
    projectRoot,
    map,
    resolution = "1k",
    format,
    attribute = "1K-JPG",
  }) {
    if (!["polyhaven", "ambientcg", "sketchfab", "kenney"].includes(source)) {
      throw new Error(`Unsupported source: ${source}`);
    }
    const entryKind = normalizeFetchKind(source, kind);
    if (typeof id !== "string" || !SAFE_ID.test(id)) throw new Error(`Invalid asset id: ${id}`);
    if (!projectRoot) throw new Error("projectRoot is required");
    if (!dest) throw new Error("dest is required");
    const destDir = insideProject(projectRoot, dest, "dest");
    const destRel = relative(resolve(projectRoot), destDir).replaceAll("\\", "/");
    if (!destRel.startsWith(`${destRoot}/`) && destRel !== destRoot)
      throw new Error(`dest must be under ${destRoot}/`);
    if (!manifestPath) throw new Error("manifestPath is required");

    if (source === "kenney") {
      const pageUrl = `https://kenney.nl/assets/${id}`;
      const page = await (await fetchResponse(pageUrl)).text();
      const downloadId = page.match(/data-download-id=['"]([^'"]+)['"]/i)?.[1];
      if (!downloadId) throw new Error(`Kenney download id not found on ${pageUrl}`);
      const titleMatch = page.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
      const title = (titleMatch?.[1] ?? id)
        .replace(/<[^>]+>/g, "")
        .replace(/&amp;/g, "&")
        .trim();
      const link = await fetchJson(
        `https://kenney.nl/download-link/${encodeURIComponent(downloadId)}`,
        {
          headers: { ...API_HEADERS, referer: pageUrl },
        },
      );
      if (!link?.url) throw new Error(`Kenney download link missing for ${id}`);
      const packLimit = Math.max(maxBytes, 256 * 1024 * 1024);
      const archive = await cachedDownload(
        link.url,
        { headers: { ...API_HEADERS, referer: pageUrl } },
        packLimit,
      );
      mkdirSync(destDir, { recursive: true });
      const zipPath = join(destDir, `${id}.zip`);
      writeFileSync(zipPath, archive);
      const extracted = extractZipEntries(archive, () => true, packLimit, packLimit);
      for (const file of extracted) {
        const relativeName = file.name.replaceAll("\\", "/");
        if (
          relativeName.startsWith("/") ||
          relativeName.split("/").some((part) => part === ".." || part === "")
        ) {
          throw new Error(`Kenney archive contains unsafe path: ${file.name}`);
        }
        const target = insideProject(projectRoot, `${destRel}/${relativeName}`, "pack entry");
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, file.data);
      }
      const entry = {
        id: `pack/${id}`,
        kind: "pack",
        path: relative(resolve(projectRoot), zipPath).replaceAll("\\", "/"),
        sha256: createHash("sha256").update(archive).digest("hex"),
        bytes: archive.length,
        source: { type: "downloaded", provider: "kenney", url: link.url },
        license: { spdx: "CC0-1.0", author: "Kenney", attribution: "" },
        title,
        pageUrl,
        files: extracted.length,
      };
      saveEntry(manifestPath, entry);
      return { entry, filePath: zipPath };
    }

    let downloaded;
    let entry;

    if (source === "polyhaven") {
      const info = await fetchJson(`https://api.polyhaven.com/info/${id}`);
      const files = await fetchJson(`https://api.polyhaven.com/files/${id}`);
      const authors = Object.entries(info?.authors ?? {})
        .map(([name, role]) => `${name} (${role})`)
        .join(", ");
      if (entryKind === "model") {
        const fileNode = files?.gltf?.[resolution]?.gltf;
        if (!fileNode?.url) throw new Error(`Poly Haven glTF not found: ${id}/${resolution}`);
        mkdirSync(destDir, { recursive: true });
        for (const [relativeName, included] of Object.entries(fileNode.include ?? {})) {
          const clean = relativeName.replaceAll("\\", "/");
          if (
            !included?.url ||
            clean.startsWith("/") ||
            clean.split("/").some((part) => part === ".." || part === "")
          ) {
            throw new Error(`Invalid Poly Haven include: ${relativeName}`);
          }
          const data = await cachedDownload(included.url);
          const target = insideProject(projectRoot, `${destRel}/${clean}`, "model include");
          mkdirSync(dirname(target), { recursive: true });
          writeFileSync(target, data);
        }
        const buffer = await cachedDownload(fileNode.url);
        const filename = basename(new URL(fileNode.url).pathname) || `${id}_${resolution}.gltf`;
        downloaded = { filename, buffer, url: fileNode.url };
        entry = {
          id: `model/${id}`,
          kind: "model",
          path: `${destRel}/${filename}`,
          source: { type: "downloaded", provider: "polyhaven", url: fileNode.url },
          license: { spdx: "CC0-1.0", author: authors || "Poly Haven", attribution: "" },
          title: info?.name ?? id,
          triangles: Number.isInteger(info?.polycount) ? info.polycount : undefined,
          resolution,
          includes: Object.keys(fileNode.include ?? {}).map((name) => name.replaceAll("\\", "/")),
        };
      } else if (entryKind === "hdri") {
        const hdriFormat = format ?? "hdr";
        const fileNode = files?.hdri?.[resolution]?.[hdriFormat];
        if (!fileNode?.url)
          throw new Error(`Poly Haven HDRI not found: ${id}/${resolution}/${hdriFormat}`);
        const buffer = await cachedDownload(fileNode.url);
        const filename =
          basename(new URL(fileNode.url).pathname) || `${id}_${resolution}.${hdriFormat}`;
        downloaded = { filename, buffer, url: fileNode.url };
        entry = {
          id: `hdri/${id}`,
          kind: "hdri",
          path: `${destRel}/${filename}`,
          source: { type: "downloaded", provider: "polyhaven", url: fileNode.url },
          license: { spdx: "CC0-1.0", author: authors || "Poly Haven", attribution: "" },
          title: info?.name ?? id,
          resolution,
        };
      } else {
        const mapName = map ?? "Diffuse";
        const mapNode = files?.[mapName]?.[resolution];
        const requestedFormat = format ?? "jpg";
        const chosenFormat = mapNode?.[requestedFormat]
          ? requestedFormat
          : mapNode?.jpg
            ? "jpg"
            : "png";
        const fileNode = mapNode?.[chosenFormat];
        if (!fileNode?.url) {
          throw new Error(
            `Poly Haven map not found: ${id}/${mapName}/${resolution}/${requestedFormat}`,
          );
        }
        const filename = `${id}_${mapName}_${resolution}.${chosenFormat}`;
        const buffer = await cachedDownload(fileNode.url);
        downloaded = { filename, buffer, url: fileNode.url };
        entry = {
          id: `${entryKind}/${id}`,
          kind: entryKind,
          path: `${destRel}/${filename}`,
          source: { type: "downloaded", provider: "polyhaven", url: fileNode.url },
          license: { spdx: "CC0-1.0", author: authors || "Poly Haven", attribution: "" },
          title: info?.name ?? id,
          map: mapName,
          resolution,
        };
      }
    } else if (source === "ambientcg") {
      const detail = await fetchJson(
        `https://ambientcg.com/api/v2/full_json?id=${id}&include=downloadData`,
      );
      const asset = detail?.foundAssets?.[0] ?? detail;
      const downloads =
        asset?.downloadFolders?.default?.downloadFiletypeCategories?.zip?.downloads ?? [];
      const picked =
        downloads.find((item) => item.attribute === attribute) ??
        downloads.find((item) => /1K-JPG/i.test(item.attribute ?? "")) ??
        downloads[0];
      if (!picked?.downloadLink) throw new Error(`ambientCG download not found for ${id}`);
      const archive = await cachedDownload(picked.downloadLink);
      const extracted = extractZipEntry(
        archive,
        (name) => /_Color\.(jpg|jpeg|png)$/i.test(name),
        maxBytes,
      );
      const filename = basename(extracted.name).replace(/[^A-Za-z0-9._-]/g, "_");
      downloaded = { filename, buffer: extracted.data, url: picked.downloadLink };
      entry = {
        id: `${entryKind}/${id}`,
        kind: entryKind,
        path: `${destRel}/${filename}`,
        source: { type: "downloaded", provider: "ambientcg", url: picked.downloadLink },
        license: { spdx: "CC0-1.0", author: "ambientCG", attribution: "" },
        title: asset?.displayName ?? id,
        archive: picked.fileName ?? null,
      };
    } else {
      if (!env.SKETCHFAB_API_TOKEN) {
        throw new Error(
          "Sketchfab download requires SKETCHFAB_API_TOKEN in the process environment",
        );
      }
      const token = env.SKETCHFAB_API_TOKEN;
      const detailResponse = await fetchResponse(`https://api.sketchfab.com/v3/models/${id}`, {
        headers: { ...API_HEADERS, Authorization: `Bearer ${token}` },
      });
      const detail = await detailResponse.json();
      const licenseLabel = detail?.license?.label ?? "";
      if (!/CC0/i.test(licenseLabel))
        throw new Error(`Sketchfab asset is not CC0: ${licenseLabel}`);
      const data = await fetchJson(`https://api.sketchfab.com/v3/models/${id}/download`, {
        headers: { ...API_HEADERS, Authorization: `Bearer ${token}` },
      });
      if (!data?.url) throw new Error("Sketchfab download URL is missing");
      const filename = `${id}.glb`;
      downloaded = { filename, buffer: await cachedDownload(data.url), url: data.url };
      entry = {
        id: `model/${id}`,
        kind: "model",
        path: `${destRel}/${filename}`,
        source: { type: "downloaded", provider: "sketchfab", url: data.url },
        license: {
          spdx: "CC0-1.0",
          author: detail?.user?.displayName ?? "Sketchfab",
          attribution: "",
        },
        title: detail?.name ?? id,
        preview: undefined,
      };
    }

    mkdirSync(destDir, { recursive: true });
    const outputPath = insideProject(
      projectRoot,
      `${destRel}/${downloaded.filename}`,
      "asset target",
    );
    const finalDir = resolve(outputPath, "..");
    mkdirSync(finalDir, { recursive: true });
    writeFileSync(outputPath, downloaded.buffer);
    const sha256 = createHash("sha256").update(downloaded.buffer).digest("hex");
    entry.path = relative(resolve(projectRoot), outputPath).replaceAll("\\", "/");
    entry.sha256 = sha256;
    entry.bytes = downloaded.buffer.length;
    delete entry.preview;

    saveEntry(manifestPath, entry);
    return { entry, filePath: outputPath };
  }

  return { search, fetch: fetchAsset };
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith("--")) continue;
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`missing value for ${key}`);
    out[key.slice(2)] = value;
    i += 1;
  }
  return out;
}

function boolFlag(argv, name) {
  return argv.includes(`--${name}`);
}

export async function runCli(argv) {
  const command = argv[0];
  const args = parseArgs(argv.slice(1));
  const projectRoot = resolve(args.project ?? process.cwd());
  const broker = createAssetBroker({
    cacheDir: args.cache ?? join(projectRoot, "Library", "AssetCache"),
    destRoot: args["dest-root"] ?? "Assets",
  });
  if (command === "search") {
    const results = await broker.search({
      source: args.source,
      kind: args.kind,
      query: args.query ?? "",
      limit: args.limit ? Number(args.limit) : args.count ? Number(args.count) : 10,
    });
    for (const result of results) console.log(JSON.stringify(result));
    return results.length > 0 ? 0 : 2;
  }
  if (command === "fetch") {
    const result = await broker.fetch({
      source: args.source,
      kind: args.kind,
      id: args.id,
      dest: args.dest,
      manifestPath: args.manifest,
      projectRoot: args.project ?? process.cwd(),
      map: args.map,
      resolution: args.resolution,
      format: args.format,
      attribute: args.attribute,
    });
    console.log(JSON.stringify(result.entry));
    return 0;
  }
  throw new Error("Usage: asset-broker.mjs search|fetch [options]");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await runCli(process.argv.slice(2));
  } catch (error) {
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
