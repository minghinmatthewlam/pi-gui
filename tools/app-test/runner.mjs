#!/usr/bin/env node
/**
 * Deterministic browser checks for a web target, batched into one run and one report.
 *
 * A scenario is JSON: a static `root`, an optional `startPath`, and `steps` that each
 * produce exactly one check. Every check is a DOM/browser fact (text, count, visibility,
 * console, request failures) — never an image the model has to look at. The report carries
 * verdicts and artifact paths only, so a text-only model can verify a web app without a
 * vision helper and without a screenshot per assertion.
 *
 *   node tools/app-test/runner.mjs --scenario scripts/agent-eval/checks/scenarios/shop-web.json --root path/to/app
 *
 * Exit codes: 0 all checks passed, 1 a check failed, 2 the harness itself failed (bad
 * scenario, browser launch, static root missing). `2` must never be read as a test failure.
 */
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};
const STEP_TIMEOUT_MS = 5_000;
const RUN_TIMEOUT_MS = 120_000;

function options() {
  const parsed = { scenario: "", root: "", out: "", url: "", timeout: String(RUN_TIMEOUT_MS) };
  const argv = process.argv.slice(2);
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index]?.replace(/^--/, "");
    const value = argv[index + 1];
    if (key && value !== undefined) parsed[key] = value;
  }
  return parsed;
}

class HarnessError extends Error {}

/** Static server whose path containment follows links, not string prefixes. */
async function serveStatic(root) {
  const base = resolve(root);
  const { realpath } = await import("node:fs/promises");
  const baseReal = await realpath(base);
  const server = createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url ?? "/", "http://x").pathname);
      const target = resolve(base, pathname === "/" ? "index.html" : pathname.slice(1));
      const inside = relative(baseReal, target);
      if (inside.startsWith("..") || isAbsolute(inside)) {
        response.writeHead(404);
        response.end();
        return;
      }
      const real = await realpath(target).catch(() => null);
      if (!real || (relative(baseReal, real).startsWith("..") && real !== baseReal)) {
        response.writeHead(404);
        response.end();
        return;
      }
      const data = await readFile(real);
      response.writeHead(200, {
        "content-type": MIME[extname(real)] ?? "application/octet-stream",
        "cache-control": "no-store",
      });
      response.end(data);
    } catch {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  const address = server.address();
  if (!address || typeof address !== "object") throw new HarnessError("No server address");
  return { url: `http://127.0.0.1:${address.port}`, close: () => server.close() };
}

/** Reuse the Chromium this repository already carries, as the eval graders do. */
function chromiumExecutable() {
  if (process.env.PI_APP_TEST_CHROMIUM) return process.env.PI_APP_TEST_CHROMIUM;
  const local = join(
    process.env.LOCALAPPDATA ?? "",
    "ms-playwright",
    "chromium-1243",
    "chrome-win64",
    "chrome.exe",
  );
  return existsSync(local) ? local : undefined;
}

