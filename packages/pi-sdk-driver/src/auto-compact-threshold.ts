import type { SettingsManager } from "@earendil-works/pi-coding-agent";

/**
 * The app expresses the auto-compaction threshold as a percentage of the
 * context window; pi stores the same decision as a token reserve. This module
 * is the single translation point between the two.
 */
export function autoCompactReserveTokens(contextWindow: number, percent: number): number {
  return Math.max(0, Math.round(contextWindow * (1 - percent / 100)));
}

type CompactionModelLike = { provider: string; id: string; contextWindow?: number };

const patchedMarker = Symbol("pi-gui-auto-compact-threshold");

type PatchedSettingsManager = SettingsManager & {
  [patchedMarker]?: () => number | undefined;
};

/**
 * Shadows `getCompactionSettings` on one settings manager so the app-global
 * threshold wins over both on-disk compaction settings and the local
 * working-budget override. Every pi read of the threshold goes through this
 * method — the auto-compact trigger, the compaction execution and the context
 * meter — so one seam covers all of them. The patched getter reads
 * `getThresholdPercent` live, so changing or clearing the threshold applies to
 * the next check without re-applying, and re-patching the same manager (a
 * session rebound after a runtime switch) is idempotent.
 *
 * When no threshold is set, or the model does not report a context window,
 * pi's own resolved settings pass through unchanged.
 */
export function patchAutoCompactSettings(
  settingsManager: SettingsManager,
  getThresholdPercent: () => number | undefined,
): void {
  const marked = settingsManager as PatchedSettingsManager;
  const previous = marked[patchedMarker];
  // Re-patching (a session rebound after a runtime switch) only updates the
  // live getter; the wrapper is installed once, so reads never stack.
  marked[patchedMarker] = getThresholdPercent;
  if (previous) return;

  const original = settingsManager.getCompactionSettings.bind(settingsManager);
  settingsManager.getCompactionSettings = (model?: CompactionModelLike) => {
    const resolved = original(model as Parameters<typeof original>[0]);
    const percent = marked[patchedMarker]?.();
    const contextWindow = model?.contextWindow;
    if (percent === undefined || typeof contextWindow !== "number" || contextWindow <= 0) {
      return resolved;
    }
    return { ...resolved, reserveTokens: autoCompactReserveTokens(contextWindow, percent) };
  };
}
