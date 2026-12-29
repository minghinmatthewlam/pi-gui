import { expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { launchNativeWindowFixture } from "../helpers/native-window-fixture";
import { nativeComputerRequest } from "../../electron/computer-use/computer-use-windows";

const run = promisify(execFile);
const helper = resolve(__dirname, "../../build/native/pi-computer-use-windows.exe");

async function desktopState() {
  const { stdout } = await run(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class PiCuProbe{[StructLayout(LayoutKind.Sequential)]public struct P{public int X;public int Y;}[DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();[DllImport("user32.dll")]public static extern bool GetCursorPos(out P p);}';$p=New-Object PiCuProbe+P;[PiCuProbe]::GetCursorPos([ref]$p)|Out-Null;"$([PiCuProbe]::GetForegroundWindow().ToInt64())|$($p.X)|$($p.Y)"`,
    ],
    { windowsHide: true },
  );
  const [foreground, x, y] = stdout.trim().split("|").map(Number);
  return { foreground, x, y };
}

async function helperProcessCount() {
  const { stdout } = await run(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `@(Get-CimInstance Win32_Process -Filter "Name='pi-computer-use-windows.exe'" | Where-Object { $_.ExecutablePath -eq '${helper.replace(/'/g, "''")}' }).Count`,
    ],
    { windowsHide: true },
  );
  return Number(stdout.trim());
}

test("drives a covered unfocused application window in background mode without moving the pointer or stealing focus", async () => {
  test.skip(process.platform !== "win32", "Windows Computer Use integration.");
  test.setTimeout(90_000);
  const target = await launchNativeWindowFixture();
  const blocker = await launchNativeWindowFixture();
  try {
    // The blocker is launched after the target at the same bounds, so it covers it.
    // Windows may refuse SetForegroundWindow while the user owns the foreground; what
    // matters is that the target is not foreground and our background input never
    // changes whoever currently owns it.
    await nativeComputerRequest(helper, {
      action: "focus",
      handle: blocker.info.handle,
      identity: blocker.info.identity,
    });
    const before = await desktopState();
    expect(before.foreground).not.toBe(Number(target.info.handle));

    const frame = (await nativeComputerRequest(helper, {
      action: "inspect",
      handle: target.info.handle,
      identity: target.info.identity,
    })) as {
      geometry: string;
      width: number;
      height: number;
      elements: { label: string; x: number; y: number }[];
    };
    const edit = frame.elements.find((element) => element.label === "Fixture text")!;
    expect(edit).toBeTruthy();

    const base = {
      handle: target.info.handle,
      identity: target.info.identity,
      geometry: frame.geometry,
      width: frame.width,
      height: frame.height,
      input_mode: "background",
    };

    const status = await nativeComputerRequest(helper, {
      ...base,
      action: "status",
      x: edit.x,
      y: edit.y,
    });
    expect(status).toMatchObject({ ready: true, reason: "ready" });

    await nativeComputerRequest(helper, {
      ...base,
      action: "click",
      x: edit.x,
      y: edit.y,
    });
    await nativeComputerRequest(helper, {
      ...base,
      action: "type",
      text: "Background input verified",
    });
    await expect
      .poll(async () => readFile(target.output, "utf8").catch(() => ""))
      .toBe("Background input verified");
    await nativeComputerRequest(helper, { ...base, action: "key", key: "Backspace" });
    await expect
      .poll(async () => readFile(target.output, "utf8").catch(() => ""))
      .toBe("Background input verifie");
    await nativeComputerRequest(helper, { ...base, action: "type", text: "d" });
    await expect
      .poll(async () => readFile(target.output, "utf8").catch(() => ""))
      .toBe("Background input verified");
    await nativeComputerRequest(helper, {
      ...base,
      action: "scroll",
      x: edit.x,
      y: edit.y,
      delta: 60,
    });
    const after = await desktopState();
    expect(after.foreground, "Background input must keep the user's foreground window.").toBe(
      before.foreground,
    );
    expect(
      { x: after.x, y: after.y },
      "Background input must not move the system pointer.",
    ).toEqual({
      x: before.x,
      y: before.y,
    });
    expect(await helperProcessCount(), "Sequential requests reuse one helper process.").toBe(1);

    const abort = new AbortController();
    const cancelled = nativeComputerRequest(
      helper,
      {
        ...base,
        action: "waitFor",
        label: "Never appears",
        timeoutMs: 3000,
      },
      abort.signal,
    );
    setTimeout(() => abort.abort("test"), 150);
    await expect(cancelled).rejects.toThrow(/stopped/i);
    await new Promise((resolve) => setTimeout(resolve, 250));
    const next = await nativeComputerRequest(helper, {
      ...base,
      action: "waitFor",
      label: "Never appears",
      timeoutMs: 100,
    });
    expect(next).toMatchObject({ found: false, count: 0 });
    const health = await nativeComputerRequest(helper, { ...base, action: "status" });
    expect(health).toMatchObject({ ready: true });
    expect(await helperProcessCount(), "Cancellation must not leak helper processes.").toBe(1);
  } finally {
    blocker.close();
    target.close();
  }
});
