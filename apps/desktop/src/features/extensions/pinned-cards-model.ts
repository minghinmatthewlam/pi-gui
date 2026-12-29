import type { ExtensionCard, SessionTranscriptPin } from "@pi-gui/session-driver";
import type { TimelineTranscriptItem, TranscriptMessage } from "../../../contracts/timeline-types";

/** More pins than this stack too high above the composer; the most recently pinned ones show. */
const MAX_VISIBLE_PINS = 3;

export type PinnedCard = SessionTranscriptPin & { readonly card: ExtensionCard };

/**
 * The only place pins leave the transcript: the timeline gets everything else, typed so a pin
 * cannot reach it, and the composer gets the pins. Unanswered question cards are narrowed to the
 * one the user can answer now; answered cards stay as selected records.
 */
export function splitPinnedCards(transcript: readonly TranscriptMessage[]): {
  readonly timeline: readonly TimelineTranscriptItem[];
  readonly pins: readonly SessionTranscriptPin[];
} {
  const timeline: TimelineTranscriptItem[] = [];
  const pins: SessionTranscriptPin[] = [];
  for (const item of transcript) {
    if (item.kind === "pin") pins.push(item);
    else timeline.push(item);
  }
  return { timeline: onlyPendingQuestionCard(timeline), pins };
}

/** An unanswered question card; answered cards are selected records and no longer interactive. */
function isQuestionCard(item: TimelineTranscriptItem): boolean {
  return (
    item.kind === "card" &&
    !item.card.selected &&
    item.card.actions.some((action) => action.type === "question")
  );
}

/**
 * Keeps at most the newest unanswered question card asked after the last user message: that is
 * the one still waiting for an answer. Answered cards carry `selected` and remain visible as
 * compact records.
 */
function onlyPendingQuestionCard(
  items: readonly TimelineTranscriptItem[],
): readonly TimelineTranscriptItem[] {
  let lastUserIndex = -1;
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item?.kind === "message" && item.role === "user") lastUserIndex = index;
  }
  let pendingIndex = -1;
  for (let index = lastUserIndex + 1; index < items.length; index += 1) {
    const item = items[index];
    if (item && isQuestionCard(item)) pendingIndex = index;
  }
  return items.filter((item, index) => !isQuestionCard(item) || index === pendingIndex);
}

/**
 * The pins drawn above the composer: removed and hidden pins drop out first, then the most
 * recently first-written ones up to the cap, oldest on top.
 */
export function visiblePinnedCards(
  pins: readonly SessionTranscriptPin[],
  isDismissed: (pin: PinnedCard) => boolean,
): PinnedCard[] {
  return pins
    .filter((pin): pin is PinnedCard => pin.card !== null && !isDismissed(pin as PinnedCard))
    .slice(-MAX_VISIBLE_PINS);
}
