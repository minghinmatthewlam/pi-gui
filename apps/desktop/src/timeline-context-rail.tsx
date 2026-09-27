import type { TranscriptMessage } from "./desktop-state";
import { useTranslation } from "./i18n";

export interface ContextRailPrompt {
  readonly id: string;
  readonly turnNumber: number;
  readonly preview: string;
}

/** User prompts in transcript order, numbered as turns for the context rail. */
export function buildContextRailPrompts(
  transcript: readonly TranscriptMessage[],
): readonly ContextRailPrompt[] {
  const prompts: ContextRailPrompt[] = [];
  let turnNumber = 0;
  for (const item of transcript) {
    if (item.kind !== "message" || item.role !== "user") {
      continue;
    }
    turnNumber += 1;
    prompts.push({ id: item.id, turnNumber, preview: buildPromptPreview(item.text) });
  }
  return prompts;
}

interface TimelineContextRailProps {
  readonly prompts: readonly ContextRailPrompt[];
  readonly onSelect: (messageId: string) => void;
}

/**
 * Prompt navigation for the open thread. It is a shell-level right sidebar
 * (sibling of the left sidebar), so App renders it instead of the timeline it
 * scrolls.
 */
export function TimelineContextRail({ prompts, onSelect }: TimelineContextRailProps) {
  const { t } = useTranslation();
  return (
    <aside
      className="timeline-context-rail"
      data-testid="timeline-context-rail"
      aria-label={t("timeline.promptsInThread")}
    >
      <div className="timeline-context-rail__title">{t("timeline.prompts")}</div>
      <ol className="timeline-context-rail__list">
        {prompts.map((prompt) => (
          <li key={prompt.id}>
            <button
              type="button"
              className="timeline-context-rail__item"
              data-testid="timeline-context-rail-item"
              title={prompt.preview}
              onClick={() => onSelect(prompt.id)}
            >
              <span className="timeline-context-rail__index">{prompt.turnNumber}</span>
              <span className="timeline-context-rail__text">
                {prompt.preview || t("timeline.promptFallback")}
              </span>
            </button>
          </li>
        ))}
      </ol>
    </aside>
  );
}

function buildPromptPreview(text: string): string {
  const firstLine =
    text
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  return firstLine.length > 80 ? `${firstLine.slice(0, 80)}…` : firstLine;
}
