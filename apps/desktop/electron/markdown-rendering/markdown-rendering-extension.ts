import type { ExtensionAPI, ExtensionFactory } from "@earendil-works/pi-coding-agent";

/*
 * Tells the model that pi-gui renders its replies with GitHub-flavored
 * markdown, mermaid diagrams and KaTeX math, so the model uses them
 * deliberately instead of by accident.
 *
 * This factory is registered only by pi-gui's main process as a built-in
 * extension, so plain pi TUI sessions never load it and never see the
 * guidance.
 */

const MARKDOWN_RENDERING_SECTION = [
  "Replies render in pi-gui with GitHub-flavored markdown:",
  "- Fenced code blocks are syntax-highlighted; tables, task lists and strikethrough are supported.",
  "- A ```mermaid fenced block renders as a diagram. Prefer flowchart, sequence, class, state or",
  "  graph diagrams when the structure of an explanation is easier to see than to read.",
  "- $...$ and $$...$$ render as KaTeX math. Use them for formulas, integrals and other notation",
  "  instead of spelling symbols out in prose or unicode approximations.",
  "Use these when they genuinely communicate better; ordinary markdown stays the default.",
].join("\n");

export function createMarkdownRenderingExtension(): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    pi.on("before_agent_start", (event) => {
      event.systemPromptOptions.sections["markdown-rendering"] = MARKDOWN_RENDERING_SECTION;
    });
  };
}
