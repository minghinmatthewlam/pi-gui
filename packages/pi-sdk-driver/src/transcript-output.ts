import type { ExtensionContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { readSavedShellOutput } from "./saved-shell-output.js";
import { messageText } from "./session-supervisor-utils.js";
import { savedArguments, savedImage } from "./transcript-assets.js";
import { withoutDeletedMessages } from "./message-deletion.js";

type Branch = ReturnType<ExtensionContext["sessionManager"]["getBranch"]>;
const MAX_CHARS = 1000;
const DEFAULT_CHARS = 256;
const SEARCH_SNIPPET_BYTES = 800;

function clipUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  let result = "";
  let used = 0;
  for (const char of text) {
    const size = Buffer.byteLength(char, "utf8");
    if (used + size > maxBytes) break;
    result += char;
    used += size;
  }
  return result;
}

function boundedSnippet(text: string, index: number, matchLength: number): string {
  const start = Math.max(0, index - 160);
  const raw = text.slice(start, Math.min(text.length, index + matchLength + 300));
  const prefix = start > 0 ? "…" : "";
  const suffix = start + raw.length < text.length ? "…" : "";
  const budget = SEARCH_SNIPPET_BYTES - Buffer.byteLength(prefix + suffix, "utf8");
  return `${prefix}${clipUtf8(raw, budget)}${suffix}`;
}

/** Public text only: reasoning and tool arguments are not conversation search results. */
function transcriptText(message: Record<string, unknown>): string {
  if (message.role !== "assistant") return messageText(message);
  if (typeof message.content === "string") return message.content;
  if (!Array.isArray(message.content)) return "";
  return message.content
    .map((part: unknown) =>
      part && typeof part === "object" ? (part as Record<string, unknown>) : undefined,
    )
    .filter(
      (part): part is { type: "text"; text: string } =>
        !!part && typeof part === "object" && part.type === "text" && typeof part.text === "string",
    )
    .map((part) => part.text)
    .join("\n");
}

function searchTranscript(
  branch: Branch,
  query: string,
  offset = 0,
  limit = 3,
  onlyId?: string,
  fullText?: string,
): string {
  if (typeof query !== "string" || !query.trim() || query.length > 300)
    throw new Error("query must contain 1 to 300 characters, including non-whitespace text.");
  if (!Number.isSafeInteger(offset) || offset < 0)
    throw new Error("offset must be a non-negative integer match offset for search.");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10)
    throw new Error("search limit must be an integer from 1 to 10.");
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
  const hits: { id: string; role: string; offset: number; excerpt: string; snippet?: string }[] =
    [];
  let matches = 0;
  let more = false;
  for (const entry of branch) {
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (!["user", "assistant", "toolResult"].includes(message.role)) continue;
    if (message.role === "toolResult" && message.toolName === "transcript_output") continue;
    const recordId = message.role === "toolResult" ? message.toolCallId : entry.id;
    if (onlyId !== undefined && recordId !== onlyId) continue;
    const text = fullText ?? transcriptText(message as unknown as Record<string, unknown>);
    const match = pattern.exec(text);
    if (!match || matches++ < offset) continue;
    if (hits.length === limit) {
      more = true;
      break;
    }
    const start = Math.max(0, match.index - 60);
    hits.push({
      id: message.role === "toolResult" ? message.toolCallId : entry.id,
      role: message.role,
      offset: start,
      excerpt: text.slice(start, start + 200),
      ...(fullText !== undefined
        ? { snippet: boundedSnippet(text, match.index, match[0].length) }
        : {}),
    });
  }
  if (!hits.length) return "No matching text in the current branch.";
  return `Historical transcript data, chronological; may include cancelled instructions and stale results. Read by id and character offset; search offset counts matching records.\n${JSON.stringify({ hits, nextOffset: more ? offset + hits.length : null })}`;
}

export function savedToolOutput(
  branch: Branch,
  id: string,
  offset: number,
  limit = DEFAULT_CHARS,
  fullText?: string,
): string {
  if (typeof id !== "string" || !id.trim())
    throw new Error("id must be the exact tool call ID from the omission notice.");
  if (!Number.isSafeInteger(offset) || offset < 0)
    throw new Error("offset must be a non-negative integer character offset.");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_CHARS)
    throw new Error(`limit must be an integer from 1 to ${MAX_CHARS}.`);
  for (let index = branch.length - 1; index >= 0; index--) {
    const entry = branch[index];
    if (entry?.type !== "message") continue;
    const matches =
      (entry.message.role === "toolResult" && entry.message.toolCallId === id) ||
      (["user", "assistant"].includes(entry.message.role) && entry.id === id);
    if (!matches) continue;
    const text = fullText ?? transcriptText(entry.message as unknown as Record<string, unknown>);
    if (offset >= text.length) return `Saved output ends at offset ${text.length}.`;
    const end = Math.min(text.length, offset + Math.min(limit, MAX_CHARS));
    return `Saved output (${offset}–${end - 1} of ${text.length} chars):\n${text.slice(offset, end)}`;
  }
  return "No saved tool output with that ID in the current branch. Use the exact tool call ID from the omission notice; IDs belong to this branch.";
}

