#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadManifest } from "./asset-manifest.mjs";
import { decodePng } from "./check-visuals.mjs";
import { UI_PREVIEW_FILES } from "./check-ui-contract.mjs";
import {
  buildCapturesSidecar,
  buildPerfReport,
  collectStartupBundleSize,
  hashBuildDirectory,
  resolveBuildDir,
  sha256File,
  startActionSelectors,
  startPreviewServer,
  stopPreviewServer,
} from "./game-browser-common.mjs";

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

function previewPath(projectRoot, file) {
  return file.startsWith("GameDesign/")
    ? join(projectRoot, file)
    : join(projectRoot, "GameDesign/previews", file);
}

function relativePath(projectRoot, absolutePath) {
  return absolutePath.slice(resolve(projectRoot).length + 1).replaceAll("\\", "/");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const projectRoot = resolve(args.project ?? ".");
  const contractsPath = join(projectRoot, "GameDesign/contracts.json");
  const stylePath = join(projectRoot, "GameDesign/style-bible.json");
  const manifestPath = join(projectRoot, "GameDesign/asset-manifest.json");
  if (!existsSync(contractsPath) || !existsSync(stylePath) || !existsSync(manifestPath)) {
    throw new Error(
      "GameDesign/contracts.json, style-bible.json and asset-manifest.json are required",
    );
  }
  const contracts = JSON.parse(readFileSync(contractsPath, "utf8"));
  const style = JSON.parse(readFileSync(stylePath, "utf8"));
  const manifest = loadManifest(manifestPath);
  const buildDir = resolveBuildDir(projectRoot, contracts);
  if (!buildDir || !existsSync(join(buildDir, "index.html"))) {
    throw new Error(
      "dist/index.html is required; run `npm run build` first (gameflow final does this)",
    );
  }
  if (!contracts.intake?.userConfirmed) {
    throw new Error(
      "contracts.intake.userConfirmed must be true; run intake/apply-intake before capture",
    );
  }
  const screenshots = Array.isArray(contracts.perfQa?.screenshots)
    ? contracts.perfQa.screenshots
    : [];
  const outputFiles = [
    ...new Set([
      ...UI_PREVIEW_FILES,
      ...screenshots.map((s) =>
        String(s).startsWith("GameDesign/") ? s : `GameDesign/previews/${s}`,
      ),
    ]),
  ];

  let chromium;
  try {
    ({ chromium } = await import("@playwright/test"));
  } catch (error) {
    throw new Error(`@playwright/test is required for game:capture: ${error.message}`);
  }
  const { child, url } = await startPreviewServer(projectRoot);
  let browser;
  const errors = [];
  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await context.newPage();
    const consoleErrors = [];
    const requestFailures = [];
    const responses = [];
    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    page.on("pageerror", (error) => consoleErrors.push(error.message));
    page.on("requestfailed", (request) => {
      if (!request.url().endsWith("/favicon.ico")) {
        requestFailures.push(
          `${request.method()} ${request.url()} ${request.failure()?.errorText ?? ""}`,
        );
      }
    });
    page.on("response", (response) => {
      const responseUrl = response.url();
      if (response.status() >= 200 && response.status() < 300) {
        responses.push(responseUrl);
      } else if (response.status() >= 400 && !responseUrl.endsWith("/favicon.ico")) {
        requestFailures.push(`${response.status()} ${responseUrl}`);
      }
    });
    await page.addInitScript(() => {
      window.__gameAudioContexts = 0;
      const OriginalAudioContext = window.AudioContext;
      if (OriginalAudioContext) {
        const Wrapped = new Proxy(OriginalAudioContext, {
          construct(target, argArray) {
            window.__gameAudioContexts += 1;
            return Reflect.construct(target, argArray);
          },
        });
        window.AudioContext = Wrapped;
      }
    });
    await page.goto(url, { waitUntil: "load", timeout: 30_000 });
    await page.waitForFunction(
      () => document.body?.dataset?.ready === "true" || Boolean(document.querySelector("canvas")),
      { timeout: 20_000 },
    );
    await page.waitForTimeout(500);
    await page.evaluate(() => document.fonts?.ready);

    const phaseBefore = await page.evaluate(
      () =>
        document.body?.dataset?.phase ??
        document.body?.dataset?.screen ??
        window.__gameDiagnostics?.snapshot?.()?.phase ??
        "",
    );
    const captured = [];
    const capture = async (relativeFile, phase) => {
      const absolute = previewPath(projectRoot, relativeFile);
      mkdirSync(dirname(absolute), { recursive: true });
      await page.screenshot({ path: absolute });
      const buffer = readFileSync(absolute);
      const image = decodePng(buffer);
      captured.push({
        file: relativePath(projectRoot, absolute),
        phase: phase || phaseBefore || "unknown",
        sha256: sha256File(absolute),
        bytes: buffer.length,
        width: image.width,
        height: image.height,
        buffer,
      });
    };
    await capture("GameDesign/previews/ui-menu.png", phaseBefore || "menu");

    let startActionFound = false;
    for (const selector of startActionSelectors()) {
      const locator = page.locator(selector).first();
      if ((await locator.count()) > 0 && (await locator.isVisible().catch(() => false))) {
        await locator.click();
        startActionFound = true;
        break;
      }
    }
    await page.waitForTimeout(600);
    const phaseAfter = await page.evaluate(
      () =>
        document.body?.dataset?.phase ??
        document.body?.dataset?.screen ??
        window.__gameDiagnostics?.snapshot?.()?.phase ??
        "",
    );
    await capture("GameDesign/previews/ui-hud.png", phaseAfter || "playing");
    for (const file of outputFiles) {
      if (file === "GameDesign/previews/ui-menu.png" || file === "GameDesign/previews/ui-hud.png")
        continue;
      await capture(file, phaseAfter || "playing");
    }

    const rAF = await page.evaluate(
      () =>
        new Promise((resolveFrames) => {
          const samples = [];
          let last = performance.now();
          let count = 0;
          const step = (now) => {
            const dt = now - last;
            last = now;
            if (count > 0) samples.push(dt);
            count += 1;
            if (count < 61) requestAnimationFrame(step);
            else resolveFrames(samples);
          };
          requestAnimationFrame(step);
        }),
    );
    const sorted = [...rAF].sort((a, b) => a - b);
    const avgFrameMs = rAF.reduce((sum, value) => sum + value, 0) / Math.max(1, rAF.length);
    const p95FrameMs =
      sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? avgFrameMs;
    const pageInfo = await page.evaluate(() => {
      const diagnostics =
        window.__gameDiagnostics?.snapshot?.() ??
        window.__flowSandboxDiagnostics?.snapshot?.() ??
        window.__flowSandboxDiagnostics ??
        null;
      const memory = performance.memory?.usedJSHeapSize;
      const text = document.body?.innerText ?? "";
      const title = document.title ?? "";
      const images = [...document.images].map((img) => ({
        src: img.currentSrc || img.src,
        complete: img.complete,
        naturalWidth: img.naturalWidth,
      }));
      return {
        diagnostics,
        heapMB: diagnostics?.heapMB ?? (typeof memory === "number" ? memory / (1024 * 1024) : 0),
        text,
        title,
        images,
        phase: document.body?.dataset?.phase ?? diagnostics?.phase ?? "",
      };
    });
    const fontAsset = manifest.assets.find((asset) => asset.id === style.uiContract?.fontAsset);
    const iconAssets = manifest.assets.filter(
      (asset) =>
        asset.source?.type === "downloaded" && (asset.kind === "icon" || asset.kind === "ui"),
    );
    const fontFile = fontAsset?.path ? basename(fontAsset.path) : "";
    const fontLoaded = Boolean(
      fontFile && responses.some((responseUrl) => responseUrl.includes(fontFile)),
    );
    const iconLoaded =
      iconAssets.some(
        (asset) => asset.path && responses.some((url) => url.includes(basename(asset.path))),
      ) ||
      pageInfo.images.some(
        (image) =>
          image.complete &&
          image.naturalWidth > 0 &&
          iconAssets.some((asset) => asset.path && image.src.includes(basename(asset.path))),
      );
    const diagnostics = pageInfo.diagnostics;
    const drawCalls = Number(diagnostics?.drawCalls ?? 0);
    const triangles = Number(diagnostics?.triangles ?? 0);
    if (!(drawCalls > 0) || !(triangles > 0)) {
      errors.push(
        "window.__gameDiagnostics.snapshot() must expose numeric drawCalls and triangles (see template GameApp)",
      );
    }
    if (!fontLoaded)
      errors.push(`downloaded font ${fontFile || "(missing)"} was not loaded in the browser`);
    if (!iconLoaded) errors.push("downloaded icon/UI asset was not loaded in the browser");
    if (consoleErrors.length) errors.push(`console/page errors: ${consoleErrors.join(" | ")}`);
    if (requestFailures.length) errors.push(`failed requests: ${requestFailures.join(" | ")}`);
    const bundle = collectStartupBundleSize(buildDir);
    const buildHash = hashBuildDirectory(buildDir);
    const perf = buildPerfReport({
      environment: "Playwright Chromium production preview (1280x720)",
      phase: pageInfo.phase || phaseAfter || phaseBefore || "playing",
      avgFrameMs,
      p95FrameMs,
      drawCalls,
      triangles,
      heapMB: Number(pageInfo.heapMB) > 0 ? Number(pageInfo.heapMB) : 0.01,
      initialBundleBytes: bundle.bytes,
      buildHash,
    });
    writeFileSync(
      join(projectRoot, "GameDesign/perf-report.json"),
      `${JSON.stringify(perf, null, 2)}\n`,
      "utf8",
    );
    const sidecar = buildCapturesSidecar({
      viewport: { width: 1280, height: 720 },
      buildHash,
      phaseBefore,
      phaseAfter,
      startActionFound,
      fontLoaded,
      iconLoaded,
      consoleErrors,
      requestFailures,
      errors,
      title: pageInfo.title,
      textSample: pageInfo.text.slice(0, 500),
      captures: captured.map(({ buffer: _buffer, ...entry }) => entry),
    });
    mkdirSync(join(projectRoot, "GameDesign"), { recursive: true });
    writeFileSync(
      join(projectRoot, "GameDesign/captures.json"),
      `${JSON.stringify(sidecar, null, 2)}\n`,
      "utf8",
    );
    if (errors.length) {
      for (const error of errors) console.error(`ERROR: ${error}`);
      process.exitCode = 1;
      return;
    }
    console.log(
      `OK: captured ${captured.length} real screenshots, perf-report.json, captures.json (font=${fontLoaded}, icon=${iconLoaded}, avgFrameMs=${perf.avgFrameMs}, drawCalls=${drawCalls}, triangles=${triangles})`,
    );
  } finally {
    await browser?.close().catch(() => {});
    stopPreviewServer(child);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
