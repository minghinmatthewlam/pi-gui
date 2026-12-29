/**
 * Explicit lifecycle for one managed run. Fine-grained flags still describe
 * prompt/queue bookkeeping, but start, Stop, settle and failure now have one
 * transition table instead of being inferred from several booleans.
 */
export type RunState = "idle" | "starting" | "running" | "stopping" | "settling" | "failed";

export type RunEvent =
  | "start"
  | "prompt-started"
  | "stop-requested"
  | "stop-confirmed"
  | "stop-failed"
  | "settle"
  | "fail";

const TRANSITIONS: Record<RunState, Partial<Record<RunEvent, RunState>>> = {
  idle: { start: "starting", fail: "failed" },
  starting: { "prompt-started": "running", "stop-requested": "stopping", fail: "failed" },
  running: { "stop-requested": "stopping", settle: "idle", fail: "failed" },
  stopping: { "stop-confirmed": "settling", "stop-failed": "running", fail: "failed" },
  settling: { settle: "idle", fail: "failed" },
  failed: { start: "starting" },
};

/** Unknown events leave the state unchanged; repeated Stop/settle events are idempotent. */
export function transitionRunState(state: RunState | undefined, event: RunEvent): RunState {
  const current = state ?? "idle";
  return TRANSITIONS[current][event] ?? current;
}

export function isRunActive(state: RunState | undefined): boolean {
  const current = state ?? "idle";
  return current !== "idle" && current !== "failed";
}
