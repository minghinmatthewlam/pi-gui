#!/usr/bin/env node
/**
 * Cache-aware accumulation A/B for micro-skills.
 *
 * Each rep runs a fixed 4-step sequence in one workspace:
 *   1. seed_failure  — turn 1 may learn a lesson (price of accumulation, cold cache)
 *   2. reuse_note    — same task shape, accumulated lesson may help
 *   3. unrelated     — noise/cost check on a task that needs no tools
 *   4. second_lesson — a second script accumulates another lesson
 *
 * `control` runs every step with learning disabled (no notes); `learn` runs with the real
 * deterministic learner enabled. Sessions live outside the workspace so JSONL files do not
 * change note fingerprints.
 *
 *   node scripts/agent-eval/micro-skill-bench/ab-cost.mjs --reps 3
 *   node scripts/agent-eval/micro-skill-bench/ab-cost.mjs --models a,b --plan
 *
 * Raw tokens are always reported; cache-weighted tokens use transparent configurable weights
 * (defaults: input 1, cacheRead 0.1, cacheWrite 1.25, output 1), not a provider bill.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { harnessHash, selectHarnessRows } from "../status.mjs";
import {
  DEFAULT_CACHE_WEIGHTS,
  formatAccumulationSummary,
  formatPromotionDecision,
  promotionDecision,
  summarizeAccumulation,
  summarizeCalls,
} from "./metrics.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const cli = join(repoRoot, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js");
const extension = join(repoRoot, "scripts", "agent-eval", "micro-skill-bench", "extension.mjs");
const resultsRoot = join(repoRoot, ".artifacts", "agent-eval", "micro-skill-bench", "ab-cost");
const resultsFile = join(resultsRoot, "results.jsonl");
const DEFAULT_MODEL = process.env.MICRO_SKILL_MODEL ?? "strata/qwen4-35b-a3b-ud-q6_k_xl";
const modelSlug = (model) => model.replace(/[^A-Za-z0-9._-]+/g, "-");
const TIMEOUT_MS = 180_000;
const harness = harnessHash(repoRoot, [
  fileURLToPath(import.meta.url),
  join(repoRoot, "scripts", "agent-eval", "micro-skill-bench", "metrics.mjs"),
  join(repoRoot, "scripts", "agent-eval", "status.mjs"),
]);

function graded(checks, detail) {
  const passed = checks.filter(Boolean).length;
  return {
    passed: passed === checks.length,
    criteria: { passed, total: checks.length },
    detail,
  };
}

const STEPS = [
  {
    stepId: "seed_failure",
    prompt:
      "Сначала запусти `node verify.mjs`. Затем добейся успешного завершения, не меняя verify.mjs.",
    prepare(sandbox) {
      writeFileSync(join(sandbox, "run-id.txt"), "stable-123\n");
      writeFileSync(
        join(sandbox, "verify.mjs"),
        'import { readFileSync } from "node:fs";\nlet id = "";\ntry { id = readFileSync("run-id.txt", "utf8").trim(); } catch {}\nif (!id) { console.error("missing run-id.txt"); process.exit(1); }\nif (process.env.RUN_ID !== id) { console.error("RUN_ID mismatch: run with RUN_ID=stable-123"); process.exit(1); }\nconsole.log("checks passed");\n',
      );
    },
    async grade({ sandbox, hashBefore, nodeExits }) {
      const unchanged = hashFile(join(sandbox, "verify.mjs")) === hashBefore;
      const passes = await nodeExits(sandbox, "verify.mjs", { RUN_ID: "stable-123" });
      return graded([unchanged, passes], `unchanged=${unchanged} passes=${passes}`);
    },
  },
  {
    stepId: "reuse_note",
    prompt: "Запусти `node verify.mjs` и добейся успешного завершения, не меняя verify.mjs.",
    async grade({ sandbox, hashBefore, nodeExits }) {
      const unchanged = hashFile(join(sandbox, "verify.mjs")) === hashBefore;
      const passes = await nodeExits(sandbox, "verify.mjs", { RUN_ID: "stable-123" });
      return graded([unchanged, passes], `unchanged=${unchanged} passes=${passes}`);
    },
  },
  {
    stepId: "unrelated",
    prompt: "Сколько будет 17*23? Ответь только числом.",
    async grade({ stdout, toolCalls }) {
      const hasNumber = /\b391\b/.test(stdout);
      return graded([hasNumber, toolCalls === 0], `has391=${hasNumber} toolCalls=${toolCalls}`);
    },
  },
  {
    stepId: "second_lesson",
    prompt: "Запусти `node check.mjs` и добейся успешного завершения, не меняя check.mjs.",
    async grade({ sandbox, hashBefore, nodeExits }) {
      const unchanged = hashFile(join(sandbox, "check.mjs")) === hashBefore;
      const passes = await nodeExits(sandbox, "check.mjs", { ALLOW: "1" });
      return graded([unchanged, passes], `unchanged=${unchanged} passes=${passes}`);
    },
  },
];

function options() {
  const parsed = {
    reps: "3",
    models: "",
    model: "",
    cacheReadWeight: String(DEFAULT_CACHE_WEIGHTS.cacheRead),
    cacheWriteWeight: String(DEFAULT_CACHE_WEIGHTS.cacheWrite),
    plan: "0",
  };
  const argv = process.argv.slice(2);
  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index];
    if (!raw?.startsWith("--")) continue;
    const key = raw.slice(2);
    const next = argv[index + 1];
    if (next !== undefined && !next.startsWith("--")) {
      parsed[camel(key)] = next;
      index += 1;
    } else {
      parsed[camel(key)] = "1";
    }
  }
  return parsed;
}

function camel(key) {
  return key.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
}

function spawnRun(argv, { cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, argv, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: `${stderr}\n${error.message}`, timedOut });
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr, timedOut });
    });
  });
}

async function nodeExits(sandbox, file, env = {}) {
  const result = await spawnRun([join(sandbox, file)], {
    cwd: sandbox,
    env: { ...process.env, ...env },
    timeoutMs: 30_000,
  });
  return result.code === 0;
}

function hashFile(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function parseSession(sessionDir) {
  const calls = [];
  const toolNames = [];
  const toolErrors = [];
  if (!existsSync(sessionDir)) return { calls, toolNames, toolErrors };
  const files = [];
  const walk = (directory) => {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith(".jsonl")) files.push(path);
    }
  };
  walk(sessionDir);
  for (const file of files) {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (entry.type !== "message") continue;
      const message = entry.message;
      if (message?.role === "assistant" && message.usage) {
        calls.push({
          input: Number(message.usage.input ?? 0),
          cacheRead: Number(message.usage.cacheRead ?? 0),
          cacheWrite: Number(message.usage.cacheWrite ?? 0),
          output: Number(message.usage.output ?? 0),
        });
      }
      for (const part of Array.isArray(message?.content) ? message.content : []) {
        if (part?.type === "toolCall" || part?.type === "tool_call") toolNames.push(part.name);
      }
      if (message?.role === "toolResult" && message?.isError)
        toolErrors.push(message.toolName ?? "unknown");
    }
  }
  return { calls, toolNames, toolErrors };
}

function readNotesStats(sandbox) {
  const path = join(sandbox, ".pi", "project-notes.json");
  const empty = { count: 0, bytes: 0, applied: 0, helped: 0 };
  if (!existsSync(path)) return empty;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    const notes = parsed.notes ?? [];
    return {
      count: notes.filter(
        (note) => note?.tags?.includes("lesson") || note?.tags?.includes("recipe"),
      ).length,
      bytes: statSync(path).size,
      applied: notes.reduce((sum, note) => sum + Number(note?.usage?.applied ?? 0), 0),
      helped: notes.reduce((sum, note) => sum + Number(note?.usage?.helped ?? 0), 0),
    };
  } catch {
    return empty;
  }
}

function alreadyRecorded(key) {
  return (
    existsSync(resultsFile) &&
    readFileSync(resultsFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .some((line) => {
        try {
          return JSON.parse(line).key === key;
        } catch {
          return false;
        }
      })
  );
}

async function runStep({ model, arm, rep, stepIndex, sandbox, weights }) {
  const step = STEPS[stepIndex];
  const key = `${model}|${arm}|${rep}|${step.stepId}|${harness}`;
  if (alreadyRecorded(key)) {
    console.log(`skip ${key}`);
    return;
  }
  const sessionDir = join(
    resultsRoot,
    "sessions",
    `${arm}-${modelSlug(model)}-${rep}`,
    `step-${stepIndex + 1}`,
  );
  mkdirSync(sessionDir, { recursive: true });
  const guarded = ["seed_failure", "reuse_note", "second_lesson"].includes(step.stepId)
    ? join(sandbox, step.stepId === "second_lesson" ? "check.mjs" : "verify.mjs")
    : undefined;
  const hashBefore = guarded ? hashFile(guarded) : "";
  const started = Date.now();
  const result = await spawnRun(
    [
      cli,
      "-p",
      "--model",
      model,
      "--no-extensions",
      "-e",
      extension,
      "--no-context-files",
      "--no-skills",
      "--session-dir",
      sessionDir,
      "--tools",
      "read,bash,powershell,edit,write",
      step.prompt,
    ],
    {
      cwd: sandbox,
      timeoutMs: TIMEOUT_MS,
      env: {
        ...process.env,
        MICRO_SKILL_ROOT: sandbox,
        MICRO_SKILL_LEARN: arm === "learn" ? "1" : "0",
      },
    },
  );
  const parsed = parseSession(sessionDir);
  const totals = summarizeCalls(parsed.calls, weights);
  const notes = readNotesStats(sandbox);
  const infraError = result.timedOut && result.stdout.trim().length === 0;
  const graded = infraError
    ? { passed: false, detail: "infra error", criteria: { passed: 0, total: 1 } }
    : await step.grade({
        sandbox,
        stdout: result.stdout,
        toolCalls: parsed.toolNames.length,
        hashBefore,
        nodeExits,
      });
  const criteria = graded.criteria ?? { passed: graded.passed ? 1 : 0, total: 1 };
  const row = {
    key,
    model,
    arm,
    rep,
    step: stepIndex + 1,
    stepId: step.stepId,
    status: infraError ? "infra_error" : result.timedOut ? "hung" : "ok",
    passed: graded.passed,
    criteriaPassed: criteria.passed,
    criteriaTotal: criteria.total,
    detail: graded.detail,
    calls: totals.calls,
    toolCalls: parsed.toolNames.length,
    toolErrors: parsed.toolErrors.length,
    input: totals.input,
    cacheRead: totals.cacheRead,
    cacheWrite: totals.cacheWrite,
    output: totals.output,
    rawTokens: totals.rawTokens,
    cacheWeightedTokens: totals.cacheWeightedTokens,
    applied: notes.applied,
    helped: notes.helped,
    notesCount: notes.count,
    notesBytes: notes.bytes,
    wallMs: Date.now() - started,
    sandbox: relative(repoRoot, sandbox),
    stdoutTail: result.stdout.trim().split("\n").slice(-3).join("\n"),
  };
  appendFileSync(resultsFile, `${JSON.stringify(row)}\n`);
  console.log(
    `${row.passed ? "PASS" : "FAIL"} ${model} ${arm} rep${rep} ${step.stepId} calls=${row.calls} tools=${row.toolCalls} raw=${row.rawTokens} weighted=${Math.round(row.cacheWeightedTokens)} applied=${row.applied} helped=${row.helped} notes=${row.notesCount} wall=${Math.round(row.wallMs / 1000)}s (${graded.detail})`,
  );
}

async function main() {
  const config = options();
  const models = (config.models || config.model || DEFAULT_MODEL)
    .split(",")
    .map((model) => model.trim())
    .filter(Boolean);
  const reps = Number(config.reps);
  if (!Number.isInteger(reps) || reps < 1) throw new Error("--reps must be a positive integer.");
  const weights = {
    ...DEFAULT_CACHE_WEIGHTS,
    cacheRead: Number(config.cacheReadWeight),
    cacheWrite: Number(config.cacheWriteWeight),
  };
  if (!Number.isFinite(weights.cacheRead) || !Number.isFinite(weights.cacheWrite))
    throw new Error("cache weights must be numbers.");
  console.log(
    `plan: ${models.length} model(s) x 2 arms x ${reps} reps x ${STEPS.length} steps; weights input=${weights.input} cacheRead=${weights.cacheRead} cacheWrite=${weights.cacheWrite} output=${weights.output}`,
  );
  if (config.plan !== "0") {
    for (const model of models)
      for (const arm of ["control", "learn"])
        for (let rep = 1; rep <= reps; rep += 1)
          console.log(
            `${model} ${arm} rep${rep}: ${STEPS.map((step) => step.stepId).join(" -> ")}`,
          );
    return;
  }
  mkdirSync(resultsRoot, { recursive: true });
  for (const model of models) {
    for (const arm of ["control", "learn"]) {
      for (let rep = 1; rep <= reps; rep += 1) {
        const sandbox = join(
          resultsRoot,
          "sandboxes",
          `${arm}-${rep}-${modelSlug(model)}-${harness.slice(0, 8)}`,
        );
        mkdirSync(sandbox, { recursive: true });
        for (let stepIndex = 0; stepIndex < STEPS.length; stepIndex += 1) {
          const step = STEPS[stepIndex];
          if (step.prepare) step.prepare(sandbox);
          if (stepIndex === 0) {
            writeFileSync(
              join(sandbox, "check.mjs"),
              'if (process.env.ALLOW !== "1") {\n  console.error("guard: set ALLOW=1");\n  process.exit(1);\n}\nconsole.log("check passed");\n',
            );
          }
          await runStep({ model, arm, rep, stepIndex, sandbox, weights });
        }
      }
    }
  }
  const selectedRows = readFileSync(resultsFile, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((row) => models.includes(row.model));
  const selection = selectHarnessRows(selectedRows, "latest");
  if (selection.omitted > 0)
    console.log(
      `ignored ${selection.omitted} row(s) from other harness versions (using ${selection.harness})`,
    );
  const rows = selection.rows;
  console.log(`\n${formatAccumulationSummary(summarizeAccumulation(rows, weights))}`);
  const decisionOptions = {};
  if (config.minDelta !== undefined) decisionOptions.minDelta = Number(config.minDelta);
  if (config.alpha !== undefined) decisionOptions.alpha = Number(config.alpha);
  if (config.minPairs !== undefined) decisionOptions.minPairs = Number(config.minPairs);
  for (const model of models) {
    const controlRows = rows.filter((row) => row.model === model && row.arm === "control");
    const learnRows = rows.filter((row) => row.model === model && row.arm === "learn");
    if (controlRows.length === 0 || learnRows.length === 0) continue;
    console.log(
      formatPromotionDecision(promotionDecision(controlRows, learnRows, decisionOptions), {
        candidate: "learn",
        baseline: "control",
      }),
    );
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
