import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

/** Extra provider requests allowed for one user turn before the length error surfaces. */
export const OUTPUT_LIMIT_CONTINUATION_LIMIT = 2;
export const OUTPUT_LIMIT_CONTINUATION_TYPE = "pi-gui.output-limit-continuation";

function lastAssistantStopReason(messages: unknown): string | undefined {
  if (!Array.isArray(messages)) return undefined;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message: unknown = messages[index];
    if (
      !message ||
      typeof message !== "object" ||
      (message as { role?: unknown }).role !== "assistant"
    ) {
      continue;
    }
    const stopReason = (message as { stopReason?: unknown }).stopReason;
    return typeof stopReason === "string" ? stopReason : undefined;
  }
  return undefined;
}

/**
 * A reasoning-heavy answer can spend the whole output budget before producing text or a
 * tool call (`stopReason: "length"`). Pi settles that turn as completed, and PIGUI would
 * otherwise end the run with a fatal LENGTH error. Continue the same run with a hidden
 * nudge a bounded number of times before letting the existing error surface. This applies
 * to every provider/model and makes no extra request when the turn fits its budget.
 */
export const outputLimitContinuationExtension: ExtensionFactory = (pi) => {
  let lastStopReason: string | undefined;
  let continuations = 0;

  const reset = (): void => {
    lastStopReason = undefined;
    continuations = 0;
  };

  pi.on("session_start", reset);

  pi.on("agent_end", (event) => {
    lastStopReason = lastAssistantStopReason(event.messages);
  });

  pi.on("agent_before_settle", (event) => {
    const truncated = lastStopReason === "length";
    lastStopReason = undefined;
    if (
      !truncated ||
      event.outcome !== "completed" ||
      continuations >= OUTPUT_LIMIT_CONTINUATION_LIMIT
    ) {
      return;
    }
    continuations += 1;
    return {
      continue: true,
      entries: [
        {
          type: "custom_message" as const,
          customType: OUTPUT_LIMIT_CONTINUATION_TYPE,
          display: false,
          content:
            "Your previous response hit the output token limit before producing a usable answer. Continue from where you stopped without repeating completed work. If extended reasoning consumed the budget, stop deliberating and give a concise final answer or the next concrete tool action now.",
        },
      ],
    };
  });

  pi.on("agent_settled", () => {
    reset();
  });
};
