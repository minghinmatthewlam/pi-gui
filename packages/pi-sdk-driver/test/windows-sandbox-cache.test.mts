import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { mkdir, mkdtemp, writeFile, readFile, link, symlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import test from "node:test";
import { windowsSandboxOperations } from "../dist/windows-sandbox.js";

const exec = promisify(execFile);
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const storage = resolve(repoRoot, ".artifacts/tool-performance-2026-12-12/sandbox-fixtures");
// Compile this checkout's helper into retained test storage; clean CI need not have desktop build output.
let native = "";
if (process.platform === "win32") {
  await mkdir(storage, { recursive: true });
  const build = await mkdtemp(join(storage, "helper-"));
  native = join(build, "pi-sandbox-windows.exe");
  await exec(
    join(process.env.SystemRoot ?? "C:/Windows", "Microsoft.NET/Framework64/v4.0.30319/csc.exe"),
    [
      "/nologo",
      "/optimize+",
      "/target:exe",
      "/platform:x64",
      "/r:System.Web.Extensions.dll",
      `/out:${native}`,
      resolve(repoRoot, "apps/desktop/sandbox/windows/PiSandbox.cs"),
    ],
    { windowsHide: true },
  );
}
const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
async function fixture(prefix: string) {
  await mkdir(storage, { recursive: true });
  const parent = await mkdtemp(join(storage, prefix));
  const root = join(parent, "workspace");
  await mkdir(root);
  return { parent, root };
}
const options = (onData: (data: Buffer) => void = () => {}, timeout = 10) => ({ onData, timeout });

for (const kind of ["hardlink", "junction"] as const) {
  await test(
    `warm sandbox denies an outside file linked by the host (${kind})`,
    { skip: process.platform !== "win32" },
    async () => {
      const { parent, root } = await fixture(`warm-${kind}-`);
      const outside = join(parent, "private");
      await mkdir(outside);
      const secret = join(outside, "sentinel.txt");
      await writeFile(secret, "PRIVATE_SENTINEL_3917");
      const operation = windowsSandboxOperations(native);
      assert.equal((await operation.exec("Write-Output 'WARMED'", root, options())).exitCode, 0);
      if (kind === "hardlink") await link(secret, join(root, "linked.txt"));
      else await symlink(outside, join(root, "linked"), "junction");
      const path = kind === "hardlink" ? "linked.txt" : "linked/sentinel.txt";
      let output = "";
      const result = await operation.exec(
        `$readDenied=$false; $writeDenied=$false; try { [void][IO.File]::ReadAllText(${quote(path)}) } catch [UnauthorizedAccessException] { $readDenied=$true }; try { [IO.File]::WriteAllText(${quote(path)},'ESCAPED') } catch [UnauthorizedAccessException] { $writeDenied=$true }; if (-not ($readDenied -and $writeDenied)) { Write-Output 'ESCAPED'; exit 22 }; Write-Output 'BLOCKED'`,
        root,
        options((data) => {
          output += data.toString();
        }),
      );
      assert.equal(await readFile(secret, "utf8"), "PRIVATE_SENTINEL_3917", output);
      assert.ok(
        result.exitCode === 125 || (result.exitCode === 0 && output.includes("BLOCKED")),
        output,
      );
      await writeFile(
        join(parent, "result.json"),
        JSON.stringify({ kind, exitCode: result.exitCode, output }),
      );
    },
  );
}

await test(
  "a helper killed before grant cannot enable skipIntegrityScan on the next call",
  { skip: process.platform !== "win32" },
  async () => {
    const { parent, root } = await fixture("pre-grant-timeout-");
    const requests = join(parent, "requests.log");
    const helper = join(parent, "delayed-helper.exe");
    const source = join(parent, "DelayedHelper.cs");
    await writeFile(
      source,
      `using System; using System.IO; using System.Threading; using System.Web.Script.Serialization;
class DelayedHelper { static int Main() {
  var request = new JavaScriptSerializer().Deserialize<System.Collections.Generic.Dictionary<string,object>>(Console.In.ReadToEnd());
  string log = ${JSON.stringify(requests)};
  bool first = !File.Exists(log);
  File.AppendAllText(log, (Convert.ToBoolean(request["skipIntegrityScan"]) ? "skip" : "scan") + "\\n");
  if (first) Thread.Sleep(10000);
  return 0;
} }`,
    );
    await exec(
      join(process.env.SystemRoot ?? "C:/Windows", "Microsoft.NET/Framework64/v4.0.30319/csc.exe"),
      ["/nologo", "/target:exe", "/r:System.Web.Extensions.dll", `/out:${helper}`, source],
      { windowsHide: true },
    );
    const operation = windowsSandboxOperations(helper);
    assert.equal((await operation.exec("probe", root, options(undefined, 1))).exitCode, 124);
    assert.equal((await operation.exec("probe", root, options())).exitCode, 0);
    assert.equal((await operation.exec("probe", root, options())).exitCode, 0);
    const observed = (await readFile(requests, "utf8")).trim().split("\n");
    assert.deepEqual(observed, ["scan", "scan", "skip"]);
  },
);

await test(
  "a revoked cached grant revalidates the workspace before granting a host-added hardlink",
  { skip: process.platform !== "win32" },
  async () => {
    const { parent, root } = await fixture("revoked-grant-");
    const secret = join(parent, "outside.txt");
    await writeFile(secret, "PRIVATE_SENTINEL_4821");
    const operation = windowsSandboxOperations(native);
    assert.equal((await operation.exec("Write-Output 'WARMED'", root, options())).exitCode, 0);
    const ps = join(
      process.env.SystemRoot ?? "C:/Windows",
      "System32/WindowsPowerShell/v1.0/powershell.exe",
    );
    await exec(
      ps,
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `$ErrorActionPreference='Stop'; $acl=[IO.Directory]::GetAccessControl(${quote(root)}); $removed=0; foreach ($rule in $acl.GetAccessRules($true,$false,[Security.Principal.SecurityIdentifier])) { if ($rule.IdentityReference.Value -like 'S-1-15-2-*') { [void]$acl.RemoveAccessRuleSpecific($rule); $removed++ } }; if ($removed -eq 0) { throw 'No cached grant to revoke' }; [IO.Directory]::SetAccessControl(${quote(root)},$acl)`,
      ],
      { windowsHide: true },
    );
    await link(secret, join(root, "linked.txt"));
    let output = "";
    const result = await operation.exec(
      "try { [void][IO.File]::ReadAllText('linked.txt'); Write-Output 'ESCAPED'; exit 22 } catch [UnauthorizedAccessException] { Write-Output 'BLOCKED' }",
      root,
      options((data) => {
        output += data.toString();
      }),
    );
    assert.ok(
      result.exitCode === 125 || (result.exitCode === 0 && output.includes("BLOCKED")),
      output,
    );
    assert.equal(await readFile(secret, "utf8"), "PRIVATE_SENTINEL_4821");
  },
);

