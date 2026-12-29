import { useEffect, useState } from "react";

/**
 * Elapsed time for an in-flight status (e.g. a working indicator), derived from
 * the real `startedAt` timestamp. Returns undefined until a start time exists;
 * the surrounding component renders its own status label.
 */
export function useRunningLabel(startedAt: string | undefined): string | undefined {
  const [elapsed, setElapsed] = useState(() => formatElapsed(startedAt));

  useEffect(() => {
    setElapsed(formatElapsed(startedAt));
    if (!startedAt) {
      return;
    }
    const timer = window.setInterval(() => {
      setElapsed(formatElapsed(startedAt));
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  return elapsed;
}

function formatElapsed(startedAt: string | undefined): string | undefined {
  if (!startedAt) {
    return undefined;
  }
  const startedMs = Date.parse(startedAt);
  if (Number.isNaN(startedMs)) {
    return undefined;
  }
  const diffMs = Math.max(0, Date.now() - startedMs);
  const seconds = Math.floor(diffMs / 1000);
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  return remainingSeconds === 0 ? `${minutes}m` : `${minutes}m ${remainingSeconds}s`;
}
