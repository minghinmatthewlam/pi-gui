import { messageText } from "./session-supervisor-utils.js";
import { compactionDefaults, isSmallContextWindow } from "./context-policy.js";
import { protectCompactionSummary } from "./local-compaction-state.js";
import { redactGitHubTokens } from "./credential-context.js";
import { DeadEndTracker, searchIntents, searchLiterals } from "./local-dead-end.js";
import { compactHistoricalAssets } from "./context-assets.js";
import { lastUserIndex, stableProjectionEnabled } from "./projection-flags.js";
import { isLoopbackModel } from "./local-only.js";
import type {
  AgentSessionRuntime,
  ExtensionFactory,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";

type StreamFunction = AgentSessionRuntime["session"]["agent"]["streamFunction"];
type Messages = Parameters<StreamFunction>[1]["messages"];

const RECENT_TOOL_RESULTS = 2;
const CURRENT_RESULT_CHARS = 3600;
const OLD_RESULT_CHARS = 900;
const LOAD_TRANSCRIPT_OUTPUT = 'tool_search({"query":"transcript_output","limit":1})';

/**
 * Compressed gist of the omitted region, so the model does not re-read the same document
 * after projection (session 01a2a792 repeated "full docs omitted due context" 30 times).
 * Headings and code signatures for documents, informative lines for shell output.
 */
function clipLine(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= maxChars ? clean : `${clean.slice(0, Math.max(1, maxChars - 1))}…`;
}

function readOmittedEssence(omitted: string, budget: number): string {
  if (budget < 24) return "";
  const picked: string[] = [];
  const seen = new Set<string>();
  for (const raw of omitted.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const isHeading = /^#{1,6}\s+\S/.test(line);
    const isSignature =
      /^(?:export\s+|import\s+|class\s+|interface\s+|type\s+|struct\s+|enum\s+|trait\s+|impl\s+|fn\s+|pub\s+|def\s+|async\s+def\s+|function\s+|const\s+|let\s+|var\s+|func\s+|package\s+|namespace\s+|module\s+|declare\s+|@|#\s*define\b)/.test(
        line,
      ) ||
      (/[{(]\s*$/.test(line) && line.length <= 90 && /\w/.test(line));
    if (!isHeading && !isSignature) continue;
    const clipped = clipLine(line, 80);
    if (seen.has(clipped)) continue;
    seen.add(clipped);
    if (picked.join(" | ").length + clipped.length + 3 > budget) break;
    picked.push(clipped);
    if (picked.length >= 12) break;
  }
  return picked.join(" | ");
}

function shellOmittedEssence(omitted: string, budget: number): string {
  if (budget < 24) return "";
  const informative =
    /\b(?:summary|result|total|passed|failed|failure|error|warning|found|count|done|exit|status|ok|skipped|mismatch|missing|present)\b/i;
  const lines = omitted
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length >= 2);
  const key = lines.filter((line) => informative.test(line));
  const fallback = lines.filter((line) => !informative.test(line));
  const picked: string[] = [];
  const seen = new Set<string>();
  for (const line of [...key, ...fallback]) {
    const clipped = clipLine(line, 90);
    if (seen.has(clipped)) continue;
    seen.add(clipped);
    if (picked.join(" | ").length + clipped.length + 3 > budget) break;
    picked.push(clipped);
    if (picked.length >= 6) break;
  }
  return picked.join(" | ");
}

function summarizeCargoOutput(raw: string, limit: number): string | undefined {
  const lines = raw.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, "").split(/\r?\n/);
  if (
    !lines.some((line) =>
      /(?:could not compile|Finished .*target|Checking \S+ v[\d.]+)/i.test(line),
    )
  ) {
    return;
  }
  const diagnostics: { headline: string; evidence: string[] }[] = [];
  let current: (typeof diagnostics)[number] | undefined;
  let outcome: string | undefined;
  let exit: string | undefined;
  for (const line of lines) {
    const text = line.trim();
    if (
      /^(?:error: could not compile|Finished |error: aborting|warning: .* generated \d+)/.test(text)
    ) {
      outcome = text;
      current = undefined;
    } else if (/^(?:command exited|exit code|exit status|full output:)/i.test(text)) {
      exit = text;
    } else if (/^(?:error|warning)(?:\[[A-Z]\d+\])?:/.test(text)) {
      current = { headline: text, evidence: [] };
      diagnostics.push(current);
    } else if (current && current.evidence.length < 3 && /^(?:-->|= help:|help:)/.test(text)) {
      current.evidence.push(text);
    }
  }
  if (!diagnostics.length && !outcome) return;

  const footer = [outcome, exit, "Full tool output remains in the transcript."].filter(Boolean);
  const selected = ["Cargo diagnostics (compact):"];
  const seen = new Set<string>();
  let omitted = 0;
  for (const diagnostic of [
    ...diagnostics.filter((d) => d.headline.startsWith("error")),
    ...diagnostics.filter((d) => !d.headline.startsWith("error")),
  ]) {
    const block = [diagnostic.headline, ...diagnostic.evidence]
      .map((line) => line.slice(0, 280))
      .join("\n");
    if (seen.has(block)) continue;
    seen.add(block);
    if ([...selected, block, ...footer].join("\n").length + 50 > limit) {
      omitted += 1;
      continue;
    }
    selected.push(block);
  }
  if (diagnostics.length && selected.length === 1) return;
  if (omitted) selected.push(`[${omitted} more diagnostics in the transcript]`);
  const summary = [...selected, ...footer].join("\n");
  return summary.length < raw.length ? summary : undefined;
}

function compactQuietCargoWarnings(raw: string): string | undefined {
  // Match only leading Rust diagnostics with the standard unused-variable suggestion.
  const warning =
    /^warning: unused variable: `([^`\r\n]+)`\r?\n[ \t]+--> (.+\.rs:\d+:\d+)\r?\n[ \t]+\|\r?\n\d+ \| [^\r\n]+\r?\n[ \t]+\|[ \t]+\^+ help: if this is intentional, prefix it with an underscore: `_\1`\r?\n(?:[ \t]+\|\r?\n[ \t]+= note: `#\[warn\(unused_variables\)\]`[^\r\n]*\r?\n)?\r?\n/;
  const locations: string[] = [];
  let position = 0;
  for (let match = warning.exec(raw); match; match = warning.exec(raw.slice(position))) {
    locations.push(`${match[1]} at ${match[2]}`);
    position += match[0].length;
  }
  if (locations.length < 3) return;
  const summary =
    `Cargo warnings: unused variables (prefix with an underscore if intentional)\n${locations.join("\n")}\n\n` +
    raw.slice(position);
  if (summary.length < raw.length) return summary;
}

