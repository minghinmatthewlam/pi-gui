import type { SessionRecord } from "../../../contracts/desktop-state";
import type { MessageKey } from "../../i18n/catalog";

export interface ComposerSuggestionContext {
  readonly status?: SessionRecord["status"];
  readonly lastRunOutcome?: SessionRecord["lastRunOutcome"];
  readonly activityPhase?: SessionRecord["activityPhase"];
  readonly retry?: SessionRecord["retry"];
  /** One contextual next-step message generated after the last completed turn. */
  readonly nextStepSuggestion?: string;
}

export function composerPlaceholderKey(
  context: Pick<ComposerSuggestionContext, "status" | "lastRunOutcome" | "activityPhase" | "retry">,
): MessageKey {
  if (context.status === "failed" || context.lastRunOutcome === "failed") {
    return "shell.composer.placeholder.failed";
  }
  if (context.status === "running" || context.activityPhase === "retrying" || context.retry) {
    return "shell.composer.placeholder.running";
  }
  if (context.lastRunOutcome === "stopped" || context.lastRunOutcome === "incomplete") {
    return "shell.composer.placeholder.resume";
  }
  return "shell.ask.pi.to.inspect.the.repo.run.a.fix.or.continue.the.current.thread";
}
