import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { TranscriptMessage } from "../../../contracts/timeline-types";
import { useTranslation } from "../../i18n";
import { PaneResizeHandle } from "../../ui/pane-resize-handle";
import { usePersistedPaneWidth } from "../../ui/use-persisted-pane-width";
import { getPromptRailVisible, subscribePromptRail } from "./prompt-rail-store";

export interface PromptRailEntry {
  readonly id: string;
  readonly turnNumber: number;
  readonly preview: string;
}

/** User prompts in transcript order, numbered as turns. */
export function buildPromptRailEntries(
  transcript: readonly TranscriptMessage[],
): readonly PromptRailEntry[] {
  const entries: PromptRailEntry[] = [];
  let turnNumber = 0;
  for (const item of transcript) {
    if (item.kind !== "message" || item.role !== "user") {
      continue;
    }
    turnNumber += 1;
    entries.push({ id: item.id, turnNumber, preview: promptPreview(item.text) });
  }
  return entries;
}

/** The rail is on unless it was switched off; it hides itself for a single prompt. */
export function usePromptRailVisible(): boolean {
  return useSyncExternalStore(subscribePromptRail, getPromptRailVisible, getPromptRailVisible);
}

/**
 * Prompt navigation for the open thread, rendered as the shell's right-hand
 * column so it scrolls nothing itself. Clicking an entry scrolls the transcript
 * to that turn through the viewport, which also handles unrendered rows.
 */
export function PromptRail({
  transcript,
  onSelect,
}: {
  readonly transcript: readonly TranscriptMessage[];
  readonly onSelect: (messageId: string) => void;
}) {
  const { t } = useTranslation();
  const visible = usePromptRailVisible();
  const entries = useMemo(() => buildPromptRailEntries(transcript), [transcript]);
  const [width, setWidth] = usePersistedPaneWidth("pi-gui.prompt-rail-width", {
    min: 180,
    max: 360,
  });
  useEffect(() => {
    document.documentElement.style.setProperty("--prompt-rail-width", `${width ?? 220}px`);
    return () => {
      document.documentElement.style.removeProperty("--prompt-rail-width");
    };
  }, [width]);
  if (!visible || entries.length < 2) {
    return null;
  }
  return (
    <aside
      aria-label={t("timeline.promptsInThread")}
      className="prompt-rail"
      data-testid="timeline-context-rail"
    >
      <PaneResizeHandle
        className="prompt-rail__resize-handle"
        label={t("sidebar.workspace.resizePromptRail")}
        controls="timeline-context-rail"
        edge="left"
        bounds={() => ({ min: 180, max: 360 })}
        onResize={setWidth}
        onReset={() => setWidth(undefined)}
      />
      <div className="prompt-rail__title">{t("timeline.prompts")}</div>
      <ol className="prompt-rail__list">
        {entries.map((entry) => (
          <li key={entry.id}>
            <button
              className="prompt-rail__item"
              data-testid="timeline-context-rail-item"
              title={entry.preview}
              type="button"
              onClick={() => onSelect(entry.id)}
            >
              <span className="prompt-rail__index">{entry.turnNumber}</span>
              <span className="prompt-rail__text">
                {entry.preview || t("timeline.promptFallback")}
              </span>
            </button>
          </li>
        ))}
      </ol>
    </aside>
  );
}

function promptPreview(text: string): string {
  const firstLine =
    text
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  return firstLine.length > 80 ? `${firstLine.slice(0, 80)}…` : firstLine;
}
