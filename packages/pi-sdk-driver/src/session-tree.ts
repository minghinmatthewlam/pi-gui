import type { SessionManager } from "@earendil-works/pi-coding-agent";
import type { SessionTreeNodeSnapshot } from "@pi-gui/session-driver/types";
import { truncate } from "./session-supervisor-utils.js";

type SessionTreeNodeRecord = ReturnType<SessionManager["getTree"]>[number];

interface TreeToolCallRecord {
  readonly name: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}

export function toSessionTreeNodeSnapshots(
  roots: readonly SessionTreeNodeRecord[],
): SessionTreeNodeSnapshot[] {
  // Iterative on purpose: one path can be thousands of entries deep.
  type Pending = {
    readonly node: SessionTreeNodeRecord;
    readonly toolCalls: ReadonlyMap<string, TreeToolCallRecord>;
  };
  const snapshots: SessionTreeNodeSnapshot[] = [];
  const stack: Pending[] = [...roots].reverse().map((node) => ({ node, toolCalls: new Map() }));
  while (stack.length > 0) {
    const { node, toolCalls } = stack.pop()!;
    snapshots.push(toSessionTreeNodeSnapshot(node, toolCalls));
    const childToolCalls = extendTreeToolCalls(toolCalls, node.entry);
    for (const child of [...node.children].reverse()) {
      stack.push({ node: child, toolCalls: childToolCalls });
    }
  }
  return snapshots;
}

function toSessionTreeNodeSnapshot(
  node: SessionTreeNodeRecord,
  toolCalls: ReadonlyMap<string, TreeToolCallRecord>,
): SessionTreeNodeSnapshot {
  const role = treeNodeRole(node.entry);
  const customType = treeNodeCustomType(node.entry);
  const preview = treeNodePreview(node.entry, toolCalls);
  return {
    id: node.entry.id,
    parentId: node.entry.parentId,
    kind: node.entry.type,
    timestamp: node.entry.timestamp,
    ...(node.label ? { label: node.label } : {}),
    ...(role ? { role } : {}),
    ...(customType ? { customType } : {}),
    title: treeNodeTitle(node.entry),
    ...(preview ? { preview } : {}),
  };
}

function extendTreeToolCalls(
  toolCalls: ReadonlyMap<string, TreeToolCallRecord>,
  entry: SessionTreeNodeRecord["entry"],
): ReadonlyMap<string, TreeToolCallRecord> {
  if (entry.type !== "message" || entry.message.role !== "assistant") {
    return toolCalls;
  }

  const content = entry.message.content;
  if (!Array.isArray(content)) {
    return toolCalls;
  }

  let nextToolCalls: Map<string, TreeToolCallRecord> | undefined;
  for (const block of content) {
    if (
      typeof block !== "object" ||
      block === null ||
      !("type" in block) ||
      block.type !== "toolCall" ||
      !("id" in block) ||
      typeof block.id !== "string" ||
      !("name" in block) ||
      typeof block.name !== "string"
    ) {
      continue;
    }
    nextToolCalls ??= new Map(toolCalls);
    nextToolCalls.set(block.id, {
      name: block.name,
      arguments:
        "arguments" in block && typeof block.arguments === "object" && block.arguments !== null
          ? (block.arguments as Record<string, unknown>)
          : {},
    });
  }

  return nextToolCalls ?? toolCalls;
}

function treeNodeRole(entry: SessionTreeNodeRecord["entry"]): string | undefined {
  if (entry.type !== "message") {
    return undefined;
  }
  return entry.message.role;
}

function treeNodeCustomType(entry: SessionTreeNodeRecord["entry"]): string | undefined {
  if (entry.type === "custom" || entry.type === "custom_message") {
    return entry.customType;
  }
  return undefined;
}

function treeNodeTitle(entry: SessionTreeNodeRecord["entry"]): string {
  switch (entry.type) {
    case "message":
      switch (entry.message.role) {
        case "user":
          return "User";
        case "assistant":
          return "Assistant";
        case "toolResult":
          return "Tool result";
        case "bashExecution":
          return "Shell";
        case "branchSummary":
          return "Branch summary";
        case "compactionSummary":
          return "Compaction";
        default:
          return entry.message.role;
      }
    case "custom_message":
      return entry.customType;
    case "compaction":
      return "Compaction";
    case "branch_summary":
      return "Branch summary";
    case "model_change":
      return "Model";
    case "thinking_level_change":
      return "Thinking";
    case "custom":
      return "Custom";
    case "label":
      return "Label";
    case "session_info":
      return "Title";
    case "context_edit":
      return "Context edit";
    case "usage":
      return "Usage";
  }
  return "Entry";
}

