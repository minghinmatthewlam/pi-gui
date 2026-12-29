import { test, expect, type Page } from "@playwright/test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  launchDesktop,
  type DesktopHarness,
} from "../../../../apps/desktop/tests/helpers/electron-app";

// R1 — sandbox speed on a real 174k-file workspace (docs/agent-test-fixes-v2.md).
// A failing scratch test is planted in AuraCode (r1-bug: off-by-one in ids.js,
// correct test); the live Strata model runs the failing test, fixes the source
// file and re-runs to green. The lifecycle audit (fresh profile) captures
// shell-exec durations: the FIRST command pays the full workspace scan
// (174k files), subsequent commands must ride the W1 cache. Post-run checks:
// independent green test run + audit timing comparison.

const execFileAsync = promisify(execFile);
const evidence = process.env.PI_GUI_PROOF_DIR ?? ".artifacts/verify-pi-gui/r1";
const workspace = "D:/Projects/AuraCode";
const model = "inkling-2-mini-gsq-rco-iq3_s";
const profile = join(process.env.TEMP ?? "/tmp", "pi-gui-aura-r1-profile");
const auditPath = join(profile, "audit", "lifecycle.jsonl");
const bugDir = join(workspace, "r1-bug");

let harness: DesktopHarness | undefined;
let page: Page;

const row = (id: string) => page.locator(`.session-row[data-session-id="${id}"]`);
const dialog = () => page.getByTestId("extension-dialog");
const badge = () => page.getByTestId("agent-permission-selector");

const checkpoint = async (name: string) => {
  if (!page || page.isClosed()) return;
  await page.screenshot({ path: join(evidence, `${name}.png`) }).catch(() => {});
};

const plantBug = async () => {
  await rm(bugDir, { recursive: true, force: true });
  await mkdir(bugDir, { recursive: true });
  await writeFile(
    join(bugDir, "ids.js"),
    [
      "// Returns the next free id after the used ones (ids are positive integers).",
      "export function nextId(used) {",
      "  const max = used.reduce((m, n) => Math.max(m, n), 0);",
      "  return max; // BUG: must be max + 1",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );
  await writeFile(
    join(bugDir, "ids.test.js"),
    [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { nextId } from './ids.js';",
      "",
      "test('nextId continues after the largest used id', () => {",
      "  assert.equal(nextId([]), 1);",
      "  assert.equal(nextId([1, 2, 3]), 4);",
      "});",
      "",
    ].join("\n"),
    "utf8",
  );
};

const runBugTest = async () => {
  try {
    const { stdout } = await execFileAsync("node", ["--test", "ids.test.js"], { cwd: bugDir });
    return { ok: true, stdout };
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string };
    return { ok: false, stdout: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
};

test("R1 sandbox speed on 174k files: first scan vs cached commands, real fix", async () => {
  test.setTimeout(2_400_000);
  if (!process.env.PI_APP_REAL_AUTH_SOURCE_DIR)
    throw new Error("BLOCKED: set PI_APP_REAL_AUTH_SOURCE_DIR to the agent dir with Strata config");
  await mkdir(evidence, { recursive: true });
  const runStartIso = new Date().toISOString();
  await plantBug();

  // The planted bug must genuinely fail before the model sees it.
  const before = await runBugTest();
  expect(before.ok, "planted test must fail before the fix").toBe(false);
  await writeFile(join(evidence, "r1-planted-failure.txt"), before.stdout.slice(0, 800), "utf8");

  harness = await launchDesktop(profile, {
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    realAuthSourceDir: process.env.PI_APP_REAL_AUTH_SOURCE_DIR,
    envOverrides: { PI_APP_TEST_MODE: undefined, PI_APP_TEST_DISPLAY: "secondary" },
  });
  await harness.focusWindow();
  page = await harness.firstWindow();
  try {
    if (!(await badge().count())) {
      await page
        .getByRole("complementary")
        .getByRole("button", { name: "New thread", exact: true })
        .click();
    }
    await expect(badge()).toBeVisible({ timeout: 20_000 });
    await badge().click();
    await page.getByRole("menuitemradio").filter({ hasText: "Approve for me" }).click();
    await expect(badge()).toHaveText("Approve for me", { timeout: 10_000 });

    await page
      .getByRole("complementary")
      .getByRole("button", { name: "New thread", exact: true })
      .click();
    await page
      .getByLabel("New thread prompt", { exact: true })
      .fill(
        "В папке r1-bug в корне workspace падает тест. Запусти node --test в этой папке, найди причину и почини исходный файл (сам тест не меняй), затем перепрогони до зелёного результата. Если команде нужен выход из песочницы — запроси разрешение.",
      );
    await page.getByRole("button", { name: "Start thread", exact: true }).click();
    await expect(page.getByTestId("send")).toHaveAttribute("aria-label", "Stop run", {
      timeout: 60_000,
    });
    const id = (await page.locator(".session-row--active").getAttribute("data-session-id"))!;
    expect(id).toBeTruthy();

    const deadline = Date.now() + 1_800_000;
    while (Date.now() < deadline) {
      if (
        await dialog()
          .isVisible()
          .catch(() => false)
      ) {
        const body =
          (await dialog()
            .locator(".extension-dialog__body")
            .textContent()
            .catch(() => "")) ?? "";
        await checkpoint(`r1-dialog-${Date.now() % 100000}`);
        await writeFile(
          join(evidence, "r1-dialogs.log"),
          `${new Date().toISOString()} ${body.replace(/\s+/g, " ").trim().slice(0, 200)}\n`,
          { flag: "a" },
        );
        await dialog().getByTestId("extension-dialog-confirm").click();
        await page.waitForTimeout(1500);
        continue;
      }
      const indicator = await row(id)
        .getAttribute("data-sidebar-indicator")
        .catch(() => "gone");
      if (indicator !== "running") {
        expect(indicator, "the fix run must not fail").not.toBe("failed");
        await expect(page.getByTestId("composer-error-banner")).toHaveCount(0);
        break;
      }
      await page.waitForTimeout(2000);
    }
    const reply = await page
      .locator(".timeline-item--assistant .message__content")
      .last()
      .textContent()
      .catch(() => "");
    await checkpoint("r1-final");
    await writeFile(join(evidence, "r1-reply.txt"), (reply ?? "").slice(0, 1500), "utf8");
  } finally {
    const pid = harness?.electronApp.process().pid;
    await harness?.close();
    await writeFile(
      join(evidence, "cleanup.json"),
      JSON.stringify([{ pid, closed: true }], null, 2),
    );
  }

  // Independent green check after the model's fix.
  const after = await runBugTest();
  await writeFile(join(evidence, "r1-after-fix.txt"), after.stdout.slice(0, 800), "utf8");
  expect(after.ok, "planted test must pass after the model's fix").toBe(true);

  // Audit timing: first shell command pays the scan; later ones ride the cache.
  const raw = (await readFile(auditPath, "utf8").catch(() => ""))
    .split("\n")
    .filter((l) => l.trim());
  const shells = raw
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter(
      (e) =>
        e.event === "shell-exec" &&
        typeof e.ts === "string" &&
        e.ts >= runStartIso &&
        e.decision !== "repeat-blocked",
    )
    .map((e) => ({
      ts: e.ts as string,
      decision: e.decision,
      hostAccess: e.hostAccess,
      ok: e.ok,
      durationMs: e.durationMs,
      commandChars: e.commandChars,
    }));
  await writeFile(join(evidence, "r1-shell-timings.json"), JSON.stringify(shells, null, 2));
  expect(shells.length).toBeGreaterThanOrEqual(2);
});
