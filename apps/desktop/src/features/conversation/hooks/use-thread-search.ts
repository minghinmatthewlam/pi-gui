import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { DisplayTimelineItem } from "../../../../contracts/timeline-types";

export interface ThreadSearchMatch {
  readonly rowId: string;
  /** Zero-based occurrence index within this row's searchable text. */
  readonly occurrence: number;
}

function itemSearchText(item: DisplayTimelineItem): string {
  switch (item.kind) {
    case "message":
      return item.text;
    case "custom":
      return `${item.customType}\n${item.text}`;
    case "tool":
      return [item.toolName, item.label, item.detail, item.metadata].filter(Boolean).join("\n");
    case "tool-group":
      return item.calls.map((call) => itemSearchText(call)).join("\n");
    case "activity":
      return [item.label, item.detail, item.metadata].filter(Boolean).join("\n");
    case "summary":
      return [item.label, item.metadata].filter(Boolean).join("\n");
    case "card":
      return JSON.stringify(item.card);
    case "run-status":
      return item.label;
    case "turn-changes":
      return item.turn.files.join("\n");
    case "turn-marker":
    case "working":
      return "";
  }
}

export function findThreadSearchMatches(
  rows: readonly DisplayTimelineItem[],
  query: string,
): readonly ThreadSearchMatch[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];
  const matches: ThreadSearchMatch[] = [];
  for (const row of rows) {
    const text = itemSearchText(row).toLowerCase();
    if (!text) continue;
    let occurrence = 0;
    let index = text.indexOf(normalized);
    while (index !== -1) {
      matches.push({ rowId: row.id, occurrence });
      occurrence += 1;
      index = text.indexOf(normalized, index + normalized.length);
    }
  }
  return matches;
}

export function useThreadSearch({
  sessionKey,
  rows,
  navigateToRow,
}: {
  readonly sessionKey: string;
  readonly rows: readonly DisplayTimelineItem[];
  readonly navigateToRow: (rowId: string) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(-1);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const matches = useMemo(() => findThreadSearchMatches(rows, query), [rows, query]);
  const matchSignature = useMemo(
    () => matches.map((match) => `${match.rowId}:${match.occurrence}`).join("|"),
    [matches],
  );
  const effectiveActiveIndex =
    matches.length === 0 ? -1 : Math.min(activeIndex < 0 ? 0 : activeIndex, matches.length - 1);
  const activeMatch = effectiveActiveIndex >= 0 ? matches[effectiveActiveIndex] : undefined;
  const activeMatchKey = activeMatch
    ? `${sessionKey}:${query.trim().toLowerCase()}:${effectiveActiveIndex}:${activeMatch.rowId}:${activeMatch.occurrence}`
    : "";
  const navigatedKeyRef = useRef("");

  // A thread switch replaces the result set instead of leaving the old thread's counter.
  const previousSessionRef = useRef(sessionKey);
  useLayoutEffect(() => {
    if (previousSessionRef.current === sessionKey) return;
    previousSessionRef.current = sessionKey;
    navigatedKeyRef.current = "";
    setActiveIndex(matches.length > 0 ? 0 : -1);
  }, [sessionKey, matches.length]);

  useEffect(() => {
    setActiveIndex((current) => {
      const next =
        matches.length === 0 ? -1 : current < 0 ? 0 : Math.min(current, matches.length - 1);
      return next === current ? current : next;
    });
  }, [matches.length]);

  useLayoutEffect(() => {
    if (!isOpen || !activeMatch) return;
    if (navigatedKeyRef.current === activeMatchKey) return;
    navigatedKeyRef.current = activeMatchKey;
    navigateToRow(activeMatch.rowId);
  }, [activeMatch, activeMatchKey, isOpen, navigateToRow]);

  const search = useCallback((nextQuery: string) => {
    setQuery(nextQuery);
    setActiveIndex(0);
  }, []);

  const goToMatch = useCallback(
    (direction: 1 | -1) => {
      if (matches.length === 0) return;
      setActiveIndex((current) => {
        const base = current < 0 ? 0 : current;
        return (base + direction + matches.length) % matches.length;
      });
    },
    [matches.length],
  );

  const open = useCallback(() => {
    setIsOpen(true);
    setTimeout(() => inputRef.current?.focus(), 0);
  }, []);

  const close = useCallback(() => {
    setIsOpen(false);
    setQuery("");
    setActiveIndex(-1);
    navigatedKeyRef.current = "";
  }, []);

  return useMemo(
    () => ({
      isOpen,
      query,
      matches,
      matchSignature,
      matchCount: matches.length,
      activeIndex: effectiveActiveIndex,
      activeMatch,
      inputRef,
      open,
      close,
      search,
      goToMatch,
    }),
    [
      isOpen,
      query,
      matches,
      matchSignature,
      effectiveActiveIndex,
      activeMatch,
      open,
      close,
      search,
      goToMatch,
    ],
  );
}
