/**
 * Real-model check of the generic `code` tool on the current cloud model (`pi -p`, provider
 * from PI_PROVIDER/PI_MODEL or opencode1/deepseek-v4.1-flash configured in the agent directory).
 * Runs the same navigation task twice:
 *   baseline  — read, grep, find
 *   candidate — read, grep, find, code
 * and records session tokens, tool calls, wall time and whether the answer is correct.
 *
 *   node scripts/agent-eval/code-tool/runner.mjs --reps 1
 *   node scripts/agent-eval/code-tool/runner.mjs --arms baseline,candidate --model opencode1/deepseek-v4.1-flash
 */
import { spawn } from "node:child_process";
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

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..", "..", "..");
const cli = join(repoRoot, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js");
const extension = join(here, "extension.mjs");
const resultsRoot = join(repoRoot, ".artifacts", "agent-eval", "code-tool");
const sandboxRoot = join(tmpdir(), "pi-gui-eval", "code-tool");
const DEFAULT_MODEL =
  process.env.PI_PROVIDER && process.env.PI_MODEL
    ? `${process.env.PI_PROVIDER}/${process.env.PI_MODEL}`
    : "opencode1/deepseek-v4.1-flash";

const TASKS = {
  nav: {
    prompt:
      "In this repository find where `verifySession` is declared (give file and line) and list the files that call it. Answer in exactly one line: <path>:<line> | <comma-separated paths>. Do not modify files.",
    verify: (answer) =>
      answer.includes("src/auth/session.ts:13") &&
      ["src/session/restore.ts", "src/admin/audit.ts"].every((path) => answer.includes(path)) &&
      !answer.includes("node_modules") &&
      !answer.includes("session_legacy"),
  },
  related: {
    prompt:
      "List files related to src/auth/session.ts by shared identifiers or imports. Answer in one line: <path>, <path>, ... . Do not modify files.",
    verify: (answer) =>
      ["src/session/restore.ts", "src/admin/audit.ts", "src/auth/hash.ts"].every((path) =>
        answer.includes(path),
      ) && !answer.includes("node_modules"),
  },
};

function options() {
  const parsed = {
    model: DEFAULT_MODEL,
    reps: "1",
    arms: "baseline,candidate",
    task: "nav",
    timeout: "180000",
    keep: "",
  };
  const argv = process.argv.slice(2);
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index]?.replace(/^--/, "");
    const value = argv[index + 1];
    if (key && value) parsed[key] = value;
  }
  return parsed;
}

const AUTH_TS = `import { hashCode } from "./hash";
import { AuditLog } from "../admin/audit";

export class AuthService {
  private cache = new Map<string, boolean>();

  async login(user: string, token: string): Promise<boolean> {
    const digest = hashCode(token);
    return verifySession(user) && digest.length > 0;
  }
}

export function verifySession(user: string): boolean {
  return user.trim().length > 2;
}
`;

