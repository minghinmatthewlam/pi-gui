import { randomBytes } from "node:crypto";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { join, relative as relativePath } from "node:path";
import type { BashOperations } from "@earendil-works/pi-coding-agent";

/**
 * One restricted shell per workspace instead of one AppContainer process per command.
 *
 * A one-shot launch measured ~880 ms here: 55 ms .NET start, 27 ms AppContainer
 * profile, ~310 ms CreateProcess inside the container and ~330 ms PowerShell 5.1
 * startup. Paying those once leaves only the command itself, so the host keeps the
 * launcher and one container shell alive and runs each command in a fresh runspace
 * (no variables, functions or drives leak between commands).
 *
 * The launcher owns the job object, so killing it kills the shell and every
 * descendant: timeout and abort keep the one-shot semantics exactly, and the next
 * command transparently starts a new shell.
 */
export interface WindowsSandboxHostOptions {
  readonly helperPath: string;
  readonly root: string;
  readonly runtimeRoots?: readonly string[];
  /** Shell lifetime cap; the launcher exits at the deadline and the host respawns. */
  readonly sessionTimeoutMs?: number;
  /** Idle time after which the shell is closed; the next command starts a new one. */
  readonly idleTimeoutMs?: number;
  /** Overridable for tests; defaults to Windows PowerShell, as the one-shot path. */
  readonly executable?: string;
  readonly onHostDiagnostic?: (text: string) => void;
}

export interface WindowsSandboxHost {
  exec: BashOperations["exec"];
  dispose(): void;
}

const DEFAULT_SESSION_TIMEOUT_MS = 1_800_000;
const DEFAULT_IDLE_TIMEOUT_MS = 60_000;

function defaultExecutable(): string {
  return join(
    process.env.SystemRoot ?? "C:/Windows",
    "System32/WindowsPowerShell/v1.0/powershell.exe",
  );
}

function quoteLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/**
 * The container cannot traverse ancestors of the granted workspace (only the root and
 * its children are authorized), so every location is expressed through the one drive
 * rooted at the workspace, exactly like the one-shot launcher does.
 */
function workspaceTarget(root: string, cwd: string): string {
  const nested = relativePath(root, cwd);
  if (nested.length === 0) return "PiWorkspace:\\";
  if (nested.startsWith("..") || /^[a-z]:/i.test(nested))
    throw new Error(`Working directory is outside the Pi sandbox: ${cwd}`);
  return `PiWorkspace:\\${nested.replaceAll("/", "\\")}`;
}

/**
 * Runs inside the container. Every request opens its own runspace on the console host,
 * so native commands keep streaming straight to the shared pipe while shell state
 * cannot leak into the next request. Environment changes are reverted after each
 * command because `$env:` is process-wide, not runspace-wide.
 */
