import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "@playwright/test";
import {
  listNativeComputerWindows,
  openPaint,
} from "../../electron/computer-use/computer-use-windows";

/** Fresh document, owned by this test worker, positioned on the required secondary display. */
export async function preparePaintTestWindow(helper: string) {
  const before = (await listNativeComputerWindows(helper)).filter(
    (window) => window.kind === "paint",
  );
  await openPaint();
  let candidates = before;
  await expect
    .poll(async () => {
      candidates = (await listNativeComputerWindows(helper)).filter(
        (window) => window.kind === "paint",
      );
      return candidates.some((w) => !before.some((old) => old.identity === w.identity));
    })
    .toBe(true);
  const target = candidates.find((w) => !before.some((old) => old.identity === w.identity))!;
  const dir = await mkdtemp(join(tmpdir(), "pi-computer-use-paint-"));
  const script = join(dir, "position.ps1");
  await writeFile(
    script,
    `param([long]$TargetHandle)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class PiPaintTest{[DllImport("user32.dll")]public static extern bool SetProcessDPIAware();[DllImport("user32.dll")]public static extern bool MoveWindow(IntPtr h,int x,int y,int w,int z,bool r);[DllImport("user32.dll")]public static extern bool SetForegroundWindow(IntPtr h);}'
[PiPaintTest]::SetProcessDPIAware()|Out-Null
$display=[System.Windows.Forms.Screen]::AllScreens|Where-Object {-not $_.Primary}|Select-Object -First 1
if(-not $display){throw 'Secondary display unavailable'}
[PiPaintTest]::MoveWindow([IntPtr]$TargetHandle,$display.WorkingArea.X+80,$display.WorkingArea.Y+60,1100,800,$true)|Out-Null
[PiPaintTest]::SetForegroundWindow([IntPtr]$TargetHandle)|Out-Null
`,
  );
  await promisify(execFile)(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-File", script, target.id.slice(6)],
    { windowsHide: true },
  );
  return { target, dir };
}
