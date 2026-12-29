import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebContentsView, type BrowserWindow, type WebContents } from "electron";
import { isAllowedBrowserUrl, normalizeBrowserUrl } from "../../contracts/browser-url";
import { desktopIpc } from "../../contracts/ipc";

export interface BrowserViewBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface BrowserViewState {
  readonly url: string;
  readonly title: string;
  readonly loading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly error?: string;
}

/** Picked element: selector, tag and visible text, produced inside the page. */
export interface BrowserPick {
  readonly selector: string;
  readonly tag: string;
  readonly text: string;
}

const PICK_SCRIPT = String.raw`(() => new Promise((resolve) => {
  const prior = window.__piBrowserPicker;
  if (prior) prior();
  const highlight = document.createElement('div');
  highlight.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #4c8dff;border-radius:4px;background:rgba(76,141,255,.12)';
  document.documentElement.appendChild(highlight);
  const previousCursor = document.body.style.cursor;
  document.body.style.cursor = 'crosshair';
  const escape = (value) => value.replace(/[^a-zA-Z0-9_-]/g, (char) => '\\' + char);
  const selectorFor = (element) => {
    if (element.id) return '#' + escape(element.id);
    const parts = [];
    let node = element;
    while (node && node.nodeType === 1 && parts.length < 5) {
      let part = node.tagName.toLowerCase();
      if (node.classList && node.classList.length) {
        part += '.' + Array.from(node.classList).slice(0, 2).map(escape).join('.');
      }
      const parent = node.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter((child) => child.tagName === node.tagName);
        if (siblings.length > 1) part += ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')';
      }
      parts.unshift(part);
      if (node.id) break;
      node = parent;
    }
    return parts.join(' > ');
  };
  const cleanup = () => {
    highlight.remove();
    document.body.style.cursor = previousCursor;
    document.removeEventListener('mousemove', move, true);
    document.removeEventListener('click', click, true);
    document.removeEventListener('keydown', key, true);
    if (window.__piBrowserPicker === cancel) delete window.__piBrowserPicker;
  };
  const cancel = () => { cleanup(); resolve(null); };
  const move = (event) => {
    const target = document.elementFromPoint(event.clientX, event.clientY);
    if (!target) return;
    const rect = target.getBoundingClientRect();
    highlight.style.left = rect.left + 'px';
    highlight.style.top = rect.top + 'px';
    highlight.style.width = rect.width + 'px';
    highlight.style.height = rect.height + 'px';
  };
  const click = (event) => {
    event.preventDefault();
    event.stopPropagation();
    const target = event.target instanceof Element ? event.target : document.elementFromPoint(event.clientX, event.clientY);
    cleanup();
    resolve(target ? { selector: selectorFor(target), tag: target.tagName.toLowerCase(), text: (target.innerText || target.textContent || '').trim().slice(0, 300) } : null);
  };
  const key = (event) => { if (event.key === 'Escape') { event.preventDefault(); cancel(); } };
  document.addEventListener('mousemove', move, true);
  document.addEventListener('click', click, true);
  document.addEventListener('keydown', key, true);
  window.__piBrowserPicker = cancel;
}))()`;

const MAX_EVENTS = 60;

/**
 * One shared page for the user and the agent: the workbench Browser panel shows it, and the
 * agent drives the same webContents through the Chrome DevTools Protocol. Sandboxed, an
 * in-memory partition (no shared cookies), any http(s) URL without confirmation.
 */
export class BrowserViewManager {
  private view?: WebContentsView;
  private bounds?: BrowserViewBounds;
  private lastError?: string;
  private readonly consoleErrors: string[] = [];
  private readonly failedRequests: string[] = [];
  private debuggerAttached = false;

  constructor(private readonly window: BrowserWindow) {
    window.once("closed", () => this.dispose());
  }

