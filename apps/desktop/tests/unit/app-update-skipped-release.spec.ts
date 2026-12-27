import { expect, test } from "@playwright/test";
import { AppUpdater, type AppUpdaterHost } from "../../electron/platform/app-updater";

/**
 * The updater's decision logic is platform-agnostic: an injected adapter and host facts
 * drive the same AppUpdater code the packaged app uses, without Electron or a real feed.
 */
function fakeUpdater(behavior: {
  readonly availability: string;
  readonly failFirstDownload?: boolean;
  readonly failAlways?: boolean;
}) {
  const state = { disableDifferentialDownload: false, downloads: 0, events: [] as string[] };
  const handlers = new Map<string, Array<(payload: unknown) => void>>();
  const emit = (name: string, payload?: unknown) => {
    for (const handler of handlers.get(name) ?? []) handler(payload);
  };
  const updater = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    logger: undefined as unknown,
    get disableDifferentialDownload() {
      return state.disableDifferentialDownload;
    },
    set disableDifferentialDownload(value: boolean) {
      state.disableDifferentialDownload = value;
      state.events.push(`differential=${value}`);
    },
    setFeedURL() {
      return updater;
    },
    on(name: string, handler: (payload: unknown) => void) {
      handlers.set(name, [...(handlers.get(name) ?? []), handler]);
      return updater;
    },
    async checkForUpdates() {
      emit("checking-for-update");
      emit("update-available", { version: behavior.availability });
      return { updateInfo: { version: behavior.availability } };
    },
    async downloadUpdate() {
      state.downloads += 1;
      state.events.push(
        `download#${state.downloads}:differential=${state.disableDifferentialDownload}`,
      );
      if (behavior.failAlways || (behavior.failFirstDownload && state.downloads === 1)) {
        const error = new Error("differential download failed: blockmap mismatch");
        emit("error", error);
        throw error;
      }
      emit("update-downloaded", { version: behavior.availability });
    },
    quitAndInstall() {},
  };
  return { updater, state };
}

const windowsHost: AppUpdaterHost = { isPackaged: true, platform: "win32" };

test("skipped release 1.4.1 -> 1.4.3 retries a failed differential download as a full download", async () => {
  const { updater, state } = fakeUpdater({ availability: "1.4.3", failFirstDownload: true });
  const instance = new AppUpdater(
    () => undefined,
    updater as unknown as ConstructorParameters<typeof AppUpdater>[1],
    windowsHost,
  );
  await instance.check();
  const result = await instance.download();
  expect(result.status).toBe("ready");
  expect(result.version).toBe("1.4.3");
  expect(state.downloads).toBe(2);
  expect(state.events).toContain("download#1:differential=false");
  expect(state.events).toContain("download#2:differential=true");
});

test("a full download that also fails ends in error without looping", async () => {
  const { updater, state } = fakeUpdater({ availability: "1.4.3", failAlways: true });
  const instance = new AppUpdater(
    () => undefined,
    updater as unknown as ConstructorParameters<typeof AppUpdater>[1],
    windowsHost,
  );
  await instance.check();
  const result = await instance.download();
  expect(result.status).toBe("error");
  expect(state.downloads).toBe(2);
});

test("portable builds stay inert", async () => {
  const { updater } = fakeUpdater({ availability: "1.4.3" });
  const instance = new AppUpdater(
    () => undefined,
    updater as unknown as ConstructorParameters<typeof AppUpdater>[1],
    { isPackaged: true, platform: "win32", portableExecutableDir: "C:/portable" },
  );
  expect(instance.supported).toBe(false);
  expect((await instance.download()).status).toBe("idle");
});
