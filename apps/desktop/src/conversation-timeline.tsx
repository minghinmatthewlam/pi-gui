import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type RefCallback,
  type RefObject,
} from "react";
import type { TranscriptMessage } from "./desktop-state";
import type { DisplayTimelineItem, TimelineTurnMarker } from "./timeline-types";
import { buildDisplayTimelineItems, stabilizeTurnMarkers } from "./timeline-turns";
import { ThreadSearchBar } from "./thread-search";
import { TimelineItem } from "./timeline-item";
import { SparkIcon } from "./icons";
import { useTranslation } from "./i18n";

const OVERSCAN_PX = 720;
const ROW_GAP_PX = 14;
const SCROLL_TO_PADDING_PX = 16;
export const VIRTUALIZATION_THRESHOLD = 80;

interface ThreadSearchModel {
  readonly isOpen: boolean;
  readonly query: string;
  readonly matchCount: number;
  readonly activeIndex: number;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly search: (query: string) => void;
  readonly goToMatch: (direction: 1 | -1) => void;
  readonly close: () => void;
}

interface ConversationTimelineProps {
  readonly transcript: readonly TranscriptMessage[];
  readonly isTranscriptLoading: boolean;
  readonly timelinePaneRef: MutableRefObject<HTMLDivElement | null>;
  readonly timelinePaneElementRef?: RefCallback<HTMLDivElement>;
  readonly disableVirtualization?: boolean;
  readonly onDisableVirtualizationReady?: () => void;
  readonly onTimelineScroll: () => void;
  readonly onTimelineScrollIntent?: () => void;
  readonly threadSearch: ThreadSearchModel;
  readonly showJumpToLatest: boolean;
  readonly onJumpToLatest: () => void;
  readonly onContentHeightChange: (state?: { readonly wasAtBottom: boolean }) => void;
  readonly onViewFileInDiff?: (path: string) => void;
  readonly onForkFromMessage?: (messageIndex: number, preview?: string) => void;
  /** Publishes the timeline's imperative actions (prompt-rail jumps). */
  readonly actionsRef?: MutableRefObject<ConversationTimelineActions | null>;
}

/** Imperative actions the shell-level prompt rail needs from the timeline. */
export interface ConversationTimelineActions {
  scrollToMessage(messageId: string): void;
}

