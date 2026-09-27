import { expect, test } from "@playwright/test";
import {
  isLocalePreference,
  isSupportedLocale,
  localeLabelKeys,
  localePreferences,
  resolveLocale,
  supportedLocales,
} from "../../src/i18n/locale";
import { resources } from "../../src/i18n/resources";

/**
 * Flattens a nested dictionary into dotted key paths so the two languages can be
 * compared key-for-key regardless of nesting order.
 */
function keyPaths(value: Record<string, unknown>, prefix = ""): string[] {
  return Object.entries(value).flatMap(([key, entry]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return entry && typeof entry === "object" && !Array.isArray(entry)
      ? keyPaths(entry as Record<string, unknown>, path)
      : [path];
  });
}

function leafValues(value: Record<string, unknown>): string[] {
  return Object.values(value).flatMap((entry) =>
    entry && typeof entry === "object" && !Array.isArray(entry)
      ? leafValues(entry as Record<string, unknown>)
      : [String(entry)],
  );
}

const en = resources.en.translation as unknown as Record<string, unknown>;
const zhCN = resources["zh-CN"].translation as unknown as Record<string, unknown>;

test("resolveLocale pins an explicit preference regardless of the OS locale", () => {
  expect(resolveLocale("en", ["zh-CN"])).toBe("en");
  expect(resolveLocale("zh-CN", ["en-US"])).toBe("zh-CN");
  expect(resolveLocale("en", [])).toBe("en");
  expect(resolveLocale("zh-CN", ["fr-FR"])).toBe("zh-CN");
});

test("resolveLocale follows the OS locale for the system preference", () => {
  expect(resolveLocale("system", ["zh-CN"])).toBe("zh-CN");
  expect(resolveLocale("system", ["zh-Hans-CN"])).toBe("zh-CN");
  expect(resolveLocale("system", ["ZH-TW"])).toBe("zh-CN");
  expect(resolveLocale("system", ["en-US"])).toBe("en");
  expect(resolveLocale("system", ["fr-FR"])).toBe("en");
  expect(resolveLocale("system", [])).toBe("en");
  expect(resolveLocale("system", [undefined, undefined])).toBe("en");
  expect(resolveLocale("system", ["  "])).toBe("en");
});

test("resolveLocale prefers Chinese when the display language and region disagree", () => {
  // English Windows with a zh-CN region: `app.getLocale()` says en-US while
  // `app.getSystemLocale()` says zh-CN.
  expect(resolveLocale("system", ["en-US", "zh-CN"])).toBe("zh-CN");
  // And the reverse order must not change the answer.
  expect(resolveLocale("system", ["zh-CN", "en-US"])).toBe("zh-CN");
  // Only when neither reports Chinese do we stay on English.
  expect(resolveLocale("system", ["en-US", "en-GB"])).toBe("en");
  expect(resolveLocale("system", ["en-US", undefined])).toBe("en");
});

test("locale guards accept only the supported vocabulary", () => {
  expect(localePreferences).toEqual(["system", "en", "zh-CN"]);
  expect(supportedLocales).toEqual(["en", "zh-CN"]);

  for (const preference of localePreferences) {
    expect(isLocalePreference(preference)).toBe(true);
  }
  expect(isLocalePreference("fr")).toBe(false);
  expect(isLocalePreference("")).toBe(false);
  expect(isLocalePreference(undefined)).toBe(false);
  expect(isLocalePreference(null)).toBe(false);

  expect(isSupportedLocale("en")).toBe(true);
  expect(isSupportedLocale("zh-CN")).toBe(true);
  expect(isSupportedLocale("system")).toBe(false);
});

test("zh-CN covers every English key, so no label silently falls back", () => {
  const enPaths = keyPaths(en).sort();

  for (const [locale, dictionary] of Object.entries(resources)) {
    const paths = keyPaths(dictionary.translation as unknown as Record<string, unknown>).sort();
    expect({ locale, missing: enPaths.filter((path) => !paths.includes(path)) }).toEqual({
      locale,
      missing: [],
    });
    expect({ locale, extra: paths.filter((path) => !enPaths.includes(path)) }).toEqual({
      locale,
      extra: [],
    });
  }

  expect(enPaths.length).toBeGreaterThan(0);
});

