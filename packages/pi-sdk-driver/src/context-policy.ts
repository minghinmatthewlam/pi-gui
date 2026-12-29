/**
 * Compaction policy shared by every local-context path.
 *
 * These are measured defaults, not a hidden budget: the Auto-compaction slider and explicit
 * per-model overrides still win. Keeping the window boundary and ratios in one place stops the
 * projection, summary and tool-guidance paths from drifting apart as they are edited.
 *
 * Every OpenAI-compatible endpoint uses this projection, local or cloud; other API shapes keep
 * Pi's own compaction so upstream behavior is not rewritten without a matching projection.
 */
export const SMALL_CONTEXT_WINDOW_TOKENS = 12_288;
export const SMALL_RESERVE_RATIO = 0.4;
export const LARGE_RESERVE_RATIO = 0.3;
export const SMALL_KEEP_RECENT_RATIO = 0.1;
export const LARGE_KEEP_RECENT_RATIO = 0.18;
export const SMALL_SUMMARY_EXCERPT_CHARS = 180;
export const LARGE_SUMMARY_EXCERPT_CHARS = 440;

/** A missing or non-positive window is unknown, not small. */
export function isSmallContextWindow(contextWindow: number): boolean {
  return contextWindow > 0 && contextWindow <= SMALL_CONTEXT_WINDOW_TOKENS;
}

export function compactionDefaults(contextWindow: number): {
  reserveTokens: number;
  keepRecentTokens: number;
} {
  const small = isSmallContextWindow(contextWindow);
  return {
    reserveTokens: Math.ceil(contextWindow * (small ? SMALL_RESERVE_RATIO : LARGE_RESERVE_RATIO)),
    keepRecentTokens: Math.floor(
      contextWindow * (small ? SMALL_KEEP_RECENT_RATIO : LARGE_KEEP_RECENT_RATIO),
    ),
  };
}

export function summaryExcerptChars(contextWindow: number): number {
  return isSmallContextWindow(contextWindow)
    ? SMALL_SUMMARY_EXCERPT_CHARS
    : LARGE_SUMMARY_EXCERPT_CHARS;
}
