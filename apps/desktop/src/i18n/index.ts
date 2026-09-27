import i18next, { type i18n as I18nInstance } from "i18next";
import { initReactI18next } from "react-i18next";
import { resources } from "./resources";
import { supportedLocales, type SupportedLocale } from "./locale";

/**
 * Renderer-side i18next instance.
 *
 * `initAsync: false` is required: the resources are inlined in the bundle, so
 * init must run synchronously (i18next ≥ 25 renamed `initImmediate` to
 * `initAsync`). Otherwise the first React render would happen before
 * translations exist and every label would flash its key.
 *
 * `useSuspense: false` keeps language switches from suspending the tree — the
 * language is driven by persisted desktop state, not by a fetch.
 */
void i18next.use(initReactI18next).init({
  resources,
  lng: "en",
  fallbackLng: "en",
  supportedLngs: ["en", "zh-CN"],
  initAsync: false,
  returnNull: false,
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});

/** Pushes the effective locale (resolved in the main process) into i18next. */
export function applyLocale(locale: SupportedLocale): void {
  if (i18next.resolvedLanguage !== locale) {
    void i18next.changeLanguage(locale);
  }
}

export const i18n: I18nInstance = i18next;

/**
 * The languages the language picker may offer, derived from the shipped
 * resources rather than hard-coded: adding a language to `resources.ts` (and to
 * `supportedLocales`) is enough for it to appear in the dropdown.
 */
export const availableLocales: readonly SupportedLocale[] = supportedLocales.filter(
  (locale) => locale in resources,
);

export { useTranslation } from "react-i18next";
export { resources } from "./resources";
export {
  isLocalePreference,
  isSupportedLocale,
  localeLabelKeys,
  localePreferences,
  resolveLocale,
  supportedLocales,
  type LocalePreference,
  type SupportedLocale,
} from "./locale";
