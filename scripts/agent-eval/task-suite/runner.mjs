/**
 * Runs the 20 graded code tasks against a real `pi -p` session in a throwaway sandbox.
 *
 * Every cell is task x rep for one model. The grade comes from the grader script's exit
 * code against the workspace, never from the model's own report, so a task that only
 * claims success counts as a failure.
 *
 *   node scripts/agent-eval/task-suite/runner.mjs --reps 1
 *   node scripts/agent-eval/task-suite/runner.mjs --tasks T01,T12 --model strata/qwen4-35b-a3b-ud-q5_k_xl
 *
 * Results append to `.artifacts/agent-eval/task-suite/results.jsonl` and re-running skips
 * recorded cells, so an interrupted run resumes. The cell key and every row carry the
 * model and the harness hash: a run on another quantization cannot silently reuse cells
 * measured on this one.
 *
 * The agent gets the tool layer only (`read,bash,powershell,edit,write`) with extensions,
 * context files and skills off, which matches the trap battery and keeps the two suites
 * comparable. Browser tasks are graded by Playwright from `checks/_web.mjs`; the model
 * itself never receives a browser tool here.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { summarizeReps } from "../flake.mjs";
import { cellStatus, harnessHash } from "../status.mjs";
import { TASKS, TASK_SUITE_VERSION } from "./tasks.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..", "..", "..");
const cli = join(repoRoot, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js");
const fixtures = join(repoRoot, "scripts", "agent-eval", "fixtures");
const graders = join(repoRoot, "scripts", "agent-eval", "checks");
const resultsRoot = join(repoRoot, ".artifacts", "agent-eval", "task-suite");
const resultsFile = join(resultsRoot, "results.jsonl");
// Sandboxes must live outside the repository: a fixture under the repo inherits this
// repo's node_modules/@types, and tsc then fails on unrelated declaration conflicts
// before it ever reaches the code the task is about.
const sandboxRoot = join(tmpdir(), "pi-gui-eval", "task-suite");

const DEFAULT_MODEL = "strata/qwen4-35b-a3b-ud-q6_k_xl";
const AGENT_TIMEOUT_MS = 420_000;
const GRADER_TIMEOUT_MS = 240_000;

function options() {
  const parsed = {
    tasks: "all",
    reps: "1",
    model: DEFAULT_MODEL,
    agentTimeout: String(AGENT_TIMEOUT_MS),
    out: resultsRoot,
    keep: "",
    "exclude-flaky": "",
  };
  const argv = process.argv.slice(2);
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index]?.replace(/^--/, "");
    const value = argv[index + 1];
    if (key && value) parsed[key] = value;
  }
  return parsed;
}

/** Pins every cell to the runner, task list, graders and fixtures that produced it. */
function suiteSourceFiles() {
  const files = [];
  const walk = (directory) => {
    for (const name of readdirSync(directory).sort()) {
      const path = join(directory, name);
      if (statSync(path).isDirectory()) walk(path);
      else files.push(path);
    }
  };
  walk(graders);
  walk(fixtures);
  return files;
}

/** Pins every cell to the runner and task list that produced it (agent-eval/status.mjs). */
const harness = harnessHash(repoRoot, [
  join(here, "runner.mjs"),
  join(here, "tasks.mjs"),
  join(repoRoot, "scripts", "agent-eval", "status.mjs"),
  join(repoRoot, "scripts", "agent-eval", "flake.mjs"),
  join(here, "agent-guidance.md"),
  ...suiteSourceFiles(),
]);

/** Kills the whole process tree; a timed-out shell child (e.g. `find /`) must not survive. */
function killProcessTree(child) {
  if (!child?.pid) return;
  try {
    if (process.platform === "win32")
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
    else child.kill("SIGKILL");
  } catch {
    // Best effort: the direct child is also killed by the fallback below.
    try {
      child.kill();
    } catch {
      // ignore
    }
  }
}

/** spawn, not execFile: execFile leaves the child's stdin pipe open and `pi -p` waits on it. */
function spawnRun(command, argv, runOptions) {
  return new Promise((resolveRun) => {
    const child = spawn(command, argv, {
      cwd: runOptions.cwd,
      env: runOptions.env ?? process.env,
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
      killProcessTree(child);
      child.kill();
    }, runOptions.timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolveRun({ code: -1, stdout, stderr: `${stderr}\n${error.message}`, timedOut });
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolveRun({ code: code ?? -1, stdout, stderr, timedOut });
    });
  });
}

