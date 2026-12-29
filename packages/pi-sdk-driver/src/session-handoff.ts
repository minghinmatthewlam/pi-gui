import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { messageText } from "./session-supervisor-utils.js";

interface CallRecord {
  readonly id: string;
  readonly name: string;
  readonly command: string;
  readonly path: string;
}

interface CheckRecord {
  readonly ok: boolean;
  readonly label: string;
  readonly summary: string;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

function flatText(value: unknown, limit: number): string {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit);
}

function checkSummary(details: Record<string, unknown> | undefined): string {
  const verification = record(details?.piGuiVerification);
  if (!verification) return "";
  const parts: string[] = [];
  if (typeof verification.exitCode === "number") parts.push(`exit=${verification.exitCode}`);
  if (typeof verification.passed === "number" && typeof verification.failed === "number") {
    parts.push(
      `passed=${verification.passed}; failed=${verification.failed}; ignored=${verification.ignored ?? 0}`,
    );
    if (typeof verification.suites === "number") parts.push(`suites=${verification.suites}`);
  }
  if (typeof verification.runner === "string") parts.push(`runner=${verification.runner}`);
  return parts.length ? ` (${parts.join("; ")})` : "";
}

/**
 * Builds a bounded handoff from facts already present in the branch: the latest user goal,
 * files touched by edits/writes, structured verification outcomes, the latest readiness
 * checkpoint, and unresolved tool failures. It never calls a model or infers success.
 */
export function buildSessionHandoff(branch: readonly unknown[], maxChars = 1200): string {
  let latestUser = "";
  const calls = new Map<string, CallRecord>();
  const files: string[] = [];
  const checks: CheckRecord[] = [];
  let taskNext = "";
  const openCriteria: string[] = [];
  let latestFailure = "";
  for (const raw of branch) {
    const entry = record(raw);
    if (!entry) continue;
    if (entry.customType === "pi-gui.readiness.v1") {
      const data = record(entry.data);
      if (typeof data?.next === "string") taskNext = flatText(data.next, 220);
      const criteria = Array.isArray(data?.criteria) ? data.criteria.map(record) : [];
      openCriteria.length = 0;
      for (const row of criteria) {
        if (!row || row.status === "verified" || row.status === "not_applicable") continue;
        openCriteria.push(
          `${flatText(row.id, 20)}: ${flatText(row.check, 140)} [${flatText(row.status ?? "pending", 20)}]`,
        );
        if (openCriteria.length >= 4) break;
      }
      continue;
    }
    const message = record(entry.message);
    if (!message) continue;
    if (message.role === "user") {
      const text = flatText(messageText(message), 240);
      if (text) latestUser = text;
      continue;
    }
    if (message.role === "assistant" && Array.isArray(message.content)) {
      for (const rawPart of message.content) {
        const part = record(rawPart);
        if (part?.type !== "toolCall" || typeof part.id !== "string") continue;
        const args = record(part.arguments);
        const command = typeof args?.command === "string" ? flatText(args.command, 140) : "";
        const path =
          typeof args?.path === "string"
            ? flatText(args.path, 140)
            : typeof args?.file_path === "string"
              ? flatText(args.file_path, 140)
              : "";
        const name = String(part.name ?? "");
        calls.set(part.id, { id: part.id, name, command, path });
        if ((name === "edit" || name === "write") && path) {
          const index = files.indexOf(path);
          if (index >= 0) files.splice(index, 1);
          files.push(path);
        }
      }
      continue;
    }
    if (message.role !== "toolResult") continue;
    const details = record(message.details);
    const call = typeof message.toolCallId === "string" ? calls.get(message.toolCallId) : undefined;
    const verification = record(details?.piGuiVerification);
    if (verification || record(details?.verification)) {
      const ok =
        message.isError !== true &&
        (record(details?.verification)?.success === true ||
          typeof record(details?.piGuiVerification)?.exitCode !== "number" ||
          record(details?.piGuiVerification)?.exitCode === 0);
      const label = flatText(
        record(details?.verification)?.command ??
          call?.command ??
          call?.name ??
          String(message.toolName),
        140,
      );
      checks.push({
        ok,
        label: label || String(message.toolName),
        summary: checkSummary(details),
      });
    } else if (message.isError === true) {
      latestFailure = flatText(
        `${call?.command || call?.name || message.toolName}: ${messageText(message)}`,
        220,
      );
    }
  }
  const lines = ["Handoff summary (verified facts from this branch; recheck before relying):"];
  lines.push(`Goal: ${latestUser || "(no user request recorded)"}`);
  lines.push(
    `Files touched: ${files.length ? files.slice(-8).join(", ") : "(none recorded by edit/write)"}`,
  );
  if (checks.length) {
    lines.push("Checks (chronological, latest last):");
    for (const check of checks.slice(-4)) {
      lines.push(`- ${check.ok ? "OK" : "FAIL"} ${check.label}${check.summary}`);
    }
  } else {
    lines.push("Checks: (none recorded)");
  }
  if (taskNext || openCriteria.length) {
    lines.push(
      `Task state: ${taskNext ? `next=${taskNext}` : "no next step"}${
        openCriteria.length ? `; open=${openCriteria.join(" | ")}` : ""
      }`,
    );
  }
  if (latestFailure) lines.push(`Latest recorded tool failure: ${latestFailure}`);
  const text = lines.join("\n");
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 16)).trimEnd()}\n[truncated]`;
}

export const sessionHandoffExtension: ExtensionFactory = (pi) => {
  pi.registerTool({
    name: "session_handoff",
    label: "Session handoff",
    exposure: "deferred",
    defaultActive: false,
    description:
      'Create a compact handoff from this branch\'s verified facts (goal, edited files, structured checks, open task criteria, latest tool failure) for continuing in another session. It does not infer completion or replace evidence. Example: {"max_chars":1200}.',
    parameters: {
      type: "object",
      properties: {
        max_chars: { type: "integer", minimum: 200, maximum: 4000 },
      },
    },
    async execute(_id, input, _signal, _update, ctx) {
      const params = input as { max_chars?: number };
      const maxChars = params.max_chars ?? 1200;
      if (!Number.isInteger(maxChars) || maxChars < 200 || maxChars > 4000)
        throw new Error("max_chars must be an integer from 200 to 4000.");
      const text = buildSessionHandoff(ctx.sessionManager.getBranch(), maxChars);
      return {
        content: [{ type: "text", text }],
        details: { chars: text.length },
      };
    },
  });
};
