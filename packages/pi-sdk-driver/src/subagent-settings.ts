import type { SubagentSettings } from "@pi-gui/session-driver";

export interface SubagentParentContext {
  readonly model?: { readonly provider: string; readonly modelId: string };
  readonly thinkingLevel?: string;
}

export interface ResolvedSubagentOptions {
  readonly model?: { readonly provider: string; readonly modelId: string };
  readonly thinkingLevel?: string;
}

/**
 * Resolves configured subagent model and effort against the parent session.
 * `default` keeps Pi's default model/thinking; `inherit` copies the parent;
 * `model` and explicit effort levels apply as configured.
 */
export function resolveSubagentTarget(
  settings: SubagentSettings,
  parent: SubagentParentContext = {},
): ResolvedSubagentOptions {
  let model: { readonly provider: string; readonly modelId: string } | undefined;
  if (settings.modelMode === "inherit") {
    model = parent.model;
  } else if (settings.modelMode === "model") {
    const provider = settings.provider?.trim();
    const modelId = settings.modelId?.trim();
    if (provider && modelId) model = { provider, modelId };
  }
  let thinkingLevel: string | undefined;
  if (settings.effort === "inherit") thinkingLevel = parent.thinkingLevel;
  else if (settings.effort !== "default") thinkingLevel = settings.effort;
  return {
    ...(model ? { model } : {}),
    ...(thinkingLevel ? { thinkingLevel } : {}),
  };
}

export function clampSubagentMaxParallel(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 1;
  return Math.min(8, Math.max(1, Math.floor(value)));
}