  private ensureView(): WebContentsView {
    if (this.view) return this.view;
    const view = new WebContentsView({
      webPreferences: {
        partition: "pi-browser",
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    this.view = view;
    this.window.contentView.addChildView(view);
    view.setVisible(false);
    const contents = view.webContents;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.session.setPermissionRequestHandler((_webContents, _permission, callback) =>
      callback(false),
    );
    contents.session.setPermissionCheckHandler(() => false);
    contents.session.on("will-download", (event) => event.preventDefault());
    const block = (event: Electron.Event, url: string) => {
      if (!isAllowedBrowserUrl(url)) event.preventDefault();
    };
    contents.on("will-navigate", block);
    contents.on("will-redirect", block);
    contents.on("did-start-loading", () => this.emit());
    contents.on("did-stop-loading", () => this.emit());
    contents.on("did-navigate", () => this.emit());
    contents.on("did-navigate-in-page", () => this.emit());
    contents.on("page-title-updated", () => this.emit());
    contents.on("did-fail-load", (_event, _code, description, url, isMainFrame) => {
      if (!isMainFrame || description === "ERR_ABORTED") return;
      this.lastError = `Could not load ${url}: ${description}`;
      this.emit();
    });
    this.attachDebugger(contents);
    return view;
  }

  private attachDebugger(contents: WebContents): void {
    if (this.debuggerAttached) return;
    try {
      contents.debugger.attach("1.3");
      this.debuggerAttached = true;
    } catch {
      this.debuggerAttached = false;
      return;
    }
    contents.debugger.on("message", (_event, method, params: Record<string, unknown>) => {
      this.onCdp(method, params);
    });
    for (const domain of ["Runtime.enable", "Log.enable", "Network.enable", "Page.enable"])
      void contents.debugger.sendCommand(domain).catch(() => undefined);
  }

  private onCdp(method: string, params: Record<string, unknown>): void {
    const push = (list: string[], line: string) => {
      list.push(line.slice(0, 240));
      if (list.length > MAX_EVENTS) list.shift();
    };
    if (method === "Runtime.consoleAPICalled") {
      if (params.type !== "error") return;
      const args = Array.isArray(params.args) ? (params.args as Record<string, unknown>[]) : [];
      push(
        this.consoleErrors,
        args.map((arg) => String(arg.value ?? arg.description ?? "")).join(" "),
      );
    } else if (method === "Runtime.exceptionThrown") {
      const details = params.exceptionDetails as { text?: string } | undefined;
      push(this.consoleErrors, details?.text ?? "uncaught exception");
    } else if (method === "Log.entryAdded") {
      const entry = params.entry as { level?: string; text?: string } | undefined;
      if (entry?.level === "error") push(this.consoleErrors, entry.text ?? "log error");
    } else if (method === "Network.responseReceived") {
      const response = params.response as { status?: number; url?: string } | undefined;
      if ((response?.status ?? 0) >= 400)
        push(this.failedRequests, `${response?.status} ${response?.url ?? ""}`);
    } else if (method === "Network.loadingFailed") {
      const error = params.errorText as string | undefined;
      push(this.failedRequests, `${String(params.requestId ?? "request")} ${error ?? "failed"}`);
    }
  }

  private emit(): void {
    if (this.window.isDestroyed()) return;
    this.window.webContents.send(desktopIpc.browserState, this.state());
  }

  state(): BrowserViewState {
    const contents = this.view?.webContents;
    if (!contents || contents.isDestroyed())
      return { url: "", title: "", loading: false, canGoBack: false, canGoForward: false };
    const error = this.lastError;
    this.lastError = undefined;
    const { canGoBack, canGoForward } = this.historyAvailability();
    return {
      url: contents.getURL(),
      title: contents.getTitle(),
      loading: contents.isLoading(),
      canGoBack,
      canGoForward,
      ...(error ? { error } : {}),
    };
  }

  setBounds(bounds: BrowserViewBounds | null): void {
    if (!bounds || bounds.width < 1 || bounds.height < 1) {
      this.view?.setVisible(false);
      return;
    }
    const view = this.ensureView();
    this.bounds = {
      x: Math.max(0, Math.round(bounds.x)),
      y: Math.max(0, Math.round(bounds.y)),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    };
    view.setBounds(this.bounds);
    view.setVisible(true);
  }

  async navigate(input: string): Promise<BrowserViewState> {
    const url = normalizeBrowserUrl(input);
    if (!url) throw new Error("Browser opens http(s) URLs without credentials only.");
    const view = this.ensureView();
    if (!this.bounds) view.setVisible(false);
    this.lastError = undefined;
    try {
      await view.webContents.loadURL(url);
    } catch (error) {
      // Server redirects (e.g. youtube.com -> ?themeRefresh=1) replace the pending load and
      // reject the original loadURL promise with ERR_ABORTED although the page loads.
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes("ERR_ABORTED")) throw error;
    }
    return this.state();
  }

  /**
   * Electron 37.10.3 reports navigationHistory.canGoBack()/canGoForward() as false
   * while the history still has entries around the active one, so derive both from
   * the active index and length.
   */
  private historyAvailability(): { canGoBack: boolean; canGoForward: boolean } {
    const contents = this.view?.webContents;
    if (!contents || contents.isDestroyed()) return { canGoBack: false, canGoForward: false };
    try {
      const history = contents.navigationHistory;
      const index = history.getActiveIndex();
      const length = history.length();
      return { canGoBack: index > 0, canGoForward: index >= 0 && index < length - 1 };
    } catch {
      return {
        canGoBack: contents.navigationHistory.canGoBack(),
        canGoForward: contents.navigationHistory.canGoForward(),
      };
    }
  }

  back(): void {
    // goBack()/goForward() are no-ops in Electron 37.10.3; offset moves work.
    if (this.historyAvailability().canGoBack)
      this.view?.webContents.navigationHistory.goToOffset(-1);
    this.emit();
  }

  forward(): void {
    if (this.historyAvailability().canGoForward)
      this.view?.webContents.navigationHistory.goToOffset(1);
    this.emit();
  }

  reload(): void {
    this.view?.webContents.reload();
  }

  async pickElement(): Promise<(BrowserPick & { url: string }) | null> {
    const contents = this.ensureView().webContents;
    const picked = await this.evaluate<BrowserPick | null>(PICK_SCRIPT);
    return picked ? { ...picked, url: contents.getURL() } : null;
  }

  async evaluate<T = unknown>(expression: string): Promise<T> {
    const contents = this.ensureView().webContents;
    this.attachDebugger(contents);
    const result = (await contents.debugger.sendCommand("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    })) as { result?: { value?: T }; exceptionDetails?: { text?: string } };
    if (result.exceptionDetails)
      throw new Error(result.exceptionDetails.text ?? "Page script failed.");
    return result.result?.value as T;
  }

  async click(selector: string): Promise<void> {
    const rect = await this.evaluate<{ x: number; y: number } | null>(
      `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
    );
    if (!rect) throw new Error(`Element not found: ${selector}`);
    const contents = this.ensureView().webContents;
    this.attachDebugger(contents);
    const base = { x: rect.x, y: rect.y, button: "left", clickCount: 1 };
    await contents.debugger.sendCommand("Input.dispatchMouseEvent", {
      type: "mousePressed",
      ...base,
    });
    await contents.debugger.sendCommand("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      ...base,
    });
  }

  async fill(selector: string, value: string): Promise<void> {
    const ok = await this.evaluate<boolean>(
      `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.focus(); const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set; setter ? setter.call(el, ${JSON.stringify(value)}) : (el.value = ${JSON.stringify(value)}); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`,
    );
    if (!ok) throw new Error(`Element not found: ${selector}`);
  }

  async press(key: string): Promise<void> {
    const keys: Record<string, { code: string; vk: number }> = {
      Enter: { code: "Enter", vk: 13 },
      Tab: { code: "Tab", vk: 9 },
      Escape: { code: "Escape", vk: 27 },
      Backspace: { code: "Backspace", vk: 8 },
      Delete: { code: "Delete", vk: 46 },
      ArrowDown: { code: "ArrowDown", vk: 40 },
      ArrowUp: { code: "ArrowUp", vk: 38 },
      ArrowLeft: { code: "ArrowLeft", vk: 37 },
      ArrowRight: { code: "ArrowRight", vk: 39 },
      Space: { code: "Space", vk: 32 },
    };
    const code = keys[key];
    if (!code) throw new Error(`Key not allowed: ${key}`);
    const contents = this.ensureView().webContents;
    this.attachDebugger(contents);
    const base = {
      key,
      code: code.code,
      windowsVirtualKeyCode: code.vk,
      nativeVirtualKeyCode: code.vk,
    };
    await contents.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", ...base });
    await contents.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  }

  async screenshot(): Promise<string> {
    const contents = this.ensureView().webContents;
    this.attachDebugger(contents);
    const shot = (await contents.debugger.sendCommand("Page.captureScreenshot", {
      format: "png",
    })) as { data?: string };
    if (!shot.data) throw new Error("Screenshot failed.");
    const dir = join(tmpdir(), "pi-gui-browser");
    await mkdir(dir, { recursive: true });
    const file = join(dir, `shot-${Date.now()}.png`);
    await writeFile(file, Buffer.from(shot.data, "base64"));
    return file;
  }

  getConsoleErrors(): readonly string[] {
    return [...this.consoleErrors];
  }

  getFailedRequests(): readonly string[] {
    return [...this.failedRequests];
  }

  clearEvents(): void {
    this.consoleErrors.length = 0;
    this.failedRequests.length = 0;
  }

  dispose(): void {
    const view = this.view;
    this.view = undefined;
    if (!view) return;
    try {
      if (view.webContents.debugger.isAttached()) view.webContents.debugger.detach();
    } catch {
      /* already detached */
    }
    if (!this.window.isDestroyed()) this.window.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }
}
