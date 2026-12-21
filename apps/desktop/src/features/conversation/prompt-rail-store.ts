const STORAGE_KEY = "pi-gui:prompt-rail-visible:v1";

/**
 * Whether the prompt rail is on. It is remembered, and the default is on: the
 * rail only appears for a thread with more than one prompt anyway.
 */
function read(): boolean {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) !== "false";
  } catch {
    return true;
  }
}

let visible = read();
const listeners = new Set<() => void>();

export function getPromptRailVisible(): boolean {
  return visible;
}

export function setPromptRailVisible(next: boolean): void {
  if (visible === next) return;
  visible = next;
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, next ? "true" : "false");
  } catch {
    // localStorage unavailable; the choice simply does not persist
  }
  for (const listener of listeners) listener();
}

export function subscribePromptRail(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
