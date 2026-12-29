import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

const CHAT_RICH_OUTPUT_HINT =
  "Chat rich output (workspace files only): `![caption](path)` images/video/audio, fenced `video`/`audio`, mermaid, diff/patch, chart JSON, image compare, html preview/svg preview, sortable .csv/.tsv/.json tables.";

/** Short, provider-independent guidance for the markdown media supported by PIGUI. */
export const richMarkdownGuidanceExtension: ExtensionFactory = (pi) => {
  pi.on("before_agent_start", (event) => {
    if (!event.systemPromptOptions.appendSystemPrompt.includes("Chat rich output")) {
      event.systemPromptOptions.appendSystemPrompt += `\n${CHAT_RICH_OUTPUT_HINT}`;
    }
  });
};
