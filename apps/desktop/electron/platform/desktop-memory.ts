import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { freemem, totalmem } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { DesktopMemoryUsage } from "../../contracts/ipc";

// Compile once per sampler. Each request reads the private working set from Windows.
const samplerScript = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;

public static class ProcessRam
{
    [StructLayout(LayoutKind.Sequential)]
    struct Counters
    {
        public uint Size, PageFaults;
        public UIntPtr PeakWorkingSet, WorkingSet, PeakPagedPool, PagedPool,
            PeakNonPagedPool, NonPagedPool, Pagefile, PeakPagefile, PrivateUsage,
            PrivateWorkingSet;
        public ulong SharedCommit;
    }

    [DllImport("kernel32.dll")]
    static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll")]
    static extern bool K32GetProcessMemoryInfo(IntPtr process, ref Counters counters, uint size);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);

    public static ulong? Sample(string[] names)
    {
        ulong total = 0;
        foreach (var name in names)
        foreach (var process in Process.GetProcessesByName(name))
        {
            using (process)
            {
                IntPtr handle = OpenProcess(0x1000, false, process.Id);
                if (handle == IntPtr.Zero) return null;
                try
                {
                    var counters = new Counters { Size = (uint)Marshal.SizeOf(typeof(Counters)) };
                    if (!K32GetProcessMemoryInfo(handle, ref counters, counters.Size)) return null;
                    total += counters.PrivateWorkingSet.ToUInt64();
                }
                finally { CloseHandle(handle); }
            }
        }
        return total;
    }
}
'@
while ($null -ne [Console]::ReadLine()) {
    $llama = [ProcessRam]::Sample(@('llama-server'))
    $strata = [ProcessRam]::Sample(@('strata', 'strata-inkling', 'strata-hy4', 'strata-vision'))
    $left = if ($null -eq $llama) { '-' } else { [string]$llama }
    $right = if ($null -eq $strata) { '-' } else { [string]$strata }
    [Console]::WriteLine($left + '|' + $right)
}
`;

interface Sampler {
  readonly process: ChildProcessWithoutNullStreams;
  idle?: ReturnType<typeof setTimeout>;
  pending: boolean;
  bytes?: ReturnType<typeof parseProcessMemorySample>;
}

let sampler: Sampler | undefined;
let retryAfter = 0;

export function parseProcessMemorySample(line: string) {
  const parse = (part: string | undefined): number | undefined => {
    if (!part?.trim()) return undefined;
    const value = Number(part);
    return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  };
  const [llama, strata] = line.trim().split("|");
  return { llama: parse(llama), strata: parse(strata) };
}

function startSampler(): Sampler {
  const powershell = join(
    process.env.SystemRoot ?? "C:/Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const child = spawn(
    powershell,
    [
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(samplerScript, "utf16le").toString("base64"),
    ],
    {
      windowsHide: true,
      stdio: "pipe",
    },
  );
  const active: Sampler = { process: child, pending: false };
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    active.bytes = parseProcessMemorySample(line);
    active.pending = false;
  });
  child.stderr.resume();
  child.stdin.on("error", () => undefined);
  child.on("error", () => undefined);
  child.once("close", () => {
    clearTimeout(active.idle);
    lines.close();
    if (sampler === active) {
      sampler = undefined;
      retryAfter = Date.now() + 30_000;
    }
  });
  return active;
}

function processPrivateWorkingSets(): Sampler["bytes"] {
  if (process.platform !== "win32" || Date.now() < retryAfter) return undefined;
  const active = (sampler ??= startSampler());
  clearTimeout(active.idle);
  active.idle = setTimeout(() => {
    sampler = undefined;
    active.process.kill();
  }, 3500);
  active.idle.unref();
  if (!active.pending && active.process.stdin.writable) {
    active.pending = true;
    active.process.stdin.write("\n");
  }
  return active.bytes;
}

export function readDesktopMemoryUsage(sampleProcess: boolean): DesktopMemoryUsage {
  const systemTotalBytes = totalmem();
  const processes = sampleProcess ? processPrivateWorkingSets() : undefined;
  return {
    systemTotalBytes,
    systemUsedBytes: Math.max(0, systemTotalBytes - freemem()),
    llamaServerPrivateWorkingSetBytes: processes?.llama,
    strataPrivateWorkingSetBytes: processes?.strata,
  };
}
