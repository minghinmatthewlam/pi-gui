#!/usr/bin/env node
/**
 * Measure tool-adoption from pi session JSONL files:
 * parallel top-level tool calls, shell reads/writes, and read/edit/write usage.
 * Usage: node scripts/agent-eval/tool-adoption.mjs <session.jsonl> [...]
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const SHELL_READ =
  /(?:^|\s)(?:Get-Content|Get-ChildItem|Select-String|Select-Object|Where-Object|Test-Path|Resolve-Path|Get-Item|findstr|\bgrep\b|\brg\b)\b/i;
const SHELL_WRITE =
  /(?:Set-Content|Out-File|Add-Content|New-Item|Remove-Item|Move-Item|Copy-Item|Rename-Item|writeFileSync|appendFileSync|WriteAllText)\b/i;
const HEREDOC = /(?:<<'?[A-Z]+'?|@'\s*$|@")/m;

export function summarizeSession(entries) {
  const counts = {
    assistantSteps: 0,
    toolSteps: 0,
    multiCallSteps: 0,
    toolCalls: 0,
    shellReads: 0,
    shellWrites: 0,
    heredocs: 0,
    byTool: {},
  };
  for (const entry of entries) {
    if (entry?.type !== "message" || entry.message?.role !== "assistant") continue;
    counts.assistantSteps++;
    const blocks = Array.isArray(entry.message.content) ? entry.message.content : [];
    const calls = blocks.filter((block) => block?.type === "toolCall");
    if (!calls.length) continue;
    counts.toolSteps++;
    counts.toolCalls += calls.length;
    if (calls.length > 1) counts.multiCallSteps++;
    for (const call of calls) {
      const name = String(call.name ?? "");
      counts.byTool[name] = (counts.byTool[name] ?? 0) + 1;
      const command = String(call.arguments?.command ?? "");
      if (name === "bash" || name === "powershell") {
        if (SHELL_READ.test(command)) counts.shellReads++;
        if (SHELL_WRITE.test(command)) counts.shellWrites++;
        if (HEREDOC.test(command)) counts.heredocs++;
      }
    }
  }
  return {
    ...counts,
    parallelRate:
      counts.toolSteps === 0 ? 0 : +(counts.multiCallSteps / counts.toolSteps).toFixed(4),
    shellReadShare: counts.toolCalls === 0 ? 0 : +(counts.shellReads / counts.toolCalls).toFixed(4),
  };
}

function readEntries(file) {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
}

function latestSession() {
  const dir = join(homedir(), ".pi", "agent", "sessions");
  const dirs = readdirSync(dir)
    .map((name) => join(dir, name))
    .filter((path) => statSync(path).isDirectory())
    .flatMap((path) =>
      readdirSync(path)
        .filter((name) => name.endsWith(".jsonl"))
        .map((name) => join(path, name)),
    )
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return dirs[0];
}

const files = process.argv.slice(2).filter(Boolean);
if (!files.length) {
  const latest = latestSession();
  if (!latest) throw new Error("No .jsonl session found under ~/.pi/agent/sessions");
  files.push(latest);
}
for (const file of files) {
  console.log(JSON.stringify({ file, ...summarizeSession(readEntries(file)) }, null, 2));
}