export function compactToolResults(messages: Messages, contextWindow = 0): Messages {
  const quietCargoRuns = new Map<string, boolean>();
  const cargoBuildCalls = new Set<string>();
  const readOffsets = new Map<string, number>();
  let previousUsage = 0;
  const toolSearchAvailable = messages.some(
    (message) =>
      message.role === "system" && message.toolsAdded?.some((tool) => tool.name === "tool_search"),
  );
  const smallWindow = isSmallContextWindow(contextWindow);
  let remaining = messages.filter((message) => message.role === "toolResult").length;
  const stableAnchor = stableProjectionEnabled() ? lastUserIndex(messages) : -1;
  return messages.map((message, index) => {
    if (message.role === "assistant") {
      previousUsage = message.usage?.totalTokens ?? 0;
      for (const call of message.content) {
        if (call.type !== "toolCall") continue;
        if (call.name === "read") {
          const offset = call.arguments.offset ?? 1;
          if (typeof offset === "number" && Number.isSafeInteger(offset)) {
            readOffsets.set(call.id, Math.max(1, offset));
          }
        }
        if (call.name !== "bash" && call.name !== "powershell") continue;
        const command = call.arguments.command;
        if (typeof command !== "string") continue;
        const commandText = command.trim();
        const buildCommand = commandText.replace(/[ \t]+2>&1$/, "");
        if (/^cargo[ \t]+(?:check|build|clippy)(?:[ \t]+[\w./:=+@-]+)*$/.test(buildCommand)) {
          cargoBuildCalls.add(call.id);
        }
        const cargo =
          call.name === "bash"
            ? commandText.replace(/[ \t]+2>&1;[ \t]+echo "exit=\$\?"$/, "")
            : commandText;
        const args = cargo.split(/[ \t]+/);
        if (
          /^cargo[ \t]+run(?:[ \t]+[\w./:=+@-]+)*$/.test(cargo) &&
          args
            .slice(2, args.includes("--") ? args.indexOf("--") : undefined)
            .some((arg) => arg === "-q" || arg === "--quiet")
        ) {
          quietCargoRuns.set(call.id, cargo !== commandText);
        }
      }
    }
    if (message.role !== "toolResult") return message;
    const oldResult = stableAnchor >= 0 ? index < stableAnchor : remaining-- > RECENT_TOOL_RESULTS;
    const limit = oldResult ? OLD_RESULT_CHARS : CURRENT_RESULT_CHARS;
    // The current GUI result is already bounded by the capture backend. Its JSON
    // contains the frame ID and exact element coordinates: cutting text blocks
    // after adding a vision description corrupts actionable metadata.
    if (message.toolName === "computer_use" && message === messages.at(-1) && !message.isError)
      return message;
    const [onlyPart] = message.content;
    if (
      message === messages.at(-1) &&
      message.toolName === "read" &&
      !message.isError &&
      readOffsets.has(message.toolCallId) &&
      message.content.length === 1 &&
      onlyPart?.type === "text" &&
      contextWindow >= 16_384 &&
      previousUsage > 0 &&
      previousUsage <= contextWindow / 4 &&
      onlyPart.text.length <= Math.min(14_000, Math.floor(contextWindow * 0.55))
    )
      return message;
    const textBlocks = message.content.filter((part) => part.type === "text").length;
    const blockLimit = Math.max(250, Math.floor(limit / Math.max(1, textBlocks)));
    let changed = false;
    const content = message.content.map((part) => {
      if (part.type !== "text") return part;
      const recoverable =
        toolSearchAvailable && textBlocks === 1 && message.toolName !== "transcript_output";
      const reportsExit = quietCargoRuns.get(message.toolCallId);
      const quietRun =
        reportsExit !== undefined &&
        !message.isError &&
        (!reportsExit || /(?:^|\r?\n)exit=0\r?\n?$/.test(part.text));
      const cargo = quietRun
        ? compactQuietCargoWarnings(part.text)
        : part.text.length >= Math.min(1500, blockLimit) && cargoBuildCalls.has(message.toolCallId)
          ? summarizeCargoOutput(part.text, Math.min(1500, blockLimit))
          : undefined;
      if (cargo) {
        changed = true;
        return {
          ...part,
          text: recoverable
            ? `${cargo}\n[Full diagnostics: ${LOAD_TRANSCRIPT_OUTPUT}, then read call ${message.toolCallId} from offset 0.]`
            : cargo,
        };
      }
      if (part.text.length <= blockLimit) return part;
      changed = true;
      const offset = readOffsets.get(message.toolCallId);
      if (message.toolName === "read" && !message.isError && offset !== undefined) {
        // Keep room inside the fixed block budget for the notice plus the omitted-region gist.
        const MAX_ESSENCE_CHARS = 360;
        const NOTICE_RESERVE_CHARS = 460;
        const essenceBudget = Math.max(
          0,
          Math.min(MAX_ESSENCE_CHARS, blockLimit - NOTICE_RESERVE_CHARS),
        );
        const side = Math.max(
          0,
          Math.floor((blockLimit - NOTICE_RESERVE_CHARS - essenceBudget) / 2),
        );
        const headEnd = part.text.lastIndexOf("\n", side);
        const tailStart = part.text.indexOf("\n", part.text.length - side);
        if (headEnd > 0 && tailStart > headEnd && tailStart < part.text.length - 1) {
          const firstOmitted = offset + part.text.slice(0, headEnd + 1).split("\n").length - 1;
          const lastOmitted =
            firstOmitted + part.text.slice(headEnd + 1, tailStart + 1).split("\n").length - 2;
          const omittedText = part.text.slice(headEnd + 1, tailStart + 1);
          const essence = readOmittedEssence(omittedText, essenceBudget);
          const essenceText = essence ? ` Essence of omitted region: ${essence}.` : "";
          return {
            ...part,
            text:
              part.text.slice(0, headEnd + 1) +
              `[File lines ${firstOmitted}–${lastOmitted} omitted from context.${essenceText} To recover, use read with offset and limit. Full tool output is in the transcript.]\n` +
              part.text.slice(tailStart + 1),
          };
        }
      }
      const excerptLimit = smallWindow && recoverable ? Math.min(blockLimit, 1800) : blockLimit;
      const evidence = ["bash", "powershell", "project_verify"].includes(message.toolName)
        ? [
            ...new Set(
              part.text
                .split(/\r?\n/)
                .filter((line) =>
                  /(?:^|\s)(?:error(?:\[[^\]]+\])?:|ERROR\b|fatal\b|failed\b|FAIL\b|Traceback\b|exit (?:code|status)\b)/i.test(
                    line,
                  ),
                ),
            ),
          ]
            .slice(-4)
            .map((line) => line.slice(0, 240))
            .join("\n")
            .slice(0, Math.floor(excerptLimit / 3))
        : "";
      const evidenceBlock = evidence
        ? `\nDiagnostic excerpts (from full output):\n${evidence}\n`
        : "";
      const probeHalf = Math.max(
        0,
        Math.floor((excerptLimit - 120 - evidenceBlock.length - 26) / 2),
      );
      const omittedMiddle =
        probeHalf > 0 ? part.text.slice(probeHalf, part.text.length - probeHalf) : "";
      const essenceBudget = Math.max(0, Math.min(260, Math.floor(excerptLimit / 3)));
      const essence =
        omittedMiddle.length > 0
          ? ["bash", "powershell", "project_verify"].includes(message.toolName)
            ? shellOmittedEssence(omittedMiddle, essenceBudget)
            : readOmittedEssence(omittedMiddle, essenceBudget)
          : "";
      const essenceText = essence ? ` Essence of omitted region: ${essence}.` : "";
      const marker = recoverable
        ? `[Middle omitted.${essenceText} ${LOAD_TRANSCRIPT_OUTPUT}, then read saved call ${message.toolCallId} without rerunning.]`
        : `[Middle omitted from model context.${essenceText} Full tool output is in the transcript.]`;
      const half = Math.max(
        0,
        Math.floor((excerptLimit - marker.length - evidenceBlock.length - 26) / 2),
      );
      return {
        ...part,
        text:
          part.text.slice(0, half) +
          `\n${marker}${recoverable ? ` Start offset: ${half}.` : ""}\n` +
          evidenceBlock +
          part.text.slice(part.text.length - half),
      };
    });
    return changed ? { ...message, content } : message;
  });
}

