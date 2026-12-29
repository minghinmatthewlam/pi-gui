import {
  actionSignature,
  regionChange,
  significantAction,
  targetIsCurrent,
  verifyComputerExpectation,
  visualChange,
  type ComputerExpectation,
  type ComputerRegion,
} from "./computer-use-observation";
import { setTimeout as delay } from "node:timers/promises";

export interface ComputerTarget {
  readonly id: string;
  readonly title: string;
  readonly kind: "pigui" | "paint" | "browser" | "application";
  readonly identity: string;
  readonly app?: string;
  readonly minimized?: boolean;
}
export interface ComputerWatchOptions {
  /** change: wait for the frame to differ; liveness: sample several frames and report change. */
  readonly mode?: "change" | "liveness";
  readonly region?: ComputerRegion;
  readonly threshold?: number;
  readonly timeoutMs?: number;
  readonly samples?: number;
}
export interface ComputerWatchResult {
  readonly changed: boolean;
  readonly ratio: number;
  readonly samples: number;
  readonly distinct: number;
  readonly alive: boolean;
  readonly geometryStable: boolean;
  readonly waitedMs: number;
}
export interface ComputerCrop {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface ComputerObservation {
  readonly target: ComputerTarget;
  readonly geometry: string;
  /** Coordinate space of the current image/frame (cropped and scaled when requested). */
  readonly width: number;
  readonly height: number;
  /** Full-window frame dimensions that crop coordinates refer to (defaults to width/height). */
  readonly fullWidth?: number;
  readonly fullHeight?: number;
  /** Visible region in full-window frame coordinates; omitted for an uncropped frame. */
  readonly crop?: ComputerCrop;
  readonly maxEdge?: number;
  readonly image: string;
  readonly elements: readonly unknown[];
  readonly visual?: string;
  readonly settled?: boolean;
  readonly imageIncluded?: boolean;
  /** Observation before the last action; lets the tool result carry a compact element delta. */
  readonly previous?: ComputerObservation;
}
export interface ComputerFrame extends ComputerObservation {
  readonly id: string;
}
export interface ComputerCaptureOptions {
  /** Attach a screenshot. Default false: text-only observations use compact elements. */
  readonly includeImage?: boolean;
  /** Visible region in the current frame coordinates. */
  readonly crop?: ComputerCrop;
  /** Longest edge of the returned image, 64..2048 (default 768). */
  readonly maxEdge?: number;
}
export interface ComputerInspectOptions {
  readonly crop?: ComputerCrop;
  readonly maxEdge?: number;
}
const CROP_MIN = 1;
const MAX_EDGE_MIN = 64;
const MAX_EDGE_MAX = 2048;
function validateCrop(crop: ComputerCrop, width: number, height: number): void {
  if (
    !crop ||
    ![crop.x, crop.y, crop.width, crop.height].every(
      (n) => typeof n === "number" && Number.isFinite(n),
    ) ||
    crop.x < 0 ||
    crop.y < 0 ||
    crop.width < CROP_MIN ||
    crop.height < CROP_MIN ||
    crop.x + crop.width > width + 0.001 ||
    crop.y + crop.height > height + 0.001
  )
    throw new Error("Crop must be a positive rectangle inside the current frame.");
}
export interface ComputerAction {
  readonly action: "click" | "drag" | "type" | "key" | "scroll";
  readonly frame: string;
  /** background: window messages/UIA, no focus or pointer. system: explicit real input. */
  readonly input_mode?: "background" | "system";
  readonly x?: number;
  readonly y?: number;
  readonly points?: readonly { readonly x: number; readonly y: number }[];
  readonly text?: string;
  readonly key?: string;
  readonly delta?: number;
}
export type ComputerBatchStepAction = Omit<ComputerAction, "input_mode"> & {
  readonly input_mode?: "background" | "system";
};
export interface ComputerBatchAction {
  readonly action: "batch";
  readonly frame: string;
  readonly input_mode?: "background" | "system";
  /** 1–8 sequential input steps executed in one tool call; one provider round-trip. */
  readonly steps: readonly ComputerBatchStepAction[];
}
export interface ComputerWaitCondition {
  readonly label: string;
  readonly role?: string;
  readonly absent?: boolean;
  readonly timeoutMs?: number;
}
export interface ComputerUseBackend {
  list(owner: string, query?: string, targetId?: string): Promise<readonly ComputerTarget[]>;
  prepare?(target: ComputerTarget, action?: ComputerAction): Promise<void>;
  inspect(
    target: ComputerTarget,
    signal?: AbortSignal,
    includeImage?: boolean,
    options?: ComputerInspectOptions,
  ): Promise<ComputerObservation>;
  sample?(target: ComputerTarget, signal: AbortSignal): Promise<ComputerObservation>;
  /** Accessibility elements only, no capture and no image. */
  elements?(target: ComputerTarget, signal: AbortSignal): Promise<readonly unknown[]>;
  /** Activates an element through its UI Automation pattern instead of coordinates. */
  invoke?(
    target: ComputerTarget,
    request: { label: string; role?: string },
    signal: AbortSignal,
  ): Promise<{ invoked: string; label: string }>;
  /** Waits until a labelled element appears (or disappears); no screenshot and no input. */
  waitFor?(
    target: ComputerTarget,
    condition: ComputerWaitCondition,
    signal: AbortSignal,
  ): Promise<{ found: boolean; count: number; element?: unknown; waitedMs: number }>;
  perform(
    target: ComputerTarget,
    action: ComputerAction,
    frame: ComputerFrame,
    signal: AbortSignal,
  ): Promise<void>;
  show(target: ComputerTarget, observation: ComputerObservation): Promise<void>;
  hide(): void;
  waitUntilReady?(
    target: ComputerTarget,
    signal: AbortSignal,
    action?: ComputerAction,
    frame?: ComputerFrame,
  ): Promise<void>;
}
export class ComputerUsePausedError extends Error {}
interface Lease {
  owner: string;
  target: ComputerTarget;
  abort: AbortController;
  frame?: ComputerFrame;
  unlink?: () => void;
}
interface RunBudget {
  actions: number;
  remaining: number;
  since?: number;
  timer?: ReturnType<typeof setTimeout>;
  abortRun?: () => void;
  history: string[];
  verification?: { success: boolean; check: string };
  expected?: ComputerExpectation;
}
export interface ComputerUsePhaseTrace {
  /** Epoch ms when the trace completed. */
  at: number;
  action: string;
  totalMs: number;
  inspectMs: number;
  inputMs: number;
  stabilizeMs: number;
  captureMs: number;
  settleSamples?: number;
  settled?: boolean;
  error?: string;
}
export interface ComputerUseLimits {
  maxActions?: number;
  activeMs?: number;
  now?: () => number;
  /** Optional phase-timing sink (used by latency investigations and tests). */
  onPhase?: (trace: ComputerUsePhaseTrace) => void;
}
class StaleComputerTargetError extends Error {}
export class ComputerUsePermissionError extends Error {}

/** Global input ownership; independent of Electron and model/provider implementations. */
export class ComputerUseController {
  private lease?: Lease;
  private busy = false;
  private sequence = 0;
  private readonly stopped = new Map<string, string>();
  private readonly budgets = new Map<string, RunBudget>();
  constructor(
    private readonly backend: ComputerUseBackend,
    private readonly limits: ComputerUseLimits = {},
  ) {}
  private emitTrace(trace: ComputerUsePhaseTrace): void {
    if (this.limits.onPhase) {
      this.limits.onPhase(trace);
      return;
    }
    if (process.env.PI_GUI_COMPUTER_USE_TIMING === "1")
      console.info(`[computer-use timing] ${JSON.stringify({ kind: "phases", ...trace })}`);
  }
  private traceStart(): number {
    return performance.now();
  }
  private traceTotal(started: number): number {
    return Math.round((performance.now() - started) * 10) / 10;
  }
  get owner(): string | undefined {
    return this.lease?.owner;
  }
  /** The window a confirmation is about; lets the dialog name its kind and title. */
  get target(): ComputerTarget | undefined {
    return this.lease?.target;
  }
  beginRun(owner: string, abortRun?: () => void): void {
    const old = this.budgets.get(owner);
    if (old?.timer) clearTimeout(old.timer);
    this.stopped.delete(owner);
    this.budgets.set(owner, {
      actions: 0,
      remaining: this.limits.activeMs ?? 600_000,
      history: [],
      abortRun,
    });
  }
  endRun(owner: string): void {
    this.stop("agent-ended", owner);
    this.budgets.delete(owner);
    this.stopped.delete(owner);
  }
  private budget(owner: string): RunBudget {
    if (!this.budgets.has(owner)) this.beginRun(owner);
    return this.budgets.get(owner)!;
  }
  setPaused(owner: string, paused: boolean): void {
    const budget = this.budgets.get(owner);
    if (!budget) return;
    const now = (this.limits.now ?? Date.now)();
    if (budget.timer) clearTimeout(budget.timer);
    budget.timer = undefined;
    if (budget.since !== undefined) budget.remaining -= Math.max(0, now - budget.since);
    budget.since = undefined;
    if (!paused && this.lease?.owner === owner) {
      budget.since = now;
      budget.timer = setTimeout(
        () => this.exhaust(owner, "Computer Use active time budget exhausted."),
        Math.max(0, budget.remaining),
      );
      budget.timer.unref?.();
    }
  }
  private exhaust(owner: string, reason: string): void {
    const budget = this.budgets.get(owner);
    this.stop(reason, owner);
    budget?.abortRun?.();
  }
  verification(owner: string): { success: boolean; check: string } | undefined {
    return this.budgets.get(owner)?.verification;
  }
  list(owner: string, query?: string): Promise<readonly ComputerTarget[]> {
    return this.backend.list(owner, query);
  }

