import { app, type BrowserWindow, type Rectangle } from "electron";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  ComputerUseController,
  ComputerUsePausedError,
  type ComputerAction,
  type ComputerFrame,
  type ComputerInspectOptions,
  type ComputerObservation,
  type ComputerTarget,
} from "./computer-use-controller";
import { ComputerUseOverlay, physicalWindowBounds } from "./computer-use-overlay";
import {
  closeNativeComputerSessions,
  listNativeComputerWindows,
  nativeComputerRequest,
  parseNativeComputerWindow,
  openPaint,
  nativeComputerHandle,
} from "./computer-use-windows";

// Read-only bounded DOM projection. The model never supplies JavaScript or selectors.
const DOM_OBSERVATION = `JSON.stringify(Array.from(document.querySelectorAll('button,input,textarea,select,a,[role="button"],[role="tab"],[contenteditable="true"]')).filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&r.bottom>0&&r.right>0&&r.top<innerHeight&&r.left<innerWidth}).slice(0,100).map(e=>{const r=e.getBoundingClientRect();return {role:e.getAttribute('role')||e.tagName.toLowerCase(),label:(e.getAttribute('aria-label')||e.getAttribute('title')||e.getAttribute('placeholder')||e.innerText||'').slice(0,120),focused:document.activeElement===e,enabled:!e.disabled,valueTruncated:typeof e.value==='string'&&e.value.length>1000,value:e.type==='password'?undefined:(typeof e.value==='string'?e.value.slice(0,1000):undefined),x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}}))`;

export interface ComputerUseDesktopOptions {
  /** Resolves the session's currently visible window; never the foreground fallback. */
  windowForOwner(owner: string): BrowserWindow | undefined;
}

export class ComputerUseDesktop {
  readonly controller: ComputerUseController;
  private readonly overlay = new ComputerUseOverlay();
  private readonly targets = new WeakMap<
    ComputerTarget,
    { target: ComputerTarget; owner: string; window?: BrowserWindow }
  >();
  private helper?: string;
  private watch?: ReturnType<typeof setInterval>;
  private watchedWindow?: BrowserWindow;
  private detachWindow?: () => void;
  private disposed = false;
  private waitingForWindow = false;
  private watchGeneration = 0;
  /** Last input delivery mode: background never pauses, system pauses when blocked. */
  private inputMode: "background" | "system" = "background";

  constructor(private readonly options: ComputerUseDesktopOptions) {
    this.controller = new ComputerUseController({
      list: (owner, query, targetId) => this.list(owner, query, targetId),
      prepare: async (target, action) => {
        // Background input targets the window directly; only explicit system mode focuses it.
        if (target.kind !== "pigui" && action?.input_mode === "system") {
          this.inputMode = "system";
          await nativeComputerRequest(await this.nativeHelper(), {
            action: "focus",
            handle: nativeComputerHandle(target),
            identity: target.identity,
          });
        }
      },
      inspect: (target, signal, includeImage, options) =>
        this.inspect(target, signal, includeImage, options),
      sample: (target, signal) => this.inspect(target, signal, false, undefined, true),
      elements: (target, signal) => this.elements(target, signal),
      invoke: (target, request, signal) => this.invoke(target, request, signal),
      waitFor: (target, condition, signal) => this.waitFor(target, condition, signal),
      perform: (target, action, frame, signal) => this.perform(target, action, frame, signal),
      show: (target, frame) => this.show(target, frame),
      hide: () => this.hide(),
      waitUntilReady: (target, signal, action, frame) =>
        this.waitUntilReady(target, signal, action, frame),
    });
  }