export const transcriptOutputTool: ToolDefinition = {
  name: "transcript_output",
  label: "Saved tool output",
  description:
    "Search/read this branch's saved history: query returns IDs, offsets and excerpts; id+offset reads saved text; source arguments reads original tool-call arguments; image returns one saved image (vision models). History may be stale or cancelled. No reruns.",
  exposure: "deferred",
  defaultActive: false,
  parameters: {
    type: "object",
    properties: {
      source: {
        type: "string",
        enum: ["text", "arguments", "image"],
        description: "text (default), arguments, or image",
      },
      field: {
        type: "string",
        maxLength: 300,
        description: "arguments: JSON pointer to string field (e.g. /content)",
      },
      imageIndex: {
        type: "integer",
        minimum: 0,
        description: "image: zero-based image index (default 0)",
      },
      query: {
        type: "string",
        minLength: 1,
        maxLength: 300,
        description:
          "Search text; optional id scopes to one result; returns IDs and 200-char excerpts",
      },
      id: {
        type: "string",
        description: "Tool-call ID or user/assistant entry ID",
      },
      offset: {
        type: "integer",
        minimum: 0,
        description:
          "Character offset for reading (required for text; default 0 for arguments) or search match offset",
      },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: MAX_CHARS,
        description: `Read chars (default ${DEFAULT_CHARS}, max 1000) or search records (default 3, max 10)`,
      },
      format: {
        type: "string",
        enum: ["concise", "detailed"],
        description: "concise (default 256 chars) or detailed (up to 1000); explicit limit wins",
      },
    },
  },
  async execute(_callId, params, _signal, _onUpdate, ctx) {
    const branch = withoutDeletedMessages(ctx.sessionManager.getBranch());
    const {
      id,
      query,
      offset,
      limit,
      format = "concise",
      source = "text",
      field,
      imageIndex,
    } = params as {
      id?: string;
      query?: string;
      offset?: number;
      limit?: number;
      format?: string;
      source?: string;
      field?: string;
      imageIndex?: number;
    };
    if (format !== "concise" && format !== "detailed")
      throw new Error("format must be concise or detailed.");
    if (!["text", "arguments", "image"].includes(source))
      throw new Error("source must be text, arguments or image.");
    if (source !== "text") {
      if (query !== undefined || typeof id !== "string" || !id.trim())
        throw new Error("Asset recovery requires id, without query.");
      if (source === "image") {
        if (field !== undefined || offset !== undefined || limit !== undefined)
          throw new Error("Image recovery accepts imageIndex, not text selectors.");
        if (!ctx.model?.input.includes("image"))
          throw new Error(
            "The current model does not support image input. Select a vision-capable model.",
          );
        const image = savedImage(branch, id, imageIndex);
        return {
          content: [
            {
              type: "text",
              text: `Saved historical image ${imageIndex ?? 0}; not a fresh capture.`,
            },
            image,
          ],
          details: undefined,
        };
      }
      if (imageIndex !== undefined) throw new Error("imageIndex is for source image only.");
      return {
        content: [
          {
            type: "text",
            text: savedArguments(
              branch,
              id,
              offset ?? 0,
              limit ?? (format === "detailed" ? MAX_CHARS : DEFAULT_CHARS),
              field,
            ),
          },
        ],
        details: undefined,
      };
    }
    if (field !== undefined || imageIndex !== undefined)
      throw new Error("field and imageIndex require an asset source.");
    const selected =
      id === undefined
        ? undefined
        : [...branch]
            .reverse()
            .find(
              (entry) =>
                entry.type === "message" &&
                entry.message.role === "toolResult" &&
                entry.message.toolCallId === id,
            );
    const fullText =
      selected?.type === "message" && selected.message.role === "toolResult"
        ? await readSavedShellOutput(selected.message.details)
        : undefined;
    if (query === undefined && (typeof id !== "string" || typeof offset !== "number"))
      throw new Error("Reading saved text requires id and offset.");
    return {
      content: [
        {
          type: "text",
          text:
            query !== undefined
              ? searchTranscript(
                  branch,
                  query,
                  offset,
                  limit ?? (format === "detailed" ? 10 : 3),
                  id,
                  fullText,
                )
              : savedToolOutput(
                  branch,
                  id ?? "",
                  offset ?? 0,
                  limit ?? (format === "detailed" ? MAX_CHARS : DEFAULT_CHARS),
                  fullText,
                ),
        },
      ],
      details: undefined,
    };
  },
};