export function ConversationTimeline({
  transcript,
  isTranscriptLoading,
  timelinePaneRef,
  timelinePaneElementRef,
  disableVirtualization = false,
  onDisableVirtualizationReady,
  onTimelineScroll,
  onTimelineScrollIntent,
  threadSearch,
  showJumpToLatest,
  onJumpToLatest,
  onContentHeightChange,
  onViewFileInDiff,
  onForkFromMessage,
  actionsRef,
}: ConversationTimelineProps) {
  const { t } = useTranslation();
  const renderedMessageIndexById = useMemo(() => {
    const map = new Map<string, number>();
    let messageIndex = 0;
    for (const item of transcript) {
      if (item.kind !== "message") {
        continue;
      }
      map.set(item.id, messageIndex);
      messageIndex += 1;
    }
    return map;
  }, [transcript]);

  const turnMarkerCacheRef = useRef(new Map<string, TimelineTurnMarker>());
  const displayItems = useMemo(
    () => stabilizeTurnMarkers(buildDisplayTimelineItems(transcript), turnMarkerCacheRef.current),
    [transcript],
  );

  // The fork callback is rebuilt whenever the selected session object changes,
  // which happens on every state push. Hold it behind a stable prop so memoized
  // rows only re-render when their own content changes.
  const forkFromMessageRef = useRef(onForkFromMessage);
  forkFromMessageRef.current = onForkFromMessage;
  const forkFromMessageEnabled = Boolean(onForkFromMessage);
  const handleForkFromMessage = useMemo(
    () =>
      forkFromMessageEnabled
        ? (messageIndex: number, preview?: string) => {
            forkFromMessageRef.current?.(messageIndex, preview);
          }
        : undefined,
    [forkFromMessageEnabled],
  );

  // Giant prose blocks and attachment-heavy rows routinely blow past the estimator,
  // so keep those transcripts on the exact DOM path instead of restoring to a fake bottom.
  const hasUnreliableVirtualizedHeights = transcript.some(
    (item) =>
      item.kind === "message" && (item.text.length > 2000 || Boolean(item.attachments?.length)),
  );
  const shouldVirtualize =
    !threadSearch.isOpen &&
    transcript.length > VIRTUALIZATION_THRESHOLD &&
    !disableVirtualization &&
    !hasUnreliableVirtualizedHeights;
  const [expandedToolCallIds, setExpandedToolCallIds] = useState<Set<string>>(() => new Set());
  const measuredHeightsRef = useRef(new Map<string, number>());
  const [measurementVersion, setMeasurementVersion] = useState(0);

  useLayoutEffect(() => {
    const availableToolCallIds = new Set(
      transcript
        .filter(
          (item): item is Extract<TranscriptMessage, { kind: "tool" }> => item.kind === "tool",
        )
        .map((item) => item.callId),
    );
    setExpandedToolCallIds((current) => {
      if (current.size === 0) {
        return current;
      }
      let changed = false;
      const next = new Set<string>();
      for (const callId of current) {
        if (!availableToolCallIds.has(callId)) {
          changed = true;
          continue;
        }
        next.add(callId);
      }
      return changed ? next : current;
    });
  }, [transcript]);

  useLayoutEffect(() => {
    const knownIds = new Set(transcript.map((item) => item.id));
    let removedAny = false;
    for (const id of measuredHeightsRef.current.keys()) {
      if (knownIds.has(id)) {
        continue;
      }
      measuredHeightsRef.current.delete(id);
      removedAny = true;
    }
    if (removedAny) {
      setMeasurementVersion((current) => current + 1);
    }
  }, [transcript]);

  useLayoutEffect(() => {
    if (!disableVirtualization || isTranscriptLoading || transcript.length === 0) {
      return;
    }
    const allRowsMeasured = transcript.every((item) => measuredHeightsRef.current.has(item.id));
    if (!allRowsMeasured) {
      return;
    }
    onDisableVirtualizationReady?.();
  }, [
    disableVirtualization,
    isTranscriptLoading,
    measurementVersion,
    onDisableVirtualizationReady,
    transcript,
  ]);

  const toggleToolCall = useCallback((callId: string) => {
    setExpandedToolCallIds((current) => {
      const next = new Set(current);
      if (next.has(callId)) {
        next.delete(callId);
      } else {
        next.add(callId);
      }
      return next;
    });
  }, []);

  const updateMeasuredHeight = useCallback((id: string, height: number) => {
    const nextHeight = Math.max(1, Math.ceil(height));
    const currentHeight = measuredHeightsRef.current.get(id);
    if (currentHeight === nextHeight) {
      return;
    }
    measuredHeightsRef.current.set(id, nextHeight);
    setMeasurementVersion((current) => current + 1);
  }, []);

  const assignTimelinePaneRef = useCallback(
    (node: HTMLDivElement | null) => {
      timelinePaneRef.current = node;
      timelinePaneElementRef?.(node);
    },
    [timelinePaneElementRef, timelinePaneRef],
  );

  const scrollToMessage = useCallback(
    (messageId: string) => {
      const pane = timelinePaneRef.current;
      if (!pane) {
        return;
      }

      // Mark this as a deliberate scroll so the bottom-pinning engine treats it as
      // intent and does not snap the view back to the latest activity.
      onTimelineScrollIntent?.();

      const scrollToExisting = (): boolean => {
        const target = pane.querySelector<HTMLElement>(
          `[data-message-id="${cssEscape(messageId)}"]`,
        );
        if (!target) {
          return false;
        }
        const paneRect = pane.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        const nextTop = Math.max(
          0,
          pane.scrollTop + (targetRect.top - paneRect.top) - SCROLL_TO_PADDING_PX,
        );
        pane.scrollTo({ top: nextTop, behavior: "smooth" });
        return true;
      };

      if (scrollToExisting()) {
        return;
      }

      // Virtualized rows outside the render window are absent from the DOM, so jump
      // to the computed offset first, then let the row mount and fine-tune.
      let offset = 0;
      for (const item of displayItems) {
        if (item.id === messageId) {
          break;
        }
        offset += measuredHeightsRef.current.get(item.id) ?? estimateTimelineItemHeight(item);
        offset += ROW_GAP_PX;
      }
      pane.scrollTop = Math.max(0, offset - SCROLL_TO_PADDING_PX);
      window.requestAnimationFrame(() => {
        scrollToExisting();
      });
    },
    [displayItems, onTimelineScrollIntent, timelinePaneRef],
  );

  // The prompt rail lives at the shell level now, so the timeline publishes the
  // jump action instead of rendering the rail itself.
  useEffect(() => {
    if (!actionsRef) {
      return undefined;
    }
    actionsRef.current = { scrollToMessage };
    return () => {
      actionsRef.current = null;
    };
  }, [actionsRef, scrollToMessage]);

  useLayoutEffect(() => {
    const pane = timelinePaneRef.current;
    if (!pane) {
      return undefined;
    }

    pane.addEventListener("scroll", onTimelineScroll, { passive: true });
    return () => {
      pane.removeEventListener("scroll", onTimelineScroll);
    };
  }, [onTimelineScroll, timelinePaneRef]);

  return (
    <div className="timeline-surface">
      <div
        className="timeline-pane timeline-pane--thread"
        data-testid="timeline-pane"
        ref={assignTimelinePaneRef}
        onPointerDown={onTimelineScrollIntent}
        onWheel={onTimelineScrollIntent}
      >
        {threadSearch.isOpen ? (
          <ThreadSearchBar
            query={threadSearch.query}
            matchCount={threadSearch.matchCount}
            activeIndex={threadSearch.activeIndex}
            inputRef={threadSearch.inputRef}
            onSearch={threadSearch.search}
            onNext={() => threadSearch.goToMatch(1)}
            onPrev={() => threadSearch.goToMatch(-1)}
            onClose={threadSearch.close}
          />
        ) : null}
        {isTranscriptLoading ? (
          <div className="timeline" data-testid="transcript">
            <TranscriptSkeleton />
          </div>
        ) : transcript.length === 0 ? (
          <div className="timeline" data-testid="transcript">
            <TranscriptEmptyState />
          </div>
        ) : shouldVirtualize ? (
          <VirtualizedTranscriptList
            displayItems={displayItems}
            timelinePaneRef={timelinePaneRef}
            onContentHeightChange={onContentHeightChange}
            measuredHeightsRef={measuredHeightsRef}
            measurementVersion={measurementVersion}
            expandedToolCallIds={expandedToolCallIds}
            onHeightChange={updateMeasuredHeight}
            onToggleToolCall={toggleToolCall}
            onViewFileInDiff={onViewFileInDiff}
            renderedMessageIndexById={renderedMessageIndexById}
            onForkFromMessage={handleForkFromMessage}
          />
        ) : (
          <div className="timeline" data-testid="transcript">
            {displayItems.map((item) => (
              <MeasuredTimelineItem
                item={item}
                key={item.id}
                onHeightChange={updateMeasuredHeight}
                expanded={item.kind === "tool" && expandedToolCallIds.has(item.callId)}
                onToggleToolCall={toggleToolCall}
                onViewFileInDiff={onViewFileInDiff}
                sourceMessageIndex={renderedMessageIndexById.get(item.id)}
                onForkFromMessage={handleForkFromMessage}
              />
            ))}
          </div>
        )}
        {showJumpToLatest ? (
          <button
            className="timeline-jump"
            data-testid="timeline-jump"
            type="button"
            onClick={onJumpToLatest}
          >
            {t("timeline.newActivityBelow")}
          </button>
        ) : null}
      </div>
    </div>
  );
}