export function compactRepeatedReads(messages: Messages): Messages {
  const readCalls = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const item of message.content) {
      if (
        item.type === "toolCall" &&
        item.name === "read" &&
        typeof item.arguments.path === "string"
      ) {
        readCalls.set(item.id, JSON.stringify(item.arguments));
      }
    }
  }

  const lastByRead = new Map<string, string>();
  const projected = messages.slice();
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message?.role !== "toolResult" || message.toolName !== "read") continue;
    const key = readCalls.get(message.toolCallId);
    if (!key) continue;
    const part = message.content[0];
    if (message.isError || message.content.length !== 1 || part?.type !== "text") {
      lastByRead.delete(key);
      continue;
    }
    const last = lastByRead.get(key);
    lastByRead.set(key, part.text);
    if (last !== part.text || part.text.length < 800) continue;
    projected[index] = {
      ...message,
      content: [
        {
          ...part,
          text: "[Identical later read contains the same file content. The original is in the transcript.]",
        },
      ],
    };
  }
  return projected;
}

export function compactResolvedCargoChecks(messages: Messages): Messages {
  const checks = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const block of message.content) {
      if (block.type !== "toolCall" || !["bash", "powershell"].includes(block.name)) continue;
      const command = block.arguments.command;
      if (typeof command !== "string") continue;
      // Pipelines, compound commands and substitutions can hide Cargo's exit status.
      const check = command.trim().replace(/[ \t]+2>&1$/, "");
      if (/^cargo[ \t]+check(?:[ \t]+[\w./:=+@-]+)*$/.test(check)) {
        checks.set(block.id, `${block.name}:${check.replace(/[ \t]+/g, " ")}`);
      }
    }
  }
  if (checks.size === 0) return messages;

  const successfulChecks = new Set<string>();
  const projected = messages.slice();
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message?.role !== "toolResult") continue;
    const check = checks.get(message.toolCallId);
    if (!check || message.content.length !== 1) continue;
    const [part] = message.content;
    if (part?.type !== "text") continue;
    const text = part.text.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, "");
    const failed = /^[ \t]*error(?:\[[A-Z]\d+\])?:/m.test(text);
    const finished = /^[ \t]*Finished .*profile .*target\(s\) in /m.test(text);
    if (!message.isError && !failed && finished) {
      successfulChecks.add(check);
    } else if (failed && successfulChecks.has(check)) {
      projected[index] = {
        ...message,
        content: [
          {
            ...part,
            text: "[A later successful Cargo check with the same command supersedes these errors. Original diagnostics are in the transcript.]",
          },
        ],
      };
    }
  }
  return projected;
}