export function sandboxShellScript(root: string, nonce: string): string {
  return [
    `$nonce = ${quoteLiteral(nonce)}`,
    `$root = ${quoteLiteral(root)}`,
    // The per-command runspace is fresh, so the drive root is interpolated into the
    // prefix as a literal instead of a variable that only the driver runspace has.
    '$rootArg = "\'" + $root.Replace("\'", "\'\'") + "\'"',
    "$ErrorActionPreference = 'Continue'",
    "$ProgressPreference = 'SilentlyContinue'",
    "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)",
    'function Write-Frame([string]$text) { [Console]::Out.Write($text + "`n"); [Console]::Out.Flush() }',
    "$baseline = @{}",
    "foreach ($name in [Environment]::GetEnvironmentVariables('Process').Keys) {",
    "  $baseline[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')",
    "}",
    "New-PSDrive -Name PiWorkspace -PSProvider FileSystem -Root $root | Out-Null",
    "Set-Location PiWorkspace:\\",
    'Write-Frame "$nonce ready"',
    "$in = [Console]::In",
    "while ($true) {",
    "  $line = $in.ReadLine()",
    "  if ($null -eq $line) { break }",
    "  if ($line.Trim().Length -eq 0) { continue }",
    "  $request = $line | ConvertFrom-Json",
    "  $id = [string]$request.id",
    "  $target = [string]$request.target",
    "  $exit = 1",
    "  $runspace = $null",
    "  $shell = $null",
    '  Write-Frame "$nonce start $id"',
    "  try {",
    "    $runspace = [runspacefactory]::CreateRunspace()",
    "    $runspace.Open()",
    "    $shell = [powershell]::Create()",
    "    $shell.Runspace = $runspace",
    '    $prefix = "`$ErrorActionPreference = \'Continue\'; New-PSDrive -Name PiWorkspace -PSProvider FileSystem -Root " + $rootArg + " | Out-Null; Set-Location -LiteralPath \'" + $target + "\'; " + "`n"',
    "    [void]$shell.AddScript($prefix + '& { ' + [string]$request.command + ' } | ForEach-Object { [Console]::Out.WriteLine([string]$_) }')",
    "    [void]$shell.Invoke()",
    // Native stderr arrives as error records here (PowerShell captures it instead of
    // writing to the shared handle). `$ErrorActionPreference` stays 'Continue' so those
    // records cannot abort a build mid-stream; they are replayed as data, while a real
    // cmdlet failure (any record that is not NativeCommand*) still fails the command.
    // `$Error` is deliberately not consulted: it also holds exceptions the command caught.
    "    $nativeErrors = @($shell.Streams.Error | Where-Object { $_.FullyQualifiedErrorId -like 'NativeCommand*' })",
    "    $cmdletErrors = @($shell.Streams.Error | Where-Object { $_.FullyQualifiedErrorId -notlike 'NativeCommand*' })",
    "    foreach ($record in $nativeErrors) { Write-Frame $record.ToString() }",
    "    foreach ($record in $cmdletErrors) { Write-Frame $record.ToString() }",
    "    $last = $runspace.SessionStateProxy.GetVariable('LASTEXITCODE')",
    "    $exit = 0",
    "    if ($null -ne $last) { $exit = [int]$last } elseif ($cmdletErrors.Count -gt 0) { $exit = 1 }",
    "  } catch {",
    "    $inner = $_.Exception",
    "    while ($null -ne $inner.InnerException) { $inner = $inner.InnerException }",
    "    Write-Frame $inner.Message",
    "    $exit = 1",
    "  } finally {",
    "    if ($null -ne $shell) { $shell.Dispose() }",
    "    if ($null -ne $runspace) { $runspace.Close(); $runspace.Dispose() }",
    "    $current = [Environment]::GetEnvironmentVariables('Process')",
    "    foreach ($name in @($current.Keys)) {",
    "      if (-not $baseline.ContainsKey($name)) {",
    "        [Environment]::SetEnvironmentVariable($name, $null, 'Process')",
    "      }",
    "    }",
    "    foreach ($name in $baseline.Keys) {",
    "      if ([Environment]::GetEnvironmentVariable($name, 'Process') -ne $baseline[$name]) {",
    "        [Environment]::SetEnvironmentVariable($name, $baseline[$name], 'Process')",
    "      }",
    "    }",
    "  }",
    '  Write-Frame "$nonce exit $id $exit"',
    "}",
  ].join("\n");
}

interface PendingCommand {
  readonly id: string;
  readonly onData: (data: Buffer) => void;
  readonly resolve: (result: { exitCode: number }) => void;
  readonly reject: (error: Error) => void;
}