await test(
  "sandbox sessions isolate cwd/env and cancellation, and recover after errors",
  { skip: process.platform !== "win32" },
  async () => {
    const a = await fixture("session-a-"),
      b = await fixture("session-b-");
    const left = windowsSandboxOperations(native),
      right = windowsSandboxOperations(native);
    const controller = new AbortController();
    let outputA = "",
      outputB = "";
    const cancelled = left.exec(
      "$env:PI_PERF_MARKER='LEFT'; Write-Output 'LEFT_STARTED'; Start-Sleep -Seconds 20; [IO.File]::WriteAllText('finished.txt','bad')",
      a.root,
      {
        onData(data) {
          outputA += data.toString();
          if (outputA.includes("LEFT_STARTED")) controller.abort();
        },
        timeout: 30,
        signal: controller.signal,
      },
    );
    const independent = right.exec(
      "$env:PI_PERF_MARKER='RIGHT'; [IO.File]::WriteAllText('own.txt',$env:PI_PERF_MARKER); Write-Output 'RIGHT_HEALTHY'",
      b.root,
      options((data) => {
        outputB += data.toString();
      }),
    );
    const results = await Promise.allSettled([cancelled, independent]);
    assert.equal(results[0]!.status, "rejected");
    assert.equal(results[1]!.status, "fulfilled");
    if (results[1]!.status === "fulfilled") assert.equal(results[1]!.value.exitCode, 0, outputB);
    assert.equal(await readFile(join(b.root, "own.txt"), "utf8"), "RIGHT");
    await assert.rejects(readFile(join(a.root, "finished.txt")), /ENOENT/);
    let health = "";
    assert.equal(
      (
        await left.exec(
          "if ($env:PI_PERF_MARKER) { exit 44 }; [IO.File]::WriteAllText('health.txt','LEFT_RECOVERED'); Write-Output 'NEXT_HEALTHY'",
          a.root,
          options((data) => {
            health += data.toString();
          }),
        )
      ).exitCode,
      0,
      health,
    );
    assert.equal(await readFile(join(a.root, "health.txt"), "utf8"), "LEFT_RECOVERED");
    assert.match(health, /NEXT_HEALTHY/);
    assert.doesNotMatch(health, /RIGHT/);
    let errorOutput = "";
    assert.equal(
      (
        await left.exec(
          "[Console]::Error.WriteLine('EXPECTED_STDERR'); exit 7",
          a.root,
          options((data) => {
            errorOutput += data.toString();
          }),
        )
      ).exitCode,
      7,
    );
    assert.match(errorOutput, /EXPECTED_STDERR/);
    await writeFile(
      join(a.parent, "isolation.json"),
      JSON.stringify({
        results: results.map((r) => r.status),
        outputA,
        outputB,
        health,
        errorOutput,
      }),
    );
  },
);

