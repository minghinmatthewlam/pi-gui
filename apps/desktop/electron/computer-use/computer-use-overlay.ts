import { BrowserWindow, globalShortcut, screen, type Rectangle } from "electron";

/** No preload, network or input interception. This surface carries no system capability. */
export const computerUseOverlayDocument = `<!doctype html><html lang="ru"><head>
<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<style>
*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;pointer-events:none;user-select:none}
body{--cu-accent:#7267ee;font:13px 'Segoe UI',sans-serif;color:#f8fafc}
.edge{position:fixed;top:0;bottom:0;width:96px;opacity:.8}
.left{left:0;background:linear-gradient(90deg,rgba(114,103,238,.36),rgba(99,146,238,.09) 48%,transparent)}
.right{right:0;background:linear-gradient(270deg,rgba(114,103,238,.36),rgba(99,146,238,.09) 48%,transparent)}
.hint{position:fixed;top:12px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:8px;padding:8px 13px;border:1px solid #ffffff25;border-radius:20px;background:#20212beF;box-shadow:0 3px 14px #0003;white-space:nowrap}
kbd{font:11px 'Segoe UI',sans-serif;line-height:18px;min-width:28px;text-align:center;border:1px solid #ffffff35;border-radius:5px;color:#fff;background:#ffffff12}
#cursor{position:absolute;left:50%;top:50%;width:38px;height:44px;transform:translate(-4px,-4px);filter:drop-shadow(0 2px 3px #0006);will-change:transform}
#cursor path{stroke:var(--cu-accent)}
#pause{display:none}body[data-paused="true"] #pause{display:inline}body[data-paused="true"] #cursor{visibility:hidden}body[data-paused="true"] .edge{opacity:.25}
.dot{height:6px;width:6px;border-radius:50%;background:#b4adff;margin-right:2px}
@media(prefers-reduced-motion:no-preference){body{animation:appear .15s ease-out}@keyframes appear{from{opacity:0}to{opacity:1}}}
</style></head><body><div class="edge left"></div><div class="edge right"></div>
<div class="hint" role="status"><span class="dot"></span><span id="pause">Пауза: вернитесь к окну ·</span><kbd>Esc</kbd><span>Выйти из Computer Use</span></div>
<svg id="cursor" viewBox="0 0 38 44" aria-label="Курсор агента"><path d="M6 5 L31 20 Q34 22 30 23 L19 26 L12 36 Q10 39 9 35 L4 9 Q3 4 6 5 Z" fill="#202020" stroke="#7267ee" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/></svg>
</body></html>`;

export class ComputerUseOverlay {
  private window?: BrowserWindow;
  private registered = false;
  private paused?: boolean;
  private visible = true;
  async show(bounds: Rectangle, stop: () => void): Promise<void> {
    this.hide();
    if (!globalShortcut.register("Escape", stop))
      throw new Error("Escape is unavailable; Computer Use cannot start safely.");
    this.registered = true;
    const window = new BrowserWindow({
      ...bounds,
      show: false,
      frame: false,
      transparent: true,
      focusable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      hasShadow: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        devTools: false,
      },
    });
    this.window = window;
    window.setIgnoreMouseEvents(true);
    window.setContentProtection(true);
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    await window.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(computerUseOverlayDocument)}`,
    );
    if (this.window !== window || window.isDestroyed()) throw new Error("Computer Use stopped.");
    window.showInactive();
  }
  setBounds(bounds: Rectangle): void {
    if (this.window && !this.window.isDestroyed()) this.window.setBounds(bounds);
  }
  async setPaused(paused: boolean, visible = true): Promise<void> {
    const window = this.window;
    if (!window || window.isDestroyed()) return;
    if (this.visible !== visible) {
      this.visible = visible;
      if (visible) window.showInactive();
      else window.hide();
    }
    if (this.paused === paused) return;
    this.paused = paused;
    await window.webContents.executeJavaScript(
      `document.body.dataset.paused=${JSON.stringify(String(paused))}`,
    );
  }
  async setWaiting(waiting: boolean): Promise<void> {
    if (!this.window || this.window.isDestroyed()) return;
    await this.window.webContents.executeJavaScript(
      `document.body.dataset.waiting=${JSON.stringify(String(waiting))}`,
    );
  }
  async move(x: number, y: number): Promise<void> {
    if (!this.window || this.window.isDestroyed()) return;
    await this.window.webContents.executeJavaScript(
      `(()=>{const c=document.getElementById('cursor');c.style.left=${JSON.stringify(x)}+'px';c.style.top=${JSON.stringify(y)}+'px'})()`,
    );
  }
  hide(): void {
    if (this.registered) {
      globalShortcut.unregister("Escape");
      this.registered = false;
    }
    const window = this.window;
    this.window = undefined;
    this.paused = undefined;
    this.visible = true;
    if (window && !window.isDestroyed()) window.destroy();
  }
}

export function physicalWindowBounds(bounds: Rectangle): Rectangle {
  return process.platform === "win32" ? screen.screenToDipRect(null, bounds) : bounds;
}
