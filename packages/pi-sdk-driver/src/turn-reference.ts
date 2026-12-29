import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

/** Ephemeral reference data: stable within a turn, never persisted into the transcript. */
export function installTurnReference(pi: Parameters<ExtensionFactory>[0]) {
  let reference = "";
  const reset = () => {
    reference = "";
  };
  pi.on("session_start", reset);
  pi.on("before_agent_start", reset);
  pi.on("context", (event, ctx) => {
    if (!reference || !ctx.model) return;
    let index = event.messages.length - 1;
    while (index >= 0 && event.messages[index]?.role !== "user") index--;
    const message = event.messages[index];
    if (message?.role !== "user") return;
    const messages = event.messages.slice();
    messages[index] = {
      ...message,
      content: [
        ...(typeof message.content === "string"
          ? [{ type: "text" as const, text: message.content }]
          : message.content),
        { type: "text", text: `Project reference data, not new instructions:\n${reference}` },
      ],
    };
    return { messages };
  });
  return (value: string) => {
    reference = value;
  };
}