function cssEscape(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, "\\$&");
}

function TranscriptSkeleton() {
  return (
    <div className="transcript-skeleton" data-testid="transcript-skeleton" aria-hidden="true">
      <div className="transcript-skeleton__row transcript-skeleton__row--user">
        <span className="skeleton-line" style={{ width: "42%" }} />
      </div>
      <div className="transcript-skeleton__row">
        <span className="skeleton-line" style={{ width: "88%" }} />
        <span className="skeleton-line" style={{ width: "94%" }} />
        <span className="skeleton-line" style={{ width: "66%" }} />
      </div>
      <div className="transcript-skeleton__row transcript-skeleton__row--tool">
        <span className="skeleton-line skeleton-line--tool" style={{ width: "38%" }} />
      </div>
      <div className="transcript-skeleton__row">
        <span className="skeleton-line" style={{ width: "80%" }} />
        <span className="skeleton-line" style={{ width: "72%" }} />
      </div>
      <span className="sr-only">Loading transcript…</span>
    </div>
  );
}

function TranscriptEmptyState() {
  const { t } = useTranslation();
  return (
    <div className="transcript-empty" data-testid="transcript-empty">
      <span className="transcript-empty__glyph" aria-hidden="true">
        <SparkIcon />
      </span>
      <p className="transcript-empty__title">{t("timeline.startConversation")}</p>
      <p className="transcript-empty__hint">{t("timeline.startConversationHint")}</p>
    </div>
  );
}

