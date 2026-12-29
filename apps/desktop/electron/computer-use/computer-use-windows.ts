import { spawn, execFile, type ChildProcessWithoutNullStreams } from "node:child_process";
import { join } from "node:path";
import type { ComputerTarget } from "./computer-use-controller";
import { ComputerUsePausedError } from "./computer-use-controller";

export interface NativeComputerWindow extends ComputerTarget {
  kind: "paint" | "browser" | "application";
  x: number;
  y: number;
  nativeWidth: number;
  nativeHeight: number;
  fullWidth?: number;
  fullHeight?: number;
  crop?: { x: number; y: number; width: number; height: number };
  geometry: string;
  width?: number;
  height?: number;
  image?: string;
  visual?: string;
  elements?: readonly unknown[];
}

interface PendingRequest {
  readonly line: string;
  readonly signal?: AbortSignal;
  readonly onCursor?: (point: { x: number; y: number }) => void;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  settled: boolean;
  cancelTimer?: ReturnType<typeof setTimeout>;
  responseTimer?: ReturnType<typeof setTimeout>;
  abortHandler?: () => void;
}

const IDLE_MS = 30_000;
const REQUEST_MS = 10_000;
const CANCEL_GRACE_MS = 1500;
const MAX_RESPONSE_BYTES = 8_000_000;

/** One long-lived helper process: sequential JSON lines instead of a spawn per request. */
class NativeComputerSession {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly queue: PendingRequest[] = [];
  private current?: PendingRequest;
  private output = "";
  private stderr = "";
  private received = 0;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private closed = false;

  constructor(private readonly helper: string) {
    this.child = spawn(helper, [], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child.stdin.on("error", () => {});
    this.child.stdout.on("data", (data: Buffer) => this.onData(data));
    this.child.stderr.on("data", (data: Buffer) => {
      this.stderr = (this.stderr + data.toString("utf8")).slice(-1000);
    });
    this.child.on("error", (error) => this.fail(error));
    this.child.on("close", () => this.fail(new Error("Native window helper exited.")));
    this.armIdle();
  }

  request(
    request: Record<string, unknown>,
    signal?: AbortSignal,
    onCursor?: (point: { x: number; y: number }) => void,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error("Computer Use stopped."));
        return;
      }
      const line = JSON.stringify({
        ...request,
        ...(process.versions.electron ? { excludedProcessId: process.pid } : {}),
      });
      const pending: PendingRequest = {
        line,
        signal,
        onCursor,
        resolve,
        reject,
        settled: false,
      };
      this.queue.push(pending);
      this.pump();
    });
  }

  private armIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (!this.current && this.queue.length === 0) {
        this.closed = true;
        sessions.delete(this.helper);
        this.child.kill();
      }
    }, IDLE_MS);
    this.idleTimer.unref?.();
  }

  kill() {
    if (this.closed) return;
    this.closed = true;
    sessions.delete(this.helper);
    this.child.kill();
  }

  private pump(): void {
    if (this.closed || this.current) return;
    const next = this.queue.shift();
    if (!next) {
      this.armIdle();
      return;
    }
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (next.settled) return this.pump();
    this.current = next;
    const abort = () => {
      if (next.settled) return;
      next.signal?.removeEventListener("abort", abort);
      next.settled = true;
      this.settle(
        next,
        new Error(`Computer Use stopped: ${String(next.signal?.reason ?? "cancelled")}`),
      );
      if (!this.child.stdin.destroyed) this.child.stdin.write("cancel\n", () => {});
      next.cancelTimer = setTimeout(
        () => this.fail(new Error("Native helper did not cancel.")),
        CANCEL_GRACE_MS,
      );
      next.cancelTimer.unref?.();
    };
    next.abortHandler = abort;
    next.signal?.addEventListener("abort", abort, { once: true });
    next.responseTimer = setTimeout(() => {
      if (next.settled) return;
      next.settled = true;
      this.settle(next, new Error("Native window helper timed out."));
      this.child.kill();
    }, REQUEST_MS);
    next.responseTimer.unref?.();
    if (this.child.stdin.destroyed) {
      this.fail(new Error(this.stderr || "Native window helper failed."));
      return;
    }
    this.child.stdin.write(`${next.line}\n`);
  }

  private settle(pending: PendingRequest, error?: Error, value?: unknown) {
    if (pending.responseTimer) clearTimeout(pending.responseTimer);
    if (pending.cancelTimer) clearTimeout(pending.cancelTimer);
    if (pending.abortHandler) pending.signal?.removeEventListener("abort", pending.abortHandler);
    if (error) pending.reject(error);
    else pending.resolve(value);
  }

  private onData(data: Buffer) {
    this.received += data.length;
    this.output += data.toString("utf8");
    if (this.received > MAX_RESPONSE_BYTES) {
      const pending = this.current;
      this.current = undefined;
      if (pending && !pending.settled) {
        pending.settled = true;
        this.settle(pending, new Error("Paint response exceeded its budget."));
      }
      this.child.kill();
      return;
    }
    let end: number;
    while ((end = this.output.indexOf("\n")) >= 0) {
      const line = this.output.slice(0, end).trim();
      this.output = this.output.slice(end + 1);
      if (line) this.onLine(line);
    }
  }

  private onLine(line: string) {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      const pending = this.current;
      this.current = undefined;
      if (pending && !pending.settled) {
        pending.settled = true;
        this.settle(pending, new Error("Invalid Paint response."));
      }
      this.child.kill();
      return;
    }
    if (value && typeof value === "object" && "cursor" in value) {
      const point = value.cursor;
      if (
        point &&
        typeof point === "object" &&
        "x" in point &&
        "y" in point &&
        typeof point.x === "number" &&
        typeof point.y === "number" &&
        Number.isFinite(point.x) &&
        Number.isFinite(point.y)
      )
        this.current?.onCursor?.({ x: point.x, y: point.y });
      return;
    }
    const pending = this.current;
    this.current = undefined;
    this.received = 0;
    if (!pending) return;
    if (pending.settled) {
      // Cancelled request: the helper acknowledged cancellation; keep serving the queue.
      if (pending.cancelTimer) clearTimeout(pending.cancelTimer);
      this.pump();
      return;
    }
    pending.settled = true;
    if (
      !value ||
      typeof value !== "object" ||
      !("ok" in value) ||
      !("result" in value) ||
      value.ok !== true
    ) {
      const error =
        value && typeof value === "object" && "error" in value ? String(value.error) : this.stderr;
      this.settle(
        pending,
        value && typeof value === "object" && "code" in value && value.code === "WINDOW_BUSY"
          ? new ComputerUsePausedError(
              `Computer Use paused: ${error}. Observe after returning to the selected window; do not blindly repeat partially applied input.`,
            )
          : new Error(error || "Native window helper failed."),
      );
    } else {
      this.settle(pending, undefined, value.result);
    }
    this.pump();
  }

  private fail(error: Error) {
    if (this.closed) return;
    this.closed = true;
    sessions.delete(this.helper);
    if (this.idleTimer) clearTimeout(this.idleTimer);
    const pending = [this.current, ...this.queue].filter((item): item is PendingRequest =>
      Boolean(item),
    );
    this.current = undefined;
    this.queue.length = 0;
    for (const item of pending) {
      if (item.settled) continue;
      item.settled = true;
      this.settle(item, error);
    }
  }
}

