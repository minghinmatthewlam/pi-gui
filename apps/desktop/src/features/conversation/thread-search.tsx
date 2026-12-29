import { useLayoutEffect, useState, type RefObject } from "react";
import type { ThreadSearchMatch } from "./hooks/use-thread-search";

const MATCH_HIGHLIGHT = "pigui-thread-find-match";
const ACTIVE_HIGHLIGHT = "pigui-thread-find-active";

interface ActiveMarkerRect {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

function clearThreadHighlights(): void {
  if (typeof CSS === "undefined" || !CSS.highlights) return;
  CSS.highlights.delete(MATCH_HIGHLIGHT);
  CSS.highlights.delete(ACTIVE_HIGHLIGHT);
}

function createHighlight(ranges: readonly Range[]): Highlight | undefined {
  if (typeof Highlight === "undefined") return undefined;
  const highlight = new Highlight();
  for (const range of ranges) highlight.add(range);
  return highlight;
}

/**
 * Paints search hits in mounted virtual rows with the CSS Custom Highlight API and
 * renders one positioned active marker for the current match. Searching itself runs on
 * timeline data, so the full transcript never has to mount or be rewritten by a DOM walk.
 */
export function ThreadSearchHighlights({
  surfaceRef,
  query,
  matches,
  activeIndex,
  visibleSignature,
  layoutGeneration,
}: {
  readonly surfaceRef: RefObject<HTMLDivElement | null>;
  readonly query: string;
  readonly matches: readonly ThreadSearchMatch[];
  readonly activeIndex: number;
  readonly visibleSignature: string;
  readonly layoutGeneration: number;
}) {
  const [activeRect, setActiveRect] = useState<ActiveMarkerRect | undefined>(undefined);
  const matchSignature = matches.map((match) => `${match.rowId}:${match.occurrence}`).join("|");

  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    const timeline = surface?.querySelector<HTMLElement>(".timeline--virtualized");
    const needle = query.trim();
    if (!timeline || !needle || matches.length === 0) {
      clearThreadHighlights();
      setActiveRect(undefined);
      return undefined;
    }
    const lowerNeedle = needle.toLowerCase();
    const matchedRowIds = new Set(matches.map((match) => match.rowId));
    const activeMatch = activeIndex >= 0 ? matches[activeIndex] : undefined;
    const allRanges: Range[] = [];
    let activeRange: Range | undefined;

    for (const rowElement of timeline.querySelectorAll<HTMLElement>("[data-message-id]")) {
      const rowId = rowElement.dataset.messageId;
      if (!rowId || !matchedRowIds.has(rowId)) continue;
      const rowRanges: Range[] = [];
      const walker = document.createTreeWalker(rowElement, NodeFilter.SHOW_TEXT);
      let node: Text | null;
      while ((node = walker.nextNode() as Text | null)) {
        const text = node.textContent ?? "";
        const lowerText = text.toLowerCase();
        let index = lowerText.indexOf(lowerNeedle);
        while (index !== -1) {
          const range = document.createRange();
          range.setStart(node, index);
          range.setEnd(node, index + needle.length);
          rowRanges.push(range);
          allRanges.push(range);
          index = lowerText.indexOf(lowerNeedle, index + needle.length);
        }
      }
      if (activeMatch?.rowId === rowId && rowRanges.length > 0) {
        activeRange = rowRanges[Math.min(activeMatch.occurrence, rowRanges.length - 1)];
      }
    }

    if (typeof CSS !== "undefined" && CSS.highlights) {
      const matchHighlight = createHighlight(allRanges);
      if (matchHighlight) CSS.highlights.set(MATCH_HIGHLIGHT, matchHighlight);
      else CSS.highlights.delete(MATCH_HIGHLIGHT);
      const activeHighlight = activeRange ? createHighlight([activeRange]) : undefined;
      if (activeHighlight) CSS.highlights.set(ACTIVE_HIGHLIGHT, activeHighlight);
      else CSS.highlights.delete(ACTIVE_HIGHLIGHT);
    }

    const rect = activeRange?.getBoundingClientRect();
    const timelineRect = timeline.getBoundingClientRect();
    if (rect && rect.width > 0 && rect.height > 0) {
      const next = {
        top: rect.top - timelineRect.top,
        left: rect.left - timelineRect.left,
        width: rect.width,
        height: rect.height,
      };
      setActiveRect((current) =>
        current &&
        current.top === next.top &&
        current.left === next.left &&
        current.width === next.width &&
        current.height === next.height
          ? current
          : next,
      );
    } else {
      setActiveRect(undefined);
    }
    return clearThreadHighlights;
  }, [activeIndex, layoutGeneration, matchSignature, matches, query, surfaceRef, visibleSignature]);

  return activeRect ? (
    <mark
      aria-hidden="true"
      className="thread-find-active thread-find-active--overlay"
      style={{
        position: "absolute",
        top: activeRect.top,
        left: activeRect.left,
        width: activeRect.width,
        height: activeRect.height,
      }}
    />
  ) : null;
}

interface ThreadSearchBarProps {
  readonly query: string;
  readonly matchCount: number;
  readonly activeIndex: number;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly onSearch: (query: string) => void;
  readonly onNext: () => void;
  readonly onPrev: () => void;
  readonly onClose: () => void;
}

export function ThreadSearchBar({
  query,
  matchCount,
  activeIndex,
  inputRef,
  onSearch,
  onNext,
  onPrev,
  onClose,
}: ThreadSearchBarProps) {
  return (
    <div className="thread-search-bar" data-testid="thread-search-bar">
      <input
        ref={inputRef}
        className="thread-search-bar__input"
        type="text"
        placeholder="Search thread..."
        value={query}
        onChange={(e) => onSearch(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (e.shiftKey) {
              onPrev();
            } else {
              onNext();
            }
          } else if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          }
        }}
      />
      <span className="thread-search-bar__count">
        {query ? (matchCount > 0 ? `${activeIndex + 1} / ${matchCount}` : "0 results") : ""}
      </span>
      <div className="thread-search-bar__actions">
        <button
          aria-label="Previous match"
          className="icon-button"
          type="button"
          disabled={matchCount === 0}
          onClick={onPrev}
        >
          &#x25B2;
        </button>
        <button
          aria-label="Next match"
          className="icon-button"
          type="button"
          disabled={matchCount === 0}
          onClick={onNext}
        >
          &#x25BC;
        </button>
        <button aria-label="Close search" className="icon-button" type="button" onClick={onClose}>
          &#x2715;
        </button>
      </div>
    </div>
  );
}
