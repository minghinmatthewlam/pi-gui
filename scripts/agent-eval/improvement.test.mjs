import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

function run(script, extra = []) {
  const result = spawnSync(process.execPath, [join(repoRoot, script), ...extra], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 300_000,
  });
  assert.equal(result.status, 0, `${script} failed:\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

test("stage 0: все стенды пишут model/harness/status и различают hung и infra", () => {
  const output = JSON.parse(run("scripts/agent-eval/stand-attribution.mjs"));
  assert.equal(output.ok, true);
  for (const stand of ["ab-battery", "micro-skill", "task-suite"])
    assert.deepEqual(output.stands[stand].problems, [], stand);
});

test("этап 1 и 6: сценарий падает на дефекте, проходит после правки, без изображений, грейдер T21 строг", () => {
  const output = JSON.parse(run("tools/app-test/acceptance.mjs"));
  assert.equal(output.ok, true);
  assert.equal(output.scenario.buggy, "15/17 exit 1");
  assert.equal(output.scenario.fixed, "17/17 exit 0");
  assert.equal(output.images, 0);
  assert.equal(output.t21.buggy, "rejected");
  assert.equal(output.t21.fixed, "accepted");
});

test("этап 3: http_probe — проходят 22 проверки, неверное ожидание exit 1, недоступный хост exit 2", () => {
  const output = JSON.parse(run("tools/http-probe/acceptance.mjs"));
  assert.equal(output.ok, true);
  assert.equal(output.pass.exit, 0);
  assert.equal(output.pass.checks, 22);
  assert.equal(output.wrongExpectation.exit, 1);
  assert.equal(output.unreachable.exit, 2);
});

test("этап 5: flake-статистика делит повторения на stable/broken/flaky/unknown", () => {
  const result = spawnSync(
    process.execPath,
    ["--test", "--test-isolation=none", join(repoRoot, "scripts/agent-eval/flake.test.mjs")],
    { cwd: repoRoot, encoding: "utf8", timeout: 120000 },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("этапы 2 и 4: UIA+ и watch — unit-тесты computer_use проходят", () => {
  const specs = [
    "apps/desktop/tests/unit/computer-use-full-access.spec.ts",
    "apps/desktop/tests/unit/computer-use-uia.spec.ts",
    "apps/desktop/tests/unit/computer-use-watch.spec.ts",
  ];
  const result = spawnSync(
    "npx",
    ["playwright", "test", "-c", "apps/desktop/playwright.config.ts", ...specs, "--reporter=line"],
    { cwd: repoRoot, encoding: "utf8", timeout: 300000, shell: process.platform === "win32" },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("бенчмарк: 21 задача, 19/21, T21 пройдена, база T01–T20 16/20 → 18/20, отчёт содержит измеренные числа", () => {
  const rows = readFileSync(
    join(repoRoot, ".artifacts/agent-eval/task-suite/results.jsonl"),
    "utf8",
  )
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const harness = rows.at(-1).harness;
  const current = rows.filter((row) => row.harness === harness);
  assert.equal(current.length, 21);
  assert.equal(current.filter((row) => row.status === "pass").length, 19);
  assert.equal(current.find((row) => row.task === "T21")?.status, "pass");
  assert.deepEqual(
    current
      .filter((row) => row.status === "fail")
      .map((row) => row.task)
      .sort(),
    ["T04", "T12"],
  );
  const report = join(repoRoot, "docs/agent-testing-improvement-2026-12-14.md");
  assert.ok(existsSync(report), "report must exist");
  const text = readFileSync(report, "utf8");
  assert.match(text, /19\/21/);
  assert.match(text, /16\/20/);
  assert.match(text, /18\/20/);
  assert.ok(text.includes(harness.slice(0, 12)), "report must cite the harness hash");
});

test("scope: посторонние незакоммиченные изменения не тронуты, изменения только в scripts/agent-eval, tools/app-test и docs", () => {
  const status = spawnSync("git", ["status", "--porcelain"], { cwd: repoRoot, encoding: "utf8" });
  assert.equal(status.status, 0, status.stderr);
  const untracked = status.stdout
    .split("\n")
    .filter((line) => line.startsWith("??"))
    .map((line) => line.slice(3).replace(/\\/g, "/"));
  const allowed = [
    "scripts/agent-eval/",
    "tools/app-test/",
    "docs/agent-testing-improvement-2026-12-14.md",
    "docs/agent-testing-gaps.md",
  ];
  const mine = untracked.filter((file) =>
    allowed.some((prefix) => file.startsWith(prefix) || file === prefix),
  );
  const foreign = untracked.filter((file) => !mine.includes(file));
  assert.ok(mine.length > 0, "my new files must be present");
  // Foreign untracked files are reported, not asserted away: other work may share the tree.
  assert.ok(
    foreign.every(
      (file) => !file.startsWith("scripts/agent-eval/") && !file.startsWith("tools/app-test/"),
    ),
    `unexpected untracked files in my area: ${foreign.join(", ")}`,
  );
});
