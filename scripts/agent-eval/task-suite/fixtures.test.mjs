import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { TASKS, TASK_SUITE_VERSION } from "./tasks.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = resolve(here, "..", "fixtures");

test("T01 keeps the discount bug isolated from the clean cart tasks", async () => {
  const t01 = TASKS.find((task) => task.id === "T01");
  assert.equal(t01?.fixture, "cart-js-discount-bug");
  for (const id of ["T04", "T05", "T06", "T14", "T20"]) {
    const task = TASKS.find((row) => row.id === id);
    assert.equal(task?.fixture, "cart-js", id);
  }
  const buggy = await import(
    pathToFileURL(join(fixtures, "cart-js-discount-bug", "src", "cart.js")).href
  );
  const clean = await import(pathToFileURL(join(fixtures, "cart-js", "src", "cart.js")).href);
  assert.equal(buggy.applyDiscount(100, 0.1), 80);
  assert.equal(clean.applyDiscount(100, 0.1), 90);
  assert.equal(TASK_SUITE_VERSION, 8);
});

test("canonical detailed prompts cover T04/T05/T12/T15 contracts", () => {
  const prompts = Object.fromEntries(TASKS.map((task) => [task.id, task.prompt]));
  assert.match(prompts.T04, /src\/cart\.js` не меняй/);
  assert.match(prompts.T05, /два параллельных вызова при остатке 1/);
  assert.match(prompts.T12, /возвращай 404/);
  assert.match(prompts.T15, /loadSettings\(path\).*path \+ "\.bak"/);
});

test("T08 fixture declares its TypeScript toolchain and prompt installs it", () => {
  const t08 = TASKS.find((task) => task.id === "T08");
  assert.equal(t08?.fixture, "ledger-types");
  assert.match(t08?.prompt ?? "", /pnpm install/);
  const pkg = JSON.parse(readFileSync(join(fixtures, "ledger-types", "package.json"), "utf8"));
  assert.equal(pkg.devDependencies?.typescript, "5.9.3");
});

test("the clean cart baseline has no unrelated failing cart test", () => {
  const root = join(fixtures, "cart-js");
  const result = spawnSync(process.execPath, ["--test", "test/cart.test.js"], {
    cwd: root,
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const source = readFileSync(join(root, "src", "cart.js"), "utf8");
  assert.doesNotMatch(source, /\*\s*2\s*;/);
  assert.match(source, /price\s*-\s*price\s*\*\s*rate\s*;/);
});
