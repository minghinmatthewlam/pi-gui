import { useRunningLabel } from "./hooks/use-running-label";

/**
 * Isolated "Working for Ns" label. The one-second tick lives inside this
 * component, so a running session re-renders just the label instead of the whole
 * shell and the transcript it contains.
 */
export function RunningLabel({ startedAt }: { readonly startedAt: string | undefined }) {
  const label = useRunningLabel(startedAt);
  return <>{label}</>;
}