  stop(reason: string, owner?: string): void {
    const lease = this.lease;
    if (!lease || (owner !== undefined && owner !== lease.owner)) return;
    this.setPaused(lease.owner, true);
    this.lease = undefined;
    if (reason !== "released" && reason !== "finished") this.stopped.set(lease.owner, reason);
    lease.abort.abort(reason);
    lease.unlink?.();
    this.backend.hide();
  }

  private current(owner: string): Lease {
    if (!this.lease || this.lease.owner !== owner || this.lease.abort.signal.aborted)
      throw new Error(
        `Computer Use is stopped or this session does not own the selected window.${this.stopped.has(owner) ? ` Reason: ${this.stopped.get(owner)}` : ""}`,
      );
    return this.lease;
  }

  async start(
    owner: string,
    targetId: string,
    approve: (target: ComputerTarget) => Promise<boolean>,
    signal?: AbortSignal,
    capture?: ComputerCaptureOptions,
  ): Promise<ComputerFrame> {
    if (this.stopped.has(owner) || signal?.aborted)
      throw new Error("Computer Use was stopped. Wait for a new user turn.");
    if (this.busy || this.lease)
      throw new Error(
        this.lease
          ? `Another Computer Use operation owns input (window "${this.lease.target.title}" is selected). Call observe/elements for it, or release it before start.`
          : "Another Computer Use operation owns input. Finish it first.",
      );
    this.busy = true;
    try {
      const target = (await this.backend.list(owner, undefined, targetId)).find(
        (entry) => entry.id === targetId,
      );
      if (!target) throw new Error("Selected window is unavailable or not allowed.");
      if (signal?.aborted) throw new Error("Computer Use was stopped.");
      this.budget(owner);
      const lease: Lease = { owner, target, abort: new AbortController() };
      this.lease = lease;
      const onAbort = () => this.stop("abort", owner);
      signal?.addEventListener("abort", onAbort, { once: true });
      lease.unlink = () => signal?.removeEventListener("abort", onAbort);
      if (!(await approve(target)))
        throw new Error("Window access declined. Do not retry without a new user request.");
      this.current(owner);
      // Background input operates the window directly; no focus/restore until explicit system mode.
      this.setPaused(owner, false);
      const frame = await this.capture(lease, capture);
      await this.backend.show(target, frame);
      this.current(owner);
      return frame;
    } catch (error) {
      this.stop("start-failed", owner);
      this.backend.hide();
      throw error;
    } finally {
      this.busy = false;
    }
  }

