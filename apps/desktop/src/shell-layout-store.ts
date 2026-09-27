const SIDEBAR_WIDTH_KEY = "pi-gui:shell-sidebar-width:v1";
const CONTEXT_RAIL_WIDTH_KEY = "pi-gui:shell-context-rail-width:v1";
const PI_HISTORY_HEIGHT_KEY = "pi-gui:pi-history-height:v1";

export const SIDEBAR_WIDTH_DEFAULT = 292;
export const SIDEBAR_WIDTH_MIN = 220;
export const SIDEBAR_WIDTH_MAX = 520;
export const CONTEXT_RAIL_WIDTH_DEFAULT = 220;
export const CONTEXT_RAIL_WIDTH_MIN = 160;
export const CONTEXT_RAIL_WIDTH_MAX = 420;
export const PI_HISTORY_HEIGHT_DEFAULT = 220;
export const PI_HISTORY_HEIGHT_MIN = 120;
export const PI_HISTORY_HEIGHT_MAX = 600;

/** Round and clamp a persisted shell measurement (side columns and row sections). */
export function clampShellWidth(width: number, min: number, max: number): number {
  if (!Number.isFinite(width)) {
    return min;
  }
  return Math.round(Math.min(max, Math.max(min, width)));
}

export function loadSidebarWidth(): number {
  return loadShellSize(
    SIDEBAR_WIDTH_KEY,
    SIDEBAR_WIDTH_DEFAULT,
    SIDEBAR_WIDTH_MIN,
    SIDEBAR_WIDTH_MAX,
  );
}

export function saveSidebarWidth(width: number): void {
  saveShellSize(SIDEBAR_WIDTH_KEY, width);
}

export function loadContextRailWidth(): number {
  return loadShellSize(
    CONTEXT_RAIL_WIDTH_KEY,
    CONTEXT_RAIL_WIDTH_DEFAULT,
    CONTEXT_RAIL_WIDTH_MIN,
    CONTEXT_RAIL_WIDTH_MAX,
  );
}

export function saveContextRailWidth(width: number): void {
  saveShellSize(CONTEXT_RAIL_WIDTH_KEY, width);
}

export function loadPiHistoryHeight(): number {
  return loadShellSize(
    PI_HISTORY_HEIGHT_KEY,
    PI_HISTORY_HEIGHT_DEFAULT,
    PI_HISTORY_HEIGHT_MIN,
    PI_HISTORY_HEIGHT_MAX,
  );
}

export function savePiHistoryHeight(height: number): void {
  saveShellSize(PI_HISTORY_HEIGHT_KEY, height);
}

function loadShellSize(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    if (!raw) {
      return fallback;
    }
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) ? clampShellWidth(parsed, min, max) : fallback;
  } catch {
    return fallback;
  }
}

function saveShellSize(key: string, size: number): void {
  try {
    globalThis.localStorage?.setItem(key, String(Math.round(size)));
  } catch {
    // localStorage unavailable; skip persistence
  }
}
