import { app } from "electron";
import { autoUpdater } from "electron-updater";
import type { AppUpdateState } from "../../contracts/app-update";

type UpdaterAdapter = Pick<
  typeof autoUpdater,
  | "autoDownload"
  | "autoInstallOnAppQuit"
  | "logger"
  | "disableDifferentialDownload"
  | "setFeedURL"
  | "on"
  | "checkForUpdates"
  | "downloadUpdate"
  | "quitAndInstall"
>;

export interface AppUpdaterHost {
  readonly isPackaged: boolean;
  readonly platform: NodeJS.Platform;
  readonly portableExecutableDir?: string;
}

const INITIAL_CHECK_DELAY_MS = 10_000;
const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
const ERROR_RETRY_DELAY_MS = 5 * 60 * 1000;

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.length > 300 ? `${message.slice(0, 297)}…` : message;
}

/**
 * Downloads published NSIS releases with electron-updater and hands the state to
 * the renderer. Portable builds cannot replace themselves, so they stay idle.
 */
export class AppUpdater {
  readonly supported: boolean;
  private state: AppUpdateState = { status: "idle" };
  private checkInFlight: Promise<AppUpdateState> | undefined;
  private initialTimer: ReturnType<typeof setTimeout> | undefined;
  private interval: ReturnType<typeof setInterval> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  /** Set after a failed differential download so the next download of the same update is full. */
  private fullDownloadRequired = false;

  constructor(
    private readonly broadcast: (state: AppUpdateState) => void,
    private readonly updater: UpdaterAdapter = autoUpdater as UpdaterAdapter,
    host?: AppUpdaterHost,
  ) {
    const facts: AppUpdaterHost = host ?? {
      isPackaged: Boolean((app as { isPackaged?: boolean } | undefined)?.isPackaged),
      platform: process.platform,
      ...(process.env.PORTABLE_EXECUTABLE_DIR !== undefined
        ? { portableExecutableDir: process.env.PORTABLE_EXECUTABLE_DIR }
        : {}),
    };
    this.supported = facts.isPackaged && facts.platform === "win32" && !facts.portableExecutableDir;
    if (!this.supported) return;

    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.logger = console;
    // Staging/test feeds can point the packaged app at a local latest.yml.
    const feedUrl = process.env.PI_APP_UPDATE_FEED_URL?.trim();
    if (feedUrl) updater.setFeedURL({ provider: "generic", url: feedUrl });
    updater.on("checking-for-update", () => this.publish({ status: "checking" }));
    updater.on("update-available", (info) => {
      this.clearErrorRetry();
      this.fullDownloadRequired = false;
      updater.disableDifferentialDownload = false;
      this.publish({ status: "available", version: info.version });
    });
    updater.on("update-not-available", () => {
      this.clearErrorRetry();
      this.publish({ status: "idle" });
    });
    updater.on("download-progress", (progress) => {
      if (this.state.status !== "downloading") return;
      this.publish({
        ...this.state,
        percent: Math.min(100, Math.max(0, Math.round(progress.percent))),
      });
    });
    updater.on("update-downloaded", (info) => {
      this.clearErrorRetry();
      this.publish({ status: "ready", version: info.version });
    });
    updater.on("error", (error) => {
      this.publish({ status: "error", error: errorMessage(error) });
      // A transient network failure must not hide the update for four hours.
      this.scheduleErrorRetry();
    });
  }

  /** Starts the periodic background check; the renderer only reflects the result. */
  start(): void {
    if (!this.supported || this.stopped) return;
    this.initialTimer = setTimeout(() => {
      this.initialTimer = undefined;
      this.checkInBackground();
    }, INITIAL_CHECK_DELAY_MS);
    this.interval = setInterval(() => this.checkInBackground(), CHECK_INTERVAL_MS);
  }

  private checkInBackground(): void {
    this.check().catch((error: unknown) =>
      console.error("[updater] background check failed", error),
    );
  }

  dispose(): void {
    this.stopped = true;
    if (this.initialTimer) clearTimeout(this.initialTimer);
    if (this.interval) clearInterval(this.interval);
    this.clearErrorRetry();
    this.initialTimer = undefined;
    this.interval = undefined;
  }

  private clearErrorRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
  }

  private scheduleErrorRetry(): void {
    if (!this.supported || this.stopped || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      this.checkInBackground();
    }, ERROR_RETRY_DELAY_MS);
  }

  getState(): AppUpdateState {
    return this.state;
  }

  async check(): Promise<AppUpdateState> {
    if (
      !this.supported ||
      this.stopped ||
      this.state.status === "downloading" ||
      this.state.status === "ready"
    ) {
      return this.state;
    }
    if (this.checkInFlight) return this.checkInFlight;
    this.publish({ status: "checking" });
    const run = this.updater
      .checkForUpdates()
      .then(() => this.state)
      .catch((error: unknown) => {
        this.publish({ status: "error", error: errorMessage(error) });
        return this.state;
      })
      .finally(() => {
        this.checkInFlight = undefined;
      });
    this.checkInFlight = run;
    return run;
  }

  async download(): Promise<AppUpdateState> {
    if (!this.supported || this.state.status !== "available") return this.state;
    this.publish({ status: "downloading", version: this.state.version, percent: 0 });
    const version = this.state.version;
    try {
      if (this.fullDownloadRequired) this.updater.disableDifferentialDownload = true;
      await this.updater.downloadUpdate();
      return this.state;
    } catch (error) {
      // A differential download can fail for an update that skips several releases (for
      // example a missing or foreign blockmap from the installed version). Retry once with
      // a plain full download of the same update instead of leaving the user on an error.
      if (!this.fullDownloadRequired) {
        this.fullDownloadRequired = true;
        this.updater.disableDifferentialDownload = true;
        try {
          this.publish({ status: "downloading", version, percent: 0 });
          await this.updater.downloadUpdate();
          return this.state;
        } catch (retryError) {
          error = retryError;
        }
      }
      this.publish({ status: "error", error: errorMessage(error) });
    }
    return this.state;
  }

  /** Installs a fully downloaded update and restarts; no-op unless it is ready. */
  install(): boolean {
    if (!this.supported || this.state.status !== "ready") return false;
    setImmediate(() => this.updater.quitAndInstall(false, true));
    return true;
  }

  /** Test-only: lets core specs drive the button without a published release. */
  publishForTest(state: AppUpdateState): void {
    this.publish(state);
  }

  private publish(state: AppUpdateState): void {
    this.state = state;
    this.broadcast(state);
  }
}
