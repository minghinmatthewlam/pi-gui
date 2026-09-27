import type { TFunction } from "i18next";
import type { TranscriptLabelPart } from "./timeline-types";

/**
 * Renders a store-produced timeline label.
 *
 * The store ships `labelParts` (dictionary key + values) rather than translated
 * text, because a row created under one language must still read correctly after
 * the user switches languages — and some of these rows are persisted in
 * `ui-state.json`. `label` is the canonical English fallback, used for rows
 * written before `labelParts` existed and for text that has no key (upstream tool
 * names, error messages, host UI titles).
 */
export function resolveTranscriptLabel(
  label: string,
  labelParts: readonly TranscriptLabelPart[] | undefined,
  t: TFunction,
): string {
  if (!labelParts || labelParts.length === 0) {
    return label;
  }

  return labelParts
    .map((part) => t(part.key, part.params as Record<string, unknown> | undefined))
    .join(t("common.listSeparator"));
}