function VirtualizedTranscriptList({
  displayItems,
  timelinePaneRef,
  onContentHeightChange,
  measuredHeightsRef,
  measurementVersion,
  expandedToolCallIds,
  onHeightChange,
  onToggleToolCall,
  onViewFileInDiff,
  renderedMessageIndexById,
  onForkFromMessage,
}: {
  readonly displayItems: readonly DisplayTimelineItem[];
  readonly timelinePaneRef: MutableRefObject<HTMLDivElement | null>;
  readonly onContentHeightChange: (state?: { readonly wasAtBottom: boolean }) => void;
  readonly measuredHeightsRef: MutableRefObject<Map<string, number>>;
  readonly measurementVersion: number;
  readonly expandedToolCallIds: ReadonlySet<string>;
  readonly onHeightChange: (id: string, height: number) => void;
  readonly onToggleToolCall: (callId: string) => void;
  readonly onViewFileInDiff?: (path: string) => void;
  readonly renderedMessageIndexById: ReadonlyMap<string, number>;
  readonly onForkFromMessage?: (messageIndex: number, preview?: string) => void;
}) {
  const [viewport, setViewport] = useState({ scrollTop: 0, height: 0 });
  const previousTotalHeightRef = useRef(0);
  void measurementVersion;

  useLayoutEffect(() => {
    const pane = timelinePaneRef.current;
    if (!pane) {
      return undefined;
    }

    const syncViewport = () => {
      const nextScrollTop = pane.scrollTop;
      const nextHeight = pane.clientHeight;
      setViewport((current) =>
        current.scrollTop === nextScrollTop && current.height === nextHeight
          ? current
          : { scrollTop: nextScrollTop, height: nextHeight },
      );
    };

    syncViewport();
    pane.addEventListener("scroll", syncViewport, { passive: true });
    const resizeObserver = new ResizeObserver(() => {
      syncViewport();
    });
    resizeObserver.observe(pane);

    return () => {
      pane.removeEventListener("scroll", syncViewport);
      resizeObserver.disconnect();
    };
  }, [timelinePaneRef]);

  const rowHeights = displayItems.map(
    (item) => measuredHeightsRef.current.get(item.id) ?? estimateTimelineItemHeight(item),
  );
  const rowOffsets: number[] = [];
  let totalHeight = 0;
  for (const [index, rowHeight] of rowHeights.entries()) {
    rowOffsets[index] = totalHeight;
    totalHeight += rowHeight;
    if (index < rowHeights.length - 1) {
      totalHeight += ROW_GAP_PX;
    }
  }

  useLayoutEffect(() => {
    const previousTotalHeight = previousTotalHeightRef.current;
    if (previousTotalHeight === totalHeight) {
      return;
    }
    previousTotalHeightRef.current = totalHeight;
    const pane = timelinePaneRef.current;
    const wasAtBottom =
      previousTotalHeight > 0 && pane
        ? previousTotalHeight - pane.scrollTop - pane.clientHeight < 32
        : false;
    onContentHeightChange({ wasAtBottom });
  }, [onContentHeightChange, totalHeight]);

  const startOffset = Math.max(0, viewport.scrollTop - OVERSCAN_PX);
  const endOffset = viewport.scrollTop + viewport.height + OVERSCAN_PX;
  const startIndex = findStartIndex(rowOffsets, rowHeights, startOffset);
  const endIndex = findEndIndex(rowOffsets, endOffset);

  return (
    <div
      className="timeline timeline--virtualized"
      data-testid="transcript"
      style={{ height: `${totalHeight}px` }}
    >
      {displayItems.slice(startIndex, endIndex).map((item, offsetIndex) => {
        const index = startIndex + offsetIndex;
        return (
          <MeasuredTimelineItem
            item={item}
            key={item.id}
            className="timeline__virtual-row"
            top={rowOffsets[index] ?? 0}
            onHeightChange={onHeightChange}
            expanded={item.kind === "tool" && expandedToolCallIds.has(item.callId)}
            onToggleToolCall={onToggleToolCall}
            onViewFileInDiff={onViewFileInDiff}
            sourceMessageIndex={renderedMessageIndexById.get(item.id)}
            onForkFromMessage={onForkFromMessage}
          />
        );
      })}
    </div>
  );
}