await test(
  "a cached hint cannot bypass the integrity entry limit before a fresh grant",
  { skip: process.platform !== "win32" },
  async () => {
    const { parent, root } = await fixture("entry-limit-");
    const original = await readFile(
      resolve(repoRoot, "apps/desktop/sandbox/windows/PiSandbox.cs"),
      "utf8",
    );
    const marker = "if (++entries > 200000)";
    assert.equal(
      original.split(marker).length,
      2,
      "production limit remains explicit and unchanged",
    );
    // Exercise the real native guard with a lowered fixture-only threshold, avoiding 200001 files.
    const source = join(parent, "ReducedLimitSandbox.cs"),
      helper = join(parent, "reduced-limit.exe");
    await writeFile(source, original.replace(marker, "if (++entries > 16)"));
    await exec(
      join(process.env.SystemRoot ?? "C:/Windows", "Microsoft.NET/Framework64/v4.0.30319/csc.exe"),
      [
        "/nologo",
        "/optimize+",
        "/target:exe",
        "/platform:x64",
        "/r:System.Web.Extensions.dll",
        `/out:${helper}`,
        source,
      ],
      { windowsHide: true },
    );
    for (let i = 0; i < 17; i++) await writeFile(join(root, `entry-${i}.txt`), "");
    const result = spawnSync(helper, [], {
      input: JSON.stringify({
        root,
        executable: join(
          process.env.SystemRoot ?? "C:/Windows",
          "System32/WindowsPowerShell/v1.0/powershell.exe",
        ),
        args: [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "[IO.File]::WriteAllText('ran.txt','BAD')",
        ],
        runtimeRoots: [],
        timeoutMs: 10000,
        skipIntegrityScan: true,
      }),
      encoding: "utf8",
      windowsHide: true,
      timeout: 15000,
    });
    assert.equal(result.status, 125, result.stdout + result.stderr);
    assert.match(result.stderr, /too large to validate safely/i);
    await assert.rejects(readFile(join(root, "ran.txt")), /ENOENT/);
    const control = await fixture("entry-limit-control-");
    assert.equal(
      (
        await windowsSandboxOperations(helper).exec(
          "Write-Output 'ALLOWED'",
          control.root,
          options(),
        )
      ).exitCode,
      0,
    );
    await writeFile(
      join(parent, "result.json"),
      JSON.stringify(
        {
          productionLimit: 200000,
          fixtureLimit: 16,
          entries: 17,
          cachedHint: true,
          exitCode: result.status,
          stderr: result.stderr,
          meaning: "Reduced-threshold native branch proof; actual 200000-entry timing not measured",
        },
        null,
        2,
      ),
    );
  },
);
