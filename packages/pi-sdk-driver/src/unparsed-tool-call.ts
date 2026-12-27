import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { messageText } from "./session-supervisor-utils.js";

/** Hidden nudge kind appended to the model context after a leaked tool call is stripped. */
export const UNPARSED_TOOL_CALL_RECOVERY_TYPE = "pi-gui.unparsed-tool-call-recovery";
/** Extra provider requests allowed for one user turn before the warning surfaces. */
export const UNPARSED_TOOL_CALL_RECOVERY_LIMIT = 2;

const XML_TOOL_CALL = /^<tool_call>\s*(\{[\s\S]*\})\s*<\/tool_call>$/;
/**
 * A leaked codemode block: comes after a blank line (or the start of the text), opens with
 * `<codemode>`, closes with `</invoke>` and may be followed by stray closing tags the model
 * emitted (`</parameter>`, `</calls>`) on their own lines.
 */
const LEAKED_CODEMODE = /(?:^|\n\s*\n)[ \t]*<codemode>[\s\S]*?<\/invoke>[\s\S]*$/;

/**
 * A reasoning model can emit a codemode call as plain text (`<codemode>…</invoke>`) instead of a
 * structured tool call. Pi would show that raw source in the chat and end the run with no tool
 * executed. Keep the surrounding prose, drop the leaked source, and tell the model once how to
 * call the tool properly. Text already inside a fenced code block is left alone.
 */
export function leakedCodemodeMarkup(text: string): {
  readonly prose: string;
  readonly leaked: boolean;
} {
  if (!text.includes("<codemode>")) return { prose: text, leaked: false };
  // Ignore examples quoted inside fenced code blocks (documentation or a code sample).
  const withoutFences = text.replace(/```[\s\S]*?```/g, "");
  if (!withoutFences.includes("<codemode>")) return { prose: text, leaked: false };
  const match = LEAKED_CODEMODE.exec(text);
  if (!match) return { prose: text, leaked: false };
  const block = match[0];
  // Only an unparsed block that contains a tool call or script output counts.
  if (!/await\s+tools\./.test(block) && !/console\.log\(/.test(block)) {
    return { prose: text, leaked: false };
  }
  const before = text.slice(0, match.index);
  const trailing = text.slice(match.index + block.length).trim();
  const stripped = [before.trimEnd(), trailing].filter((part) => part.length > 0).join("\n\n");
  return { prose: stripped.replace(/\n{3,}/g, "\n\n").trim(), leaked: true };
}

/**
 * Warn when the model writes tool-call markup as text, and recover a leaked codemode call so the
 * conversation does not look finished while the requested work was never executed.
 */
export const unparsedToolCallExtension: ExtensionFactory = (pi) => {
  let pendingRecovery = false;
  let recoveries = 0;

  const reset = (): void => {
    pendingRecovery = false;
    recoveries = 0;
  };
  pi.on("session_start", reset);
  pi.on("agent_settled", reset);

  pi.on("message_end", (event) => {
    const message = event.message;
    if (message.role !== "assistant") return;
    if (message.stopReason !== "stop") return;
    if (message.content.some((part) => part.type === "toolCall")) return;
    const text = messageText(message as unknown as Record<string, unknown>);
    const recovery = leakedCodemodeMarkup(text);
    if (!recovery.leaked) return;
    pendingRecovery = true;
    const nextContent = message.content
      .map((part) =>
        part.type === "text" && part.text.trim() === text.trim()
          ? { ...part, text: recovery.prose }
          : part,
      )
      .filter((part) => part.type !== "text" || part.text.trim().length > 0);
    return { message: { ...message, content: nextContent } };
  });

  pi.on("agent_before_settle", (event) => {
    if (!pendingRecovery) return;
    pendingRecovery = false;
    if (event.outcome !== "completed" || recoveries >= UNPARSED_TOOL_CALL_RECOVERY_LIMIT) return;
    recoveries += 1;
    return {
      continue: true,
      entries: [
        {
          type: "custom_message" as const,
          customType: UNPARSED_TOOL_CALL_RECOVERY_TYPE,
          display: false,
          content:
            "Your previous reply wrote the codemode call as text (`<codemode>…</invoke>`), so it was not run and was removed from the visible reply. Call the `codemode` tool as a normal structured tool call with the JavaScript as its `code` argument; do not write tool tags in prose.",
        },
      ],
    };
  });

  pi.on("agent_end", (event, ctx) => {
    const last = [...event.messages].reverse().find((message) => message.role === "assistant");
    if (
      !last ||
      last.stopReason === "error" ||
      last.stopReason === "aborted" ||
      last.content.some((part) => part.type === "toolCall")
    )
      return;
    const text = messageText(last as unknown as Record<string, unknown>);
    if (leakedCodemodeMarkup(text).leaked) return; // message_end already recovered it
    const match = XML_TOOL_CALL.exec(text);
    if (!match) return;
    let call: unknown;
    try {
      call = JSON.parse(match[1]!);
    } catch {
      return;
    }
    if (!call || typeof call !== "object" || !("name" in call) || typeof call.name !== "string")
      return;
    ctx.ui.notify(
      `The model returned tool-call markup as text. Tool '${call.name.slice(0, 80)}' was not executed. Ask the model to use a structured tool call.`,
      "warning",
    );
  });
};
