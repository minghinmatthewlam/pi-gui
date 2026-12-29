#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadManifest } from "./asset-manifest.mjs";
import { collectUiSourceText } from "./check-ui-contract.mjs";
import { decodePng } from "./check-visuals.mjs";
import {
  hashBuildDirectory,
  resolveBuildDir,
  sha256File,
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

function nonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function readFileJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function attachPage(page, arrays) {
  page.on("console", (message) => {
    if (message.type() === "error") arrays.consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => arrays.consoleErrors.push(error.message));
  page.on("requestfailed", (request) => {
    if (!request.url().endsWith("/favicon.ico")) {
      arrays.requestFailures.push(`${request.method()} ${request.url()}`);
    }
  });
  page.on("response", (response) => {
    if (response.status() >= 200 && response.status() < 300) arrays.responses.push(response.url());
    else if (response.status() >= 400 && !response.url().endsWith("/favicon.ico")) {
      arrays.requestFailures.push(`${response.status()} ${response.url()}`);
    }
  });
}

async function preparePage(page, url) {
  await page.addInitScript(() => {
    window.__gameAudioContexts = 0;
    const Original = window.AudioContext;
    if (Original) {
      window.AudioContext = new Proxy(Original, {
        construct(target, argArray) {
          window.__gameAudioContexts += 1;
          return Reflect.construct(target, argArray);
        },
      });
    }
  });
  await page.goto(url, { waitUntil: "load", timeout: 30_000 });
  await page.waitForFunction(
    () => document.body?.dataset?.ready === "true" || Boolean(document.querySelector("canvas")),
    { timeout: 20_000 },
  );
  await page.waitForTimeout(400);
  await page.evaluate(() => document.fonts?.ready);
}

function readPhaseInPage(page) {
  return page.evaluate(
    () =>
      document.body?.dataset?.phase ??
      document.body?.dataset?.screen ??
      window.__gameDiagnostics?.snapshot?.()?.phase ??
      "",
  );
}

async function runActions(page, actions, label, failures) {
  if (!Array.isArray(actions)) return;
  for (const [index, action] of actions.entries()) {
    const prefix = `${label} action[${index}]`;
    if (!action || typeof action !== "object") {
      failures.push(`${prefix} must be an object`);
      continue;
    }
    try {
      if (action.type === "click") {
        if (!nonEmpty(action.selector)) {
          failures.push(`${prefix} click requires selector`);
          continue;
        }
        const locator = page.locator(action.selector).first();
        if ((await locator.count()) === 0 || !(await locator.isVisible())) {
          failures.push(`${prefix} click target not visible: ${action.selector}`);
          continue;
        }
        await locator.click();
        await page.waitForTimeout(180);
      } else if (action.type === "key") {
        if (!nonEmpty(action.key)) {
          failures.push(`${prefix} key requires key`);
          continue;
        }
        await page.keyboard.press(action.key);
        await page.waitForTimeout(120);
      } else if (action.type === "keyDown") {
        if (!nonEmpty(action.key)) {
          failures.push(`${prefix} keyDown requires key`);
          continue;
        }
        await page.keyboard.down(action.key);
        await page.waitForTimeout(120);
      } else if (action.type === "keyUp") {
        if (!nonEmpty(action.key)) {
          failures.push(`${prefix} keyUp requires key`);
          continue;
        }
        await page.keyboard.up(action.key);
        await page.waitForTimeout(120);
      } else if (action.type === "hold") {
        if (!nonEmpty(action.key)) {
          failures.push(`${prefix} hold requires key`);
          continue;
        }
        const ms = Number(action.ms);
        if (!(ms > 0) || ms > 120000) {
          failures.push(`${prefix} hold requires ms within (0, 120000]`);
          continue;
        }
        await page.keyboard.down(action.key);
        try {
          await page.waitForTimeout(ms);
        } finally {
          await page.keyboard.up(action.key);
        }
        await page.waitForTimeout(120);
      } else if (action.type === "waitFor") {
        if (!nonEmpty(action.selector)) {
          failures.push(`${prefix} waitFor requires selector`);
          continue;
        }
        await page
          .locator(action.selector)
          .first()
          .waitFor({ state: "visible", timeout: action.timeoutMs ?? 5000 });
      } else if (action.type === "wait") {
        await page.waitForTimeout(Number(action.ms ?? 0));
      } else {
        failures.push(`${prefix} unsupported action type: ${String(action.type)}`);
      }
    } catch (error) {
      failures.push(`${prefix} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  await page.waitForTimeout(200);
}

async function verifyUiElementsForPhase(
  page,
  phase,
  elements,
  manifest,
  failures,
  checks,
  verifiedRoles,
  label,
) {
  if (!Array.isArray(elements) || elements.length === 0) return;
  const matching = elements.filter(
    (element) => element?.screen === phase || (phase === "playing" && element?.screen === "hud"),
  );
  for (const element of matching) {
    const role = String(element.role ?? "")
      .trim()
      .toLowerCase();
    if (!role) continue;
    const selector = element.selector || `[data-ui-role="${role}"]`;
    const locator = page.locator(selector).first();
    const count = await locator.count();
    if (count === 0 || !(await locator.isVisible().catch(() => false))) {
      failures.push(`${label}: UI element role "${role}" is not visible (${selector})`);
      continue;
    }
    const accessible = await locator.evaluate((node) => {
      const parts = [
        node.getAttribute("aria-label") ?? "",
        node.getAttribute("title") ?? "",
        node.textContent ?? "",
        node.getAttribute("alt") ?? "",
      ];
      return parts.join(" ").replace(/\s+/g, " ").trim().toLowerCase();
    });
    let ok = true;
    if (
      nonEmpty(element.label) &&
      !accessible.includes(String(element.label).trim().toLowerCase())
    ) {
      failures.push(
        `${label}: UI element role "${role}" accessible label does not include "${element.label}" (got "${accessible}")`,
      );
      ok = false;
    }
    const iconAsset = manifest.assets.find((asset) => asset?.id === element.iconAsset);
    if (iconAsset?.path) {
      const iconFile = basename(iconAsset.path).toLowerCase();
      const hasIcon = await locator.evaluate((node, expected) => {
        const matches = (value) =>
          String(value ?? "")
            .toLowerCase()
            .includes(expected);
        const inspect = (item) => {
          if (!item) return false;
          if (
            matches(item.currentSrc) ||
            matches(item.src) ||
            matches(item.getAttribute?.("src"))
          ) {
            return true;
          }
          if (matches(getComputedStyle(item).backgroundImage)) return true;
          for (const image of item.querySelectorAll?.("img") ?? []) {
            if (matches(image.currentSrc) || matches(image.src)) return true;
          }
          for (const child of item.querySelectorAll?.("*") ?? []) {
            if (matches(getComputedStyle(child).backgroundImage)) return true;
          }
          return false;
        };
        return inspect(node) || inspect(node.closest?.("button, a, [role=button], img"));
      }, iconFile);
      if (!hasIcon) {
        failures.push(
          `${label}: UI element role "${role}" does not render declared icon ${iconAsset.path}`,
        );
        ok = false;
      }
    }
    verifiedRoles.add(role);
    if (ok) checks.push(`${label}: UI role ${role} visible with label/icon`);
  }
}

function createBrowserContext(browser, options = {}) {
  return browser.newContext({
    viewport: { width: 1280, height: 720 },
    ...(options.reducedMotion ? { reducedMotion: "reduce" } : {}),
  });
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
  const contracts = readFileJson(contractsPath);
  const style = readFileJson(stylePath);
  const manifest = loadManifest(manifestPath);
  const buildDir = resolveBuildDir(projectRoot, contracts);
  if (!buildDir || !existsSync(join(buildDir, "index.html"))) {
    throw new Error("dist/index.html is required; run `npm run build` first");
  }
  const failures = [];
  const checks = [];
  const arrays = { consoleErrors: [], requestFailures: [], responses: [] };
  let chromium;
  try {
    ({ chromium } = await import("@playwright/test"));
  } catch (error) {
    throw new Error(`@playwright/test is required for game:verify: ${error.message}`);
  }
  const { child, url } = await startPreviewServer(projectRoot, 4178);
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const states = Array.isArray(contracts.gameplay?.states) ? contracts.gameplay.states : [];
    const flows = Array.isArray(contracts.gameplay?.verifyFlows)
      ? contracts.gameplay.verifyFlows
      : [];
    if (flows.length === 0) {
      failures.push(
        "contracts.gameplay.verifyFlows is empty; declare runtime flows for every state (menu/playing/gameover/victory/restart)",
      );
    }
    const startFlow = flows.find((flow) => flow?.expectPhase === "playing");
    if (!startFlow) {
      failures.push("contracts.gameplay.verifyFlows must include a flow with expectPhase: playing");
    }

    const baseContext = await createBrowserContext(browser);
    const basePage = await baseContext.newPage();
    attachPage(basePage, arrays);
    await preparePage(basePage, url);
    const initialPhase = await readPhaseInPage(basePage);
    if (states.includes("menu") && initialPhase !== "menu") {
      failures.push(
        `initial phase must be "menu" for declared states; got "${initialPhase || "(none)"}" (expose body[data-phase])`,
      );
    } else {
      checks.push(`initial phase: ${initialPhase || "n/a"}`);
    }
    const uiElements = Array.isArray(style.uiContract?.elementSemantics?.elements)
      ? style.uiContract.elementSemantics.elements
      : [];
    const uiRequiredRoles = Array.isArray(style.uiContract?.elementSemantics?.requiredRoles)
      ? style.uiContract.elementSemantics.requiredRoles
      : [];
    const verifiedUiRoles = new Set();
    await verifyUiElementsForPhase(
      basePage,
      initialPhase || "menu",
      uiElements,
      manifest,
      failures,
      checks,
      verifiedUiRoles,
      "menu",
    );
    const initialText = await basePage.evaluate(() => document.body?.innerText ?? "");
    for (const text of contracts.copy?.requiredStrings?.menu ?? []) {
      if (!initialText.includes(text))
        failures.push(`menu copy missing from rendered DOM: "${text}"`);
    }
    const title = await basePage.title();
    if (
      nonEmpty(contracts.copy?.title) &&
      !initialText.includes(contracts.copy.title) &&
      !title.includes(contracts.copy.title)
    ) {
      failures.push(`copy.title "${contracts.copy.title}" is not rendered in page title/body`);
    }

    if (startFlow) {
      await runActions(basePage, startFlow.actions, `flow ${startFlow.id ?? "start"}`, failures);
      const playingPhase = await readPhaseInPage(basePage);
      if (states.includes("playing") && playingPhase !== "playing") {
        failures.push(`after start expected phase "playing"; got "${playingPhase || "(none)"}"`);
      } else {
        checks.push(`phase after start: ${playingPhase || "n/a"}`);
      }
      const playingText = await basePage.evaluate(() => document.body?.innerText ?? "");
      for (const text of contracts.copy?.requiredStrings?.controls ?? []) {
        if (!playingText.includes(text)) {
          failures.push(`controls copy missing from rendered DOM after start: "${text}"`);
        }
      }
      await verifyUiElementsForPhase(
        basePage,
        playingPhase || "playing",
        uiElements,
        manifest,
        failures,
        checks,
        verifiedUiRoles,
        "playing",
      );
      const cueCount = Array.isArray(contracts.audio?.cues) ? contracts.audio.cues.length : 0;
      if (cueCount > 0 && contracts.audio?.autoplayUnlock !== false) {
        const audioContexts = await basePage.evaluate(() => window.__gameAudioContexts ?? 0);
        if (!(audioContexts > 0))
          failures.push("AudioContext was not created after the start gesture");
        else checks.push(`AudioContext created after gesture: ${audioContexts}`);
      }
      const buses = Array.isArray(contracts.audio?.volumeControls)
        ? contracts.audio.volumeControls
        : [];
      if (buses.length > 0) {
        const missingBuses = await basePage.evaluate((names) => {
          const elements = [
            ...document.querySelectorAll("input, button, select, [role=slider], [role=button]"),
          ];
          const labels = elements
            .filter((el) => {
              const rect = el.getBoundingClientRect();
              return rect.width > 0 && rect.height > 0;
            })
            .map((el) => {
              const label = el.labels?.[0]?.textContent ?? "";
              return [
                el.getAttribute("aria-label") ?? "",
                el.getAttribute("title") ?? "",
                el.id ?? "",
                el.getAttribute("name") ?? "",
                label,
                el.textContent ?? "",
              ]
                .join(" ")
                .toLowerCase();
            });
          return names.filter(
            (name) => !labels.some((label) => label.includes(String(name).toLowerCase())),
          );
        }, buses);
        if (missingBuses.length > 0) {
          failures.push(
            `audio volume controls missing from rendered interactive UI: ${missingBuses.join(", ")}`,
          );
        } else {
          checks.push(`volume controls present: ${buses.join(", ")}`);
        }
      }
    }

    for (const banned of ["{{TITLE}}", ...(contracts.copy?.forbidden ?? [])]) {
      if (
        nonEmpty(banned) &&
        `${initialText}\n${await basePage.evaluate(() => document.body?.innerText ?? "")}`
          .toLowerCase()
          .includes(banned.toLowerCase())
      ) {
        failures.push(`forbidden copy string visible in DOM: "${banned}"`);
      }
    }
    if (
      `${initialText}\n${await basePage.evaluate(() => document.body?.innerText ?? "")}`.includes(
        "\uFFFD",
      )
    ) {
      failures.push("DOM text contains replacement characters (tofu/mojibake)");
    }

    const fontAsset = manifest.assets.find((asset) => asset.id === style.uiContract?.fontAsset);
    const iconAssets = manifest.assets.filter(
      (asset) =>
        asset.source?.type === "downloaded" && (asset.kind === "icon" || asset.kind === "ui"),
    );
    const fontFile = fontAsset?.path ? basename(fontAsset.path) : "";
    if (!fontFile || !arrays.responses.some((responseUrl) => responseUrl.includes(fontFile))) {
      failures.push(`downloaded font ${fontFile || "(missing)"} was not loaded by the page`);
    } else checks.push(`font loaded: ${fontFile}`);
    const iconLoaded =
      iconAssets.some(
        (asset) =>
          asset.path &&
          arrays.responses.some((responseUrl) => responseUrl.includes(basename(asset.path))),
      ) ||
      (await basePage.evaluate(() =>
        [...document.images].some(
          (img) => img.complete && img.naturalWidth > 0 && /assets\//.test(img.src),
        ),
      ));
    if (!iconLoaded) failures.push("downloaded icon/UI asset was not loaded by the page");
    else checks.push("icon asset loaded");

    await basePage.keyboard.press("Tab");
    const focusTag = await basePage.evaluate(() => document.activeElement?.tagName ?? "NONE");
    if (focusTag === "BODY" || focusTag === "NONE") {
      failures.push("Tab did not move focus to an interactive element");
    } else checks.push(`focus after Tab: ${focusTag}`);
    await basePage.keyboard.press("Escape");

    for (const viewport of contracts.controls?.viewports ?? []) {
      await basePage.setViewportSize({ width: viewport.width, height: viewport.height });
      await basePage.waitForTimeout(200);
      const layout = await basePage.evaluate((minTarget) => {
        const overflowX = document.documentElement.scrollWidth > window.innerWidth + 1;
        const overflowY = document.documentElement.scrollHeight > window.innerHeight + 1;
        const smallTargets = [];
        for (const el of document.querySelectorAll("button, [role=button], a, input[type=range]")) {
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          if (rect.width < minTarget - 1 || rect.height < minTarget - 1) {
            smallTargets.push(
              `${el.tagName.toLowerCase()} ${Math.round(rect.width)}x${Math.round(rect.height)}`,
            );
          }
        }
        return { overflowX, overflowY, smallTargets };
      }, contracts.controls?.touchTargetPx ?? 44);
      if (layout.overflowX || layout.overflowY) {
        failures.push(`viewport ${viewport.width}x${viewport.height} overflows the page`);
      }
      if (layout.smallTargets.length) {
        failures.push(
          `viewport ${viewport.width}x${viewport.height}: touch targets below ${contracts.controls?.touchTargetPx ?? 44}px: ${layout.smallTargets.slice(0, 4).join(", ")}`,
        );
      }
      checks.push(
        `viewport ${viewport.width}x${viewport.height}: no overflow, ${layout.smallTargets.length} small targets`,
      );
    }
    await baseContext.close();
    const flowScreenshots = [];

    for (const flow of flows) {
      if (!flow || !nonEmpty(flow.id) || !nonEmpty(flow.expectPhase)) {
        failures.push("each gameplay.verifyFlows entry requires id and expectPhase");
        continue;
      }
      const context = await createBrowserContext(browser);
      const page = await context.newPage();
      attachPage(page, arrays);
      await preparePage(page, url);
      await runActions(page, flow.actions, `flow ${flow.id}`, failures);
      const actualPhase = await readPhaseInPage(page);
      if (actualPhase !== flow.expectPhase) {
        failures.push(
          `flow ${flow.id}: expected phase "${flow.expectPhase}", got "${actualPhase || "(none)"}"`,
        );
      } else {
        checks.push(`flow ${flow.id}: phase ${actualPhase}`);
      }
      const text = await page.evaluate(() => document.body?.innerText ?? "");
      const expectedTexts = Array.isArray(flow.expectText) ? flow.expectText : [];
      let textFailure = false;
      for (const expected of expectedTexts) {
        if (nonEmpty(expected) && !text.includes(expected)) {
          failures.push(`flow ${flow.id}: required rendered text missing: "${expected}"`);
          textFailure = true;
        }
      }
      if (!textFailure && expectedTexts.length > 0)
        checks.push(`flow ${flow.id}: rendered text ok`);
      if (flow.expectPhase === "playing") {
        for (const expected of contracts.copy?.requiredStrings?.controls ?? []) {
          if (!text.includes(expected)) {
            failures.push(
              `flow ${flow.id}: controls copy missing after reaching playing: "${expected}"`,
            );
          }
        }
      }
      await verifyUiElementsForPhase(
        page,
        actualPhase,
        uiElements,
        manifest,
        failures,
        checks,
        verifiedUiRoles,
        `flow ${flow.id}`,
      );
      if (actualPhase && actualPhase !== "menu") {
        const safeId =
          String(flow.id)
            .replace(/[^a-zA-Z0-9_-]+/g, "-")
            .replace(/^-+|-+$/g, "") || `flow-${flow.id}`;
        const relativeFile = `GameDesign/previews/flow-${safeId}.png`;
        const absoluteFile = join(projectRoot, relativeFile);
        try {
          mkdirSync(dirname(absoluteFile), { recursive: true });
          await page.screenshot({ path: absoluteFile });
          const buffer = readFileSync(absoluteFile);
          const image = decodePng(buffer);
          flowScreenshots.push({
            flowId: flow.id,
            phase: actualPhase,
            file: relativeFile,
            sha256: sha256File(absoluteFile),
            bytes: buffer.length,
            width: image.width,
            height: image.height,
          });
          checks.push(`flow ${flow.id}: screenshot ${relativeFile}`);
        } catch (error) {
          failures.push(
            `flow ${flow.id}: screenshot failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      await context.close();
    }

    const reducedContext = await createBrowserContext(browser, { reducedMotion: true });
    const reducedPage = await reducedContext.newPage();
    attachPage(reducedPage, arrays);
    await preparePage(reducedPage, url);
    const reducedActive = await reducedPage.evaluate(
      () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    );
    if (!reducedActive)
      failures.push("reduced-motion browser context did not report reduce preference");
    else checks.push("reduced-motion load passed");
    await reducedContext.close();

    for (const requiredRole of uiRequiredRoles) {
      const normalized = String(requiredRole ?? "")
        .trim()
        .toLowerCase();
      if (normalized && !verifiedUiRoles.has(normalized)) {
        failures.push(
          `required UI semantic role "${requiredRole}" was not verified on any reached screen/flow`,
        );
      }
    }
    if (arrays.consoleErrors.length) {
      failures.push(`console/page errors: ${arrays.consoleErrors.join(" | ")}`);
    }
    if (arrays.requestFailures.length) {
      failures.push(`failed requests: ${arrays.requestFailures.join(" | ")}`);
    }

    const buildHash = hashBuildDirectory(buildDir);
    const report = {
      ok: failures.length === 0,
      generatedAt: new Date().toISOString(),
      browser: "Chromium",
      buildHash,
      checks,
      failures,
      screenshots: flowScreenshots,
      sourceScanned: collectUiSourceText(projectRoot).length > 0,
    };
    writeFileSync(
      join(projectRoot, "GameDesign/verify-report.json"),
      `${JSON.stringify(report, null, 2)}\n`,
      "utf8",
    );
    if (failures.length) {
      for (const failure of failures) console.error(`ERROR: ${failure}`);
      process.exitCode = 1;
      return;
    }
    console.log(`OK: contract verification passed (${checks.length} checks)`);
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