function fixtureFiles() {
  const files = {
    "src/auth/session.ts": AUTH_TS,
    "src/auth/hash.ts": `export function hashCode(value: string): string {
  return value.split("").reverse().join("");
}
`,
    "src/session/restore.ts": `import { verifySession } from "../auth/session";

export function restoreSession(user: string): boolean {
  return verifySession(user);
}
`,
    "src/admin/audit.ts": `import { verifySession } from "../auth/session";

export function auditUser(user: string): string {
  const allowed = verifySession(user);
  return allowed ? "ok" : "deny";
}
`,
    "src/legacy/session_legacy.ts": `export function verifySessionLegacy(user: string): boolean {
  return user.length > 2;
}
`,
    "src/main/java/App.java": `public class App {
  public static void main(String[] args) {
    System.out.println("app");
  }
}
`,
    "src/modules/pricing.ts": `export function computePrice(amount: number): number {
  return amount * 1.2;
}
`,
    "src/modules/inventory.ts": `export function reserveStock(sku: string, count: number): boolean {
  return sku.length > 0 && count > 0;
}
`,
    "py/service.py": `def compute_total(values):
    return sum(values)


class InventoryService:
    def reserve(self, sku):
        return bool(sku)
`,
    "rs/lib.rs": `pub struct Config {
    pub name: String,
}

pub async fn run_worker(config: Config) {
    let label = config.name;
}
`,
    "go/main.go": `package main

type Server struct {
	Name string
}

func (s *Server) Handle(req string) string {
	return req
}
`,
    "node_modules/fake-auth/index.js": "export function verifySession() { return 'noise'; }\n",
    ".env": "SECRET=verifySession\n",
  };
  for (let index = 0; index < 20; index += 1) {
    const name = `src/modules/module${String(index).padStart(2, "0")}.ts`;
    files[name] =
      `export function helper${index}(value: number): number {\n  const scaled${index} = value + ${index};\n  return scaled${index} * 2;\n}\n`;
  }
  // A large generated module makes "read everything" expensive for the baseline arm.
  const rows = Array.from(
    { length: 600 },
    (_, index) => `export const row_${index} = "row-${index}-${"x".repeat(40)}";`,
  );
  files["src/generated/big_table.ts"] = rows.join("\n") + "\n";
  return files;
}

function writeFixture(dir) {
  for (const [relativePath, text] of Object.entries(fixtureFiles())) {
    const target = join(dir, relativePath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text, "utf8");
  }
}

function spawnRun(argv, runOptions) {
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, argv, {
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

function parseSession(sessionDir) {
  const calls = [];
  const toolNames = [];
  const toolErrors = [];
  let finalText = "";
  if (!existsSync(sessionDir)) return { calls, toolNames, toolErrors, finalText, tokens: 0 };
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
      if (message?.role === "assistant") {
        if (message.usage) {
          calls.push({
            input: Number(message.usage.input ?? 0),
            cacheRead: Number(message.usage.cacheRead ?? 0),
            output: Number(message.usage.output ?? 0),
          });
        }
        for (const part of Array.isArray(message.content) ? message.content : []) {
          if (part?.type === "toolCall" || part?.type === "tool_call") toolNames.push(part.name);
          if (part?.type === "text" && typeof part.text === "string" && part.text.trim())
            finalText = part.text.trim();
        }
      }
      if (message?.role === "toolResult" && message?.isError)
        toolErrors.push(message.toolName ?? "unknown");
    }
  }
  const tokens = calls.reduce((sum, call) => sum + call.input + call.cacheRead + call.output, 0);
  return { calls, toolNames, toolErrors, finalText, tokens };
}

async function runArm(arm, rep, config, task) {
  const workspace = join(sandboxRoot, `${arm}-${rep}-${Date.now()}`);
  const sessions = `${workspace}-sessions`;
  rmSync(workspace, { recursive: true, force: true });
  rmSync(sessions, { recursive: true, force: true });
  mkdirSync(workspace, { recursive: true });
  writeFixture(workspace);
  const candidate = arm === "candidate";
  const argv = [
    cli,
    "-p",
    "--model",
    config.model,
    "--no-extensions",
    "--no-context-files",
    "--no-skills",
    "--session-dir",
    sessions,
    "--tools",
    candidate ? "read,grep,find,code" : "read,grep,find",
    ...(candidate ? ["--extension", extension] : []),
    task.prompt,
  ];
  const started = Date.now();
  const run = await spawnRun(argv, { cwd: workspace, timeoutMs: Number(config.timeout) });
  const wallMs = Date.now() - started;
  const parsed = parseSession(sessions);
  const answer = parsed.finalText;
  const row = {
    arm,
    rep,
    task: config.task,
    model: config.model,
    passed: task.verify(answer) && !run.timedOut,
    timedOut: run.timedOut,
    code: run.code,
    wallMs,
    tokens: parsed.tokens,
    calls: parsed.calls.length,
    toolCalls: parsed.toolNames.length,
    toolNames: parsed.toolNames,
    toolErrors: parsed.toolErrors,
    input: parsed.calls.reduce((sum, call) => sum + call.input, 0),
    cacheRead: parsed.calls.reduce((sum, call) => sum + call.cacheRead, 0),
    output: parsed.calls.reduce((sum, call) => sum + call.output, 0),
    answer: answer.slice(0, 400),
    stdoutTail: run.stdout.trim().split("\n").slice(-2).join(" | ").slice(0, 200),
    sessionDir: sessions,
  };
  if (config.keep === "1") {
    mkdirSync(resultsRoot, { recursive: true });
    const kept = join(resultsRoot, "sessions", `${arm}-${rep}-${Date.now()}`);
    mkdirSync(dirname(kept), { recursive: true });
    cpSync(sessions, kept, { recursive: true });
    row.sessionDir = relative(repoRoot, kept);
    rmSync(sessions, { recursive: true, force: true });
  } else {
    rmSync(sessions, { recursive: true, force: true });
  }
  rmSync(workspace, { recursive: true, force: true });
  return row;
}

