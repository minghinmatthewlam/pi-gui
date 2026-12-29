import type { BrowserBounds } from "../../contracts/ipc";

/**
 * Renderer rects arrive in CSS pixels; the native view is positioned in window
 * DIPs. The app scales the UI with WebContents.setZoomFactor, so multiply by
 * that factor (identity at 100%).
 */
export function scaleBrowserBounds(
  bounds: BrowserBounds | null,
  zoom: number,
): BrowserBounds | null {
  if (!bounds) return null;
  const factor = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  return {
    x: bounds.x * factor,
    y: bounds.y * factor,
    width: bounds.width * factor,
    height: bounds.height * factor,
  };
}