export function compactPiDocs(messages: Messages): Messages {
  return messages.map((message) => {
    if (message.role !== "system") return message;
    const docs = message.sections?.docs;
    if (
      !docs ||
      !/^(?:<docs>\r?\n)?Pi documentation \(read only when the user asks about pi itself,/.test(
        docs,
      )
    ) {
      return message;
    }
    const paths = docs
      .split("\n")
      .filter((line) => /^- (Main documentation|Additional docs|Examples):/.test(line));
    if (paths.length !== 3) return message;
    const compact = [
      "For Pi-specific questions, start with the relevant documentation below. Resolve docs and examples relative to these directories and follow relevant links.",
      ...paths,
    ].join("\n");
    const section = docs.startsWith("<docs>") ? `<docs>\n${compact}\n</docs>` : compact;
    if (section.length >= docs.length) return message;
    return { ...message, sections: { ...message.sections, docs: section } };
  });
}

// The SDK describes these operations both in the system prompt and in the live schema.
const BUILTIN_TOOL_HINTS = {
  read: ["Read file contents", /^(?:Read file contents|Read the contents of a file)/],
  bash: ["Execute bash commands (ls, grep, find, etc.)", /^Execute bash command/],
  edit: [
    "Make precise file edits with exact text replacement, including multiple disjoint edits in one call",
    /^Edit a single file using exact text replacement/,
  ],
  write: ["Create or overwrite files", /^Write content to a file/],
  tool_search: [
    "Search for tools that are not loaded yet and load the matches",
    /^# Tool discovery/,
  ],
} as const;

export function compactToolPrompt(messages: Messages): Messages {
  const liveTools = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== "system") continue;
    for (const tool of message.toolsRemoved ?? []) liveTools.delete(tool.name);
    for (const tool of message.toolsAdded ?? []) liveTools.set(tool.name, tool.description);
  }
  return messages.map((message) => {
    if (message.role !== "system") return message;
    const section = message.sections?.tools;
    if (!section?.startsWith("<tools>\n")) return message;
    const lines = section
      .split("\n")
      .filter(
        (line) =>
          !Object.entries(BUILTIN_TOOL_HINTS).some(
            ([name, [hint, description]]) =>
              line === `- ${name}: ${hint}` && description.test(liveTools.get(name) ?? ""),
          ),
      );
    const compact = lines.join("\n").replace("<tools>\n\n\n", "<tools>\n");
    if (compact === section) return message;
    return { ...message, sections: { ...message.sections, tools: compact } };
  });
}

const COMPACT_BUILTIN_RULES = new Map([
  ["Use bash for file operations like ls, rg, find", "Use Bash for ls, rg and find."],
  [
    "You can inspect PI_* environment variables for current model and session details.",
    "PI_* holds model and session metadata.",
  ],
  ["Use read to examine files instead of cat or sed.", "Inspect files with read."],
  [
    "Use edit for precise changes (edits[].oldText must match exactly)",
    "Use edit for exact replacements.",
  ],
  [
    "When changing multiple separate locations in one file, use one edit call with multiple entries in edits[] instead of multiple edit calls",
    "Batch disjoint edits to one file in edits[].",
  ],
  [
    "Each edits[].oldText is matched against the original file, not after earlier edits are applied. Do not emit overlapping or nested edits. Merge nearby changes into one edit.",
    "Match edits against the original file. Avoid overlaps and nesting. Merge nearby edits.",
  ],
  [
    "Keep edits[].oldText as small as possible while still being unique in the file. Do not pad with large unchanged regions.",
    "Use the shortest unique oldText. Avoid unchanged padding.",
  ],
  [
    "Use write only for new files or complete rewrites.",
    "Use write only for new files or full rewrites.",
  ],
  ["Be concise in your responses", "Reply concisely."],
  ["Show file paths clearly when working with files", "Show clear file paths."],
]);

export function compactBuiltinRules(messages: Messages): Messages {
  return messages.map((message) => {
    if (message.role !== "system") return message;
    const rules = message.sections?.rules;
    if (!rules?.startsWith("<rules>\n") || !rules.endsWith("\n</rules>")) return message;
    const compact = rules
      .split("\n")
      .map((line) => {
        if (!line.startsWith("- ")) return line;
        const rule = COMPACT_BUILTIN_RULES.get(line.slice(2));
        return rule ? `- ${rule}` : line;
      })
      .join("\n");
    return compact === rules
      ? message
      : { ...message, sections: { ...message.sections, rules: compact } };
  });
}

type ToolSchema = {
  description?: string;
  properties?: Record<string, ToolSchema>;
  items?: ToolSchema;
};

const GREP_PARAMETER_DESCRIPTIONS = {
  pattern: ["Search pattern (regex or literal string)", "Regex or literal text"],
  path: [
    "Directory or file to search (default: current directory)",
    "File or directory (default: cwd)",
  ],
  glob: [
    "Filter files by glob pattern, e.g. '*.ts' or '**/*.spec.ts'",
    "File glob, e.g. '**/*.spec.ts'",
  ],
  ignoreCase: ["Case-insensitive search (default: false)", "Ignore case (default false)"],
  literal: [
    "Treat pattern as literal string instead of regex (default: false)",
    "Disable regex (default false)",
  ],
  context: [
    "Number of lines to show before and after each match (default: 0)",
    "Lines before and after matches (default 0)",
  ],
  limit: ["Maximum number of matches to return (default: 100)", "Max matches (default 100)"],
} as const;

const CUSTOM_TOOL_COMPACT: Record<
  string,
  { readonly description: string; readonly parameters?: Record<string, string> }
> = {
  project_pointers: {
    description:
      "Search project code by keywords, identifier or filename (local BM25, word forms); returns path:line, read ranges and section data—read ranges before editing. format: concise (≤3) or detailed (≤10); action:status coverage, action:reindex refresh.",
    parameters: {
      action: "search (default), status or reindex",
      query: "Keywords/identifier/error/filename (search)",
      path: "Workspace-relative folder (default all)",
      budget_tokens: "Output budget (default 512 concise / 1536 detailed)",
    },
  },
  ask_user: {
    description:
      "Ask one question with clickable options as an interactive card; the user's answer arrives as a new user message. Ask one question at a time: end your turn and wait. Use only for a decision or missing information you cannot proceed without.",
    parameters: {
      question: "Question shown to the user",
      options: "Answer options (free text also allowed)",
    },
  },
  project_docs: {
    description:
      "Installed package docs from node_modules at the pinned version: README head and .d.ts symbol locations; check before using a library API.",
    parameters: {
      package: "Package name (e.g. @scope/pkg)",
      symbol: "Exported symbol in the package's .d.ts files",
    },
  },
  delegate_research: {
    description:
      "Read-only subagent (read/grep/ls only; no writes or shell) returns a focused report. One question per call; results are evidence, not conclusions. Requires research-delegate flag.",
    parameters: { task: "Focused research question" },
  },
  build_state: {
    description:
      "Which build serves this chat (dev bundle or packaged), build time and process start. Call before claiming a desktop/UI change is done: source edits/builds do not prove the running app changed.",
  },
  task_checklist: {
    description:
      'Record/read completion criteria. New criterion needs id+check; update existing by id omitting check: {"criteria":[{"id":"build","status":"verified","evidence":"latest"}]}. Verified needs a fresh successful standalone check after final edits cited by call ID or "latest"; unprovable: not_applicable/remove:true+reason. Named files: project_verify {"check":"files"}. Custom check: add reason; change wording only with revised:true+reason+evidence. Omit criteria to read without writing state.',
  },
};

