import { useEffect, useState } from "react";

const FIRST_DIGITS_DELAY_MIN_MS = 6_000;
const FIRST_DIGITS_DELAY_MAX_MS = 9_000;
const REPEAT_DIGITS_DELAY_MIN_MS = 10_000;
const REPEAT_DIGITS_DELAY_MAX_MS = 18_000;
const DIGITS_VISIBLE_MS = 900;

function randomBetween(min: number, max: number): number {
  return Math.round(min + Math.random() * (max - min));
}

/**
 * The agent's live status mark: a pi glyph with three orbiting dots. The orbit
 * is CSS-only; the occasional 3.14 is a short content swap, not a second motion
 * source. Reduced-motion users get the static glyph.
 */
export function AgentStatusIcon() {
  const [digits, setDigits] = useState(false);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let hideTimer: ReturnType<typeof setTimeout> | undefined;
    let nextTimer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    const schedule = (delay: number) => {
      nextTimer = setTimeout(() => {
        if (cancelled) return;
        setDigits(true);
        hideTimer = setTimeout(() => {
          if (cancelled) return;
          setDigits(false);
          schedule(randomBetween(REPEAT_DIGITS_DELAY_MIN_MS, REPEAT_DIGITS_DELAY_MAX_MS));
        }, DIGITS_VISIBLE_MS);
      }, delay);
    };
    schedule(randomBetween(FIRST_DIGITS_DELAY_MIN_MS, FIRST_DIGITS_DELAY_MAX_MS));
    return () => {
      cancelled = true;
      clearTimeout(nextTimer);
      clearTimeout(hideTimer);
    };
  }, []);

  return (
    <span
      aria-hidden="true"
      className={`agent-status-icon${digits ? " agent-status-icon--digits" : ""}`}
      data-testid="agent-status-icon"
    >
      <span className="agent-status-icon__orbit">
        <span className="agent-status-icon__orbit-digit">3</span>
        <span className="agent-status-icon__orbit-digit">1</span>
        <span className="agent-status-icon__orbit-digit">4</span>
      </span>
      <span className="agent-status-icon__glyph">
        <span className="agent-status-icon__pi">π</span>
        <span className="agent-status-icon__digit">3.14</span>
      </span>
    </span>
  );
}