function treeNodePreview(
  entry: SessionTreeNodeRecord["entry"],
  toolCalls: ReadonlyMap<string, TreeToolCallRecord>,
): string | undefined {
  switch (entry.type) {
    case "message":
      return previewForTreeMessage(entry.message as unknown as Record<string, unknown>, toolCalls);
    case "custom_message":
      return previewForTreeContent(entry.content);
    case "compaction":
      return `${Math.max(1, Math.round(entry.tokensBefore / 1000))}k token summary`;
    case "branch_summary":
      return truncate(entry.summary);
    case "model_change":
      return `${entry.provider}:${entry.modelId}`;
    case "thinking_level_change":
      return entry.thinkingLevel;
    case "custom":
      return entry.customType;
    case "label":
      return entry.label ?? "(cleared)";
    case "session_info":
      return entry.name || "(empty)";
    case "context_edit":
      return `${entry.replacement === null ? "Omit" : "Replace"} ${entry.targetId} in model context`;
    case "usage":
      return entry.note ?? `${entry.kind}: ${entry.provider}:${entry.model}`;
    default:
      return undefined;
  }
}

function previewForTreeMessage(
  message: Record<string, unknown>,
  toolCalls: ReadonlyMap<string, TreeToolCallRecord>,
): string | undefined {
  if (message.role === "toolResult") {
    return previewForTreeToolResult(message, toolCalls);
  }
  const content = message.content;
  if (typeof content === "string") {
    return truncate(content.trim()) || undefined;
  }
  if (Array.isArray(content)) {
    const preview = truncate(
      content
        .flatMap((part: unknown) =>
          typeof part === "object" &&
          part !== null &&
          "type" in part &&
          part.type === "text" &&
          "text" in part &&
          typeof part.text === "string"
            ? [part.text]
            : [],
        )
        .join(" ")
        .replace(/\s+/g, " ")
        .trim(),
    );
    if (preview) {
      return preview;
    }
  }
  if (message.role === "bashExecution" && typeof message.command === "string") {
    return truncate(message.command);
  }
  return undefined;
}

function previewForTreeToolResult(
  message: Record<string, unknown>,
  toolCalls: ReadonlyMap<string, TreeToolCallRecord>,
): string | undefined {
  const toolCallId = typeof message.toolCallId === "string" ? message.toolCallId : undefined;
  const toolName = typeof message.toolName === "string" ? message.toolName : undefined;
  const toolCall = toolCallId ? toolCalls.get(toolCallId) : undefined;

  if (toolCall) {
    return formatTreeToolCall(toolCall.name, toolCall.arguments);
  }

  if (toolName) {
    return `[${toolName}]`;
  }

  return "[tool]";
}

function formatTreeToolCall(name: string, args: Readonly<Record<string, unknown>>): string {
  switch (name) {
    case "read": {
      const path = shortenHomePath(String(args.path ?? args.file_path ?? ""));
      const offset = typeof args.offset === "number" ? args.offset : undefined;
      const limit = typeof args.limit === "number" ? args.limit : undefined;
      let display = path;
      if (offset !== undefined || limit !== undefined) {
        const start = offset ?? 1;
        const end = limit !== undefined ? start + limit - 1 : undefined;
        display += `:${start}${end !== undefined ? `-${end}` : ""}`;
      }
      return `[read: ${display}]`;
    }
    case "write":
      return `[write: ${shortenHomePath(String(args.path ?? args.file_path ?? ""))}]`;
    case "edit":
      return `[edit: ${shortenHomePath(String(args.path ?? args.file_path ?? ""))}]`;
    case "bash": {
      const rawCommand = String(args.command ?? "")
        .replace(/[\n\t]/g, " ")
        .trim();
      return `[bash: ${truncate(rawCommand, 50)}]`;
    }
    case "grep":
      return `[grep: /${String(args.pattern ?? "")}/ in ${shortenHomePath(String(args.path ?? "."))}]`;
    case "find":
      return `[find: ${String(args.pattern ?? "")} in ${shortenHomePath(String(args.path ?? "."))}]`;
    case "ls":
      return `[ls: ${shortenHomePath(String(args.path ?? "."))}]`;
    default: {
      const json = JSON.stringify(args);
      return truncate(`[${name}: ${json}]`, 80);
    }
  }
}

function shortenHomePath(path: string): string {
  const homePath = process.env.HOME ?? process.env.USERPROFILE ?? "";
  if (homePath && path.startsWith(homePath)) {
    return `~${path.slice(homePath.length)}`;
  }
  return path;
}

function previewForTreeContent(content: unknown): string | undefined {
  if (typeof content === "string") {
    return truncate(content.trim()) || undefined;
  }
  if (!Array.isArray(content)) {
    return undefined;
  }
  return (
    truncate(
      content
        .flatMap((part: unknown) =>
          typeof part === "object" &&
          part !== null &&
          "type" in part &&
          part.type === "text" &&
          "text" in part &&
          typeof part.text === "string"
            ? [part.text]
            : [],
        )
        .join(" ")
        .replace(/\s+/g, " ")
        .trim(),
    ) || undefined
  );
}