const PERMISSION_SHELL_COMPACT = {
  description:
    "Execute a command. Windows: PowerShell syntax in every permission mode; bash is a PowerShell alias, not WSL. Sandbox blocks network and outside-workspace paths. For host access set host_access:true and explain why; explicit approval required. Never retry a denied approval via another tool.",
  parameters: {
    timeout:
      "Seconds; tests default 120s unless raised. Explicit timeout disables the separate 90s no-output idle guard.",
    host_access: "Explicit approval outside sandbox (default false)",
  },
} as const;

export function compactLocalToolSchemas(payload: unknown): unknown {
  if (
    !payload ||
    typeof payload !== "object" ||
    !("tools" in payload) ||
    !Array.isArray(payload.tools)
  ) {
    return payload;
  }
  const originalTools = payload.tools;
  const tools = originalTools.map(
    (tool: {
      type?: string;
      function?: { name?: string; description?: string; parameters?: ToolSchema };
    }) => {
      const fn = tool?.function;
      if (tool?.type !== "function" || !fn) return tool;
      if (
        fn.name === "codemode" &&
        fn.description?.startsWith(
          "Run JavaScript that calls other tools. The input is raw JavaScript",
        )
      ) {
        return {
          ...tool,
          function: {
            ...fn,
            description: fn.description.replace(
              "\n",
              '\n`tools.read` returns a string. Batch reads: `const [a,b] = await Promise.all([tools.read({path:"a"}),tools.read({path:"b"})]);` Filter the strings and print only the needed lines.\n',
            ),
          },
        };
      }
      if (
        fn.name === "write" &&
        fn.description ===
          "Write content to a file. Creates the file if it doesn't exist, overwrites if it does. Automatically creates parent directories."
      ) {
        return {
          ...tool,
          function: {
            ...fn,
            description: "Create or overwrite a file. Creates parent directories.",
          },
        };
      }
      const readDescription =
        /^Read the contents of a file\. Supports text files and images \(jpg, png, gif, webp, bmp\)\. Images are sent as attachments\. For text files, output is truncated to (\d+) lines or (\d+)KB \(whichever is hit first\)\. Use offset\/limit for large files\. When you need the full file, continue with offset until complete\.$/;
      const read = fn.name === "read" && readDescription.exec(fn.description ?? "");
      if (read) {
        return {
          ...tool,
          function: {
            ...fn,
            description: `Read a file by path. Images attach (jpg, png, gif, webp, bmp). Text cap: ${read[1]} lines or ${read[2]}KB. Read known lines directly with offset and limit, or continue if truncated.`,
          },
        };
      }
      const bashDescription =
        /^Execute a bash command in the current working directory\. Returns stdout and stderr\. Output is truncated to last (\d+) lines or (\d+)KB \(whichever is hit first\)\. If truncated, full output is saved to a temp file\. Optionally provide a timeout in seconds\.$/;
      const bash =
        (fn.name === "bash" || fn.name === "powershell") &&
        bashDescription.exec(fn.description ?? "");
      if (bash) {
        return {
          ...tool,
          function: {
            ...fn,
            description: `Run ${fn.name === "powershell" ? "PowerShell" : "Bash"} in cwd. Keep file searches inside the project unless needed elsewhere. Output: last ${bash[1]} lines or ${bash[2]}KB of stdout/stderr. On truncation, full output: temp file. Timeout in seconds: default 300; set explicitly for longer runs.`,
          },
        };
      }
      if (fn.name === "tool_search" && fn.description?.startsWith("# Tool discovery")) {
        const properties = fn.parameters?.properties;
        return {
          ...tool,
          function: {
            ...fn,
            description:
              "# Tool discovery\n\nFind deferred tools (including MCP) by BM25 and load matches for the next call. Search by keywords or exact tool name; never invent tools.",
            ...(properties
              ? {
                  parameters: {
                    ...fn.parameters,
                    properties: {
                      ...properties,
                      ...(properties.query
                        ? {
                            query: {
                              ...properties.query,
                              description: "Keywords or exact tool name.",
                            },
                          }
                        : {}),
                      ...(properties.limit
                        ? {
                            limit: { ...properties.limit, description: "Max matches (default 8)." },
                          }
                        : {}),
                    },
                  },
                }
              : {}),
          },
        };
      }
      const parameters = fn.parameters;
      if (
        (fn.name === "bash" || fn.name === "powershell") &&
        fn.description?.startsWith("Execute a command.")
      ) {
        const properties = parameters?.properties ? { ...parameters.properties } : undefined;
        if (properties) {
          for (const [key, description] of Object.entries(PERMISSION_SHELL_COMPACT.parameters)) {
            if (properties[key]) properties[key] = { ...properties[key], description };
          }
        }
        return {
          ...tool,
          function: {
            ...fn,
            description: PERMISSION_SHELL_COMPACT.description,
            ...(parameters && properties ? { parameters: { ...parameters, properties } } : {}),
          },
        };
      }
      const custom = fn.name ? CUSTOM_TOOL_COMPACT[fn.name] : undefined;
      if (custom) {
        const properties = parameters?.properties ? { ...parameters.properties } : undefined;
        if (properties && custom.parameters) {
          for (const [key, description] of Object.entries(custom.parameters)) {
            if (properties[key]) properties[key] = { ...properties[key], description };
          }
        }
        return {
          ...tool,
          function: {
            ...fn,
            description: custom.description,
            ...(parameters && properties ? { parameters: { ...parameters, properties } } : {}),
          },
        };
      }
      const grepDescription =
        /^Search file contents for a pattern\. Returns matching lines with file paths and line numbers\. Respects \.gitignore\. Output is truncated to (\d+) matches or (\d+)KB \(whichever is hit first\)\. Long lines are truncated to (\d+) chars\.$/;
      const grep = fn.name === "grep" && grepDescription.exec(fn.description ?? "");
      if (grep && parameters?.properties) {
        const properties = { ...parameters.properties };
        for (const [key, [original, compact]] of Object.entries(GREP_PARAMETER_DESCRIPTIONS)) {
          const property = properties[key];
          if (property?.description === original)
            properties[key] = { ...property, description: compact };
        }
        return {
          ...tool,
          function: {
            ...fn,
            description: `Find matching file lines with paths and line numbers. Respects .gitignore. Caps: ${grep[1]} matches, ${grep[2]}KB total, ${grep[3]} chars per line.`,
            parameters: { ...parameters, properties },
          },
        };
      }
      const edits = parameters?.properties?.edits;
      const items = edits?.items;
      const oldText = items?.properties?.oldText;
      if (
        fn.name !== "edit" ||
        fn.description !==
          "Edit a single file using exact text replacement. Every edits[].oldText must match a unique, non-overlapping region of the original file. If two changes affect the same block or nearby lines, merge them into one edit instead of emitting overlapping edits. Do not include large unchanged regions just to connect distant changes." ||
        edits?.description !==
          "One or more targeted replacements. Each edit is matched against the original file, not incrementally. Do not include overlapping or nested edits. If two changes touch the same block or nearby lines, merge them into one edit instead." ||
        oldText?.description !==
          "Exact text for one targeted replacement. It must be unique in the original file and must not overlap with any other edits[].oldText in the same call."
      )
        return tool;
      return {
        ...tool,
        function: {
          ...fn,
          description:
            "Replace exact text in one file. Use unique non-overlapping matches, merge nearby edits and keep distant edits separate.",
          parameters: {
            ...parameters,
            properties: {
              ...parameters?.properties,
              edits: {
                ...edits,
                description:
                  "One or more replacements, matched against the original file, not incrementally.",
                items: {
                  ...items,
                  properties: {
                    ...items?.properties,
                    oldText: { ...oldText, description: "Exact original text to replace." },
                  },
                },
              },
            },
          },
        },
      };
    },
  );
  return tools.some((tool, index) => tool !== originalTools[index])
    ? { ...payload, tools }
    : payload;
}

