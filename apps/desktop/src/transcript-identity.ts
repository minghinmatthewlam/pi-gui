import type { SessionTranscriptAttachment } from "@pi-gui/pi-sdk-driver";
import type { TranscriptMessage } from "./timeline-types";

/**
 * Transcript pushes cross the IPC boundary, so every push arrives as a brand new
 * object graph and React cannot tell that an item is unchanged. Memoized
 * timeline rows depend on that identity, so the renderer reuses the previous
 * message object whenever the pushed copy renders identically.
 */
export function reuseUnchangedTranscriptMessages(
  previous: readonly TranscriptMessage[],
  next: readonly TranscriptMessage[],
): readonly TranscriptMessage[] {
  if (previous.length === 0) {
    return next;
  }

  const previousById = new Map(previous.map((message) => [message.id, message] as const));
  let matchesPrevious = previous.length === next.length;
  const result = next.map((message, index) => {
    const candidate = previousById.get(message.id);
    const reused =
      candidate && isSameTranscriptMessage(candidate, message) ? candidate : message;
    if (reused !== previous[index]) {
      matchesPrevious = false;
    }
    return reused;
  });

  return matchesPrevious ? previous : result;
}

/** True when both items render identically, so the previous object can be kept. */
export function isSameTranscriptMessage(a: TranscriptMessage, b: TranscriptMessage): boolean {
  if (a === b) {
    return true;
  }
  if (a.id !== b.id || a.kind !== b.kind || a.createdAt !== b.createdAt) {
    return false;
  }

  switch (a.kind) {
    case "message":
      return (
        b.kind === "message" &&
        a.role === b.role &&
        a.text === b.text &&
        isSameAttachments(a.attachments, b.attachments)
      );
    case "activity":
      return (
        b.kind === "activity" &&
        a.label === b.label &&
        a.detail === b.detail &&
        a.metadata === b.metadata &&
        a.tone === b.tone
      );
    case "tool":
      return (
        b.kind === "tool" &&
        a.callId === b.callId &&
        a.toolName === b.toolName &&
        a.status === b.status &&
        a.label === b.label &&
        a.detail === b.detail &&
        a.metadata === b.metadata &&
        isSameValue(a.input, b.input) &&
        isSameValue(a.output, b.output)
      );
    case "summary":
      return (
        b.kind === "summary" &&
        a.label === b.label &&
        a.metadata === b.metadata &&
        a.presentation === b.presentation
      );
    default:
      return false;
  }
}

function isSameAttachments(
  a: readonly SessionTranscriptAttachment[] | undefined,
  b: readonly SessionTranscriptAttachment[] | undefined,
): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b || a.length !== b.length) {
    return false;
  }
  return a.every((attachment, index) => {
    const other = b[index];
    if (!other || other.kind !== attachment.kind || other.mimeType !== attachment.mimeType) {
      return false;
    }
    if (attachment.kind === "image" && other.kind === "image") {
      return attachment.name === other.name && attachment.data === other.data;
    }
    if (attachment.kind === "file" && other.kind === "file") {
      return (
        attachment.name === other.name &&
        attachment.fsPath === other.fsPath &&
        attachment.sizeBytes === other.sizeBytes
      );
    }
    return false;
  });
}

/**
 * Structural equality for tool `input`/`output` payloads. Both sides arrive as
 * the same shapes, so this compares without allocating: identical strings
 * short-circuit on `===`, which the engine resolves by length and bytes.
 */
function isSameValue(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    return a.every((entry, index) => isSameValue(entry, b[index]));
  }

  const aRecord = a as Record<string, unknown>;
  const bRecord = b as Record<string, unknown>;
  const aKeys = Object.keys(aRecord);
  const bKeys = Object.keys(bRecord);
  if (aKeys.length !== bKeys.length) {
    return false;
  }
  return aKeys.every(
    (key) =>
      Object.prototype.hasOwnProperty.call(bRecord, key) && isSameValue(aRecord[key], bRecord[key]),
  );
}
