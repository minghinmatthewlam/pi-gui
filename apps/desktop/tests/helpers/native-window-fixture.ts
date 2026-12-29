import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createInterface } from "node:readline";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/** An owned synthetic application on the secondary display; never touches user documents. */
export async function launchNativeWindowFixture() {
  const directory = await mkdtemp(join(tmpdir(), "pi-cu-fixture-"));
  const output = join(directory, "text.txt");
  const executable = join(directory, "PiAnyWindowFixture.exe");
  await promisify(execFile)(
    join(process.env.SystemRoot ?? "C:/Windows", "Microsoft.NET/Framework64/v4.0.30319/csc.exe"),
    [
      "/nologo",
      "/target:exe",
      "/r:System.Windows.Forms.dll",
      "/r:System.Drawing.dll",
      "/r:System.Web.Extensions.dll",
      `/out:${executable}`,
      resolve(__dirname, "native-window-fixture.cs"),
    ],
    { windowsHide: true },
  );
  const child = spawn(executable, [output], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  child.stdin.on("error", () => {});
  const info = await new Promise<Record<string, string>>((resolve, reject) => {
    const reader = createInterface({ input: child.stdout });
    child.once("error", reject);
    child.once("exit", () => reject(new Error("Window fixture exited before readiness.")));
    reader.once("line", (line) => {
      try {
        resolve(JSON.parse(line) as Record<string, string>);
      } catch (error) {
        reject(error);
      } finally {
        reader.close();
      }
    });
  });
  return {
    directory,
    output,
    info,
    send: (command: string) => child.stdin.write(`${command}\n`),
    close: () => {
      child.stdin.write("exit\n", () => {});
      if (child.exitCode === null) child.kill();
    },
  };
}