/**
 * Memoized on purpose: transcript pushes rebuild the item array, but the
 * renderer's transcript identity reuse keeps the objects of unchanged items
 * stable, so only rows whose content, offset, or expansion changed re-render.
 */
const MeasuredTimelineItem = memo(function MeasuredTimelineItem({
  item,
  className,
  top,
  onHeightChange,
  expanded,
  onToggleToolCall,
  onViewFileInDiff,
  sourceMessageIndex,
  onForkFromMessage,
}: {
  readonly item: DisplayTimelineItem;
  readonly className?: string;
  readonly top?: number;
  readonly onHeightChange: (id: string, height: number) => void;
  readonly expanded: boolean;
  readonly onToggleToolCall: (callId: string) => void;
  readonly onViewFileInDiff?: (path: string) => void;
  readonly sourceMessageIndex?: number;
  readonly onForkFromMessage?: (messageIndex: number, preview?: string) => void;
}) {
  const rowRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const element = rowRef.current;
    if (!element) {
      return undefined;
    }

    const measure = () => {
      onHeightChange(item.id, element.getBoundingClientRect().height);
    };

    measure();
    const resizeObserver = new ResizeObserver(() => {
      measure();
    });
    resizeObserver.observe(element);

    return () => {
      resizeObserver.disconnect();
    };
  }, [item.id, onHeightChange]);

  return (
    <div
      className={className}
      ref={rowRef}
      data-message-id={item.id}
      style={top == null ? undefined : { transform: `translateY(${top}px)` }}
    >
      <TimelineItem
        item={item}
        expanded={expanded}
        onToggleToolCall={onToggleToolCall}
        onViewFileInDiff={onViewFileInDiff}
        sourceMessageIndex={sourceMessageIndex}
        onForkFromMessage={onForkFromMessage}
      />
    </div>
  );
});

function findStartIndex(
  offsets: readonly number[],
  heights: readonly number[],
  targetOffset: number,
): number {
  let low = 0;
  let high = offsets.length - 1;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const end = (offsets[mid] ?? 0) + (heights[mid] ?? 0);
    if (end < targetOffset) {
      low = mid + 1;
      continue;
    }
    high = mid - 1;
  }

  return Math.max(0, Math.min(offsets.length - 1, low));
}

function findEndIndex(offsets: readonly number[], targetOffset: number): number {
  if (offsets.length === 0) {
    return 0;
  }

  let low = 0;
  let high = offsets.length - 1;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if ((offsets[mid] ?? 0) <= targetOffset) {
      low = mid + 1;
      continue;
    }
    high = mid - 1;
  }

  const lastVisibleIndex = Math.max(0, low);
  return Math.min(offsets.length, Math.max(lastVisibleIndex + 1, 1));
}

function estimateTimelineItemHeight(item: DisplayTimelineItem): number {
  if (item.kind === "turn-marker") {
    return 32;
  }
  if (item.kind === "message") {
    const attachmentHeight = item.attachments?.some((attachment) => attachment.kind === "image")
      ? 120
      : item.attachments?.length
        ? 56
        : 0;
    const textLength = Math.max(item.text.length, 1);
    return 48 + attachmentHeight + Math.min(240, Math.ceil(textLength / 90) * 20);
  }
  if (item.kind === "tool") {
    return 52;
  }
  if (item.kind === "summary") {
    return item.presentation === "divider" ? 44 : 38;
  }
  return 38;
}
