#!/usr/bin/env node
/**
 * Deterministic HTTP contract checks: one scenario in, one report and one exit code out.
 *
 * A scenario is JSON: a `baseUrl` (or `--url`), optional `defaultHeaders`, and `steps`.
 * Each step produces exactly one check. Requests carry method, path, headers and body, so
 * negative inputs (malformed JSON, missing fields, unknown ids) are just steps: the check
 * then asserts the status, headers, JSON shape, latency, and that the response does not
 * leak secrets. A failing check never stops the rest of the scenario.
 *
 *   node tools/http-probe/runner.mjs --scenario scripts/agent-eval/checks/scenarios/orders-api.json --url http://127.0.0.1:4000
 *
 * Exit codes: 0 every check passed, 1 a check failed, 2 the harness failed (bad scenario,
 * unreachable host, invalid JSON). `2` is not a failing service.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SECRET_PATTERNS = [
  /password\s*[=:]/i,
  /"password"\s*:\s*"[^"]+"/i,
  /bearer\s+[a-z0-9\-_.]{10,}/i,
  /api[_-]?key\s*[=:]/i,
  /"token"\s*:\s*"[^"]{8,}"/i,
  /AKIA[0-9A-Z]{16}/,
];

function options() {
  const parsed = { scenario: "", out: "", url: "", timeout: "15000" };
  const argv = process.argv.slice(2);
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index]?.replace(/^--/, "");
    const value = argv[index + 1];
    if (key && value !== undefined) parsed[key] = value;
  }
  return parsed;
}

class HarnessError extends Error {}

function pick(target, path) {
  return path.split(".").reduce((value, key) => (value == null ? undefined : value[key]), target);
}

async function runStep(step, state) {
  const label = step.label ? `${step.label}: ` : "";
  const pass = (detail) => ({ kind: step.kind, passed: true, detail: `${label}${detail}` });
  const fail = (detail) => ({ kind: step.kind, passed: false, detail: `${label}${detail}` });
  switch (step.kind) {
    case "request": {
      const url = new URL(step.path, state.baseUrl).href;
      const started = performance.now();
      const response = await fetch(url, {
        method: step.method ?? "GET",
        headers: { ...state.defaultHeaders, ...(step.headers ?? {}) },
        ...(step.body === undefined
          ? {}
          : { body: typeof step.body === "string" ? step.body : JSON.stringify(step.body) }),
      });
      const text = await response.text();
      const latencyMs = Math.round(performance.now() - started);
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
      state.last = {
        status: response.status,
        headers: response.headers,
        text,
        json,
        latencyMs,
        method: step.method ?? "GET",
        path: step.path,
      };
      return pass(`${state.last.method} ${step.path} -> ${response.status} (${latencyMs} ms)`);
    }
    case "expectStatus":
      if (!state.last) return fail("нет предыдущего запроса");
      return state.last.status === Number(step.status)
        ? pass(`статус ${step.status}`)
        : fail(`статус ${state.last.status}, ожидался ${step.status}`);
    case "expectHeader": {
      const value = state.last?.headers.get(step.name) ?? "";
      return value.includes(String(step.contains ?? ""))
        ? pass(`${step.name}: ${value.slice(0, 60)}`)
        : fail(
            `${step.name} = «${value.slice(0, 60)}», ожидалось вхождение «${step.contains ?? ""}»`,
          );
    }
    case "expectJsonPath": {
      const actual = pick(state.last?.json, step.path);
      if (step.equals === undefined)
        return actual !== undefined
          ? pass(`${step.path} = ${JSON.stringify(actual)}`)
          : fail(`${step.path} отсутствует`);
      return JSON.stringify(actual) === JSON.stringify(step.equals)
        ? pass(`${step.path} = ${JSON.stringify(actual)}`)
        : fail(
            `${step.path} = ${JSON.stringify(actual)}, ожидалось ${JSON.stringify(step.equals)}`,
          );
    }
    case "expectBodyContains":
      return state.last?.text.includes(String(step.text))
        ? pass(`тело содержит «${step.text}»`)
        : fail(`тело не содержит «${step.text}»`);
    case "expectBodyAbsent":
      return !state.last?.text.includes(String(step.text))
        ? pass(`тело не содержит «${step.text}»`)
        : fail(`тело содержит «${step.text}»`);
    case "expectLatency":
      return state.last && state.last.latencyMs <= Number(step.maxMs)
        ? pass(`${state.last.latencyMs} мс ≤ ${step.maxMs} мс`)
        : fail(`${state.last?.latencyMs} мс > ${step.maxMs} мс`);
    case "expectNoSecrets": {
      const hits = SECRET_PATTERNS.filter((pattern) => pattern.test(state.last?.text ?? ""));
      return hits.length === 0
        ? pass("секретов в ответе нет")
        : fail(`похоже на секрет: ${hits.length} совпадений`);
    }
    default:
      throw new HarnessError(`Unknown step kind: ${String(step.kind)}`);
  }
}

const STEP_KINDS = new Set([
  "request",
  "expectStatus",
  "expectHeader",
  "expectJsonPath",
  "expectBodyContains",
  "expectBodyAbsent",
  "expectLatency",
  "expectNoSecrets",
]);

async function main() {
  const config = options();
  if (!config.scenario) throw new HarnessError("--scenario is required");
  const scenarioPath = resolve(config.scenario);
  const scenario = JSON.parse(readFileSync(scenarioPath, "utf8"));
  if (!Array.isArray(scenario.steps) || scenario.steps.length === 0)
    throw new HarnessError("Scenario needs steps");
  for (const [index, step] of scenario.steps.entries()) {
    if (!STEP_KINDS.has(step?.kind))
      throw new HarnessError(`Step ${index + 1}: unknown kind ${String(step?.kind)}`);
  }
  const baseUrl = config.url || scenario.baseUrl;
  if (!baseUrl) throw new HarnessError("baseUrl is required (scenario or --url)");
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const out = resolve(config.out || join(repoRoot, ".artifacts", "http-probe", `${Date.now()}`));
  mkdirSync(out, { recursive: true });

  const state = {
    baseUrl,
    last: undefined,
    defaultHeaders: scenario.defaultHeaders ?? { "content-type": "application/json" },
  };
  const checks = [];
  let harnessError = null;
  const started = Date.now();
  try {
    for (const step of scenario.steps) {
      const check = await runStep(step, state);
      checks.push({ index: checks.length + 1, ...check });
    }
  } catch (error) {
    harnessError = error instanceof Error ? error.message : String(error);
    if (!(error instanceof HarnessError)) harnessError = `request failed: ${harnessError}`;
  }
  const failed = checks.filter((check) => !check.passed);
  const report = {
    ok: !harnessError && failed.length === 0,
    harnessError,
    checks,
    passed: checks.length - failed.length,
    total: checks.length,
    meta: { scenario: relative(repoRoot, scenarioPath), baseUrl, durationMs: Date.now() - started },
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
