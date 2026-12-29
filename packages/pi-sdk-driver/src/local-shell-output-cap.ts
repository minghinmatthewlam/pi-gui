import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shellOutputReference } from "./saved-shell-output.js";

// The runtime keeps the last 50KB of shell output, which floods the transcript when a listing
// outruns its filters. Cap shell results for every supported model and keep the full text in a
// temp file, mirroring the runtime's own truncation behavior.
const SHELL_OUTPUT_CAP_CHARS = 3_000;
const SHELL_TOOLS = new Set(["bash", "powershell"]);

export const shellOutputCapExtension: ExtensionFactory = (pi) => {
  pi.on("tool_result", async (event) => {
    if (!SHELL_TOOLS.has(event.toolName) || event.isError) return;
    const text = event.content
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("\n");
    if (text.length <= SHELL_OUTPUT_CAP_CHARS) return;
    let recovery = "";
    let saved: ReturnType<typeof shellOutputReference> | undefined;
    try {
      const file = join(
        tmpdir(),
        `pi-gui-shell-${Date.now()}-${randomBytes(4).toString("hex")}.log`,
      );
      await writeFile(file, text, "utf8");
      saved = shellOutputReference(file, text);
      recovery = ` Recover via transcript_output with this tool call ID and offset, or id/query search. Full output saved to ${file}.`;
    } catch {
      recovery = " Full output could not be saved to a temp file.";
    }
    const marker = `\n[Shell output capped at ${SHELL_OUTPUT_CAP_CHARS} chars: middle ${
      text.length - SHELL_OUTPUT_CAP_CHARS
    } chars omitted.${recovery}]`;
    const side = Math.floor((SHELL_OUTPUT_CAP_CHARS - marker.length) / 2);
    const headEnd = text.lastIndexOf("\n", side);
    const tailStart = text.indexOf("\n", text.length - side);
    const head = headEnd > 0 ? text.slice(0, headEnd + 1) : text.slice(0, side);
    const tail =
      tailStart > headEnd && tailStart < text.length - 1
        ? text.slice(tailStart + 1)
        : text.slice(text.length - side);
    return {
      ...(saved &&
      (event.details == null ||
        (typeof event.details === "object" && !Array.isArray(event.details)))
        ? { details: { ...event.details, piGuiSavedOutput: saved } }
        : {}),
      content: [{ type: "text", text: `${head}${marker}\n${tail}` }],
      ...(event.structuredContent !== undefined
        ? { structuredContent: event.structuredContent }
        : {}),
    };
  });
};
