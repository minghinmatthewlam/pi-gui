import { useSyncExternalStore } from "react";
import { isThemePresetId } from "../../contracts/desktop-state";
import type { ThemePresetId } from "../../contracts/desktop-state";
import {
  isTextColor,
  themePreset,
  themeTokensFor,
  type ResolvedTheme,
  type SyntaxThemeId,
  type ThemeTokens,
} from "../../contracts/theme";

/*
 * The one place the renderer's theme is applied. `applyTheme` writes every
 * derived token as a CSS variable; components that cannot read CSS (the
 * terminal, the syntax highlighter, extension views) subscribe with
 * `useActiveTheme`.
 */

export interface ActiveTheme {
  readonly presetId: ThemePresetId;
  readonly variant: ResolvedTheme;
  /** Text-colour override in force; `undefined` follows the preset. */
  readonly textColor: string | undefined;
  readonly tokens: ThemeTokens;
  readonly syntaxTheme: SyntaxThemeId;
}

const STYLE_ELEMENT_ID = "pi-theme";
// Remembers the last theme so the next launch paints it before state loads.
const LAST_THEME_KEY = "pi-gui.last-theme";

let active: ActiveTheme = createActiveTheme("vscode", "dark");
const listeners = new Set<() => void>();

export function applyTheme(
  presetId: ThemePresetId,
  variant: ResolvedTheme,
  textColor?: string,
): void {
  const override = isTextColor(textColor) ? textColor : undefined;
  if (
    active.presetId !== presetId ||
    active.variant !== variant ||
    active.textColor !== override ||
    !styleElement()
  ) {
    active = createActiveTheme(presetId, variant, override);
    writeTokens(active);
    for (const listener of listeners) listener();
  }
  try {
    localStorage.setItem(LAST_THEME_KEY, `${presetId}:${variant}:${override ?? ""}`);
  } catch {
    // Storage can be unavailable; the next launch then starts from Default.
  }
}

/** Paint the remembered preset before the first state snapshot arrives. */
export function applyLastTheme(): void {
  let presetId: ThemePresetId = "vscode";
  let variant: ResolvedTheme = "dark";
  let textColor: string | undefined;
  try {
    const last = localStorage.getItem(LAST_THEME_KEY);
    if (last) {
      const [storedPreset, storedVariant, storedTextColor] = last.split(":");
      if (isThemePresetId(storedPreset)) presetId = storedPreset;
      if (storedVariant === "light" || storedVariant === "dark") variant = storedVariant;
      if (isTextColor(storedTextColor)) textColor = storedTextColor;
    }
  } catch {
    // Storage can be unavailable; start from Default.
  }
  applyTheme(presetId, variant, textColor);
}

export function useActiveTheme(): ActiveTheme {
  return useSyncExternalStore(subscribe, getActiveTheme);
}

export function getActiveTheme(): ActiveTheme {
  return active;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function createActiveTheme(
  presetId: ThemePresetId,
  variant: ResolvedTheme,
  textColor?: string,
): ActiveTheme {
  return {
    presetId,
    variant,
    textColor,
    tokens: themeTokensFor(presetId, variant, textColor),
    syntaxTheme: themePreset(presetId).variants[variant].syntaxTheme,
  };
}

function styleElement(): HTMLStyleElement | null {
  return document.getElementById(STYLE_ELEMENT_ID) as HTMLStyleElement | null;
}

function writeTokens(theme: ActiveTheme): void {
  const root = document.documentElement;
  let element = styleElement();
  if (!element) {
    element = document.createElement("style");
    element.id = STYLE_ELEMENT_ID;
    document.head.append(element);
  }
  const declarations = Object.entries(theme.tokens)
    .map(([name, value]) => `  ${name}: ${value};`)
    .join("\n");
  element.textContent = `:root {\n  color-scheme: ${theme.variant};\n${declarations}\n}\n`;
  root.classList.toggle("dark", theme.variant === "dark");
  root.dataset.themePreset = theme.presetId;
}
