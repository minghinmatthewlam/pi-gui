import type { AssistantResponseDetails } from "@pi-gui/session-driver";

export function responseDetails(response: AssistantResponseDetails | undefined): string {
  if (!response) return "";
  const duration = response.durationMs;
  return [
    duration !== undefined ? `Worked for ${(duration / 1000).toFixed(1)} s` : undefined,
    response.input !== undefined ? `${response.input.toLocaleString()} input` : undefined,
    response.output !== undefined ? `${response.output.toLocaleString()} output` : undefined,
    response.output !== undefined && duration !== undefined && duration > 0
      ? `${((response.output * 1000) / duration).toFixed(1)} tok/s avg`
      : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
}
