import { useEffect, useState } from "react";

/** Keep a closing pane mounted for the matching 180ms CSS transition. */
export function usePanePresence(open: boolean): boolean {
  const [retained, setRetained] = useState(open);
  useEffect(() => {
    if (open) {
      setRetained(true);
      return;
    }
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setRetained(false);
      return;
    }
    const timer = window.setTimeout(() => setRetained(false), 180);
    return () => window.clearTimeout(timer);
  }, [open]);
  return open || retained;
}
