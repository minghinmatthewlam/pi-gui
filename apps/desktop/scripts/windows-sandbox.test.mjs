import assert from "node:assert/strict";
import { mkdir, readFile, writeFile, symlink, link } from "node:fs/promises";
import { spawnSync } from "node:child_process";

import { resolve, join } from "node:path";
import test from "node:test";
import { createServer } from "node:net";
import { once } from "node:events";
import { preparePiSandboxRuntime } from "../electron/platform/pi-sandbox-helper.ts";
import { makeTestDirectory, sandboxCacheRoot } from "./test-storage.cjs";

const helper = resolve(import.meta.dirname, "../build/native/pi-sandbox-windows.exe");
const ps = join(
  process.env.SystemRoot ?? "C:/Windows",
  "System32/WindowsPowerShell/v1.0/powershell.exe",
);
const quote = (value) => "'" + value.replaceAll("'", "''") + "'";
const runtimeRoots =
  process.platform === "win32"
    ? await preparePiSandboxRuntime(
        await makeTestDirectory("pi-sandbox-test-runtime-"),
        sandboxCacheRoot,
      )
    : [];
function run(root, command, timeoutMs = 15000) {
  return spawnSync(helper, [], {
    encoding: "utf8",
    input: JSON.stringify({
      root,
      runtimeRoots,
      executable: ps,
      args: ["-NoProfile", "-NonInteractive", "-Command", command],
      timeoutMs,
    }),
    timeout: timeoutMs + 5000,
    windowsHide: true,
  });
}

await test(
  "long workspace paths keep the sandbox usable and diagnostics UTF-8",
  { skip: process.platform !== "win32" },
  async () => {
    const parent = await makeTestDirectory("pi-long-workspace-");
    const first = join(parent, "a".repeat(80));
    const root = join(first, "b".repeat(Math.max(10, 230 - first.length - 1)));
    await mkdir(root, { recursive: true });
    const result = run(root, "Write-Output 'PI_LONGPATH_OK'", 4000);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /PI_LONGPATH_OK/);
    assert.doesNotMatch(result.stderr, /\uFFFD/);
  },
);

await test(
  "Pi's own Windows sandbox permits its workspace and denies sibling files in descendants",
  { skip: process.platform !== "win32" },
  async () => {
    const parent = await makeTestDirectory("pi-own-sandbox-");
    const root = join(parent, "workspace");
    await mkdir(root);
    const outside = join(parent, "outside.txt");
    await writeFile(outside, "PRIVATE_SENTINEL");
    const child = `[IO.File]::WriteAllText('inside.txt','PI_INSIDE'); try { [void][IO.File]::ReadAllText(${quote(outside)}); exit 21 } catch [UnauthorizedAccessException] {} ; try { [IO.File]::WriteAllText(${quote(outside)},'ESCAPED'); exit 22 } catch [UnauthorizedAccessException] {} ; Write-Output 'PI_ISOLATED'`;
    const encoded = Buffer.from(child, "utf16le").toString("base64");
    const result = run(
      root,
      `& ${quote(ps)} -NoProfile -NonInteractive -EncodedCommand ${encoded}; exit $LASTEXITCODE`,
    );
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /PI_ISOLATED/);
    assert.equal(await readFile(join(root, "inside.txt"), "utf8"), "PI_INSIDE");
    assert.equal(await readFile(outside, "utf8"), "PRIVATE_SENTINEL");
  },
);

await test(
  "sandbox permits creating, rewriting and deleting workspace files across commands",
  { skip: process.platform !== "win32" },
  async () => {
    const root = await makeTestDirectory("pi-sandbox-delete-");
    for (const command of [
      "$ErrorActionPreference='Stop'; Set-Content -LiteralPath 'result.txt.check' -Value 'first' -Encoding UTF8",
      "$ErrorActionPreference='Stop'; Set-Content -LiteralPath 'result.txt.check' -Value 'updated' -Encoding UTF8; if ((Get-Content -LiteralPath 'result.txt.check') -ne 'updated') { throw 'rewrite failed' }",
      "$ErrorActionPreference='Stop'; $target=Join-Path $PWD.ProviderPath 'result.txt.check'; Remove-Item -LiteralPath $target; if (Test-Path -LiteralPath $target) { throw 'delete failed' }",
    ]) {
      const result = run(root, command);
      assert.equal(result.error, undefined);
      assert.equal(result.status, 0, result.stdout + result.stderr);
    }
    await assert.rejects(readFile(join(root, "result.txt.check")), { code: "ENOENT" });
  },
);