const config = options();
const arms = config.arms
  .split(",")
  .map((arm) => arm.trim())
  .filter(Boolean);
if (!arms.every((arm) => ["baseline", "candidate"].includes(arm)))
  throw new Error("arms must be baseline and/or candidate");
const reps = Number(config.reps);
if (!Number.isSafeInteger(reps) || reps < 1 || reps > 5) throw new Error("--reps must be 1-5");
const tasks = config.task === "all" ? Object.keys(TASKS) : [config.task];
if (!tasks.every((name) => Object.hasOwn(TASKS, name)))
  throw new Error("task must be nav, related or all");
mkdirSync(resultsRoot, { recursive: true });
const resultsFile = join(resultsRoot, "results.jsonl");
console.log(JSON.stringify({ model: config.model, arms, reps, tasks }));

const rows = [];
for (let rep = 1; rep <= reps; rep += 1) {
  for (const taskName of tasks) {
    const task = TASKS[taskName];
    for (const arm of arms) {
      const row = await runArm(arm, rep, { ...config, task: taskName }, task);
      rows.push(row);
      appendFileSync(resultsFile, `${JSON.stringify(row)}\n`);
      console.log(
        JSON.stringify({
          task: row.task,
          arm: row.arm,
          rep: row.rep,
          passed: row.passed,
          wallMs: row.wallMs,
          calls: row.calls,
          toolCalls: row.toolCalls,
          toolNames: row.toolNames,
          tokens: row.tokens,
          input: row.input,
          cacheRead: row.cacheRead,
          output: row.output,
          answer: row.answer,
        }),
      );
    }
  }
}

const median = (values) => {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted.length === 0 ? 0 : sorted[Math.floor(sorted.length / 2)];
};
const summary = {};
for (const taskName of tasks) {
  summary[taskName] = {};
  for (const arm of arms) {
    const armRows = rows.filter((row) => row.arm === arm && row.task === taskName);
    summary[taskName][arm] = {
      runs: armRows.length,
      passed: armRows.filter((row) => row.passed).length,
      medianWallMs: median(armRows.map((row) => row.wallMs)),
      medianTokens: median(armRows.map((row) => row.tokens)),
      medianToolCalls: median(armRows.map((row) => row.toolCalls)),
      codeToolCalls: armRows.reduce(
        (sum, row) => sum + row.toolNames.filter((name) => name === "code").length,
        0,
      ),
    };
  }
}
const summaryFile = join(
  resultsRoot,
  `summary-${config.model.replace(/[^\w.-]+/g, "_")}-${Date.now()}.json`,
);
writeFileSync(summaryFile, JSON.stringify({ config, summary, rows }, null, 2), "utf8");
console.log(JSON.stringify({ summary, summaryFile: relative(repoRoot, summaryFile) }));
