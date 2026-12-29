export type FrameCallback = (deltaSeconds: number, elapsedSeconds: number) => void;

export function clampDelta(rawSeconds: number, maxSeconds = 0.05): number {
  if (!Number.isFinite(rawSeconds) || rawSeconds <= 0) return 0;
  return Math.min(rawSeconds, maxSeconds);
}

export class GameLoop {
  readonly #callback: FrameCallback;
  readonly #maxDelta: number;
  #rafId = 0;
  #running = false;
  #lastMs = 0;
  #elapsed = 0;

  constructor(callback: FrameCallback, maxDelta = 0.05) {
    if (maxDelta <= 0) throw new RangeError("maxDelta must be positive");
    this.#callback = callback;
    this.#maxDelta = maxDelta;
  }

  get running(): boolean {
    return this.#running;
  }

  start(): void {
    if (this.#running) return;
    this.#running = true;
    this.#lastMs = performance.now();
    this.#rafId = requestAnimationFrame(this.#tick);
  }

  stop(): void {
    if (!this.#running) return;
    this.#running = false;
    cancelAnimationFrame(this.#rafId);
    this.#rafId = 0;
  }

  readonly #tick = (nowMs: number): void => {
    if (!this.#running) return;
    const delta = clampDelta((nowMs - this.#lastMs) / 1000, this.#maxDelta);
    this.#lastMs = nowMs;
    this.#elapsed += delta;
    this.#callback(delta, this.#elapsed);
    if (!this.#running) return;
    this.#rafId = requestAnimationFrame(this.#tick);
  };
}
