import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { isLoopbackModel } from "./local-only.js";

/** Normalize only known Strata failures into Pi's existing abortable retry path. */
export const strataRecoveryExtension: ExtensionFactory = (pi) => {
  let engineRetries = 0;
  let emptyRetried = false;
  pi.on("before_agent_start", () => {
    engineRetries = 0;
    emptyRetried = false;
  });
  pi.on("message_end", (event, ctx) => {
    const message = event.message;
    if (
      !ctx.model ||
      !isLoopbackModel(ctx.model) ||
      message.role !== "assistant" ||
      message.stopReason === "aborted"
    )
      return;
    if (message.stopReason === "stop" && /strata/i.test(message.provider)) {
      const hasAnswer = message.content.some((part) =>
        part.type === "text" ? Boolean(part.text.trim()) : part.type !== "thinking",
      );
      if (!hasAnswer) {
        if (emptyRetried)
          return {
            message: {
              ...message,
              stopReason: "error" as const,
              errorMessage: "Strata returned a second empty final response; recovery stopped.",
            },
          };
        emptyRetried = true;
        return {
          message: {
            ...message,
            stopReason: "error" as const,
            errorMessage: "Strata transient server error: empty final response; bounded Pi retry.",
          },
        };
      }
    }
    if (message.stopReason !== "error") {
      engineRetries = 0;
      emptyRetried = false;
      return;
    }
    const error = message.errorMessage ?? "";
    const stopped =
      /^the engine stopped unexpectedly \(exit code -(?:6|15)\); the next request restarts it\s*$/i.test(
        error,
      );
    const silent =
      /^the engine said nothing for \d+(?:\.\d+)? s (?:during (?:the request|a session)\b|and used no CPU or disk in that time\b)/i.test(
        error,
      ) && /the server ended the engine/i.test(error);
    if ((!stopped && !silent) || engineRetries >= 3) return;
    engineRetries++;
    return {
      message: {
        ...message,
        errorMessage: `${error} [Strata transient server error; bounded Pi retry]`,
      },
    };
  });
};
