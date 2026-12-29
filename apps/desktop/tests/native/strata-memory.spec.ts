import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { readDesktopMemoryUsage } from "../../electron/platform/desktop-memory";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
} from "../helpers/electron-app";

test("Windows sampler detects a Strata-named process independently from LM Studio", async () => {
  test.skip(process.platform !== "win32", "Windows private working set sampler");
  const folder = await mkdtemp(join(tmpdir(), "pi-strata-memory-proof-"));
  const exe = join(folder, "strata.exe");
  await copyFile(process.execPath, exe);
  // An owned Node fixture with the engine's process name exercises real Win32 counters.
  const child = spawn(
    exe,
    [
      "-e",
      "globalThis.held = Buffer.alloc(16*1024*1024, 1); process.stdout.write('ready'); setInterval(()=>{},1000)",
    ],
    {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  try {
    await once(child.stdout!, "data");
    await expect
      .poll(() => readDesktopMemoryUsage(true).strataPrivateWorkingSetBytes, {
        timeout: 15000,
        intervals: [1000],
      })
      .toBeGreaterThan(8 * 1024 ** 2);
    const sample = readDesktopMemoryUsage(true);
    expect(sample.systemTotalBytes).toBeGreaterThan(sample.systemUsedBytes);
    expect(sample.llamaServerPrivateWorkingSetBytes).toBeGreaterThanOrEqual(0);
    await test.info().attach("native-memory-sample", {
      body: JSON.stringify(sample),
      contentType: "application/json",
    });
    const harness = await launchDesktop(await makeUserDataDir(), {
      initialWorkspaces: [await makeWorkspace("native-strata-memory")],
      scrubProviderEnv: true,
      envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
      testMode: "foreground",
    });
    try {
      const window = await harness.firstWindow();
      await createNamedThread(window, "Strata memory");
      await expect(window.getByTestId("header-memory")).toContainText(/Strata \d+\.\d (?:MiB|GiB)/);
      await window.screenshot({ path: test.info().outputPath("strata-header.png") });
    } finally {
      await harness.close();
    }
  } finally {
    const closed = once(child, "close");
    child.kill();
    await closed;
  }
});
