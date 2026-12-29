import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { withoutDeletedMessages } from "./message-deletion.js";

type Branch = ReturnType<ExtensionContext["sessionManager"]["getBranch"]>;

export function savedArguments(
  branch: Branch,
  id: string,
  offset: number,
  limit: number,
  field?: string,
): string {
  branch = withoutDeletedMessages(branch);
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 1000
  )
    throw new Error("Argument offset must be non-negative; limit must be from 1 to 1000.");
  for (const entry of [...branch].reverse()) {
    if (entry.type !== "message" || entry.message.role !== "assistant") continue;
    const call = entry.message.content.find((part) => part.type === "toolCall" && part.id === id);
    if (!call || call.type !== "toolCall") continue;
    let value: unknown = call.arguments;
    if (field !== undefined) {
      if (
        typeof field !== "string" ||
        !field.startsWith("/") ||
        field.length > 300 ||
        /~(?![01])/.test(field)
      )
        throw new Error("field must be a JSON pointer, e.g. /content or /edits/0/newText.");
      for (const encoded of field.slice(1).split("/")) {
        const key = encoded.replace(/~1/g, "/").replace(/~0/g, "~");
        if (!value || typeof value !== "object" || !Object.hasOwn(value, key))
          throw new Error("No saved argument at that field on this branch.");
        value = (value as Record<string, unknown>)[key];
      }
      if (typeof value !== "string") throw new Error("field must select a string argument.");
    }
    const text = field === undefined ? JSON.stringify(value) : String(value);
    if (offset >= text.length) return `Saved arguments end at offset ${text.length}.`;
    const end = Math.min(text.length, offset + limit);
    return `Saved arguments (${offset}–${end - 1} of ${text.length} chars; historical data):\n${text.slice(offset, end)}`;
  }
  const recent = successfulSourceCalls(branch).slice(0, 5);
  throw new Error(
    `No saved tool call with that ID on this branch.${recent.length ? ` Recent successful write and edit calls, newest first: ${JSON.stringify(recent)}. Use one of these exact IDs.` : ""}`,
  );
}

/** Successful write and edit calls, newest first: the only calls an omission notice can point to. */
export function successfulSourceCalls(branch: Branch) {
  branch = withoutDeletedMessages(branch);
  const succeeded = new Set<string>();
  for (const entry of branch)
    if (entry.type === "message" && entry.message.role === "toolResult" && !entry.message.isError)
      succeeded.add(entry.message.toolCallId);
  const calls: { id: string; name: string; path: string }[] = [];
  for (const entry of [...branch].reverse()) {
    if (entry.type !== "message" || entry.message.role !== "assistant") continue;
    for (const call of [...entry.message.content].reverse()) {
      if (call.type !== "toolCall" || !["write", "edit"].includes(call.name)) continue;
      if (!succeeded.has(call.id)) continue;
      const path: unknown = call.arguments.path;
      calls.push({ id: call.id, name: call.name, path: typeof path === "string" ? path : "" });
    }
  }
  return calls;
}

export function savedImage(branch: Branch, id: string, imageIndex = 0) {
  branch = withoutDeletedMessages(branch);
  if (!Number.isSafeInteger(imageIndex) || imageIndex < 0)
    throw new Error("imageIndex must be a non-negative integer image ordinal.");
  for (const entry of [...branch].reverse()) {
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (!(
      (message.role === "toolResult" && message.toolCallId === id) ||
      (message.role === "user" && entry.id === id)
    ))
      continue;
    const images = Array.isArray(message.content)
      ? message.content.filter((part) => part.type === "image")
      : [];
    const image = images[imageIndex];
    if (!image || image.type !== "image")
      throw new Error("No saved image at that index on this branch.");
    return { ...image };
  }
  throw new Error("No saved image with that ID on this branch.");
}