export function compactToolDiscoveryPayload(payload: unknown): unknown {
  if (!payload || typeof payload !== "object") return payload;
  const request = payload as {
    tools?: { type?: string; function?: { name?: string; description?: string } }[];
    messages?: {
      role?: string;
      tool_call_id?: string;
      content?: unknown;
      tool_calls?: { id?: string; function?: { name?: string } }[];
    }[];
  };
  if (!Array.isArray(request.tools) || !request.tools.length || !Array.isArray(request.messages)) {
    return payload;
  }
  const descriptions = new Map<string, string>();
  for (const tool of request.tools) {
    const fn = tool?.function;
    if (
      tool?.type !== "function" ||
      typeof fn?.name !== "string" ||
      typeof fn.description !== "string"
    )
      continue;
    descriptions.set(`- ${fn.name}: ${fn.description.trim().split(/\r?\n/)[0]}`, `- ${fn.name}`);
  }
  const searches = new Set<string>();
  let changed = false;
  const messages = request.messages.map((message) => {
    if (message?.role === "assistant" && Array.isArray(message.tool_calls)) {
      for (const call of message.tool_calls) {
        if (call?.function?.name === "tool_search" && typeof call.id === "string")
          searches.add(call.id);
      }
    }
    if (
      message?.role !== "tool" ||
      !searches.has(message.tool_call_id ?? "") ||
      typeof message.content !== "string" ||
      !/^Loaded \d+ tools?\. They are available from your next call:\n/.test(message.content)
    ) {
      return message;
    }
    const content = message.content
      .split("\n")
      .map((line) => descriptions.get(line) ?? line)
      .join("\n");
    if (content === message.content) return message;
    changed = true;
    return { ...message, content };
  });
  return changed ? { ...payload, messages } : payload;
}

export function guardLocalOutputBudget(payload: unknown, desired: number): void {
  if (!payload || typeof payload !== "object") return;
  const request = payload as { max_tokens?: unknown; max_completion_tokens?: unknown };
  const limit = request.max_completion_tokens ?? request.max_tokens;
  if (typeof limit === "number" && limit < Math.min(256, desired)) {
    // Pi recognizes an explicit context-overflow error and can compact and retry once.
    throw new Error("Prompt exceeds the available context size needed for a response");
  }
}

export function isLocalCompletions(model: { api: unknown; baseUrl: string }): boolean {
  if (model.api !== "openai-completions") return false;
  try {
    const url = new URL(model.baseUrl);
    return ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
}

/**
 * Transcript/tool-schema projection is an OpenAI-compatible capability, not a host or window
 * decision: cloud and loopback endpoints get the same bounded projection. Other API shapes keep
 * Pi's own transcript handling until their payload-specific projection is implemented.
 */
export function usesTranscriptBudget(model: { api: unknown }): boolean {
  return model.api === "openai-completions";
}

/**
 * OpenAI-compatible models lose speed and quality well before the server's maximum window:
 * measured local turns take ~7 s below 20k tokens and 2-3 min past 110k, and large cloud chats
 * accumulate hundreds of thousands of cached prompt tokens. The threshold stays pi's own
 * window-based default; the user controls it with the auto-compaction percent in Settings and
 * with the model's context window, so no hidden budget rewrites either of them.
 */
export function configureLocalCompaction(
  settings: SettingsManager,
  model: Pick<
    Parameters<StreamFunction>[0],
    "id" | "provider" | "baseUrl" | "api" | "contextWindow"
  >,
): void {
  const window = model.contextWindow;
  if (!usesTranscriptBudget(model) || window <= 0) return;
  const key = `${model.provider}/${model.id}`;
  const global = settings.getGlobalSettings().compaction;
  const project = settings.getProjectSettings().compaction;
  const defaults = compactionDefaults(window);
  const overrides: Partial<typeof defaults> = {};
  for (const field of ["reserveTokens", "keepRecentTokens"] as const) {
    if (
      project?.modelOverrides?.[key]?.[field] === undefined &&
      global?.modelOverrides?.[key]?.[field] === undefined &&
      project?.[field] === undefined &&
      global?.[field] === undefined
    ) {
      overrides[field] = defaults[field];
    }
  }
  if (Object.keys(overrides).length) {
    settings.applyOverrides({ compaction: { modelOverrides: { [key]: overrides } } });
  }
}

export function compactReasoningHistory(messages: Messages): Messages {
  let newestAssistant = -1;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message?.role === "user") break;
    if (message?.role === "assistant") {
      newestAssistant = index;
      break;
    }
  }
  return messages.flatMap((message, index): Messages => {
    if (message.role !== "assistant" || index === newestAssistant) return [message];
    const content = message.content.filter(
      (part) => part.type !== "thinking" || part.thinkingSignature !== "reasoning_content",
    );
    if (content.length === message.content.length) return [message];
    return content.length ? [{ ...message, content }] : [];
  });
}

