/**
 * One explicit busy-phase model for a managed session. The desktop run has several
 * overlapping flags; deriving the phase in one place keeps "is this session busy?"
 * (queue starts, deferred reloads, archive guards) from drifting as flags are added.
 */
export type RunPhase = "idle" | "prompt-starting" | "running" | "compacting" | "extension-command";

export interface RunPhaseInput {
  readonly runningRunId?: string | undefined;
  readonly promptStarting?: boolean | undefined;
  readonly streaming?: boolean | undefined;
  readonly compacting?: boolean | undefined;
  readonly extensionCommandsRunning?: number | undefined;
}

/** Most specific phase wins; every non-idle phase blocks a queued start. */
export function deriveRunPhase(input: RunPhaseInput): RunPhase {
  if ((input.extensionCommandsRunning ?? 0) > 0) return "extension-command";
  if (input.compacting === true) return "compacting";
  if (input.promptStarting === true) return "prompt-starting";
  if (input.runningRunId !== undefined || input.streaming === true) return "running";
  return "idle";
}

export function isBusyPhase(phase: RunPhase): boolean {
  return phase !== "idle";
}