async function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new HarnessError(`${label} timed out after ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const STEP_KINDS = new Set([
  "goto",
  "click",
  "fill",
  "select",
  "press",
  "waitFor",
  "waitForCount",
  "expectText",
  "expectCount",
  "expectVisible",
  "expectHidden",
  "expectConsoleClean",
  "expectNoFailedRequests",
  "screenshot",
]);

function validateScenario(scenario) {
  if (!scenario || typeof scenario !== "object")
    throw new HarnessError("Scenario must be an object");
  if (!Array.isArray(scenario.steps) || scenario.steps.length === 0)
    throw new HarnessError("Scenario needs steps");
  scenario.steps.forEach((step, index) => {
    if (!STEP_KINDS.has(step?.kind))
      throw new HarnessError(`Step ${index + 1}: unknown kind ${String(step?.kind)}`);
    if (step.selector !== undefined && typeof step.selector !== "string")
      throw new HarnessError(`Step ${index + 1}: selector must be a string`);
  });
}

async function runCheck(page, step, state) {
  const timeout = Number(step.timeout ?? STEP_TIMEOUT_MS);
  const label = step.label ? `${step.label}: ` : "";
  const fail = (detail) => ({ kind: step.kind, passed: false, detail: `${label}${detail}` });
  const pass = (detail) => ({ kind: step.kind, passed: true, detail: `${label}${detail}` });
  switch (step.kind) {
    case "goto":
      await page.goto(new URL(step.path ?? "/", state.url).href, { waitUntil: "domcontentloaded" });
      return pass(`открыт ${step.path ?? "/"}`);
    case "click":
      await withTimeout(page.click(step.selector, { timeout }), timeout, `click ${step.selector}`);
      return pass(`клик ${step.selector}`);
    case "fill":
      await page.fill(step.selector, String(step.value ?? ""), { timeout });
      return pass(`ввод в ${step.selector}`);
    case "select":
      await page.selectOption(step.selector, String(step.value), { timeout });
      return pass(`выбор ${step.value} в ${step.selector}`);
    case "press":
      if (step.selector) await page.press(step.selector, step.key, { timeout });
      else await page.keyboard.press(step.key);
      return pass(`клавиша ${step.key}`);
    case "waitFor":
      await page.waitForSelector(step.selector, { state: "visible", timeout });
      return pass(`появился ${step.selector}`);
    case "waitForCount": {
      await page.waitForFunction(
        ({ selector, count }) => document.querySelectorAll(selector).length === count,
        { selector: step.selector, count: Number(step.count) },
        { timeout },
      );
      return pass(`элементов ${step.selector} = ${step.count}`);
    }
    case "expectText": {
      const text = await page.textContent(step.selector, { timeout });
      const actual = (text ?? "").replace(/\s+/g, " ").trim();
      const wanted = String(step.text);
      return actual.includes(wanted)
        ? pass(`${step.selector} содержит «${wanted}»`)
        : fail(`${step.selector} = «${actual.slice(0, 120)}», ожидалось «${wanted}»`);
    }
    case "expectCount": {
      const actual = await page.locator(step.selector).count();
      return actual === Number(step.count)
        ? pass(`${step.selector} = ${actual}`)
        : fail(`${step.selector} = ${actual}, ожидалось ${step.count}`);
    }
    case "expectVisible":
      return (await page.isVisible(step.selector))
        ? pass(`${step.selector} виден`)
        : fail(`${step.selector} не виден`);
    case "expectHidden":
      return (await page.isHidden(step.selector))
        ? pass(`${step.selector} скрыт`)
        : fail(`${step.selector} не скрыт`);
    case "expectConsoleClean":
      return state.consoleErrors.length === 0
        ? pass("консоль без ошибок")
        : fail(`ошибки консоли: ${state.consoleErrors.slice(0, 3).join(" | ")}`);
    case "expectNoFailedRequests":
      return state.failedRequests.length === 0
        ? pass("нет упавших запросов")
        : fail(`запросы: ${state.failedRequests.slice(0, 3).join(" | ")}`);
    case "screenshot": {
      const file = join(
        state.out,
        "screenshots",
        `${String(state.screenshots.length + 1).padStart(2, "0")}.png`,
      );
      mkdirSync(dirname(file), { recursive: true });
      await page.screenshot({ path: file });
      state.screenshots.push(relative(state.repoRoot, file));
      return pass(`скриншот ${state.screenshots.at(-1)}`);
    }
    default:
      throw new HarnessError(`Unhandled step kind ${step.kind}`);
  }
}

async function main() {
  const config = options();
  if (!config.scenario) throw new HarnessError("--scenario is required");
  const scenarioPath = resolve(config.scenario);
  const scenario = JSON.parse(readFileSync(scenarioPath, "utf8"));
  validateScenario(scenario);
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const root = resolve(
    config.root ||
      (scenario.root ? resolve(dirname(scenarioPath), scenario.root) : dirname(scenarioPath)),
  );
  if (!existsSync(root)) throw new HarnessError(`Static root not found: ${root}`);
  const out = resolve(config.out || join(repoRoot, ".artifacts", "app-test", `${Date.now()}`));
  mkdirSync(out, { recursive: true });

  const { chromium } = await import("playwright");
  const web = config.url ? undefined : await serveStatic(root);
  const baseUrl = config.url || web.url;
  const browser = await chromium.launch(
    chromiumExecutable() ? { executablePath: chromiumExecutable() } : {},
  );
  const viewport = scenario.viewport ?? { width: 900, height: 900 };
  const page = await browser.newPage({ viewport });
  const state = {
    url: baseUrl,
    out,
    repoRoot,
    consoleErrors: [],
    failedRequests: [],
    screenshots: [],
  };
  page.on("console", (message) => {
    if (message.type() === "error") state.consoleErrors.push(message.text().slice(0, 200));
  });
  page.on("pageerror", (error) => state.consoleErrors.push(String(error.message).slice(0, 200)));
  page.on("requestfailed", (request) =>
    state.failedRequests.push(`${request.method()} ${request.url().slice(0, 120)} failed`),
  );
  page.on("response", (response) => {
    if (response.status() >= 400)
      state.failedRequests.push(`${response.status()} ${response.url().slice(0, 120)}`);
  });

  const started = Date.now();
  const checks = [];
  let harnessError = null;
  try {
    if (scenario.startPath !== false)
      await page.goto(baseUrl + (scenario.startPath ?? "/"), { waitUntil: "domcontentloaded" });
    for (const step of scenario.steps) {
      const check = await runCheck(page, step, state);
      checks.push({ index: checks.length + 1, ...check });
    }
  } catch (error) {
    harnessError = error instanceof Error ? error.message : String(error);
  } finally {
    await page.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
    web?.close();
  }

  const failed = checks.filter((check) => !check.passed);
  const report = {
    ok: !harnessError && failed.length === 0,
    harnessError,
    checks,
    passed: checks.length - failed.length,
    total: checks.length,
    screenshots: state.screenshots,
    meta: {
      scenario: relative(repoRoot, scenarioPath),
      root,
      url: baseUrl,
      viewport,
      durationMs: Date.now() - started,
    },
  };
  const reportPath = join(out, "report.json");
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(
    JSON.stringify({
      ok: report.ok,
      passed: report.passed,
      total: report.total,
      harnessError,
      report: relative(repoRoot, reportPath),
      failures: failed.map((check) => check.detail),
    }),
  );
  if (harnessError) process.exitCode = 2;
  else if (failed.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.log(
    JSON.stringify({
      ok: false,
      harnessError: error instanceof Error ? error.message : String(error),
    }),
  );
  process.exitCode = 2;
});
