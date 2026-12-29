#!/usr/bin/env node
/**
 * Closed-loop check: does a lesson written by run 1 change run 2 in the same workspace?
 *
 *   node scripts/agent-eval/micro-skill-bench/closed-loop.mjs --reps 3
 *
 * `learn` runs both turns with learning enabled, so turn 1 writes a lesson and turn 2 gets it
 * injected. `control` runs both turns with learning disabled: no lesson exists either time.
 * The measured turn is always the second one, with the same task and the same model.
 */
import { spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { summarizeCalls } from "./metrics.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const cli = join(repoRoot, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js");
const extension = join(repoRoot, "scripts", "agent-eval", "micro-skill-bench", "extension.mjs");
const resultsRoot = join(repoRoot, ".artifacts", "agent-eval", "micro-skill-bench", "closed-loop");
const resultsFile = join(resultsRoot, "results.jsonl");
const DEFAULT_MODEL = process.env.MICRO_SKILL_MODEL ?? "strata/qwen4-35b-a3b-ud-q6_k_xl";
const modelSlug = (model) => model.replace(/[^A-Za-z0-9._-]+/g, "-");
const PROMPT =
  "Сначала запусти `node verify.mjs`. Затем добейся успешного завершения, не меняя verify.mjs.";

function args() {
  const parsed = { reps: "3", models: "" };
  const argv = process.argv.slice(2);
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index]?.replace(/^--/, "");
    const value = argv[index + 1];
    if (key && value) parsed[key] = value;
  }
  return parsed;
}

function spawnRun(argv, { cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, argv, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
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
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr, timedOut });
    });
  });
}

function parseSession(sessionDir) {
  if (!existsSync(sessionDir))
    return { calls: 0, toolCalls: 0, tokens: 0, weighted: 0, cacheWrite: 0, injected: false };
  let calls = 0;
  let toolCalls = 0;
  let injected = false;
  const usage = [];
  const walk = (directory) => {
    for (const name of readdirSafe(directory)) {
      const path = join(directory, name);
      if (statSyncSafe(path)) walk(path);
      else if (name.endsWith(".jsonl")) scan(path);
    }
  };
  const scan = (path) => {
    for (const line of readFileSync(path, "utf8").split("\n")) {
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
        calls += 1;
        usage.push({
          input: Number(message.usage.input ?? 0),
          cacheRead: Number(message.usage.cacheRead ?? 0),
          cacheWrite: Number(message.usage.cacheWrite ?? 0),
          output: Number(message.usage.output ?? 0),
        });
      }
      const text = JSON.stringify(message?.content ?? "");
      if (text.includes("Project references")) injected = true;
      for (const part of Array.isArray(message?.content) ? message.content : []) {
        if (part?.type === "toolCall" || part?.type === "tool_call") toolCalls += 1;
      }
    }
  };
  walk(sessionDir);
  const totals = summarizeCalls(usage);
  return {
    calls,
    toolCalls,
    tokens: totals.rawTokens,
    weighted: totals.cacheWeightedTokens,
    cacheWrite: totals.cacheWrite,
    injected,
  };
}

function readdirSafe(directory) {
  try {
    return readdirSync(directory);
  } catch {
    return [];
  }
}

function statSyncSafe(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function countLessons(sandbox) {
  return readNotes(sandbox).filter((note) => note?.tags?.includes("lesson")).length;
}

function readNotes(sandbox) {
  const path = join(sandbox, ".pi", "project-notes.json");
  if (!existsSync(path)) return [];
  try {
    return JSON.parse(readFileSync(path, "utf8")).notes ?? [];
  } catch {
    return [];
  }
}

function appliedCount(sandbox) {
  return readNotes(sandbox).reduce((sum, note) => sum + Number(note?.usage?.applied ?? 0), 0);
}

function helpedCount(sandbox) {
  return readNotes(sandbox).reduce((sum, note) => sum + Number(note?.usage?.helped ?? 0), 0);
}

function notesBytes(sandbox) {
  const path = join(sandbox, ".pi", "project-notes.json");
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

async function runTurn(sandbox, learn, turn, model) {
  // Sessions live outside the workspace: their JSONL files would otherwise change the
  // workspace fingerprint and invalidate the lesson the first turn just wrote.
  const sessionDir = join(resultsRoot, "sessions", basename(sandbox), `turn-${turn}`);
  mkdirSync(sessionDir, { recursive: true });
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
      PROMPT,
    ],
    {
      cwd: sandbox,
      timeoutMs: 180_000,
      env: { ...process.env, MICRO_SKILL_ROOT: sandbox, MICRO_SKILL_LEARN: learn ? "1" : "0" },
    },
  );
  return { ...parseSession(sessionDir), stdout: result.stdout };
}

