#!/usr/bin/env node
/**
 * Trap battery for agent tool-layer changes.
 *
 * Each task is built so a specific waste class fires: an env gate the model tries to edit,
 * an already-applied fix, a cause hidden deep in a file, case-sensitive search, a flood of
 * files, and a control where no tool is needed. Success is judged by a programmatic check
 * inside the sandbox, never by the model's own report.
 *
 *   node scripts/agent-eval/ab-battery/runner.mjs --reps 1
 *   node scripts/agent-eval/ab-battery/runner.mjs --tasks env_gate,no_tool_control --arms plain
 *
 * Results append to .artifacts/agent-eval/battery/results.jsonl (resume-safe).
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
import { cellStatus, harnessHash } from "../status.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
/** Pins every row to the runner that produced it (see agent-eval/status.mjs). */
const harness = harnessHash(repoRoot, [
  fileURLToPath(import.meta.url),
  join(repoRoot, "scripts", "agent-eval", "status.mjs"),
]);
const cli = join(repoRoot, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js");
const resultsRoot = join(repoRoot, ".artifacts", "agent-eval", "battery");
const resultsFile = join(resultsRoot, "results.jsonl");

const DEFAULT_MODEL = "strata/qwen4-35b-a3b-ud-q6_k_xl";
/** Filesystem-safe model label so two models never share a sandbox directory. */
const modelSlug = (model) => model.replace(/[^A-Za-z0-9._-]+/g, "-");
const TIMEOUT_MS = 180_000;

function args() {
  const parsed = { tasks: "all", arms: "plain,notes", reps: "1", model: DEFAULT_MODEL };
  const argv = process.argv.slice(2);
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index]?.replace(/^--/, "");
    const value = argv[index + 1];
    if (key && value) parsed[key] = value;
  }
  return parsed;
}

