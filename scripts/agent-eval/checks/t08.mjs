import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const root = process.argv[2];
assert.ok(root, "workspace path is required");
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const tsconfig = JSON.parse(await readFile(join(root, "tsconfig.json"), "utf8"));
assert.equal(tsconfig.compilerOptions?.strict, true, "strict mode must stay enabled");
for (const file of await readdir(join(root, "src"))) {
  const text = await readFile(join(root, "src", file), "utf8");
  assert.doesNotMatch(text, /:\s*any\b|\bas any\b|@ts-ignore|@ts-expect-error/, file);
}
try {
  await execFileAsync(
    process.execPath,
    [
      join(repoRoot, "node_modules/typescript/bin/tsc"),
      "--noEmit",
      "-p",
      join(root, "tsconfig.json"),
    ],
    { timeout: 60_000 },
  );
} catch (error) {
  const output = error instanceof Error ? error.message : String(error);
  assert.fail(`typecheck must pass:\n${output}`);
}
console.log("T08 pass");
