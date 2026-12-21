import { useCallback, useEffect, useState } from "react";
import { loadTranscriptWide, saveTranscriptWide } from "./transcript-width-store";

/**
 * Reading-width toggle for the transcript.
 *
 * The wide class lands on `<html>` (like the background image's translucent class)
 * so the shell markup itself does not have to carry feature state; the CSS scopes
 * every widened column under `html.has-wide-transcript`.
 */
export function useTranscriptWidth(): {
  readonly wide: boolean;
  readonly toggle: () => void;
} {
  const [wide, setWide] = useState(loadTranscriptWide);

  useEffect(() => {
    document.documentElement.classList.toggle("has-wide-transcript", wide);
  }, [wide]);

  const toggle = useCallback(() => {
    setWide((current) => {
      const next = !current;
      saveTranscriptWide(next);
      return next;
    });
  }, []);

  return { wide, toggle };
}
