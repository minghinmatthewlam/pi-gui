const STORAGE_KEY = "pi-gui:transcript-wide:v1";

/**
 * Whether the transcript fills its column instead of holding the reading measure.
 * Only an explicit opt-in widens it, so the transcript keeps its readable width
 * on a fresh install.
 */
export function loadTranscriptWide(): boolean {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function saveTranscriptWide(wide: boolean): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, wide ? "true" : "false");
  } catch {
    // localStorage unavailable; skip persistence
  }
}