export function createWindowsSandboxHost(options: WindowsSandboxHostOptions): WindowsSandboxHost {
  const nonce = randomBytes(16).toString("hex");
  const executable = options.executable ?? defaultExecutable();
  const runtimeRoots = [...(options.runtimeRoots ?? [])];
  const sessionTimeoutMs = options.sessionTimeoutMs ?? DEFAULT_SESSION_TIMEOUT_MS;
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  let child: ChildProcessWithoutNullStreams | undefined;
  let buffer = "";
  let pending: PendingCommand | undefined;
  let disposed = false;
  let queue: Promise<unknown> = Promise.resolve();
  let idle: ReturnType<typeof setTimeout> | undefined;

  /** Closes an unused shell so it does not hold a hidden PowerShell process open. */
  const armIdle = () => {
    if (idle) clearTimeout(idle);
    if (idleTimeoutMs <= 0) return;
    idle = setTimeout(() => {
      idle = undefined;
      if (pending) return;
      child?.kill();
      child = undefined;
      buffer = "";
    }, idleTimeoutMs);
    // An idle shell must never keep a short-lived caller alive by itself.
    idle.unref?.();
  };

  const handleFrame = (line: string) => {
    const body = line.endsWith("\r") ? line.slice(0, -1) : line;
    if (body === `${nonce} ready` || body.startsWith(`${nonce} start `)) return;
    if (body.startsWith(`${nonce} exit `)) {
      const [, , id, code] = body.split(" ");
      if (!pending || pending.id !== id) return;
      const finished = pending;
      pending = undefined;
      finished.resolve({ exitCode: Number(code) });
      armIdle();
      return;
    }
    // Keep the line terminator the command wrote: PowerShell emits CRLF here and the
    // one-shot path forwards those bytes unchanged.
    pending?.onData(Buffer.from(`${line}\n`, "utf8"));
  };

  /** Drops the current shell and settles its command. The next exec starts a new one. */
  const abandon = (settle: (command: PendingCommand) => void) => {
    const running = pending;
    pending = undefined;
    if (child) {
      child.kill();
      child = undefined;
    }
    buffer = "";
    if (running) settle(running);
  };

  const start = (): ChildProcessWithoutNullStreams => {
    if (child) return child;
    const config = {
      root: options.root,
      runtimeRoots,
      executable,
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        Buffer.from(sandboxShellScript(options.root, nonce), "utf16le").toString("base64"),
      ],
      timeoutMs: sessionTimeoutMs,
      skipIntegrityScan: false,
    };
    const spawned = spawn(
      options.helperPath,
      ["--serve", Buffer.from(JSON.stringify(config), "utf8").toString("base64")],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
    );
    child = spawned;
    spawned.stdout.setEncoding("utf8");
    spawned.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let index = buffer.indexOf("\n");
      while (index >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        handleFrame(line);
        index = buffer.indexOf("\n");
      }
    });
    spawned.stderr.setEncoding("utf8");
    spawned.stderr.on("data", (chunk: string) => options.onHostDiagnostic?.(chunk));
    spawned.once("error", (error) => {
      if (child === spawned) child = undefined;
      abandon((running) =>
        running.reject(new Error(`Pi sandbox could not start; no host fallback: ${error.message}`)),
      );
    });
    spawned.once("close", (code) => {
      if (child !== spawned) return;
      child = undefined;
      abandon((running) =>
        running.reject(
          new Error(
            `The Pi sandbox shell ended before this command finished (launcher exit ${String(code)}).`,
          ),
        ),
      );
    });
    return spawned;
  };

  return {
    exec: (command, cwd, { onData, signal, timeout }) =>
      new Promise<{ exitCode: number }>((resolve, reject) => {
        if (disposed) {
          reject(new Error("The Pi sandbox host was disposed."));
          return;
        }
        if (signal?.aborted) {
          reject(new Error("aborted"));
          return;
        }
        const runOnce = () => {
          let shell: ChildProcessWithoutNullStreams;
          try {
            shell = start();
          } catch (error) {
            reject(error as Error);
            return;
          }
          const id = randomBytes(8).toString("hex");
          const finish = { settled: false };
          const settle = (result: { exitCode: number }) => {
            if (finish.settled) return;
            finish.settled = true;
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
            resolve(result);
          };
          const fail = (error: Error) => {
            if (finish.settled) return;
            finish.settled = true;
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
            reject(error);
          };
          const onAbort = () =>
            abandon((running) =>
              running.reject(
                new Error("Command aborted; the Pi sandbox process tree was stopped."),
              ),
            );
          const timer =
            timeout === undefined
              ? undefined
              : setTimeout(() => {
                  onData(Buffer.from("Pi sandbox command timed out.\n"));
                  abandon((running) => running.resolve({ exitCode: 124 }));
                }, timeout * 1000);
          pending = { id, onData, resolve: settle, reject: fail };
          signal?.addEventListener("abort", onAbort, { once: true });
          let target: string;
          try {
            target = workspaceTarget(options.root, cwd);
          } catch (error) {
            pending = undefined;
            fail(error as Error);
            return;
          }
          shell.stdin.write(`${JSON.stringify({ id, command, target })}\n`);
        };
        // One command at a time: the shell answers in order and the UI expects that.
        queue = queue.then(runOnce, runOnce);
      }),
    dispose: () => {
      disposed = true;
      if (idle) clearTimeout(idle);
      idle = undefined;
      abandon((running) => running.reject(new Error("The Pi sandbox host was disposed.")));
    },
  };
}