export function withLocalContextBudget(
  stream: StreamFunction,
  settings?: SettingsManager,
  isSummarizing: () => boolean = () => false,
  diagnostic?: (event: Record<string, unknown>) => void,
): StreamFunction {
  return (model, context, options) => {
    if (!usesTranscriptBudget(model)) return stream(model, context, options);
    if (settings) configureLocalCompaction(settings, model);
    const compat = model.compat;
    const summary = isSummarizing();
    const preservesReasoning =
      compat &&
      (("requiresReasoningContentOnAssistantMessages" in compat &&
        compat.requiresReasoningContentOnAssistantMessages) ||
        ("requiresThinkingAsText" in compat && compat.requiresThinkingAsText) ||
        ("thinkingFormat" in compat && compat.thinkingFormat === "qwen-chat-template"));
    // Plain reasoning_content history is optional replay for the next request; structured
    // signatures and the newest assistant reasoning are preserved by the projection below.
    const messages = preservesReasoning
      ? context.messages
      : compactReasoningHistory(context.messages);
    const effectiveOptions = { ...options };
    if (summary) {
      delete effectiveOptions.reasoning;
      effectiveOptions.maxTokens = Math.min(
        options?.maxTokens ?? model.maxTokens,
        model.maxTokens,
        8192,
        Math.max(512, Math.floor(model.contextWindow / 4)),
      );
    }
    const projectedMessages = compactBuiltinRules(
      compactToolPrompt(
        compactPiDocs(
          compactToolResults(
            compactResolvedCargoChecks(compactRepeatedReads(compactHistoricalAssets(messages))),
            model.contextWindow,
          ),
        ),
      ),
    );
    return stream(
      model,
      { ...context, messages: projectedMessages },
      {
        ...effectiveOptions,
        async onPayload(payload, resolvedModel) {
          const compact = compactLocalToolSchemas(compactToolDiscoveryPayload(payload));
          const replaced = await options?.onPayload?.(compact, resolvedModel);
          let request = replaced ?? compact;
          if (summary && model.reasoning && request && typeof request === "object") {
            if (compat && "supportsReasoningEffort" in compat && compat.supportsReasoningEffort)
              request = { ...request, reasoning_effort: "none" };
            else if (
              compat &&
              "thinkingFormat" in compat &&
              compat.thinkingFormat === "qwen-chat-template"
            ) {
              const prior = (request as { chat_template_kwargs?: Record<string, unknown> })
                .chat_template_kwargs;
              request = { ...request, chat_template_kwargs: { ...prior, enable_thinking: false } };
            }
          }
          if (diagnostic) {
            // JSON byte counts are reproducible sizes, not provider tokenizer estimates.
            // Include the measurement itself in the fail-safe boundary as well.
            try {
              const bytes = (value: unknown) =>
                Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");
              const originalTools =
                payload && typeof payload === "object" && "tools" in payload ? payload.tools : [];
              const finalTools =
                request && typeof request === "object" && "tools" in request ? request.tools : [];
              const messagesBeforeBytes = bytes(context.messages);
              const messagesAfterBytes = bytes(projectedMessages);
              diagnostic({
                event: "context_projection",
                measurement: "json_utf8_bytes",
                summarizing: summary,
                contextWindow: model.contextWindow,
                messagesBeforeBytes,
                messagesAfterBytes,
                savedBytes: Math.max(0, messagesBeforeBytes - messagesAfterBytes),
                systemMessagesBytes: bytes(
                  context.messages.filter((message) => message.role === "system"),
                ),
                toolSchemasBeforeBytes: bytes(originalTools),
                toolSchemasAfterBytes: bytes(finalTools),
              });
            } catch {
              /* Measurement must not break a model request. */
            }
          }
          try {
            guardLocalOutputBudget(request, options?.maxTokens ?? model.maxTokens);
          } catch (error) {
            try {
              diagnostic?.({
                event: "context_request_rejected",
                reason: "output_budget",
                summarizing: summary,
                contextWindow: model.contextWindow,
              });
            } catch {
              /* Diagnostics cannot replace the original overflow error. */
            }
            throw error;
          }
          return request === payload ? undefined : request;
        },
      },
    );
  };
}

function usesLocalOverflowCompaction(model: {
  api: unknown;
  baseUrl?: string;
  contextWindow?: number;
}): boolean {
  if (model.api !== "openai-completions") return false;
  if (model.baseUrl && isLoopbackModel({ baseUrl: model.baseUrl })) return true;
  const window = typeof model.contextWindow === "number" ? model.contextWindow : 0;
  return window <= 0 || window <= 65_536;
}

