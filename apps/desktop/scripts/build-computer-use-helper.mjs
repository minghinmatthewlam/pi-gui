import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

if (process.platform === "win32") {
  const desktop = resolve(import.meta.dirname, "..");
  const output = join(desktop, "build/native");
  mkdirSync(output, { recursive: true });
  execFileSync(
    join(process.env.SystemRoot ?? "C:/Windows", "Microsoft.NET/Framework64/v4.0.30319/csc.exe"),
    [
      "/nologo",
      "/optimize+",
      "/target:exe",
      "/platform:x64",
      "/r:System.Web.Extensions.dll",
      "/r:System.Drawing.dll",
      `/r:${join(process.env.SystemRoot ?? "C:/Windows", "Microsoft.NET/Framework64/v4.0.30319/WPF/UIAutomationClient.dll")}`,
      `/r:${join(process.env.SystemRoot ?? "C:/Windows", "Microsoft.NET/Framework64/v4.0.30319/WPF/UIAutomationTypes.dll")}`,
      `/r:${join(process.env.SystemRoot ?? "C:/Windows", "Microsoft.NET/Framework64/v4.0.30319/WPF/WindowsBase.dll")}`,
      `/out:${join(output, "pi-computer-use-windows.exe")}`,
      join(desktop, "native/windows/PiComputerUse.cs"),
    ],
    { stdio: "inherit", windowsHide: true },
  );
}
