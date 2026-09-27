import type { RuntimeExtensionRecord } from "@pi-gui/session-driver/runtime-types";

/**
 * Minimal translate signature so this shared module works with both the
 * renderer's `useTranslation()` result and the main-process `mainT`.
 */
export type ExtensionDisplayTranslate = (key: string) => string;

export function extensionSourceSummary(
  extension: RuntimeExtensionRecord,
  translate: ExtensionDisplayTranslate,
): string {
  return `${extensionScopeLabel(extension, translate)} · ${extension.sourceInfo.origin}`;
}

export function extensionScopeLabel(
  extension: RuntimeExtensionRecord,
  translate: ExtensionDisplayTranslate,
): string {
  if (extension.sourceInfo.source === "builtin" && extension.sourceInfo.origin === "top-level") {
    return translate("extensions.builtIn");
  }
  switch (extension.sourceInfo.scope) {
    case "project":
      return translate("extensions.scopeProject");
    case "user":
      return translate("extensions.scopeUser");
    default:
      // Unknown scopes stay as-is rather than rendering a missing-key string.
      return extension.sourceInfo.scope;
  }
}