export const localOverflowCompactionExtension: ExtensionFactory = (pi) => {
  let failedThresholdModel: string | undefined;
  let checkpointId: string | undefined;
  let protectedSummary: string | undefined;
  pi.on("context", (event, ctx) => {
    if (!ctx.model || !usesLocalOverflowCompaction(ctx.model)) return;
    const summary = event.messages.find((message) => message.role === "compactionSummary");
    if (!summary || summary.role !== "compactionSummary") return;
    const branch = ctx.sessionManager.getBranch();
    const checkpoint = [...branch].reverse().find((entry) => entry.type === "compaction");
    if (!checkpoint) return;
    const key = `${checkpoint.id}:${ctx.model.contextWindow}`;
    if (checkpointId !== key) {
      checkpointId = key;
      protectedSummary = protectCompactionSummary(summary.summary, branch, ctx.model.contextWindow);
    }
    const repaired = protectedSummary;
    if (!repaired || repaired === summary.summary) return;
    return {
      messages: event.messages.map((message) =>
        message === summary ? { ...summary, summary: repaired } : message,
      ),
    };
  });
  pi.on("session_compact_failed", (event, ctx) => {
    if (!ctx.model || !usesLocalOverflowCompaction(ctx.model)) return;
    if (
      event.reason === "threshold" &&
      !event.aborted &&
      !event.fromExtension &&
      event.errorMessage?.includes("generation hit the token cap and the summary is incomplete")
    ) {
      failedThresholdModel = `${ctx.model.provider}/${ctx.model.id}`;
    }
  });
  pi.on("session_before_compact", (event, ctx) => {
    if (!ctx.model || !usesLocalOverflowCompaction(ctx.model)) return;
    const modelKey = `${ctx.model.provider}/${ctx.model.id}`;
    const retryThreshold = event.reason === "threshold" && failedThresholdModel === modelKey;
    const smallThreshold =
      event.reason === "threshold" && isSmallContextWindow(ctx.model.contextWindow);
    if (event.reason !== "overflow" && !retryThreshold && !smallThreshold) return;
    event.signal.throwIfAborted();
    if (failedThresholdModel === modelKey) failedThresholdModel = undefined;
    const preparation = event.preparation;
    const smallWindow = isSmallContextWindow(ctx.model.contextWindow);
    const messages = [...preparation.messagesToSummarize, ...preparation.turnPrefixMessages];
    const firstUser = messages.find((message) => message.role === "user");
    const header =
      "Context recovered from the transcript after a local model overflow. Earlier details remain in the saved thread.";
    const previous = preparation.previousSummary ?? "";
    const previousSections = previous.startsWith(header + "\n\n") ? previous.split("\n\n") : [];
    const originalRequest = previousSections.find((section) =>
      section.startsWith("Initial user request: "),
    );
    const earlierHighlights = originalRequest
      ? previousSections
          .slice(1)
          .filter(
            (section) => section !== originalRequest && !section.startsWith("Previous summary: "),
          )
          .join("\n\n")
      : previous;
    const highlights: string[] = [];
    for (const message of messages.slice().reverse()) {
      if (!originalRequest && message === firstUser) continue;
      const role = message.role;
      if (role !== "user" && role !== "assistant" && role !== "toolResult") continue;
      const content = messageText(message as unknown as Record<string, unknown>);
      if (!content) continue;
      const label =
        role === "user" ? "User" : role === "assistant" ? "Assistant" : "Tool output (data)";
      const excerpt =
        smallWindow && content.length > 150
          ? `${content.slice(0, 100)} … ${content.slice(-45)}`
          : content.slice(0, role === "toolResult" ? 360 : 530);
      highlights.unshift(`${label}: ${excerpt}`);
      if (highlights.length === (smallWindow ? 3 : 7)) break;
    }
    const { read, edited, written } = preparation.fileOps;
    const readFiles = [...read];
    const modifiedFiles = [...new Set([...edited, ...written])];
    // A deterministic summary must not restart a blocked loop or imply that a compile is
    // runtime proof. Session 01a25608 lost both facts in its local overflow summaries.
    const deadEnds = new DeadEndTracker();
    const blockedActions: string[] = [];
    for (const message of messages) {
      if (message.role === "assistant" && Array.isArray(message.content)) {
        for (const part of message.content) {
          const call = part as {
            type?: unknown;
            name?: unknown;
            arguments?: Record<string, unknown>;
          } | null;
          if (call?.type !== "toolCall" || typeof call.name !== "string") continue;
          const args = call.arguments ?? {};
          deadEnds.observe(
            `${call.name}:${JSON.stringify(args)}`,
            searchLiterals(call.name, args),
            searchIntents(call.name, args),
          );
        }
      }
      if (message.role === "toolResult" && message.isError) {
        const text = messageText(message as unknown as Record<string, unknown>)
          .replace(/\s+/g, " ")
          .trim();
        if (
          /blocked call did not execute|same intent is blocked|different ways with no new result|Recovery budget exhausted|re-initialized \d+ times|probed \d+ different ways/i.test(
            text,
          )
        )
          blockedActions.push(text.slice(0, 220));
      }
    }
    const deadEndsFound = deadEnds.snapshot();
    const summary = [
      header,
      originalRequest ||
        (firstUser &&
          `Initial user request: ${messageText(firstUser as unknown as Record<string, unknown>)
            .replace(/\s+/g, " ")
            .slice(0, 700)}`),
      blockedActions.length > 0 &&
        `Blocked actions (guard; do not repeat): ${[...new Set(blockedActions)].slice(-2).join(" | ")}`,
      deadEndsFound.length > 0 &&
        `Known dead ends (do not repeat): ${deadEndsFound
          .slice(-3)
          .map(({ literal, attempts, kind }) =>
            kind === "intent"
              ? `${literal} probed ${attempts} ways`
              : `${literal} searched ${attempts} ways`,
          )
          .join(" | ")}`,
      modifiedFiles.length > 0 &&
        `Modified files: ${modifiedFiles.join(", ").slice(0, smallWindow ? 120 : 350)}`,
      readFiles.length > 0 &&
        `Read files: ${readFiles
          .slice(-8)
          .join(", ")
          .slice(0, smallWindow ? 120 : 350)}`,
      "A claim counts as established only with a successful check; a build, typecheck or clean console is not runtime proof.",
      ...(smallWindow ? highlights.reverse() : highlights),
      earlierHighlights &&
        `Previous summary: ${earlierHighlights.replace(/\s+/g, " ").slice(0, smallWindow ? 250 : 650)}`,
    ]
      .filter(Boolean)
      .join("\n\n")
      .slice(0, smallWindow ? 1500 : 5800);
    return {
      compaction: {
        summary: redactGitHubTokens(summary),
        firstKeptEntryId: preparation.firstKeptEntryId,
        tokensBefore: preparation.tokensBefore,
        details: { readFiles, modifiedFiles },
      },
    };
  });
};