  private async nativeHelper(): Promise<string> {
    if (process.platform !== "win32") throw new Error("Native Computer Use is Windows-only.");
    if (this.helper) return this.helper;
    const source = app.isPackaged
      ? join(process.resourcesPath, "computer-use/pi-computer-use-windows.exe")
      : join(app.getAppPath(), "build/native/pi-computer-use-windows.exe");
    const bytes = await readFile(source);
    const hash = createHash("sha256").update(bytes).digest("hex");
    const directory = join(app.getPath("userData"), "computer-use/bin", hash);
    await mkdir(directory, { recursive: true });
    const target = join(directory, "pi-computer-use-windows.exe");
    try {
      await copyFile(source, target, constants.COPYFILE_EXCL);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (
      createHash("sha256")
        .update(await readFile(target))
        .digest("hex") !== hash
    )
      throw new Error("Computer Use helper integrity check failed.");
    this.helper = target;
    return target;
  }

  async openPaint(): Promise<readonly ComputerTarget[]> {
    await openPaint();
    for (let attempt = 0; attempt < 30; attempt++) {
      const windows = (await listNativeComputerWindows(await this.nativeHelper())).filter(
        (window) => window.kind === "paint",
      );
      if (windows.length) return windows;
      await delay(100);
    }
    throw new Error("Paint did not expose a visible window. Open Paint and try again.");
  }

  private async list(
    owner: string,
    query?: string,
    targetId?: string,
  ): Promise<readonly ComputerTarget[]> {
    if (this.disposed) throw new Error("Computer Use is unavailable.");
    const result: ComputerTarget[] = [];
    const window = this.options.windowForOwner(owner);
    if (
      window &&
      !window.isDestroyed() &&
      window.isVisible() &&
      !window.isMinimized() &&
      (!targetId || targetId === `pigui:${window.id}`) &&
      (!query || `${window.getTitle()} PiGUI`.toLowerCase().includes(query.toLowerCase()))
    ) {
      const target: ComputerTarget = {
        id: `pigui:${window.id}`,
        title: window.getTitle(),
        kind: "pigui",
        identity: `${window.webContents.id}:${owner}`,
      };
      this.targets.set(target, { target, owner, window });
      result.push(target);
    }
    if (process.platform === "win32") {
      for (const target of await listNativeComputerWindows(
        await this.nativeHelper(),
        query,
        targetId,
      )) {
        this.targets.set(target, { target, owner });
        result.push(target);
      }
    }
    return result;
  }

  private entry(target: ComputerTarget) {
    const entry = this.targets.get(target);
    if (!entry || entry.target.identity !== target.identity)
      throw new Error("Window identity changed.");
    // Both native Paint and PiGUI leases belong to a visible, unchanged originating chat.
    const ownerWindow = this.options.windowForOwner(entry.owner);
    if (!ownerWindow || ownerWindow.isDestroyed())
      throw new ComputerUsePausedError("Originating chat is no longer visible.");
    if (
      entry.window &&
      (entry.window !== ownerWindow ||
        entry.window.isDestroyed() ||
        !entry.window.isVisible() ||
        entry.window.isMinimized())
    )
      throw new Error("Selected PiGUI window is unavailable.");
    return entry;
  }

  /** Elements only: no capture, no image. PiGUI windows use the DOM path. */
  private async elements(
    target: ComputerTarget,
    signal?: AbortSignal,
  ): Promise<readonly unknown[]> {
    signal?.throwIfAborted();
    if (target.kind === "pigui") return (await this.inspect(target, signal, false)).elements;
    const native = (await nativeComputerRequest(
      await this.nativeHelper(),
      {
        action: "elements",
        handle: nativeComputerHandle(target),
        identity: target.identity,
      },
      signal,
    )) as { elements?: unknown };
    this.entry(target);
    return Array.isArray(native?.elements) ? (native.elements as readonly unknown[]) : [];
  }

  /** UI Automation pattern activation; no coordinates and no pointer movement. */
  private async invoke(
    target: ComputerTarget,
    request: { label: string; role?: string },
    signal?: AbortSignal,
  ): Promise<{ invoked: string; label: string }> {
    signal?.throwIfAborted();
    if (target.kind === "pigui")
      throw new Error(
        "Pattern invocation is for native windows; use click with a frame for PiGUI.",
      );
    const result = (await nativeComputerRequest(
      await this.nativeHelper(),
      {
        action: "invoke",
        handle: nativeComputerHandle(target),
        identity: target.identity,
        label: request.label,
        role: request.role ?? "",
      },
      signal,
    )) as { invoked: string; label: string };
    this.entry(target);
    return result;
  }

  /** Polls the accessibility tree until the labelled element appears or disappears. */
  private async waitFor(
    target: ComputerTarget,
    condition: { label: string; role?: string; absent?: boolean; timeoutMs?: number },
    signal?: AbortSignal,
  ): Promise<{ found: boolean; count: number; element?: unknown; waitedMs: number }> {
    signal?.throwIfAborted();
    if (target.kind === "pigui")
      throw new Error("Element waiting is for native windows; use observe for PiGUI.");
    const result = (await nativeComputerRequest(
      await this.nativeHelper(),
      {
        action: "waitFor",
        handle: nativeComputerHandle(target),
        identity: target.identity,
        label: condition.label,
        role: condition.role ?? "",
        absent: condition.absent === true,
        timeoutMs: condition.timeoutMs ?? 4000,
      },
      signal,
    )) as { found: boolean; count: number; element?: unknown; waitedMs: number };
    this.entry(target);
    return result;
  }

  private async inspect(
    target: ComputerTarget,
    signal?: AbortSignal,
    includeImage = false,
    options?: ComputerInspectOptions,
    sampleOnly = false,
  ): Promise<ComputerObservation> {
    signal?.throwIfAborted();
    const entry = this.entry(target);
    if (entry.window) {
      const window = entry.window;
      const bounds = window.getContentBounds();
      // The approval Promise can settle before React removes its modal. Do not send that
      // stale permission screen to the model (it must never click its own approval).
      for (let attempt = 0; attempt < 50; attempt++) {
        const dialogOpen = (await window.webContents.executeJavaScript(
          "Boolean(document.querySelector('[data-testid=extension-dialog]'))",
        )) as boolean;
        if (!dialogOpen) break;
        if (attempt === 49) throw new Error("Window approval dialog has not closed.");
        await delay(20);
      }
      const image = await window.webContents.capturePage();
      this.entry(target);
      const size = image.getSize();
      const fullScale = Math.min(1, 768 / Math.max(size.width, size.height));
      const fullWidth = Math.max(1, Math.round(size.width * fullScale));
      const fullHeight = Math.max(1, Math.round(size.height * fullScale));
      const crop = options?.crop;
      const maxEdge = options?.maxEdge ?? 768;
      const cropScale = Math.min(
        1,
        maxEdge / Math.max(crop?.width ?? fullWidth, crop?.height ?? fullHeight),
      );
      const outputWidth = Math.max(1, Math.round((crop?.width ?? fullWidth) * cropScale));
      const outputHeight = Math.max(1, Math.round((crop?.height ?? fullHeight) * cropScale));
      // Crop in the native image pixel space before resizing, so the image and
      // coordinates match the visible region the model asked for.
      const kx = size.width / fullWidth;
      const ky = size.height / fullHeight;
      const cropped = crop
        ? image.crop({
            x: Math.round(crop.x * kx),
            y: Math.round(crop.y * ky),
            width: Math.max(1, Math.round(crop.width * kx)),
            height: Math.max(1, Math.round(crop.height * ky)),
          })
        : image;
      const resized = cropped.resize({ width: outputWidth, height: outputHeight });
      const pixels = resized.resize({ width: 32, height: 24 }).toBitmap();
      let visual = "";
      for (let i = 0; i < pixels.length; i += 4)
        visual += Math.min(
          15,
          Math.floor((pixels[i]! + pixels[i + 1]! + pixels[i + 2]!) / 48),
        ).toString(16);
      const elements: unknown = sampleOnly
        ? []
        : JSON.parse((await window.webContents.executeJavaScript(DOM_OBSERVATION)) as string);
      const zoom = window.webContents.getZoomFactor();
      const originX = crop?.x ?? 0;
      const originY = crop?.y ?? 0;
      const mapped = Array.isArray(elements)
        ? elements.map((raw: Record<string, unknown>) => ({
            ...raw,
            x: Math.round(
              ((Number(raw.x) * zoom) / bounds.width - originX / fullWidth) *
                fullWidth *
                (outputWidth / (crop?.width ?? fullWidth)),
            ),
            y: Math.round(
              ((Number(raw.y) * zoom) / bounds.height - originY / fullHeight) *
                fullHeight *
                (outputHeight / (crop?.height ?? fullHeight)),
            ),
          }))
        : [];
      return {
        target,
        geometry: JSON.stringify({ ...bounds, zoom }),
        width: outputWidth,
        height: outputHeight,
        fullWidth,
        fullHeight,
        ...(crop ? { crop } : {}),
        maxEdge,
        image: includeImage ? resized.toPNG().toString("base64") : "",
        visual,
        elements: mapped,
      };
    }
    const native = parseNativeComputerWindow(
      await nativeComputerRequest(
        await this.nativeHelper(),
        {
          action: sampleOnly ? "sample" : "inspect",
          includeImage,
          ...(options?.crop ? { crop: options.crop } : {}),
          ...(options?.maxEdge !== undefined ? { maxEdge: options.maxEdge } : {}),
          handle: nativeComputerHandle(target),
          identity: target.identity,
        },
        signal,
      ),
    );
    this.entry(target);
    if ((includeImage && !native.image) || !native.width || !native.height)
      throw new Error("Paint returned an empty capture.");
    return {
      target: native,
      geometry: native.geometry,
      width: native.width,
      height: native.height,
      ...(native.fullWidth !== undefined ? { fullWidth: native.fullWidth } : {}),
      ...(native.fullHeight !== undefined ? { fullHeight: native.fullHeight } : {}),
      ...(native.crop ? { crop: native.crop } : {}),
      maxEdge: options?.maxEdge,
      image: native.image ?? "",
      visual: native.visual,
      elements: native.elements ?? [],
    };
  }

  private async show(target: ComputerTarget, frame: ComputerObservation): Promise<void> {
    const entry = this.entry(target);
    let bounds: Rectangle;
    if (entry.window) bounds = entry.window.getContentBounds();
    else {
      const p = parseNativeComputerWindow(frame.target);
      bounds = physicalWindowBounds({
        x: p.x,
        y: p.y,
        width: p.nativeWidth,
        height: p.nativeHeight,
      });
    }
    await this.overlay.show(bounds, () => {
      this.controller.stop("escape");
    });
    const generation = ++this.watchGeneration;
    // Stop while the model is thinking too, not only at the next tool call.
    this.watchedWindow = this.options.windowForOwner(entry.owner);
    const stop = () => this.controller.stop("window-changed", entry.owner);
    this.watchedWindow?.webContents.on("did-start-navigation", stop);
    this.watchedWindow?.on("closed", stop);
    this.detachWindow = () => {
      if (this.watchedWindow && !this.watchedWindow.isDestroyed()) {
        this.watchedWindow.webContents.removeListener("did-start-navigation", stop);
        this.watchedWindow.removeListener("closed", stop);
      }
    };
    let checking = false;
    this.watch = setInterval(() => {
      if (checking || this.waitingForWindow) return;
      checking = true;
      Promise.resolve()
        .then(async () => {
          this.entry(target);
          if (target.kind !== "pigui") {
            const status = await this.nativeReadiness(target);
            if (generation !== this.watchGeneration) return;
            this.controller.setPaused(entry.owner, !status.ready);
            await this.presentReadiness(status);
          } else if (entry.window) this.overlay.setBounds(entry.window.getContentBounds());
        })
        .catch((error: unknown) => {
          if (generation !== this.watchGeneration) return;
          this.controller.stop(
            `window-unavailable: ${error instanceof Error ? error.message : String(error)}`,
            entry.owner,
          );
        })
        .finally(() => {
          checking = false;
        });
    }, 350);
  }

  private hide(): void {
    this.watchGeneration++;
    if (this.watch) clearInterval(this.watch);
    this.watch = undefined;
    this.detachWindow?.();
    this.detachWindow = undefined;
    this.watchedWindow = undefined;
    this.overlay.hide();
    this.inputMode = "background";
  }

  private async nativeReadiness(
    target: ComputerTarget,
    action?: ComputerAction,
    frame?: ComputerFrame,
  ): Promise<{ ready: boolean; reason: string; window?: unknown }> {
    const status = await nativeComputerRequest(await this.nativeHelper(), {
      ...action,
      input_mode: action ? (action.input_mode ?? "background") : this.inputMode,
      action: "status",
      handle: nativeComputerHandle(target),
      identity: target.identity,
      geometry: frame?.geometry,
      width: frame?.width,
      height: frame?.height,
    });
    if (
      !status ||
      typeof status !== "object" ||
      !("ready" in status) ||
      typeof status.ready !== "boolean" ||
      !("reason" in status) ||
      typeof status.reason !== "string"
    )
      throw new Error("Invalid window readiness response.");
    return status as { ready: boolean; reason: string; window?: unknown };
  }

  private async presentReadiness(status: {
    ready: boolean;
    reason: string;
    window?: unknown;
  }): Promise<void> {
    if (status.window) {
      const bounds = parseNativeComputerWindow(status.window);
      this.overlay.setBounds(
        physicalWindowBounds({
          x: bounds.x,
          y: bounds.y,
          width: bounds.nativeWidth,
          height: bounds.nativeHeight,
        }),
      );
    }
    await this.overlay.setPaused(!status.ready, status.reason !== "window-hidden");
  }

  private async waitUntilReady(
    target: ComputerTarget,
    signal: AbortSignal,
    action?: ComputerAction,
    frame?: ComputerFrame,
  ): Promise<void> {
    if (target.kind === "pigui") return;
    // Background input never depends on the user's foreground window or pointer.
    if (action?.input_mode !== "system") return;
    this.waitingForWindow = true;
    try {
      await this.overlay.setWaiting(true);
      for (;;) {
        signal.throwIfAborted();
        this.entry(target);
        const status = await this.nativeReadiness(target, action, frame);
        signal.throwIfAborted();
        this.controller.setPaused(this.entry(target).owner, !status.ready);
        await this.presentReadiness(status);
        if (status.ready) return;
        await delay(350, undefined, { signal });
      }
    } finally {
      this.waitingForWindow = false;
      await this.overlay.setWaiting(false);
    }
  }

  private async perform(
    target: ComputerTarget,
    action: ComputerAction,
    frame: ComputerFrame,
    signal: AbortSignal,
  ): Promise<void> {
    const entry = this.entry(target);
    const point = action.action === "drag" ? action.points?.[0] : action;
    if (entry.window) {
      const window = entry.window;
      const bounds = window.getContentBounds();
      const mapped = (p: { x?: number; y?: number }) => ({
        x: Math.round(((p.x ?? 0) * bounds.width) / frame.width),
        y: Math.round(((p.y ?? 0) * bounds.height) / frame.height),
      });
      const check = () => {
        signal.throwIfAborted();
        this.entry(target);
      };
      const move = async (p: { x?: number; y?: number }) => {
        check();
        const coords = mapped(p);
        await this.overlay.move(coords.x, coords.y);
        check();
        return coords;
      };
      switch (action.action) {
        case "click": {
          const coords = await move(action);
          window.webContents.sendInputEvent({
            type: "mouseDown",
            ...coords,
            button: "left",
            clickCount: 1,
          });
          try {
            check();
          } finally {
            if (!window.isDestroyed())
              window.webContents.sendInputEvent({
                type: "mouseUp",
                ...coords,
                button: "left",
                clickCount: 1,
              });
          }
          break;
        }
        case "drag": {
          let last = await move(action.points![0]!);
          window.webContents.sendInputEvent({
            type: "mouseDown",
            ...last,
            button: "left",
            clickCount: 1,
          });
          try {
            for (const p of action.points!.slice(1)) {
              last = await move(p);
              window.webContents.sendInputEvent({
                type: "mouseMove",
                ...last,
                button: "left",
                modifiers: ["leftbuttondown"],
              });
              await delay(8, undefined, { signal });
            }
          } finally {
            if (!window.isDestroyed())
              window.webContents.sendInputEvent({
                type: "mouseUp",
                ...last,
                button: "left",
                clickCount: 1,
              });
          }
          break;
        }
        case "type":
          check();
          await window.webContents.insertText(action.text!);
          break;
        case "key": {
          check();
          const ctrl = action.key!.startsWith("Ctrl+");
          const keyCode = ctrl ? action.key!.slice(5) : action.key!.replace("Arrow", "");
          const modifiers: "control"[] = ctrl ? ["control"] : [];
          window.webContents.sendInputEvent({ type: "keyDown", keyCode, modifiers });
          window.webContents.sendInputEvent({ type: "keyUp", keyCode, modifiers });
          break;
        }
        case "scroll": {
          const coords = await move(action);
          window.webContents.sendInputEvent({
            type: "mouseWheel",
            ...coords,
            deltaY: action.delta!,
            deltaX: 0,
          });
          break;
        }
      }
    } else {
      const native = parseNativeComputerWindow(frame.target);
      const bounds = physicalWindowBounds({
        x: native.x,
        y: native.y,
        width: native.nativeWidth,
        height: native.nativeHeight,
      });
      if (point?.x !== undefined && point.y !== undefined)
        await this.overlay.move(
          (point.x * bounds.width) / frame.width,
          (point.y * bounds.height) / frame.height,
        );
      this.inputMode = action.input_mode ?? "background";
      await nativeComputerRequest(
        await this.nativeHelper(),
        {
          ...action,
          input_mode: action.input_mode ?? "background",
          handle: nativeComputerHandle(target),
          identity: target.identity,
          geometry: frame.geometry,
          width: frame.width,
          height: frame.height,
        },
        signal,
        (point) => {
          this.overlay
            .move((point.x * bounds.width) / frame.width, (point.y * bounds.height) / frame.height)
            .catch(() => this.controller.stop("overlay-failed", entry.owner));
        },
      );
      const last = action.points?.at(-1);
      if (last && !signal.aborted)
        await this.overlay.move(
          (last.x * bounds.width) / frame.width,
          (last.y * bounds.height) / frame.height,
        );
    }
    // The controller waits for bounded visual stability after input.
  }

  dispose(): void {
    this.disposed = true;
    this.controller.stop("shutdown");
    this.hide();
    closeNativeComputerSessions();
  }
}
