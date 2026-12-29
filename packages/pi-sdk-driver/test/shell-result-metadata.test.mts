import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import {
  effectiveShellCwd,
  isSearchNoMatchResult,
  isStandaloneSearchCommand,
  shellBackgroundKind,
  shellResultHint,
} from "../dist/shell-result-metadata.js";

await test("tracks leading literal cd and Set-Location segments", () => {
  const base = resolve("C:/workspace");
  assert.equal(effectiveShellCwd("cargo test", base), base);
  assert.equal(effectiveShellCwd("cd native && cargo test --quiet", base), resolve(base, "native"));
  assert.equal(
    effectiveShellCwd(`Set-Location 'packages/app'; cargo test`, base),
    resolve(base, "packages/app"),
  );
  assert.equal(effectiveShellCwd('cd "a/b" && cd ../c && echo ok', base), resolve(base, "a/c"));
  assert.equal(
    effectiveShellCwd("cd $TARGET && cargo test", base),
    base,
    "dynamic paths must not be guessed",
  );
});

await test("detects PowerShell, cmd and POSIX background launches conservatively", () => {
  assert.equal(shellBackgroundKind("Start-Process notepad -PassThru"), "powershell-background");
  assert.equal(shellBackgroundKind("start /b server.exe"), "cmd-background");
  assert.equal(shellBackgroundKind("sleep 5 &"), "posix-background");
  assert.equal(shellBackgroundKind("nohup tool > out.log 2>&1 &"), "posix-background");
  assert.equal(shellBackgroundKind("echo ok 2>&1"), undefined);
  assert.equal(shellBackgroundKind("echo a && echo b"), undefined);
});

await test("builds a visible metadata hint only when needed", () => {
  const base = resolve("C:/workspace");
  assert.equal(shellResultHint({ cwd: base, baseCwd: base }), undefined);
  assert.equal(
    shellResultHint({ cwd: resolve(base, "native"), baseCwd: base }),
    `[Shell cwd: ${resolve(base, "native")}]`,
  );
  const background = shellResultHint({
    cwd: base,
    baseCwd: base,
    background: "powershell-background",
  });
  assert.match(background ?? "", /Shell background \(powershell-background\)/);
  assert.match(background ?? "", /verify its result or PID/);
});

await test("standalone search no-match normalization is conservative", () => {
  assert.equal(isStandaloneSearchCommand("rg -n TODO src"), true);
  assert.equal(isStandaloneSearchCommand("rg -n 'a|b' src"), true);
  assert.equal(isStandaloneSearchCommand("rg -n TODO src; echo done"), false);
  assert.equal(isStandaloneSearchCommand("rg -n TODO src | Select-Object -First 1"), false);
  assert.equal(isStandaloneSearchCommand("rg -n TODO src > out.txt"), false);
  assert.equal(isStandaloneSearchCommand("grep -r TODO src"), true);
  assert.equal(isSearchNoMatchResult("rg -n TODO src", 1, "Command exited with code 1"), true);
  assert.equal(
    isSearchNoMatchResult("rg -n TODO src", 1, "(no output)\n\nCommand exited with code 1"),
    true,
  );
  assert.equal(isSearchNoMatchResult("rg -n TODO src", 1, ""), true);
  assert.equal(isSearchNoMatchResult("rg -n TODO src", 1, "rg: unrecognized file type"), false);
  assert.equal(isSearchNoMatchResult("rg -n TODO src", 2, "Command exited with code 2"), false);
  assert.equal(
    isSearchNoMatchResult("rg -n TODO src; echo done", 1, "Command exited with code 1"),
    false,
  );
});