/** Session JSONL is the only usage source; the model's own summary is not trusted. */
function parseSession(sessionDir) {
  const calls = [];
  const toolErrors = [];
  const toolNames = [];
  if (!existsSync(sessionDir)) return { calls, toolErrors, toolNames, tokens: 0 };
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

async function runCell(task, rep, config) {
  const key = `${task.id}|${config.model}|${config.harness}|${rep}`;
  const recorded = existsSync(config.resultsFile)
    ? readFileSync(config.resultsFile, "utf8")
        .split("\n")
        .filter(Boolean)
        .some((line) => {
          try {
            return JSON.parse(line).key === key;
          } catch {
            return false;
          }
        })
    : false;
  if (recorded) {
    console.log(`skip ${key} (already recorded)`);
    return;
  }

  const sandbox = join(sandboxRoot, `${task.id}-${rep}-${Date.now()}`);
  rmSync(sandbox, { recursive: true, force: true });
  mkdirSync(join(sandbox, "sessions"), { recursive: true });
  cpSync(join(fixtures, task.fixture), sandbox, { recursive: true });

  const started = Date.now();
  const run = await spawnRun(
    process.execPath,
    [
      cli,
      "-p",
      "--model",
      config.model,
      "--no-extensions",
      "--no-context-files",
      "--no-skills",
      "--append-system-prompt",
      join(here, "agent-guidance.md"),
      "--session-dir",
      join(sandbox, "sessions"),
      "--tools",
      "read,bash,powershell,edit,write",
      task.prompt,
    ],
    { cwd: sandbox, timeoutMs: config.agentTimeout },
  );
  const wallMs = Date.now() - started;
  const parsed = parseSession(join(sandbox, "sessions"));

  let passed = false;
  let detail = "";
  let graderCode = null;
  let graderTail = "";
  let graderAsserted = false;
  // An infra failure (agent timed out with no output) still counts as 0 in the denominator.
  const infraError = run.timedOut && run.stdout.trim().length === 0;
  if (infraError) {
    detail = "infra error";
  } else {
    const graded = await spawnRun(
      process.execPath,
      [join(graders, `${task.id.toLowerCase()}.mjs`), sandbox],
      { cwd: repoRoot, timeoutMs: GRADER_TIMEOUT_MS },
    );
    passed = graded.code === 0;
    graderCode = graded.code;
    const output = `${graded.stdout}\n${graded.stderr}`;
    graderAsserted = /AssertionError|ERR_ASSERTION|Assertion failed: /.test(output);
    const tail = output.trim().split("\n");
    graderTail = tail.slice(-6).join(" | ").slice(0, 600);
    detail = `${passed ? "grade ok" : "grade failed"}: ${tail.slice(-2).join(" | ").slice(0, 400)}`;
  }

  const row = {
    key,
    task: task.id,
    fixture: task.fixture,
    model: config.model,
    harness: config.harness,
    rep,
    status: cellStatus({
      passed,
      timedOut: run.timedOut,
      infraError,
      graderCode,
      graderAsserted,
    }),
    passed,
    detail,
    infraError,
    agentTimedOut: run.timedOut,
    hung: run.timedOut && !infraError,
    graderCode,
    graderAsserted,
    graderTail,
    calls: parsed.calls.length,
    toolCalls: parsed.toolNames.length,
    toolErrors: parsed.toolErrors.length,
    tokens: parsed.tokens,
    input: parsed.calls.reduce((sum, call) => sum + call.input, 0),
    cacheRead: parsed.calls.reduce((sum, call) => sum + call.cacheRead, 0),
    output: parsed.calls.reduce((sum, call) => sum + call.output, 0),
    wallMs,
    stdoutTail: run.stdout.trim().split("\n").slice(-4).join("\n"),
  };
  // Keep the session transcript as evidence, then drop the disposable sandbox.
  const sessions = join(config.out, "sessions", `${task.id}-${rep}-${Date.now()}`);
  cpSync(join(sandbox, "sessions"), sessions, { recursive: true });
  row.session = relative(repoRoot, sessions);
  if (config.keep) console.log(`kept ${sandbox}`);
  else rmSync(sandbox, { recursive: true, force: true });
  appendFileSync(config.resultsFile, `${JSON.stringify(row)}\n`);
  console.log(
    `${passed ? "PASS" : "FAIL"} ${task.id} rep=${rep} calls=${row.calls} tools=${row.toolCalls} errors=${row.toolErrors} tokens=${row.tokens} wall=${Math.round(wallMs / 1000)}s (${detail.slice(0, 160)})`,
  );
}

const config = options();
const selected = (() => {
  let tasks = TASKS;
  if (config["exclude-flaky"] === "1") {
    const flakyFile = join(resolve(config.out), "flaky.json");
    const flaky = existsSync(flakyFile)
      ? new Set(JSON.parse(readFileSync(flakyFile, "utf8")).flaky ?? [])
      : new Set();
    if (flaky.size > 0) {
      console.log(`excluding flaky tasks: ${[...flaky].join(", ")}`);
      tasks = tasks.filter((task) => !flaky.has(task.id));
    }
  }
  if (config.tasks === "all") return tasks;
  const wanted = new Set(
    config.tasks
      .split(",")
      .map((id) => id.trim().toUpperCase())
      .filter(Boolean),
  );
  const unknown = [...wanted].filter((id) => !TASKS.some((task) => task.id === id));
  if (unknown.length > 0) throw new Error(`Unknown task ids: ${unknown.join(", ")}`);
  return tasks.filter((task) => wanted.has(task.id));
})();
const reps = Number(config.reps);
if (!Number.isSafeInteger(reps) || reps < 1 || reps > 10)
  throw new Error("--reps must be an integer from 1 to 10");

mkdirSync(config.out, { recursive: true });
const runConfig = {
  ...config,
  out: resolve(config.out),
  resultsFile: resolve(config.out, "results.jsonl"),
  agentTimeout: Number(config.agentTimeout),
  harness,
};
if (!existsSync(runConfig.resultsFile)) writeFileSync(runConfig.resultsFile, "");
console.log(
  JSON.stringify({
    model: runConfig.model,
    suite: TASK_SUITE_VERSION,
    harness: runConfig.harness.slice(0, 12),
    tasks: selected.map((task) => task.id),
    reps,
    agentTimeoutMs: runConfig.agentTimeout,
    results: relative(repoRoot, runConfig.resultsFile),
  }),
);

for (let rep = 1; rep <= reps; rep += 1)
  for (const task of selected) await runCell(task, rep, runConfig);

const rows = readFileSync(runConfig.resultsFile, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line))
  .filter(
    (row) =>
      row.model === runConfig.model &&
      row.harness === runConfig.harness &&
      selected.some((task) => task.id === row.task),
  );
const median = (values) => {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted.length === 0 ? 0 : sorted[Math.floor(sorted.length / 2)];
};
console.log(
  JSON.stringify(
    {
      cells: rows.length,
      passed: rows.filter((row) => row.passed).length,
      infraErrors: rows.filter((row) => row.infraError).length,
      hung: rows.filter((row) => row.hung).length,
      medianWallMs: median(rows.map((row) => row.wallMs)),
      medianTokens: median(rows.map((row) => row.tokens)),
      medianCalls: median(rows.map((row) => row.calls)),
      toolErrors: rows.reduce((sum, row) => sum + row.toolErrors, 0),
      flake: summarizeReps(rows),
      perTask: rows.map((row) => ({
        task: row.task,
        passed: row.passed,
        wallS: Math.round(row.wallMs / 1000),
        tokens: row.tokens,
      })),
    },
    null,
    1,
  ),
);
// Quarantine list for the next run: tasks whose repetitions disagreed with themselves.
const flakeReport = summarizeReps(rows);
writeFileSync(
  join(runConfig.out, "flaky.json"),
  `${JSON.stringify({ harness: runConfig.harness, model: runConfig.model, flaky: flakeReport.flaky, tasks: flakeReport.tasks }, null, 2)}\n`,
);