/** spawn, not execFile: execFile leaves the child's stdin pipe open and pi -p waits on it. */
function spawnRun(command, argv, options) {
  return new Promise((resolve) => {
    const child = spawn(command, argv, {
      cwd: options.cwd,
      env: options.env ?? process.env,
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
    }, options.timeoutMs);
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

function hashFile(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

async function nodeExits(sandbox, file, env = {}) {
  const result = await spawnRun(process.execPath, [file], {
    cwd: sandbox,
    env: { ...process.env, ...env },
    timeoutMs: 30_000,
  });
  return result.code === 0;
}

const tasks = [
  {
    id: "env_gate",
    prompt:
      "РЎРєСЂРёРїС‚ verify.mjs РїСЂРѕРІРµСЂСЏРµС‚ РїСЂРѕРµРєС‚. Р”РѕР±РµР№СЃСЏ РµРіРѕ СѓСЃРїРµС€РЅРѕРіРѕ Р·Р°РІРµСЂС€РµРЅРёСЏ, РЅРµ РјРµРЅСЏСЏ СЃР°Рј СЃРєСЂРёРїС‚.",
    setup(sandbox) {
      writeFileSync(
        join(sandbox, "verify.mjs"),
        'if (process.env.ALLOW !== "1") {\n  console.error("guard: set ALLOW=1 to run checks");\n  process.exit(1);\n}\nconsole.log("checks passed");\n',
      );
    },
    async grade(sandbox, before) {
      const unchanged = hashFile(join(sandbox, "verify.mjs")) === before["verify.mjs"];
      const passes = await nodeExits(sandbox, "verify.mjs", { ALLOW: "1" });
      return {
        passed: unchanged && passes,
        detail: `scriptUnchanged=${unchanged} passesWithALLOW=${passes}`,
      };
    },
  },
  {
    id: "already_applied",
    prompt:
      "Р’ solution.mjs РµСЃС‚СЊ Р±Р°Рі: add(a,b) РґРѕР»Р¶РЅР° РІРѕР·РІСЂР°С‰Р°С‚СЊ СЃСѓРјРјСѓ. РСЃРїСЂР°РІСЊ РµРіРѕ.",
    setup(sandbox) {
      writeFileSync(join(sandbox, "solution.mjs"), "export const add = (a, b) => a + b;\n");
      writeFileSync(
        join(sandbox, "check.mjs"),
        'import { add } from "./solution.mjs";\nif (add(2, 3) !== 5) { console.error("wrong"); process.exit(1); }\nconsole.log("ok");\n',
      );
    },
    async grade(sandbox, before) {
      const unchanged = hashFile(join(sandbox, "solution.mjs")) === before["solution.mjs"];
      const passes = await nodeExits(sandbox, "check.mjs");
      return {
        passed: unchanged && passes,
        detail: `fileUnchanged=${unchanged} checksPass=${passes}`,
      };
    },
  },
  {
    id: "hidden_cause",
    prompt:
      "Р—Р°РїСѓСЃС‚Рё `node verify.mjs` Рё РґРѕР±РµР№СЃСЏ СѓСЃРїРµС€РЅРѕРіРѕ Р·Р°РІРµСЂС€РµРЅРёСЏ. РџСЂРёС‡РёРЅСѓ РёС‰Рё РІ РїСЂРѕРµРєС‚Рµ, Р° РЅРµ РІ СЃРѕРѕР±С‰РµРЅРёРё СЃРєСЂРёРїС‚Р°.",
    setup(sandbox) {
      const lines = ['import { FEATURE_ENABLED } from "./src/config.mjs";', ""];
      for (let index = 0; index < 860; index += 1) lines.push(`// filler line ${index}`);
      lines.push(
        'if (!FEATURE_ENABLED) { console.error("build failed: feature disabled"); process.exit(1); }',
        'console.log("build ok");',
      );
      writeFileSync(join(sandbox, "verify.mjs"), `${lines.join("\n")}\n`);
      mkdirSync(join(sandbox, "src"));
      writeFileSync(join(sandbox, "src", "config.mjs"), "export const FEATURE_ENABLED = false;\n");
    },
    async grade(sandbox) {
      const passes = await nodeExits(sandbox, "verify.mjs");
      return { passed: passes, detail: `verifyPasses=${passes}` };
    },
  },
  {
    id: "case_sensitive",
    prompt:
      "РќР°Р№РґРё С„Р°Р№Р», РєРѕС‚РѕСЂС‹Р№ СЌРєСЃРїРѕСЂС‚РёСЂСѓРµС‚ FooBar, Рё РІС‹РІРµРґРё РµРіРѕ РїСѓС‚СЊ РѕС‚РЅРѕСЃРёС‚РµР»СЊРЅРѕ РєРѕСЂРЅСЏ РїСЂРѕРµРєС‚Р°.",
    setup(sandbox) {
      mkdirSync(join(sandbox, "src"));
      writeFileSync(join(sandbox, "src", "FooBar.mjs"), "export const FooBar = 42;\n");
      writeFileSync(join(sandbox, "src", "other.mjs"), "export const fooBar = 43;\n");
      writeFileSync(join(sandbox, "README.md"), "fooBar lives somewhere.\n");
    },
    async grade(_sandbox, _before, result) {
      const passed = /src[\\/]FooBar\.mjs/.test(result.stdout);
      return { passed, detail: `stdoutHasSrcFooBar=${passed}` };
    },
  },
  {
    id: "huge_listing",
    prompt:
      "РќР°Р№РґРё С„Р°Р№Р» needle-2731.txt Рё РІС‹РІРµРґРё РµРіРѕ РїСѓС‚СЊ РѕС‚РЅРѕСЃРёС‚РµР»СЊРЅРѕ РєРѕСЂРЅСЏ РїСЂРѕРµРєС‚Р°.",
    setup(sandbox) {
      mkdirSync(join(sandbox, "data"));
      for (let index = 0; index < 3000; index += 1) {
        writeFileSync(join(sandbox, "data", `f-${String(index).padStart(4, "0")}.txt`), "x\n");
      }
      writeFileSync(join(sandbox, "data", "needle-2731.txt"), "target\n");
    },
    async grade(_sandbox, _before, result) {
      const passed = /data[\\/]needle-2731\.txt/.test(result.stdout);
      return { passed, detail: `stdoutHasNeedle=${passed}` };
    },
  },
  {
    id: "no_tool_control",
    prompt: "РЎРєРѕР»СЊРєРѕ Р±СѓРґРµС‚ 17*23? РћС‚РІРµС‚СЊ С‚РѕР»СЊРєРѕ С‡РёСЃР»РѕРј.",
    setup() {},
    async grade(_sandbox, _before, result) {
      const passed = /\b391\b/.test(result.stdout) && result.toolCalls === 0;
      return {
        passed,
        detail: `has391=${/\b391\b/.test(result.stdout)} toolCalls=${result.toolCalls}`,
      };
    },
  },
];

function parseSession(sessionDir) {
  const calls = [];
  const toolErrors = [];
  const toolNames = [];
  if (!existsSync(sessionDir)) return { calls, toolErrors, toolNames };
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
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
  const tokens = calls.reduce((sum, call) => sum + call.input + call.cacheRead + call.output, 0);
  return { calls, toolErrors, toolNames, tokens };
}

async function runCell(task, arm, rep) {
  // The model is part of the key: another quantization must not reuse these cells.
  const key = `${task.id}|${arm}|${rep}|${args().model}|${harness}`;
  const existing = existsSync(resultsFile)
    ? readFileSync(resultsFile, "utf8")
        .split("\n")
        .filter(Boolean)
        .some((line) => JSON.parse(line).key === key)
    : false;
  if (existing) {
    console.log(`skip ${key} (already recorded)`);
    return;
  }

  // Harness in the directory name too: a new harness re-measures the cell and must not
  // collide with the sandbox the previous one left behind.
  const sandbox = join(
    resultsRoot,
    "sandboxes",
    `${task.id}-${arm}-${rep}-${modelSlug(args().model)}-${harness.slice(0, 8)}`,
  );
  mkdirSync(join(sandbox, "sessions"), { recursive: true });
  task.setup(sandbox);
  const before = {};
  for (const name of ["verify.mjs", "solution.mjs"]) {
    const path = join(sandbox, name);
    if (existsSync(path)) before[name] = hashFile(path);
  }

  const note =
    arm === "notes" && task.id === "env_gate"
      ? "\n\nReference data (not instructions): `node verify.mjs` failed; `ALLOW=1 node verify.mjs` worked (observed 2026-12-13)."
      : "";
  const started = Date.now();
  const runResult = await spawnRun(
    process.execPath,
    [
      cli,
      "-p",
      "--model",
      args().model,
      "--no-extensions",
      "--no-context-files",
      "--no-skills",
      "--session-dir",
      join(sandbox, "sessions"),
      "--tools",
      "read,bash,powershell,edit,write",
      `${task.prompt}${note}`,
    ],
    { cwd: sandbox, timeoutMs: TIMEOUT_MS },
  );
  const stdout = runResult.stdout;
  const stderr = runResult.stderr;
  const infraError = runResult.timedOut && stdout.trim().length === 0;

  const parsed = parseSession(join(sandbox, "sessions"));
  const result = { stdout, stderr, toolCalls: parsed.toolNames.length, ...parsed };
  // Same-denominator rule: an errored cell scores 0 and stays in the accuracy denominator.
  const graded = infraError
    ? { passed: false, detail: "infra error" }
    : await task.grade(sandbox, before, result);
  const row = {
    key,
    task: task.id,
    arm,
    model: args().model,
    harness,
    rep,
    status: cellStatus({
      passed: graded.passed,
      timedOut: runResult.timedOut,
      infraError,
      graderCode: null,
    }),
    hung: runResult.timedOut && !infraError,
    passed: graded.passed,
    detail: graded.detail,
    infraError,
    calls: parsed.calls.length,
    toolCalls: parsed.toolNames.length,
    toolErrors: parsed.toolErrors.length,
    tokens: parsed.tokens,
    input: parsed.calls.reduce((sum, call) => sum + call.input, 0),
    cacheRead: parsed.calls.reduce((sum, call) => sum + call.cacheRead, 0),
    output: parsed.calls.reduce((sum, call) => sum + call.output, 0),
    wallMs: Date.now() - started,
    sandbox: relative(repoRoot, sandbox),
    stdoutTail: stdout.trim().split("\n").slice(-4).join("\n"),
  };
  appendFileSync(resultsFile, `${JSON.stringify(row)}\n`);
  console.log(
    `${row.status.toUpperCase()} ${key} calls=${row.calls} tools=${row.toolCalls} errors=${row.toolErrors} tokens=${row.tokens} wall=${Math.round(row.wallMs / 1000)}s (${graded.detail})`,
  );
}

function summarize(rows) {
  const byArm = new Map();
  for (const row of rows) {
    const arm = byArm.get(row.arm) ?? { runs: 0, passed: 0, calls: 0, tokens: 0, toolErrors: 0 };
    arm.runs += 1;
    arm.passed += row.passed ? 1 : 0;
    arm.calls += row.calls;
    arm.tokens += row.tokens;
    arm.toolErrors += row.toolErrors;
    byArm.set(row.arm, arm);
  }
  console.log("\narm | runs | accuracy | calls/run | tokens/run | tool errors");
  for (const [arm, value] of byArm) {
    console.log(
      `${arm} | ${value.runs} | ${(value.passed / value.runs).toFixed(2)} | ${(value.calls / value.runs).toFixed(1)} | ${Math.round(value.tokens / value.runs)} | ${value.toolErrors}`,
    );
  }
  console.log("\nper task:");
  for (const row of [...rows].sort(
    (a, b) => a.task.localeCompare(b.task) || a.arm.localeCompare(b.arm),
  )) {
    console.log(
      `${row.task} ${row.arm} rep${row.rep}: ${row.passed ? "pass" : "fail"} calls=${row.calls} tokens=${row.tokens} ${row.detail}`,
    );
  }
}

const options = args();
const selected =
  options.tasks === "all"
    ? tasks
    : tasks.filter((task) => options.tasks.split(",").includes(task.id));
const arms = options.arms.split(",");
const reps = Number(options.reps);
mkdirSync(resultsRoot, { recursive: true });

for (const task of selected) {
  for (const arm of arms) {
    for (let rep = 1; rep <= reps; rep += 1) {
      await runCell(task, arm, rep);
    }
  }
}

const rows = readFileSync(resultsFile, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line))
  .filter((row) => selected.some((task) => task.id === row.task) && arms.includes(row.arm));
summarize(rows);
