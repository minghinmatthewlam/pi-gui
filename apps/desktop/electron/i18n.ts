import i18next from "i18next";
import { resources } from "../src/i18n/resources";
import type { SupportedLocale } from "../src/i18n/locale";

/**
 * Main-process i18next instance.
 *
 * Deliberately separate from `src/i18n/index.ts`: that module wires up React
 * bindings, and the main bundle must not pull React in. Menu labels and native
 * dialog titles are translated here.
 *
 * The main process resolves the *effective* locale (see `resolveEffectiveLocale`
 * in main.ts) and both bundles render from that same value, so the shell and the
 * renderer can never drift apart.
 */
void i18next.init({
  resources,
  lng: "en",
  fallbackLng: "en",
  supportedLngs: ["en", "zh-CN"],
  // Inlined resources; init synchronously so the very first menu build (which
  // happens during app startup) already has translations. i18next ≥ 25 renamed
  // `initImmediate` to `initAsync`.
  initAsync: false,
  returnNull: false,
  interpolation: { escapeValue: false },
});

/** Pushes the effective locale into the main-process instance. */
export function applyMainLocale(locale: SupportedLocale): void {
  if (i18next.resolvedLanguage !== locale) {
    void i18next.changeLanguage(locale);
  }
}

export function mainT(key: string, options?: Record<string, unknown>): string {
  return i18next.t(key, options) as string;
}