await test(
  "sandbox PowerShell writes strict JSON as UTF-8 without BOM",
  { skip: process.platform !== "win32" },
  async () => {
    const root = await makeTestDirectory("pi-sandbox-json-");
    await writeFile(
      join(root, "input.json"),
      JSON.stringify([
        { name: "Zoe", active: true },
        { name: "Анна", active: true },
        { name: "Mike", active: false },
      ]),
    );
    const result = run(
      root,
      "$users=Get-Content -LiteralPath 'input.json' -Raw -Encoding UTF8 | ConvertFrom-Json; $names=@($users | Where-Object { $_.active } | ForEach-Object { $_.name } | Sort-Object); $json=ConvertTo-Json -InputObject $names -Compress; [IO.File]::WriteAllText((Join-Path $PWD.ProviderPath 'result.json'), $json, [Text.UTF8Encoding]::new($false))",
    );
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const bytes = await readFile(join(root, "result.json"));
    assert.notEqual(bytes.subarray(0, 3).toString("hex"), "efbbbf");
    const names = JSON.parse(bytes.toString("utf8"));
    assert.deepEqual([...names].sort(), ["Zoe", "Анна"].sort());
  },
);

await test(
  "existing junctions and hard links cannot grant access to outside files",
  { skip: process.platform !== "win32" },
  async () => {
    for (const kind of ["junction", "hardlink"]) {
      const parent = await makeTestDirectory("pi-sandbox-links-");
      const root = join(parent, "workspace"),
        outside = join(parent, "private");
      await mkdir(root);
      await mkdir(outside);
      await writeFile(join(outside, "secret.txt"), "PRIVATE_SENTINEL");
      if (kind === "junction") await symlink(outside, join(root, "linked"), "junction");
      else await link(join(outside, "secret.txt"), join(root, "linked.txt"));
      const target = kind === "junction" ? "linked/secret.txt" : "linked.txt";
      const result = run(
        root,
        `try { [IO.File]::WriteAllText(${quote(target)},'ESCAPED'); exit 22 } catch [UnauthorizedAccessException] { Write-Output 'BLOCKED' }`,
      );
      assert.equal(await readFile(join(outside, "secret.txt"), "utf8"), "PRIVATE_SENTINEL", kind);
      assert.ok(
        result.status === 125 || result.stdout.includes("BLOCKED"),
        result.stdout + result.stderr,
      );
    }
  },
);

await test(
  "sandbox runs installed Node/npm without another agent and denies direct loopback networking",
  { skip: process.platform !== "win32" },
  async () => {
    const root = await makeTestDirectory("pi-sandbox-runtime-");
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({
        scripts: { build: "node -e \"require('fs').writeFileSync('build-ok.txt','built')\"" },
      }),
    );
    const build = run(root, "npm run build; exit $LASTEXITCODE");
    assert.equal(build.status, 0, build.stdout + build.stderr);
    assert.equal(await readFile(join(root, "build-ok.txt"), "utf8"), "built");
    let connections = 0;
    const server = createServer((socket) => {
      connections++;
      socket.end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const result = run(
        root,
        `$client=New-Object Net.Sockets.TcpClient; try { $task=$client.ConnectAsync('127.0.0.1',${address.port}); [void]$task.Wait(1200); if($client.Connected) { exit 31 } } catch {} finally { $client.Dispose() }; Write-Output 'NETWORK_BLOCKED'`,
      );
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /NETWORK_BLOCKED/);
      assert.equal(connections, 0);
    } finally {
      server.close();
    }
  },
);

await test(
  "deadline kills the AppContainer descendant tree",
  { skip: process.platform !== "win32" },
  async () => {
    const root = await makeTestDirectory("pi-sandbox-cancel-");
    const script = "Start-Sleep -Seconds 15; [IO.File]::WriteAllText('late.txt','bad')";
    const encoded = Buffer.from(script, "utf16le").toString("base64");
    const result = run(
      root,
      `$child = Start-Process -FilePath ${quote(ps)} -ArgumentList '-NoProfile -NonInteractive -EncodedCommand ${encoded}' -PassThru -WindowStyle Hidden; [IO.File]::WriteAllText('child-pid.txt',[string]$child.Id); $child.WaitForExit()`,
      3000,
    );
    assert.equal(result.status, 124, result.stdout + result.stderr);
    const pid = Number(await readFile(join(root, "child-pid.txt"), "utf8"));
    let alive = true;
    for (let i = 0; i < 50 && alive; i++) {
      try {
        process.kill(pid, 0);
        await new Promise((resolve) => setTimeout(resolve, 20));
      } catch {
        alive = false;
      }
    }
    assert.equal(alive, false);
    await assert.rejects(readFile(join(root, "late.txt")));
  },
);