test("every shipped resource is a selectable locale with a label", () => {
  // The picker offers "system" plus the locales that have resources, and it
  // labels each one in its own words — so a resource without a label key or a
  // label key without a resource would both surface here. (The renderer's own
  // derived list is asserted end-to-end in the settings-language e2e spec.)
  const resourceLocales = Object.keys(resources);
  expect([...supportedLocales].sort()).toEqual([...resourceLocales].sort());
  expect(Object.keys(localeLabelKeys).sort()).toEqual([...resourceLocales].sort());

  for (const locale of supportedLocales) {
    const path = localeLabelKeys[locale].split(".");
    for (const dictionary of Object.values(resources)) {
      const value = path.reduce<unknown>(
        (current, segment) => (current as Record<string, unknown> | undefined)?.[segment],
        dictionary.translation as unknown as Record<string, unknown>,
      );
      expect(typeof value).toBe("string");
      expect(String(value).trim().length).toBeGreaterThan(0);
    }
  }
});

test("zh-CN defines no empty translations", () => {
  const empties = keyPaths(zhCN).filter((path) => {
    const value = path
      .split(".")
      .reduce<unknown>(
        (current, segment) => (current as Record<string, unknown> | undefined)?.[segment],
        zhCN,
      );
    return typeof value !== "string" || value.trim().length === 0;
  });

  expect(empties).toEqual([]);
});

test("interpolation placeholders match between languages", () => {
  const placeholders = (value: unknown): string[] =>
    Array.isArray(value) ? [] : typeof value === "string" ? (value.match(/{{\w+}}/g) ?? []) : [];

  const mismatches: string[] = [];
  for (const path of keyPaths(en)) {
    const read = (source: Record<string, unknown>) =>
      path
        .split(".")
        .reduce<unknown>(
          (current, segment) => (current as Record<string, unknown> | undefined)?.[segment],
          source,
        );
    const enValue = read(en);
    const zhValue = read(zhCN);
    if (typeof enValue !== "string" || typeof zhValue !== "string") {
      continue;
    }
    const enPlaceholders = JSON.stringify(placeholders(enValue).sort());
    const zhPlaceholders = JSON.stringify(placeholders(zhValue).sort());
    if (enPlaceholders !== zhPlaceholders) {
      mismatches.push(path);
    }
  }

  expect(mismatches).toEqual([]);
});

test("English values keep the exact copy the Playwright locators assert", () => {
  // A sample of strings asserted by name in the e2e suites. Changing one of
  // these without updating the specs breaks them, so pin them here.
  const expected: ReadonlyArray<readonly [string, string]> = [
    ["settings.nav.appearance", "Appearance"],
    ["settings.nav.general", "General"],
    ["settings.nav.providers", "Providers"],
    ["settings.nav.models", "Models"],
    ["settings.nav.notifications", "Notifications"],
    ["settings.section.general.title", "General"],
    ["settings.general.modelScopeTitle", "Model settings scope"],
    ["settings.general.skillCommandsTitle", "Enable skill slash commands"],
    ["settings.general.terminalShellTitle", "Shell of integrated terminal"],
    ["settings.language.title", "Language"],
    ["time.now", "now"],
    ["surface.skills", "Skills"],
    ["surface.extensions", "Extensions"],
  ];

  for (const [key, value] of expected) {
    const read = key
      .split(".")
      .reduce<unknown>(
        (current, segment) => (current as Record<string, unknown> | undefined)?.[segment],
        en,
      );
    expect(`${key}=${String(read)}`).toBe(`${key}=${value}`);
  }
});

test("leaf value counts stay in step between languages", () => {
  expect(leafValues(zhCN).length).toBe(leafValues(en).length);
});