  private async capture(
    lease: Lease,
    capture?: ComputerCaptureOptions,
    rawCrop = false,
    timings?: { inspectMs: number; stabilizeMs: number; samples: number; settled: boolean },
  ): Promise<ComputerFrame> {
    let settled = true;
    if (this.backend.sample) {
      const settleStarted = performance.now();
      let before = await this.backend.sample(lease.target, lease.abort.signal);
      const deadline = performance.now() + 2000;
      let stable = 0;
      settled = false;
      let samples = 0;
      for (let i = 0; i < 12 && performance.now() < deadline; i++) {
        await delay(80, undefined, { signal: lease.abort.signal });
        this.current(lease.owner);
        const next = await this.backend.sample(lease.target, lease.abort.signal);
        samples++;
        stable =
          next.geometry === before.geometry &&
          visualChange(next.visual ?? next.image, before.visual ?? before.image) <= 0.08
            ? stable + 1
            : 0;
        if (stable >= 2) {
          settled = true;
          break;
        }
        before = next;
      }
      if (timings) {
        timings.stabilizeMs = Math.round((performance.now() - settleStarted) * 10) / 10;
        timings.samples = samples;
        timings.settled = settled;
      }
    }
    const includeImage = capture?.includeImage === true;
    if (capture?.maxEdge !== undefined) {
      if (
        !Number.isInteger(capture.maxEdge) ||
        capture.maxEdge < MAX_EDGE_MIN ||
        capture.maxEdge > MAX_EDGE_MAX
      )
        throw new Error(`max_edge must be an integer from ${MAX_EDGE_MIN} to ${MAX_EDGE_MAX}.`);
    }
    let crop = capture?.crop;
    if (crop) {
      const previous = lease.frame;
      if (previous && !rawCrop) {
        // Tool crop coordinates are relative to the frame the model currently sees.
        const fullW = previous.fullWidth ?? previous.width;
        const fullH = previous.fullHeight ?? previous.height;
        validateCrop(crop, previous.width, previous.height);
        const region = previous.crop ?? { x: 0, y: 0, width: fullW, height: fullH };
        const sx = region.width / previous.width;
        const sy = region.height / previous.height;
        crop = {
          x: region.x + crop.x * sx,
          y: region.y + crop.y * sy,
          width: crop.width * sx,
          height: crop.height * sy,
        };
      } else if (!previous) {
        validateCrop(crop, 4096, 4096);
      }
      validateCrop(crop, 4096, 4096);
    }
    const inspectStarted = performance.now();
    const observation = await this.backend.inspect(lease.target, lease.abort.signal, includeImage, {
      ...(crop ? { crop } : {}),
      ...(capture?.maxEdge !== undefined ? { maxEdge: capture.maxEdge } : {}),
    });
    if (timings) timings.inspectMs = Math.round((performance.now() - inspectStarted) * 10) / 10;
    this.current(lease.owner);
    if (observation.target.identity !== lease.target.identity)
      throw new Error("Window identity changed; Computer Use must stop.");
    if (
      !Number.isFinite(observation.width) ||
      observation.width < 1 ||
      observation.width > 4096 ||
      !Number.isFinite(observation.height) ||
      observation.height < 1 ||
      observation.height > 4096
    )
      throw new Error("Invalid window image dimensions.");
    const fullWidth = observation.fullWidth ?? observation.width;
    const fullHeight = observation.fullHeight ?? observation.height;
    if (
      !Number.isFinite(fullWidth) ||
      fullWidth < 1 ||
      fullWidth > 4096 ||
      !Number.isFinite(fullHeight) ||
      fullHeight < 1 ||
      fullHeight > 4096
    )
      throw new Error("Invalid full window frame dimensions.");
    if (observation.crop) validateCrop(observation.crop, fullWidth, fullHeight);
    const frame = {
      ...observation,
      fullWidth,
      fullHeight,
      maxEdge: capture?.maxEdge ?? observation.maxEdge ?? 768,
      imageIncluded: includeImage,
      settled,
      id: String(++this.sequence),
    };
    lease.frame = frame;
    return frame;
  }

