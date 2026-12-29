import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

/** Appended only to large whole-file reads; range reads already chose a bounded slice. */
const LARGE_READ_CHARS = 10_000;

/**
 * Adds compact size metadata to large read results and reminds the model to use
 * offset/limit for follow-up work. It does not truncate or alter file content.
 */
export const readResultMetadataExtension: ExtensionFactory = (pi) => {
  pi.on("tool_result", (event) => {
    if (event.toolName !== "read" || event.isError) return;
    const input = event.input as { offset?: unknown; limit?: unknown } | undefined;
    if (input?.offset !== undefined || input?.limit !== undefined) return;
    const text = event.content
      .filter((part) => part.type === "text")
      .map((part) => (part as { text?: unknown }).text)
      .filter((part): part is string => typeof part === "string")
      .join("\n");
    if (text.length < LARGE_READ_CHARS || /Use offset=\d+/.test(text)) return;
    const details =
      event.details && typeof event.details === "object" && !Array.isArray(event.details)
        ? (event.details as Record<string, unknown>)
        : undefined;
    if (details && "piGuiReadHint" in details) return;
    const lines = text.split("\n").length;
    return {
      content: [
        ...event.content,
        {
          type: "text" as const,
          text: `[Read size: ${lines} lines, ${text.length} chars. For follow-up edits or review, read only the affected ranges with offset/limit.]`,
        },
      ],
      details: {
        ...(details ?? {}),
        piGuiReadHint: { lines, chars: text.length },
      },
      ...(event.structuredContent !== undefined
        ? { structuredContent: event.structuredContent }
        : {}),
    };
  });
};
