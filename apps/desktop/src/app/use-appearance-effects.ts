import { useEffect } from "react";
import type { ThemePresetId } from "../../contracts/desktop-state";
import { applyTheme } from "../ui/active-theme";

export interface AppearanceSnapshot {
  readonly themePresetId?: ThemePresetId;
  readonly textColor?: string;
  readonly enableTransparency?: boolean;
}

/**
 * Paints the saved appearance: applies the theme preset, variant and optional
 * text-colour tokens, and toggles the window-transparency class on <html>.
 * Extracted from App.tsx to keep the composition root small.
 */
export function useAppearanceEffects(
  snapshot: AppearanceSnapshot | null | undefined,
  resolvedTheme: "light" | "dark" | null,
): void {
  const themePresetId = snapshot?.themePresetId;
  const textColor = snapshot?.textColor;
  const enableTransparency = snapshot?.enableTransparency ?? false;

  useEffect(() => {
    if (!resolvedTheme || !themePresetId) return;
    applyTheme(themePresetId, resolvedTheme, textColor);
  }, [resolvedTheme, themePresetId, textColor]);

  useEffect(() => {
    document.documentElement.classList.toggle("enable-transparency", enableTransparency);
  }, [enableTransparency]);
}