  async observe(owner: string, capture?: ComputerCaptureOptions): Promise<ComputerFrame> {
    if (this.busy) throw new Error("Computer Use operation is still pending.");
    const lease = this.current(owner);
    const started = this.traceStart();
    const timings = { inspectMs: 0, stabilizeMs: 0, samples: 0, settled: true };
    this.busy = true;
    try {
      await this.backend.waitUntilReady?.(lease.target, lease.abort.signal);
      this.current(owner);
      const frame = await this.capture(lease, capture, false, timings);
      this.emitTrace({
        at: Date.now(),
        action: "observe",
        totalMs: this.traceTotal(started),
        inspectMs: 0,
        inputMs: 0,
        stabilizeMs: timings.stabilizeMs,
        captureMs: timings.inspectMs,
        settleSamples: timings.samples,
        settled: timings.settled,
      });
      return frame;
    } catch (error) {
      if (!(error instanceof ComputerUsePausedError)) this.stop("observation-failed", owner);
      this.emitTrace({
        at: Date.now(),
        action: "observe",
        totalMs: this.traceTotal(started),
        inspectMs: 0,
        inputMs: 0,
        stabilizeMs: timings.stabilizeMs,
        captureMs: timings.inspectMs,
        settleSamples: timings.samples,
        settled: timings.settled,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    } finally {
      this.busy = false;
    }
  }

  /** Elements only: lets a text-only model read a window without touching it. */
  async elements(owner: string): Promise<readonly unknown[]> {
    const lease = this.current(owner);
    if (!this.backend.elements) throw new Error("Window element listing is unavailable.");
    return await this.backend.elements(lease.target, lease.abort.signal);
  }

  /** Pattern activation counts as an input action and invalidates the frame like a click. */
  async invoke(
    owner: string,
    request: { label: string; role?: string },
  ): Promise<{ invoked: string; label: string }> {
    const lease = this.current(owner);
    if (!this.backend.invoke) throw new Error("Element invocation is unavailable.");
    const budget = this.budget(owner);
    if (budget.actions >= (this.limits.maxActions ?? 120) || budget.remaining <= 0) {
      const reason = "Computer Use action/time budget exhausted.";
      this.exhaust(owner, reason);
      throw new Error(reason);
    }
    budget.actions += 1;
    const result = await this.backend.invoke(lease.target, request, lease.abort.signal);
    this.current(owner);
    lease.frame = undefined;
    return result;
  }

  /** Waits on an element condition; does not consume input budget or a frame. */
  async waitFor(
    owner: string,
    condition: ComputerWaitCondition,
  ): Promise<{ found: boolean; count: number; element?: unknown; waitedMs: number }> {
    const lease = this.current(owner);
    if (!this.backend.waitFor) throw new Error("Element waiting is unavailable.");
    return await this.backend.waitFor(lease.target, condition, lease.abort.signal);
  }

  /**
   * Frame watching for canvas targets: a game has no DOM or accessibility tree, so the
   * only honest signals are "input changed the play field" and "the window still draws".
   * Text-only models get numbers, not images.
   */
  async watch(owner: string, options: ComputerWatchOptions = {}): Promise<ComputerWatchResult> {
    const lease = this.current(owner);
    const mode = options.mode ?? "change";
    const timeoutMs = Math.min(10_000, Math.max(200, options.timeoutMs ?? 4000));
    const threshold = Math.min(1, Math.max(0.001, options.threshold ?? 0.02));
    const frameTarget = options.samples ?? (mode === "liveness" ? 4 : 0);
    const started = performance.now();
    const sample = async (): Promise<ComputerObservation | undefined> => {
      try {
        const target = this.current(owner).target;
        return this.backend.sample
          ? await this.backend.sample(target, lease.abort.signal)
          : await this.backend.inspect(target, lease.abort.signal, false);
      } catch {
        return undefined;
      }
    };
    const result = (values: Partial<ComputerWatchResult>): ComputerWatchResult => ({
      changed: false,
      ratio: 0,
      samples: 0,
      distinct: 0,
      alive: true,
      geometryStable: true,
      waitedMs: Math.round(performance.now() - started),
      ...values,
    });
    const base = await sample();
    if (!base) return result({ alive: false });
    const signatures = new Set<string>([base.visual ?? base.image]);
    let maxRatio = 0;
    let samples = 1;
    let alive = true;
    let geometryStable = true;
    while (true) {
      if (mode === "liveness" && samples >= frameTarget) break;
      if (performance.now() - started >= timeoutMs) break;
      await delay(120, undefined, { signal: this.current(owner).abort.signal });
      const observation = await sample();
      samples += 1;
      if (!observation) {
        alive = false;
        break;
      }
      if (observation.geometry !== base.geometry) geometryStable = false;
      signatures.add(observation.visual ?? observation.image);
      const ratio = regionChange(base.visual ?? "", observation.visual ?? "", options.region);
      if (ratio > maxRatio) maxRatio = ratio;
      if (mode === "change" && ratio >= threshold)
        return result({
          changed: true,
          ratio,
          samples,
          distinct: signatures.size,
          alive,
          geometryStable,
        });
    }
    return result({
      changed: maxRatio >= threshold,
      ratio: maxRatio,
      samples,
      distinct: signatures.size,
      alive,
      geometryStable,
    });
  }

  async verify(
    owner: string,
    expected: ComputerExpectation,
    capture?: ComputerCaptureOptions,
  ): Promise<{ frame: ComputerFrame; verification: { success: boolean; check: string } }> {
    let frame = await this.observe(owner, capture);
    let verification = verifyComputerExpectation(frame, expected);
    const deadline = performance.now() + 2000;
    for (let i = 0; !verification.success && i < 4 && performance.now() < deadline; i++) {
      await delay(120, undefined, { signal: this.current(owner).abort.signal });
      frame = await this.observe(owner, capture);
      verification = verifyComputerExpectation(frame, expected);
    }
    this.budget(owner).verification = verification;
    this.budget(owner).expected = { ...expected };
    return { frame, verification };
  }
  async finish(
    owner: string,
    capture?: ComputerCaptureOptions,
  ): Promise<{ frame: ComputerFrame; verification: { success: boolean; check: string } }> {
    const frame = await this.observe(owner, capture);
    const expected = this.budget(owner).expected;
    const verification = expected
      ? verifyComputerExpectation(frame, expected)
      : { success: false, check: "GUI result unverified: no exact condition was checked." };
    this.stop("finished", owner);
    return { frame, verification };
  }
  async act(
    owner: string,
    action: ComputerAction | ComputerBatchAction,
    approve?: (description: string, signal: AbortSignal) => Promise<boolean>,
  ): Promise<ComputerFrame> {
    if ((action as { action?: string }).action === "batch")
      return this.actBatch(owner, action as ComputerBatchAction, approve);
    const single = action as ComputerAction;
    if (this.busy) throw new Error("Computer Use operation is still pending.");
    const started = this.traceStart();
    const actTimings = {
      inspectMs: 0,
      inputMs: 0,
      stabilizeMs: 0,
      captureMs: 0,
      samples: 0,
      settled: true,
    };
    const lease = this.current(owner);
    const frame = lease.frame;
    if (!frame || single.frame !== frame.id)
      throw new Error("Stale frame. Observe the selected window again.");
    validateComputerAction(single, frame);
    const budget = this.budget(owner);
    if (budget.actions >= (this.limits.maxActions ?? 120) || budget.remaining <= 0) {
      const reason = "Computer Use action/time budget exhausted.";
      this.exhaust(owner, reason);
      throw new Error(reason);
    }
    this.busy = true;
    try {
      if (single.input_mode === "system") {
        await this.backend.prepare?.(lease.target, single);
        this.current(owner);
        await this.backend.waitUntilReady?.(lease.target, lease.abort.signal, single, frame);
      }
      this.current(owner);
      const inspectOptions = {
        ...(frame.crop ? { crop: frame.crop } : {}),
        maxEdge: frame.maxEdge ?? 768,
      };
      const validateStarted = performance.now();
      let now = await this.backend.inspect(lease.target, lease.abort.signal, false, inspectOptions);
      actTimings.inspectMs += Math.round((performance.now() - validateStarted) * 10) / 10;
      this.current(owner);
      if (now.target.identity !== lease.target.identity)
        throw new Error("Window identity changed.");
      if (
        now.geometry !== frame.geometry ||
        now.width !== frame.width ||
        now.height !== frame.height
      ) {
        lease.frame = undefined;
        throw new StaleComputerTargetError(
          "Window geometry changed. Observe again before using coordinates.",
        );
      }
      if (!targetIsCurrent(frame, now, single)) {
        lease.frame = undefined;
        throw new StaleComputerTargetError(
          "Window content/target changed. Observe again before input.",
        );
      }
      const signature = actionSignature(now, single);
      if (budget.history.filter((s) => s === signature).length >= 3) {
        this.stop("No GUI progress: repeated action or short cycle.", owner);
        throw new Error(
          "No GUI progress: repeated action or short cycle. Report the unfinished result.",
        );
      }
      const risk = significantAction(now, single);
      if (risk) {
        this.setPaused(owner, true);
        let allowed = false;
        try {
          allowed = Boolean(await approve?.(risk, lease.abort.signal));
        } finally {
          if (this.lease === lease) this.setPaused(owner, false);
        }
        this.current(owner);
        if (!allowed)
          throw new ComputerUsePermissionError(
            "Significant window action declined. Do not retry via another tool.",
          );
        if (single.input_mode === "system")
          await this.backend.waitUntilReady?.(lease.target, lease.abort.signal, single, frame);
        const recheckStarted = performance.now();
        now = await this.backend.inspect(lease.target, lease.abort.signal, false, inspectOptions);
        actTimings.inspectMs += Math.round((performance.now() - recheckStarted) * 10) / 10;
        this.current(owner);
        if (now.geometry !== frame.geometry || !targetIsCurrent(frame, now, single)) {
          lease.frame = undefined;
          throw new StaleComputerTargetError(
            "Window target changed during approval. Observe again.",
          );
        }
      }
      budget.actions++;
      budget.verification = undefined;
      budget.expected = undefined;
      budget.history.push(signature);
      if (budget.history.length > 32) budget.history.shift();
      lease.frame = undefined;
      const inputStarted = performance.now();
      await this.backend.perform(lease.target, single, frame, lease.abort.signal);
      actTimings.inputMs = Math.round((performance.now() - inputStarted) * 10) / 10;
      this.current(owner);
      const captureTimings = { inspectMs: 0, stabilizeMs: 0, samples: 0, settled: true };
      const next = await this.capture(
        lease,
        {
          includeImage: false,
          ...(frame.crop ? { crop: frame.crop } : {}),
          maxEdge: frame.maxEdge ?? 768,
        },
        true,
        captureTimings,
      );
      actTimings.captureMs = captureTimings.inspectMs;
      actTimings.stabilizeMs = captureTimings.stabilizeMs;
      actTimings.samples = captureTimings.samples;
      actTimings.settled = captureTimings.settled;
      this.emitTrace({
        at: Date.now(),
        action: single.action,
        totalMs: this.traceTotal(started),
        inspectMs: actTimings.inspectMs,
        inputMs: actTimings.inputMs,
        stabilizeMs: actTimings.stabilizeMs,
        captureMs: actTimings.captureMs,
        settleSamples: actTimings.samples,
        settled: actTimings.settled,
      });
      return { ...next, previous: frame };
    } catch (error) {
      // Geometry changes are recoverable by observing; failures during input are not replayed.
      if (
        !(error instanceof ComputerUsePausedError) &&
        !(error instanceof StaleComputerTargetError)
      )
        this.stop("input-failed", owner);
      this.emitTrace({
        at: Date.now(),
        action: single.action,
        totalMs: this.traceTotal(started),
        inspectMs: actTimings.inspectMs,
        inputMs: actTimings.inputMs,
        stabilizeMs: actTimings.stabilizeMs,
        captureMs: actTimings.captureMs,
        settleSamples: actTimings.samples,
        settled: actTimings.settled,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    } finally {
      this.busy = false;
    }
  }

  /** Runs 1–8 sequential input steps in one tool call, with one provider round-trip. */
  async actBatch(
    owner: string,
    batch: ComputerBatchAction,
    approve?: (description: string, signal: AbortSignal) => Promise<boolean>,
  ): Promise<ComputerFrame> {
    if (this.busy) throw new Error("Computer Use operation is still pending.");
    const started = this.traceStart();
    const timings = {
      inspectMs: 0,
      inputMs: 0,
      stabilizeMs: 0,
      captureMs: 0,
      samples: 0,
      settled: true,
    };
    const lease = this.current(owner);
    const frame = lease.frame;
    if (!frame || batch.frame !== frame.id)
      throw new Error("Stale frame. Observe the selected window again.");
    const steps = batchSteps(batch);
    const imageMode = batch.input_mode;
    if (imageMode !== undefined && imageMode !== "background" && imageMode !== "system")
      throw new Error("input_mode must be background or system.");
    for (const raw of batch.steps) resolveBatchStepFrame(raw, batch);
    for (const step of steps) validateComputerAction(step, frame);
    const budget = this.budget(owner);
    if (budget.actions + steps.length > (this.limits.maxActions ?? 120) || budget.remaining <= 0) {
      const reason = "Computer Use action/time budget exhausted.";
      this.exhaust(owner, reason);
      throw new Error(reason);
    }
    this.busy = true;
    try {
      const usesSystem = steps.some((step) => step.input_mode === "system");
      if (usesSystem) {
        await this.backend.prepare?.(lease.target, batch as unknown as ComputerAction);
        this.current(owner);
        await this.backend.waitUntilReady?.(
          lease.target,
          lease.abort.signal,
          batch as unknown as ComputerAction,
          frame,
        );
      }
      this.current(owner);
      const inspectOptions = {
        ...(frame.crop ? { crop: frame.crop } : {}),
        maxEdge: frame.maxEdge ?? 768,
      };
      // Preflight every step before the first input so a stale/denied later step never
      // leaves earlier inputs applied. One inspect covers the initial validation of all steps.
      const preflightStarted = performance.now();
      let preflight = await this.backend.inspect(
        lease.target,
        lease.abort.signal,
        false,
        inspectOptions,
      );
      timings.inspectMs += Math.round((performance.now() - preflightStarted) * 10) / 10;
      this.current(owner);
      if (preflight.target.identity !== lease.target.identity)
        throw new Error("Window identity changed.");
      if (
        preflight.geometry !== frame.geometry ||
        preflight.width !== frame.width ||
        preflight.height !== frame.height
      ) {
        lease.frame = undefined;
        throw new StaleComputerTargetError(
          "Window geometry changed. Observe again before using coordinates.",
        );
      }
      for (const step of steps) {
        if (!targetIsCurrent(frame, preflight, step)) {
          lease.frame = undefined;
          throw new StaleComputerTargetError(
            "Window content/target changed. Observe again before input.",
          );
        }
        const signature = actionSignature(preflight, step);
        if (budget.history.filter((s) => s === signature).length >= 3) {
          this.stop("No GUI progress: repeated action or short cycle.", owner);
          throw new Error(
            "No GUI progress: repeated action or short cycle. Report the unfinished result.",
          );
        }
        const risk = significantAction(preflight, step);
        if (risk) {
          this.setPaused(owner, true);
          let allowed = false;
          try {
            allowed = Boolean(await approve?.(risk, lease.abort.signal));
          } finally {
            if (this.lease === lease) this.setPaused(owner, false);
          }
          this.current(owner);
          if (!allowed)
            throw new ComputerUsePermissionError(
              "Significant window action declined. Do not retry via another tool.",
            );
          if (step.input_mode === "system")
            await this.backend.waitUntilReady?.(lease.target, lease.abort.signal, step, frame);
          const recheckStarted = performance.now();
          preflight = await this.backend.inspect(
            lease.target,
            lease.abort.signal,
            false,
            inspectOptions,
          );
          timings.inspectMs += Math.round((performance.now() - recheckStarted) * 10) / 10;
          this.current(owner);
          if (preflight.geometry !== frame.geometry || !targetIsCurrent(frame, preflight, step)) {
            lease.frame = undefined;
            throw new StaleComputerTargetError(
              "Window target changed during approval. Observe again.",
            );
          }
        }
      }
      for (let index = 0; index < steps.length; index++) {
        const step = steps[index]!;
        this.current(owner);
        if (index > 0) {
          const revalidateStarted = performance.now();
          const now = await this.backend.inspect(
            lease.target,
            lease.abort.signal,
            false,
            inspectOptions,
          );
          timings.inspectMs += Math.round((performance.now() - revalidateStarted) * 10) / 10;
          this.current(owner);
          if (now.target.identity !== lease.target.identity)
            throw new Error("Window identity changed.");
          if (
            now.geometry !== frame.geometry ||
            now.width !== frame.width ||
            now.height !== frame.height
          ) {
            lease.frame = undefined;
            throw new StaleComputerTargetError(
              "Window geometry changed. Observe again before using coordinates.",
            );
          }
        }
        budget.actions++;
        budget.verification = undefined;
        budget.expected = undefined;
        const signature = actionSignature(preflight, step);
        budget.history.push(signature);
        if (budget.history.length > 32) budget.history.shift();
        lease.frame = undefined;
        const inputStarted = performance.now();
        await this.backend.perform(lease.target, step, frame, lease.abort.signal);
        timings.inputMs += Math.round((performance.now() - inputStarted) * 10) / 10;
      }
      this.current(owner);
      const captureTimings = { inspectMs: 0, stabilizeMs: 0, samples: 0, settled: true };
      const next = await this.capture(
        lease,
        {
          includeImage: false,
          ...(frame.crop ? { crop: frame.crop } : {}),
          maxEdge: frame.maxEdge ?? 768,
        },
        true,
        captureTimings,
      );
      timings.captureMs = captureTimings.inspectMs;
      timings.stabilizeMs = captureTimings.stabilizeMs;
      timings.samples = captureTimings.samples;
      timings.settled = captureTimings.settled;
      this.emitTrace({
        at: Date.now(),
        action: `batch:${steps.length}`,
        totalMs: this.traceTotal(started),
        inspectMs: timings.inspectMs,
        inputMs: timings.inputMs,
        stabilizeMs: timings.stabilizeMs,
        captureMs: timings.captureMs,
        settleSamples: timings.samples,
        settled: timings.settled,
      });
      return { ...next, previous: frame };
    } catch (error) {
      if (
        !(error instanceof ComputerUsePausedError) &&
        !(error instanceof StaleComputerTargetError)
      )
        this.stop("input-failed", owner);
      this.emitTrace({
        at: Date.now(),
        action: `batch:${steps.length}`,
        totalMs: this.traceTotal(started),
        inspectMs: timings.inspectMs,
        inputMs: timings.inputMs,
        stabilizeMs: timings.stabilizeMs,
        captureMs: timings.captureMs,
        settleSamples: timings.samples,
        settled: timings.settled,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    } finally {
      this.busy = false;
    }
  }
}

export const COMPUTER_KEYS = [
  "Enter",
  "Tab",
  "Backspace",
  "Delete",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "Space",
  "Ctrl+A",
  "Ctrl+Z",
  "Ctrl+Y",
  "Ctrl+L",
  "Ctrl+T",
] as const;

export function batchSteps(batch: ComputerBatchAction): ComputerAction[] {
  if (!Array.isArray(batch.steps) || batch.steps.length < 1 || batch.steps.length > 8)
    throw new Error("A batch requires 1–8 steps.");
  return batch.steps.map((step, index) => {
    if (
      !step ||
      typeof step !== "object" ||
      (step as { action?: unknown }).action === "batch" ||
      typeof (step as { action?: unknown }).action !== "string"
    )
      throw new Error(`Batch step ${index + 1} has an invalid action.`);
    const typed = step as ComputerBatchStepAction;
    return {
      ...typed,
      frame: batch.frame,
      input_mode: typed.input_mode ?? batch.input_mode,
    } as ComputerAction;
  });
}

function resolveBatchStepFrame(step: ComputerBatchStepAction, batch: ComputerBatchAction): void {
  if (step.frame !== undefined && step.frame !== batch.frame)
    throw new Error("Stale frame. Observe the selected window again.");
}
export function validateComputerAction(action: ComputerAction, frame: ComputerFrame): void {
  if (
    action.input_mode !== undefined &&
    action.input_mode !== "background" &&
    action.input_mode !== "system"
  )
    throw new Error("input_mode must be background or system.");
  const point = (x: unknown, y: unknown) => {
    if (
      typeof x !== "number" ||
      typeof y !== "number" ||
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      x < 0 ||
      y < 0 ||
      x >= frame.width ||
      y >= frame.height
    )
      throw new Error("Coordinates must be inside the selected window image.");
  };
  switch (action.action) {
    case "click":
      point(action.x, action.y);
      break;
    case "drag":
      if (!Array.isArray(action.points) || action.points.length < 2 || action.points.length > 256)
        throw new Error("A drag requires 2–256 points.");
      for (const p of action.points as readonly unknown[]) {
        if (!p || typeof p !== "object" || !("x" in p) || !("y" in p))
          throw new Error("Invalid stroke point.");
        point(p.x, p.y);
      }
      break;
    case "type":
      if (
        typeof action.text !== "string" ||
        !action.text.length ||
        action.text.length > 1000 ||
        /[\x00-\x08\x0b-\x1f]/.test(action.text)
      )
        throw new Error("Text must contain 1–1000 printable characters.");
      break;
    case "key":
      if (["Ctrl+L", "Ctrl+T"].includes(action.key ?? "") && frame.target.kind !== "browser")
        throw new Error("Navigation shortcuts require a selected browser window.");
      if (!(COMPUTER_KEYS as readonly string[]).includes(action.key ?? ""))
        throw new Error("Unsupported key. OS shortcuts and Escape are reserved.");
      break;
    case "scroll":
      point(action.x, action.y);
      if (
        typeof action.delta !== "number" ||
        !Number.isFinite(action.delta) ||
        Math.abs(action.delta) > 1200
      )
        throw new Error("Scroll delta must be between -1200 and 1200.");
      break;
    default:
      throw new Error("Unknown Computer Use action.");
  }
}
