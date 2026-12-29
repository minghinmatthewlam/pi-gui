import assert from "node:assert/strict";
import test from "node:test";
import {
  findGitBashOnWindowsPath,
  windowsPathSearchEntries,
} from "../dist/npm-package-fallback.js";

await test("finds Git Bash beside Git installed on a custom drive before WSL", () => {
  const files = new Set(["G:\\Git\\cmd\\git.exe", "G:\\Git\\bin\\bash.exe"]);
  assert.equal(
    findGitBashOnWindowsPath("C:\\Windows\\System32;G:\\Git\\cmd", (path) => files.has(path)),
    "G:\\Git\\bin\\bash.exe",
  );
  assert.equal(
    findGitBashOnWindowsPath("C:\\Windows\\System32", (path) => files.has(path)),
    undefined,
  );
});

await test("translates a POSIX-style PATH inherited from Git Bash/MSYS", () => {
  assert.deepEqual(windowsPathSearchEntries("/c/Windows/System32:/g/Git/cmd"), [
    "C:\\Windows\\System32",
    "G:\\Git\\cmd",
  ]);
  // A Windows PATH keeps its ";" entries untouched.
  assert.deepEqual(windowsPathSearchEntries("C:\\Windows;G:\\Git\\cmd"), [
    "C:\\Windows",
    "G:\\Git\\cmd",
  ]);
});

await test("finds Git Bash through a POSIX-style PATH", () => {
  const files = new Set(["G:\\Git\\cmd\\git.exe", "G:\\Git\\bin\\bash.exe"]);
  assert.equal(
    findGitBashOnWindowsPath("/c/Windows/System32:/g/Git/cmd", (path) => files.has(path)),
    "G:\\Git\\bin\\bash.exe",
  );
});
