import { stat } from "node:fs/promises";
import { extname, resolve } from "node:path";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

/** Whole-file reads above this size are bounded to one chunk before execution. */
const LARGE_READ_BYTES = 16_384;
const READ_GUARD_LINES = 400;
const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp"]);

/**
 * Pre-tool guard: a whole-file `read` of a large text file gets a bounded line limit
 * instead of loading up to Pi's 50KB cap into the conversation. Explicit ranges, small
 * files, images and missing paths are untouched; the model can continue with offset.
 */
export const readBudgetGuardExtension: ExtensionFactory = (pi) => {
  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName !== "read") return;
    const input = event.input as { path?: unknown; offset?: unknown; limit?: unknown };
    if (typeof input.path !== "string" || !input.path.trim()) return;
    if (input.offset !== undefined || input.limit !== undefined) return;
    const path = resolve(ctx?.cwd ?? process.cwd(), input.path);
    if (IMAGE_EXTENSIONS.has(extname(path).toLowerCase())) return;
    try {
      const info = await stat(path);
      if (!info.isFile() || info.size <= LARGE_READ_BYTES) return;
      input.limit = READ_GUARD_LINES;
    } catch {
      /* Missing or unreadable paths keep their native error from the read tool. */
    }
  });
};
