import type { ExtensionAPI, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";

type ThinkingLevel = Parameters<ExtensionAPI["setThinkingLevel"]>[0];

const THINKING_ORDER = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
type OrderedLevel = (typeof THINKING_ORDER)[number];

/** Model capabilities come from pi's supported-level calculation; unknown models keep "off". */
export function adaptiveThinkingLevels(model: unknown): ThinkingLevel[] {
  try {
    const supported = new Set<string>(
      getSupportedThinkingLevels(model as Parameters<typeof getSupportedThinkingLevels>[0]),
    );
    return THINKING_ORDER.filter((level) => supported.has(level)) as ThinkingLevel[];
  } catch {
    return [] as ThinkingLevel[];
  }
}

function indexOf(level: ThinkingLevel): number {
  return THINKING_ORDER.indexOf(level as OrderedLevel);
}

function clampLevel(level: ThinkingLevel, levels: readonly ThinkingLevel[]): ThinkingLevel {
  if (levels.includes(level)) return level;
  const requested = indexOf(level);
  if (requested < 0) return levels[0] ?? ("off" as ThinkingLevel);
  for (let index = requested; index < THINKING_ORDER.length; index += 1) {
    const candidate = THINKING_ORDER[index]! as ThinkingLevel;
    if (levels.includes(candidate)) return candidate;
  }
  for (let index = requested - 1; index >= 0; index -= 1) {
    const candidate = THINKING_ORDER[index]! as ThinkingLevel;
    if (levels.includes(candidate)) return candidate;
  }
  return levels[0] ?? ("off" as ThinkingLevel);
}

/** Routine work starts one supported step below the user's ceiling, capped at medium. */
export function routineThinkingLevel(
  ceiling: ThinkingLevel,
  levels: readonly ThinkingLevel[],
): ThinkingLevel {
  const capped = clampLevel(ceiling, levels);
  const cappedIndex = indexOf(capped);
  const lowIndex = indexOf("low" as ThinkingLevel);
  const mediumIndex = indexOf("medium" as ThinkingLevel);
  if (cappedIndex <= lowIndex) return capped;
  const targetIndex = Math.max(lowIndex, Math.min(cappedIndex - 1, mediumIndex));
  for (let index = targetIndex; index >= 0; index -= 1) {
    const candidate = THINKING_ORDER[index]! as ThinkingLevel;
    if (levels.includes(candidate)) return candidate;
  }
  return capped;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** A codemode script can complete while nested tool calls failed or were cancelled. */
function nestedFailure(event: unknown): boolean {
  const result = object(event);
  if (result?.toolName !== "codemode") return false;
  const details = object(result.details);
  const legacy = object(result.nestedCalls) ?? object(details?.nestedCalls);
  const calls = Array.isArray(details?.calls)
    ? details.calls
    : Array.isArray(legacy?.calls)
      ? legacy.calls
      : [];
  return calls.some((value) => {
    const call = object(value);
    return call?.status === "error" || call?.status === "cancelled";
  });
}

/** Escalate at most one supported step per failure and never above the user's ceiling. */
export function nextHigherThinkingLevel(
  current: ThinkingLevel,
  ceiling: ThinkingLevel,
  levels: readonly ThinkingLevel[],
): ThinkingLevel {
  const currentClamped = clampLevel(current, levels);
  const capped = clampLevel(ceiling, levels);
  const currentIndex = indexOf(currentClamped);
  const capIndex = indexOf(capped);
  if (currentIndex >= capIndex) return capped;
  for (let index = currentIndex + 1; index <= capIndex; index += 1) {
    const candidate = THINKING_ORDER[index]! as ThinkingLevel;
    if (levels.includes(candidate)) return candidate;
  }
  return capped;
}

/**
 * General opt-in extension (`adaptive-thinking`, off by default). It never changes the
 * model or tool set; it only lowers routine work from the user's ceiling and raises one
 * supported step after a failed tool result. A new user turn resets to routine.
 */
export const adaptiveThinkingExtension: ExtensionFactory = (pi) => {
  let ceiling: ThinkingLevel | undefined;
  let pendingInternal: ThinkingLevel | undefined;
  let adaptiveApplied = false;

  const apply = (level: ThinkingLevel): void => {
    if (pi.getThinkingLevel() === level) return;
    pendingInternal = level;
    try {
      pi.setThinkingLevel(level);
    } catch {
      pendingInternal = undefined;
    }
  };

  pi.on("session_start", () => {
    ceiling = undefined;
    pendingInternal = undefined;
    adaptiveApplied = false;
  });

  pi.on("thinking_level_select", (event) => {
    if (pendingInternal === event.level) {
      pendingInternal = undefined;
      return;
    }
    ceiling = event.level;
  });

  pi.on("before_agent_start", (event, ctx) => {
    const enabled = pi.getFlag("adaptive-thinking") === true;
    if (!enabled) {
      if (adaptiveApplied && ceiling !== undefined && ctx.model) {
        const levels = adaptiveThinkingLevels(ctx.model);
        if (levels.length > 0) apply(clampLevel(ceiling, levels));
        adaptiveApplied = false;
        ceiling = undefined;
      }
      return;
    }
    if (!ctx.model || event.messageType !== "user") return;
    const levels = adaptiveThinkingLevels(ctx.model);
    if (levels.length <= 1) return;
    const current = pi.getThinkingLevel();
    ceiling = clampLevel(ceiling ?? current, levels);
    apply(routineThinkingLevel(ceiling, levels));
    adaptiveApplied = true;
  });

  pi.on("tool_result", (event, ctx) => {
    if (
      pi.getFlag("adaptive-thinking") !== true ||
      !ctx.model ||
      (!event.isError && !nestedFailure(event))
    )
      return;
    const levels = adaptiveThinkingLevels(ctx.model);
    if (levels.length <= 1) return;
    const current = clampLevel(pi.getThinkingLevel(), levels);
    const cap = clampLevel(ceiling ?? current, levels);
    const next = nextHigherThinkingLevel(current, cap, levels);
    if (next !== current) {
      apply(next);
      adaptiveApplied = true;
    }
  });
};
