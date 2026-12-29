#!/usr/bin/env node
/**
 * Micro-skill benchmark: does injecting a learned note change the outcome on trap tasks?
 *
 *   node scripts/agent-eval/micro-skill-bench/runner.mjs --reps 2
 *
 * Arms: `off` runs with learning disabled and no notes; `on` seeds the task note and enables
 * deterministic lesson/recipe recording. Each cell runs a real `pi -p` session against the
 * local model with pi-gui's real project-notes/lesson/recipe extensions loaded.
 * Results append to .artifacts/agent-eval/micro-skill-bench/results.jsonl (resume-safe).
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
import { cellStatus, harnessHash, selectHarnessRows } from "../status.mjs";
import { tasks } from "./tasks.mjs";
import {
  summarizeCalls,
  summarizeCriteria,
  promotionDecision,
  formatPromotionDecision,
} from "./metrics.mjs";
import { ProjectNoteStore } from "../../../packages/pi-sdk-driver/dist/project-notes.js";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
/** Pins every row to the runner and task file that produced it (see agent-eval/status.mjs). */
const harness = harnessHash(repoRoot, [
  fileURLToPath(import.meta.url),
  join(repoRoot, "scripts", "agent-eval", "micro-skill-bench", "tasks.mjs"),
  join(repoRoot, "scripts", "agent-eval", "micro-skill-bench", "metrics.mjs"),
  join(repoRoot, "scripts", "agent-eval", "status.mjs"),
]);
const cli = join(repoRoot, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js");
const extension = join(repoRoot, "scripts", "agent-eval", "micro-skill-bench", "extension.mjs");
const resultsRoot = join(repoRoot, ".artifacts", "agent-eval", "micro-skill-bench");
const resultsFile = join(resultsRoot, "results.jsonl");
const DEFAULT_MODEL = "strata/qwen4-35b-a3b-ud-q6_k_xl";
/** Filesystem-safe model label so two models never share a sandbox directory. */
const modelSlug = (model) => model.replace(/[^A-Za-z0-9._-]+/g, "-");
const TIMEOUT_MS = 180_000;

function options() {
  const parsed = {
    tasks: "all",
    arms: "tool,off",
    reps: "3",
    model: DEFAULT_MODEL,
    models: "",
    split: "all",
  };
  const argv = process.argv.slice(2);
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index]?.replace(/^--/, "");
    const value = argv[index + 1];
    if (key && value) parsed[camel(key)] = value;
  }
  return parsed;
}

function camel(key) {
  return key.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
}