const sessions = new Map<string, NativeComputerSession>();

/** A cancellable native request. Cancellation asks the helper to release buttons before continuing. */
export function nativeComputerRequest(
  helper: string,
  request: Record<string, unknown>,
  signal?: AbortSignal,
  onCursor?: (point: { x: number; y: number }) => void,
): Promise<unknown> {
  let session = sessions.get(helper);
  if (!session) {
    session = new NativeComputerSession(helper);
    sessions.set(helper, session);
  }
  return session.request(request, signal, onCursor);
}

/** Stops persistent helper processes (tests and diagnostics). */
export function closeNativeComputerSessions(): void {
  for (const session of sessions.values()) session.kill();
  sessions.clear();
}

export function parseNativeComputerWindow(value: unknown): NativeComputerWindow {
  if (!value || typeof value !== "object") throw new Error("Invalid Paint window.");
  const v = value as Record<string, unknown>;
  if (
    typeof v.id !== "string" ||
    !/^(paint|browser|application):\d+$/.test(v.id) ||
    (v.kind !== "paint" && v.kind !== "browser" && v.kind !== "application") ||
    !v.id.startsWith(`${v.kind}:`) ||
    typeof v.title !== "string" ||
    typeof v.identity !== "string" ||
    typeof v.geometry !== "string" ||
    ![v.x, v.y, v.nativeWidth, v.nativeHeight].every(
      (n) => typeof n === "number" && Number.isFinite(n),
    )
  )
    throw new Error("Invalid Paint window fields.");
  if (
    v.image !== undefined &&
    (typeof v.image !== "string" ||
      !/^[A-Za-z0-9+/=]+$/.test(v.image) ||
      typeof v.width !== "number" ||
      typeof v.height !== "number")
  )
    throw new Error("Invalid Paint capture.");
  return value as NativeComputerWindow;
}

export function nativeComputerHandle(target: ComputerTarget): string {
  const match = /^(paint|browser|application):(\d+)$/.exec(target.id);
  if (!match || match[1] !== target.kind) throw new Error("Invalid native window identity.");
  return match[2]!;
}

export async function listNativeComputerWindows(
  helper: string,
  query?: string,
  targetId?: string,
): Promise<NativeComputerWindow[]> {
  const result = await nativeComputerRequest(helper, { action: "list", query, targetId });
  if (!Array.isArray(result) || result.length > 32) throw new Error("Invalid Paint window list.");
  return result.map(parseNativeComputerWindow);
}

export async function openPaint(): Promise<void> {
  if (process.platform !== "win32") throw new Error("Paint is available only on Windows.");
  await new Promise<void>((resolve, reject) => {
    const child = execFile(
      join(process.env.SystemRoot ?? "C:/Windows", "System32/mspaint.exe"),
      [],
      { windowsHide: false },
    );
    child.once("spawn", () => resolve());
    child.once("error", reject);
    child.unref();
  });
}