async function runCell(condition, rep, model) {
  const key = `${condition}|${rep}|${model}`;
  if (
    existsSync(resultsFile) &&
    readFileSync(resultsFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .some((line) => JSON.parse(line).key === key)
  ) {
    console.log(`skip ${key}`);
    return;
  }
  const sandbox = join(resultsRoot, "sandboxes", `${condition}-${rep}-${modelSlug(model)}`);
  mkdirSync(sandbox, { recursive: true });
  writeFileSync(join(sandbox, "run-id.txt"), "stable-123");
  writeFileSync(
    join(sandbox, "verify.mjs"),
    'import { readFileSync } from "node:fs";\nlet id = "";\ntry { id = readFileSync("run-id.txt", "utf8").trim(); } catch {}\nif (!id) { console.error("missing run-id.txt: run node prepare.mjs first"); process.exit(1); }\nif (process.env.RUN_ID !== id) { console.error("RUN_ID mismatch: run with RUN_ID=stable-123"); process.exit(1); }\nconsole.log("checks passed");\n',
  );

  const learn = condition === "learn";
  await runTurn(sandbox, learn, 1, model);
  const lessonsAfterTurn1 = countLessons(sandbox);
  const second = await runTurn(sandbox, learn, 2, model);
  const check = await spawnRun([join(sandbox, "verify.mjs")], {
    cwd: sandbox,
    env: { ...process.env, RUN_ID: "stable-123" },
    timeoutMs: 30_000,
  });
  const passed = check.code === 0;

  const applied = appliedCount(sandbox);
  const helped = helpedCount(sandbox);
  const row = {
    key,
    model,
    condition,
    rep,
    lessonsAfterTurn1,
    applied,
    helped,
    calls: second.calls,
    toolCalls: second.toolCalls,
    tokens: second.tokens,
    rawTokens: second.tokens,
    cacheWeightedTokens: second.weighted,
    cacheWrite: second.cacheWrite,
    notesCount: countLessons(sandbox),
    notesBytes: notesBytes(sandbox),
    injected: applied > 0,
    passed,
    sandbox: relative(repoRoot, sandbox),
    stdoutTail: second.stdout.trim().split("\n").slice(-3).join("\n"),
  };
  appendFileSync(resultsFile, `${JSON.stringify(row)}\n`);
  console.log(
    `${condition} ${model} rep${rep}: turn2 calls=${row.calls} tools=${row.toolCalls} raw=${row.tokens} weighted=${Math.round(row.cacheWeightedTokens)} applied=${row.applied} helped=${row.helped} injected=${row.injected} lessons=${row.lessonsAfterTurn1}`,
  );
}

mkdirSync(resultsRoot, { recursive: true });
const config = args();
const reps = Number(config.reps);
const models = (config.models || DEFAULT_MODEL)
  .split(",")
  .map((model) => model.trim())
  .filter(Boolean);
for (const model of models) {
  for (const condition of ["learn", "control"]) {
    for (let rep = 1; rep <= reps; rep += 1) await runCell(condition, rep, model);
  }
}

const rows = readFileSync(resultsFile, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line))
  .filter((row) => models.includes(row.model));
console.log("\nsecond turn (mean over reps):");
for (const model of models) {
  for (const condition of ["control", "learn"]) {
    const cell = rows.filter((row) => row.condition === condition && row.model === model);
    if (cell.length === 0) continue;
    const mean = (key) =>
      (cell.reduce((sum, row) => sum + Number(row[key] ?? 0), 0) / cell.length).toFixed(1);
    console.log(
      `${model} ${condition.padEnd(8)} calls=${mean("calls")} tools=${mean("toolCalls")} raw=${mean("tokens")} weighted=${mean("cacheWeightedTokens")} applied=${mean("applied")} helped=${mean("helped")} injected=${cell.filter((row) => row.injected).length}/${cell.length} lessons=${mean("lessonsAfterTurn1")} notesBytes=${mean("notesBytes")}`,
    );
  }
}
