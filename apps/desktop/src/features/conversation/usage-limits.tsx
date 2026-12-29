import { useTranslation } from "../../i18n";
import { useId, useState } from "react";
import type { SessionUsageSnapshot } from "@pi-gui/session-driver";
import {
  formatDuration,
  formatPercent,
  formatShortReset,
  usageLimitCards,
  useNow,
} from "./usage-format";

interface UsageLimitsProps {
  readonly usage: SessionUsageSnapshot | undefined;
  /** A local model has no plan to deplete. */
  readonly local: boolean;
}

/**
 * Remaining plan usage beside the context ring: a pill per provider window, and a
 * card with the full picture on hover or focus. Hidden until a provider reports limits.
 */
export function UsageLimits({ usage, local }: UsageLimitsProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const cards = usageLimitCards(local ? undefined : usage);
  // The pills show whole hours, so a slow clock is enough to keep them honest.
  const now = useNow(cards.length > 0, 60_000);
  if (cards.length === 0) return null;

  return (
    <div
      className="usage-limits"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      {cards.map((card) => {
        const resetsIn = card.resetsAt ? Date.parse(card.resetsAt) - now : undefined;
        return (
          <button
            key={card.key}
            type="button"
            className="usage-limits__pill"
            aria-label={`${card.label} limit: ${formatPercent(card.remaining)} left`}
            aria-describedby={open ? panelId : undefined}
            onFocus={() => setOpen(true)}
            onBlur={() => setOpen(false)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setOpen(false);
            }}
          >
            <span className="usage-limits__track" aria-hidden="true">
              <span
                className="usage-limits__fill"
                data-tone={card.tone}
                style={{ width: `${card.remaining}%` }}
              />
            </span>
            <span className="usage-limits__text">
              {formatPercent(card.remaining)}
              {resetsIn !== undefined ? ` · ${formatShortReset(resetsIn)}` : ""}
            </span>
          </button>
        );
      })}
      {open ? (
        <div className="context-meter__card usage-limits__panel" id={panelId} role="tooltip">
          <h3 className="usage-limits__title">{t("shell.remaining.usage")}</h3>
          <div className="usage-limits__cards">
            {cards.map((card) => {
              const resetsIn = card.resetsAt ? Date.parse(card.resetsAt) - now : undefined;
              return (
                <div className="usage-limits__card" key={card.key}>
                  <span className="usage-limits__card-label">{card.label}</span>
                  <span className="usage-limits__card-value">
                    {formatPercent(card.remaining)}
                    {resetsIn !== undefined ? (
                      <span className="usage-limits__card-meta">
                        {" "}
                        · {resetsIn > 0 ? `resets in ${formatDuration(resetsIn)}` : "resets soon"}
                      </span>
                    ) : null}
                  </span>
                  <span className="usage-limits__bar" aria-hidden="true">
                    <span
                      className="usage-limits__fill"
                      data-tone={card.tone}
                      style={{ width: `${card.remaining}%` }}
                    />
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
