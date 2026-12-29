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
      `/out:${join(output, "pi-sandbox-windows.exe")}`,
      join(desktop, "sandbox/windows/PiSandbox.cs"),
    ],
    { stdio: "inherit", windowsHide: true },
  );
}
