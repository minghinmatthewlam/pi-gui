/**
 * Locale vocabulary shared by the renderer and the Electron main process.
 *
 * This module is deliberately dependency-free: `desktop-state.ts` (imported by
 * both bundles) re-exports these types, and `resources.ts` stays a plain object
 * so the main process never has to pull React into its bundle.
 */

export const supportedLocales = ["en", "zh-CN"] as const;

export type SupportedLocale = (typeof supportedLocales)[number];

/** `"system"` means "follow the OS locale"; the rest pin a language. */
export const localePreferences = ["system", "en", "zh-CN"] as const;

export type LocalePreference = (typeof localePreferences)[number];

export function isSupportedLocale(value: unknown): value is SupportedLocale {
  return typeof value === "string" && (supportedLocales as readonly string[]).includes(value);
}

export function isLocalePreference(value: unknown): value is LocalePreference {
  return value === "system" || isSupportedLocale(value);
}

/**
 * Dictionary key holding each locale's *own* display name, so a user who cannot
 * read the current interface language can still find theirs. `Record<…, string>`
 * forces a label for every locale in `supportedLocales`.
 */
export const localeLabelKeys: Readonly<Record<SupportedLocale, string>> = {
  en: "locale.en",
  "zh-CN": "locale.zhCN",
};

/**
 * Single source of truth for "which language is the UI in right now".
 *
 * Every locale the OS reports is considered, because they can disagree: on
 * Windows the *display* language (`app.getLocale()`) and the *region/format*
 * setting (`app.getSystemLocale()`) are independent, and "English Windows with
 * a zh-CN region" is a common setup. If any candidate says Chinese the user
 * almost certainly wants Chinese; otherwise English is the only translation we
 * ship today, so an unsupported language falls back to it.
 */
export function resolveLocale(
  preference: LocalePreference,
  systemLocales: readonly (string | undefined)[],
): SupportedLocale {
  if (preference !== "system") {
    return preference;
  }
  return systemLocales.some(isChineseLocale) ? "zh-CN" : "en";
}

function isChineseLocale(value: string | undefined): boolean {
  return (value ?? "").trim().toLowerCase().startsWith("zh");
}
