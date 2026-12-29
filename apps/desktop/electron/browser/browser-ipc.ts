import type { BrowserWindow } from "electron";
import { desktopIpc, type BrowserBounds } from "../../contracts/ipc";
import { mainFrameHandler } from "../ipc/main-frame-ipc";
import { scaleBrowserBounds } from "./browser-bounds";
import type { BrowserViewManager } from "./browser-view";

function parseBounds(raw: unknown): BrowserBounds | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object") throw new Error("Invalid browser bounds.");
  const value = raw as Record<string, unknown>;
  const numbers = ["x", "y", "width", "height"].map((key) => Number(value[key]));
  if (!numbers.every((entry) => Number.isFinite(entry))) throw new Error("Invalid browser bounds.");
  const [x, y, width, height] = numbers as [number, number, number, number];
  return { x, y, width, height };
}

/** Browser panel IPC: main-frame only, one shared page per window. */
export function registerBrowserIpc(
  getWindow: () => BrowserWindow | null,
  getBrowser: () => BrowserViewManager | undefined,
): void {
  const handleMainFrame = mainFrameHandler({
    windowForSender(sender) {
      const window = getWindow();
      if (!window || window.isDestroyed() || sender !== window.webContents)
        throw new Error("Browser IPC is main-frame only.");
      return window;
    },
  });
  const browser = (): BrowserViewManager => {
    const current = getBrowser();
    if (!current) throw new Error("Browser is unavailable.");
    return current;
  };
  handleMainFrame(desktopIpc.browserSetBounds, parseBounds, (bounds, { contents }) => {
    browser().setBounds(scaleBrowserBounds(bounds, contents.getZoomFactor()));
  });
  handleMainFrame(
    desktopIpc.browserGetState,
    () => undefined,
    () => browser().state(),
  );
  handleMainFrame(
    desktopIpc.browserNavigate,
    (raw) => {
      if (typeof raw !== "string") throw new Error("Browser URL must be a string.");
      return raw;
    },
    (url) => browser().navigate(url),
  );
  handleMainFrame(
    desktopIpc.browserBack,
    () => undefined,
    () => {
      browser().back();
    },
  );
  handleMainFrame(
    desktopIpc.browserForward,
    () => undefined,
    () => {
      browser().forward();
    },
  );
  handleMainFrame(
    desktopIpc.browserReload,
    () => undefined,
    () => {
      browser().reload();
    },
  );
  handleMainFrame(
    desktopIpc.browserPick,
    () => undefined,
    () => browser().pickElement(),
  );
}
