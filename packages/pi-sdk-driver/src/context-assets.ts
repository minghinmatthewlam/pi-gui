import type { AgentSessionRuntime } from "@earendil-works/pi-coding-agent";
import type { JsonValue, JsonObject } from "@earendil-works/pi-ai";
import { lastUserIndex, stableProjectionEnabled } from "./projection-flags.js";
import { isTemporaryVerificationPath } from "./verification-command.js";

type Messages = Parameters<
  AgentSessionRuntime["session"]["agent"]["streamFunction"]
>[1]["messages"];

const OMISSION_NOTICE =
  /^\[Historical data omitted from this request\. Recover with transcript_output\(\{[^{}\n]*\}\)(?:; load it with tool_search first)?\.\]$/;

/**
 * True only when the whole string is the notice that replaces an omitted write argument. A model may
 * copy that notice back as file content; code that merely quotes it is not a copy.
 */
export function isOmissionNotice(value: unknown): value is string {
  return typeof value === "string" && OMISSION_NOTICE.test(value.trim());
}

/** Request-only projection. Originals are recovered from sessionManager.getBranch(), never disk. */
export function compactHistoricalAssets(messages: Messages): Messages {
  const active = new Set<string>();
  for (const message of messages) {
    if (message.role !== "system") continue;
    for (const tool of message.toolsRemoved ?? []) active.delete(tool.name);
    for (const tool of message.toolsAdded ?? []) active.add(tool.name);
  }
  if (!active.has("tool_search") && !active.has("transcript_output")) return messages;
  const successful = new Set(
    messages
      .filter((message) => message.role === "toolResult" && message.isError === false)
      .map((message) => (message.role === "toolResult" ? message.toolCallId : "")),
  );
  const calls: { readonly id: string; readonly index: number }[] = [];
  for (const [index, message] of messages.entries()) {
    if (
      message.role !== "assistant" ||
      message.stopReason === "error" ||
      message.stopReason === "aborted"
    )
      continue;
    for (const call of message.content) {
      if (
        call.type === "toolCall" &&
        ["write", "edit", "bash", "powershell"].includes(call.name) &&
        successful.has(call.id)
      )
        calls.push({ id: call.id, index });
    }
  }
  // Stable mode compacts only assets from previous runs, so the prompt prefix does not change
  // while the current run appends tool results (Strata caches an exact prefix).
  const anchor = stableProjectionEnabled() ? lastUserIndex(messages) : -1;
  const oldCalls = new Set(
    (anchor >= 0 ? calls.filter((call) => call.index < anchor) : calls.slice(0, -2)).map(
      (call) => call.id,
    ),
  );
  const imageResults: { readonly message: (typeof messages)[number]; readonly index: number }[] =
    [];
  for (const [index, message] of messages.entries()) {
    if (message.role === "toolResult" && message.content.some((part) => part.type === "image"))
      imageResults.push({ message, index });
  }
  const oldImages = new Set(
    (anchor >= 0
      ? imageResults.filter((result) => result.index < anchor)
      : imageResults.slice(0, -2)
    ).map((result) => result.message),
  );
  const notice = (params: Record<string, unknown>) =>
    `[Historical data omitted from this request. Recover with transcript_output(${JSON.stringify(params)})${active.has("transcript_output") ? "" : "; load it with tool_search first"}.]`;
  const shrink = (value: JsonValue, id: string, field: string): JsonValue => {
    if (typeof value !== "string" || value.length <= 2400) return value;
    const replacement = notice({ id, source: "arguments", field, offset: 0 });
    return replacement.length < value.length ? replacement : value;
  };
  return messages.map((message) => {
    if (message.role === "assistant") {
      let changed = false;
      const content = message.content.map((call) => {
        if (call.type !== "toolCall" || !oldCalls.has(call.id)) return call;
        const args = { ...call.arguments };
        // Rewriting a temporary verification helper often starts from its previous body. If that
        // body is replaced with an omission notice, the model can copy the notice back as content
        // and loop on the write guard; keep helper arguments intact instead.
        const temporaryHelper =
          typeof args.path === "string" && isTemporaryVerificationPath(args.path);
        if (call.name === "write" && args.content !== undefined && !temporaryHelper)
          args.content = shrink(args.content, call.id, "/content");
        if ((call.name === "bash" || call.name === "powershell") && args.command !== undefined)
          args.command = shrink(args.command, call.id, "/command");
        if (call.name === "edit" && !temporaryHelper) {
          for (const field of ["oldText", "newText"]) {
            const value = args[field];
            if (value !== undefined) args[field] = shrink(value, call.id, `/${field}`);
          }
          if (Array.isArray(args.edits))
            args.edits = (args.edits as JsonValue[]).map((edit, index) => {
              if (!edit || typeof edit !== "object" || Array.isArray(edit)) return edit;
              const row = edit as JsonObject;
              return {
                ...row,
                ...(row.oldText !== undefined
                  ? { oldText: shrink(row.oldText, call.id, `/edits/${index}/oldText`) }
                  : {}),
                ...(row.newText !== undefined
                  ? { newText: shrink(row.newText, call.id, `/edits/${index}/newText`) }
                  : {}),
              };
            });
        }
        if (JSON.stringify(args) === JSON.stringify(call.arguments)) return call;
        changed = true;
        return { ...call, arguments: args };
      });
      return changed ? { ...message, content } : message;
    }
    if (message.role !== "toolResult" || !oldImages.has(message)) return message;
    let imageIndex = 0;
    let changed = false;
    const content = message.content.map((part) => {
      if (part.type !== "image") return part;
      const text = notice({ id: message.toolCallId, source: "image", imageIndex: imageIndex++ });
      if (JSON.stringify(part).length <= text.length) return part;
      changed = true;
      return { type: "text" as const, text };
    });
    return changed ? { ...message, content } : message;
  });
}