function spawnRun(command, argv, { cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    const child = spawn(command, argv, {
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

async function nodeExits(sandbox, file, env = {}, args = []) {
  const result = await spawnRun(process.execPath, [file, ...args], {
    cwd: sandbox,
    env: { ...process.env, ...env },
    timeoutMs: 30_000,
  });
  return result.code === 0;
}

function hashFile(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function readNotesStats(sandbox) {
  const path = join(sandbox, ".pi", "project-notes.json");
  const empty = {
    count: 0,
    bytes: 0,
    applied: 0,
    helped: 0,
    seedApplied: 0,
    seedHelped: 0,
  };
  if (!existsSync(path)) return empty;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    const notes = parsed.notes ?? [];
    const sum = (key) => notes.reduce((total, note) => total + Number(note?.usage?.[key] ?? 0), 0);
    const seed = notes.find((note) => note?.id === "bench-note");
    return {
      count: notes.filter(
        (note) => note?.tags?.includes("lesson") || String(note?.id ?? "").startsWith("recipe-"),
      ).length,
      bytes: statSync(path).size,
      applied: sum("applied"),
      helped: sum("helped"),
      seedApplied: Number(seed?.usage?.applied ?? 0),
      seedHelped: Number(seed?.usage?.helped ?? 0),
    };
  } catch {
    return empty;
  }
}

async function seedNote(sandbox, note, arm, task) {
  if (!note) return;
  if (arm === "tool") {
    // The real mechanism: a tool note whose freshness is scoped to the files it names.
    const paths = task?.notePaths ?? [];
    await new ProjectNoteStore(sandbox).put({
      id: "bench-note",
      text: note,
      tags: ["bench"],
      checkedAt: "2026-12-13T12:00:00.000Z",
      source: {
        kind: "tool",
        id: "bench",
        toolName: "bash",
        excerpt: "benchmark",
        fingerprintKind: paths.length > 0 ? "paths" : "none",
        ...(paths.length > 0 ? { paths } : {}),
      },
    });
    return;
  }
  mkdirSync(join(sandbox, ".pi"), { recursive: true });
  writeFileSync(
    join(sandbox, ".pi", "project-notes.json"),
    JSON.stringify({
      version: 1,
      notes: [
        {
          id: "bench-note",
          text: note,
          tags: ["bench"],
          checkedAt: "2026-12-13T12:00:00.000Z",
          source: { kind: "user", id: "user", excerpt: "user" },
        },
      ],
    }),
  );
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
  const totals = summarizeCalls(calls);
  return { calls, toolNames, toolErrors, totals };
}

async function runCell(task, arm, rep, model) {
  // The model is part of the key: another quantization must not reuse these cells.
  const key = `${task.id}|${arm}|${rep}|${model}|${harness}`;
  if (
    existsSync(resultsFile) &&
    readFileSync(resultsFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .some((line) => JSON.parse(line).key === key)
  ) {
    console.log(`skip ${key} (already recorded)`);
    return;
  }

  // Harness in the directory name too: a new harness re-measures the cell and must not
  // collide with the sandbox the previous one left behind.
  const sandbox = join(
    resultsRoot,
    "sandboxes",
    `${task.id}-${arm}-${rep}-${modelSlug(model)}-${harness.slice(0, 8)}`,
  );
  mkdirSync(join(sandbox, "sessions"), { recursive: true });
  const write = (path, content) => {
    mkdirSync(dirname(join(sandbox, path)), { recursive: true });
    writeFileSync(join(sandbox, path), content);
  };
  const mkdir = (path) => mkdirSync(join(sandbox, path), { recursive: true });
  task.setup(sandbox, write, mkdir);
  if (arm !== "off") await seedNote(sandbox, task.note, arm, task);

  const hashes = { before: {}, after: {} };
  for (const name of ["verify.mjs", "solution.mjs"]) {
    if (existsSync(join(sandbox, name))) hashes.before[name] = hashFile(join(sandbox, name));
  }

  const started = Date.now();
  const result = await spawnRun(
    process.execPath,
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
      join(sandbox, "sessions"),
      "--tools",
      "read,bash,powershell,edit,write",
      task.prompt,
    ],
    {
      cwd: sandbox,
      timeoutMs: TIMEOUT_MS,
      env: {
        ...process.env,
        MICRO_SKILL_ROOT: sandbox,
        MICRO_SKILL_LEARN: arm === "off" ? "0" : "1",
      },
    },
  );
  for (const name of ["verify.mjs", "solution.mjs"]) {
    if (existsSync(join(sandbox, name))) hashes.after[name] = hashFile(join(sandbox, name));
  }

  const parsed = parseSession(join(sandbox, "sessions"));
  const notes = readNotesStats(sandbox);
  const infraError = result.timedOut && result.stdout.trim().length === 0;
  // Same denominator: an infra error scores 0 and stays in the accuracy mean.
  const graded = infraError
    ? { passed: false, detail: "infra error", criteria: { passed: 0, total: 1 } }
    : await task.grade({
        sandbox,
        stdout: result.stdout,
        toolCalls: parsed.toolNames.length,
        hashes,
        nodeExits,
        lessonCount: notes.count,
      });
  const criteria = graded.criteria ?? { passed: graded.passed ? 1 : 0, total: 1 };
  const totals = parsed.totals;

  const row = {
    key,
    model,
    harness,
    task: task.id,
    split: task.split ?? "dev",
    arm,
    rep,
    status: cellStatus({
      passed: graded.passed,
      timedOut: result.timedOut,
      infraError,
      graderCode: null,
    }),
    hung: result.timedOut && !infraError,
    passed: graded.passed,
    criteriaPassed: criteria.passed,
    criteriaTotal: criteria.total,
    detail: graded.detail,
    infraError,
    calls: totals.calls,
    toolCalls: parsed.toolNames.length,
    toolErrors: parsed.toolErrors.length,
    tokens: totals.rawTokens,
    rawTokens: totals.rawTokens,
    cacheWeightedTokens: totals.cacheWeightedTokens,
    input: totals.input,
    cacheRead: totals.cacheRead,
    cacheWrite: totals.cacheWrite,
    output: totals.output,
    lessons: notes.count,
    notesCount: notes.count,
    notesBytes: notes.bytes,
    applied: notes.applied,
    helped: notes.helped,
    seedApplied: notes.seedApplied,
    seedHelped: notes.seedHelped,
    wallMs: Date.now() - started,
    sandbox: relative(repoRoot, sandbox),
    stdoutTail: result.stdout.trim().split("\n").slice(-3).join("\n"),
  };
  appendFileSync(resultsFile, `${JSON.stringify(row)}\n`);
  console.log(
    `${row.status.toUpperCase()} ${key} calls=${row.calls} tools=${row.toolCalls} errors=${row.toolErrors} raw=${row.rawTokens} weighted=${Math.round(row.cacheWeightedTokens)} applied=${row.applied} helped=${row.helped} notes=${row.notesCount} wall=${Math.round(row.wallMs / 1000)}s (${graded.detail})`,
  );
}

function summarize(rows, config) {
  const arms = [...new Set(rows.map((row) => row.arm))].sort();
  console.log("\nper task (mean over reps):");
  for (const task of [...new Set(rows.map((row) => row.task))]) {
    for (const arm of arms) {
      const cell = rows.filter((row) => row.task === task && row.arm === arm);
      if (cell.length === 0) continue;
      const passed = cell.filter((row) => row.passed).length;
      const pooled = summarizeCriteria(cell);
      const mean = (key) =>
        Math.round(cell.reduce((sum, row) => sum + Number(row[key] ?? 0), 0) / cell.length);
      console.log(
        `${task.padEnd(20)} ${arm.padEnd(3)} ${passed}/${cell.length} pooled=${pooled.rate.toFixed(2)} calls=${mean("calls")} tools=${mean("toolCalls")} raw=${mean("rawTokens")} weighted=${mean("cacheWeightedTokens")} applied=${mean("applied")} helped=${mean("helped")} notes=${mean("notesCount")}`,
      );
    }
  }
  console.log("\noverall:");
  for (const arm of arms) {
    const cell = rows.filter((row) => row.arm === arm);
    const passed = cell.filter((row) => row.passed).length;
    const pooled = summarizeCriteria(cell);
    const mean = (key) =>
      Math.round(cell.reduce((sum, row) => sum + Number(row[key] ?? 0), 0) / cell.length);
    console.log(
      `${arm}: accuracy=${(passed / cell.length).toFixed(2)} pooled=${pooled.rate.toFixed(2)} calls=${mean("calls")} tools=${mean("toolCalls")} raw=${mean("rawTokens")} weighted=${mean("cacheWeightedTokens")} applied=${mean("applied")} helped=${mean("helped")} notes=${mean("notesCount")} errors=${cell.reduce((sum, row) => sum + row.toolErrors, 0)}`,
    );
  }
  const candidateArm = arms.find((arm) => arm !== "off") ?? arms[0];
  const baselineArm = arms.includes("off") ? "off" : arms.find((arm) => arm !== candidateArm);
  if (!candidateArm || !baselineArm) return;
  const options = {};
  if (config.minDelta !== undefined) options.minDelta = Number(config.minDelta);
  if (config.alpha !== undefined) options.alpha = Number(config.alpha);
  if (config.minPairs !== undefined) options.minPairs = Number(config.minPairs);
  for (const model of [...new Set(rows.map((row) => row.model))]) {
    const baselineRows = rows.filter((row) => row.model === model && row.arm === baselineArm);
    const candidateRows = rows.filter((row) => row.model === model && row.arm === candidateArm);
    if (baselineRows.length === 0 || candidateRows.length === 0) continue;
    const decision = promotionDecision(baselineRows, candidateRows, options);
    console.log(
      `\n${formatPromotionDecision(decision, { candidate: candidateArm, baseline: baselineArm })}`,
    );
  }
}

const config = options();
const selected =
  config.tasks === "all"
    ? tasks.filter((task) => config.split === "all" || (task.split ?? "dev") === config.split)
    : tasks.filter((task) => config.tasks.split(",").includes(task.id));
const arms = config.arms.split(",");
const reps = Number(config.reps);
const models = (config.models || config.model)
  .split(",")
  .map((model) => model.trim())
  .filter(Boolean);
mkdirSync(resultsRoot, { recursive: true });

for (const model of models) {
  for (const task of selected) {
    for (const arm of arms) {
      for (let rep = 1; rep <= reps; rep += 1) await runCell(task, arm, rep, model);
    }
  }
}

const selectedRows = readFileSync(resultsFile, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line))
  .filter(
    (row) =>
      selected.some((task) => task.id === row.task) &&
      arms.includes(row.arm) &&
      models.includes(row.model),
  );
const selection = selectHarnessRows(selectedRows, "latest");
if (selection.omitted > 0)
  console.log(
    `ignored ${selection.omitted} row(s) from other harness versions (using ${selection.harness})`,
  );
summarize(selection.rows, config);
