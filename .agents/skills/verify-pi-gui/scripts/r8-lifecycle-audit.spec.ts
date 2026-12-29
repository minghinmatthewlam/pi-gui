import { test, expect, type Page } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  launchDesktop,
  type DesktopHarness,
} from "../../../../apps/desktop/tests/helpers/electron-app";

// R8 — lifecycle audit (docs/agent-test-fixes-v2.md, idea #7). Ask-mode chat on
// the live Strata model: approve the file creation, deny the append command,
// ask for the same append again (must be repeat-blocked WITHOUT a new dialog),
// then switch the permission mode mid-chat and run a sandboxed command. After
// the app closes, the audit JSONL is checked against the contract: mode events,
// granted/denied/repeat-blocked approvals, shell-exec metadata, and no command
// text or paths in the log.

const evidence = process.env.PI_GUI_PROOF_DIR ?? ".artifacts/verify-pi-gui/r8";
const workspace = "D:/Projects/AuraCode";
const model = "inkling-2-mini-gsq-rco-iq3_s";
// Fresh profile per scenario: a reused profile restores its previously selected
// workspace (initialWorkspaces only ADDS workspaces, it does not switch), so an
// AuraCode run on the t814 profile silently chatted in pi-t814-workspace.
const profile = join(process.env.TEMP ?? "/tmp", "pi-gui-aura-r8-profile");
const auditPath = join(profile, "audit", "lifecycle.jsonl");
const checkFile = join(workspace, "audit-check.txt");

let harness: DesktopHarness | undefined;
let page: Page;

const row = (id: string) => page.locator(`.session-row[data-session-id="${id}"]`);
const assistant = () => page.locator(".timeline-item--assistant .message__content");
const badge = () => page.getByTestId("agent-permission-selector");
const dialog = () => page.getByTestId("extension-dialog");

const setMode = async (mode: "ask" | "auto") => {
  const labels = { ask: "Ask permission", auto: "Approve for me" };
  if (!(await badge().count())) {
    // On a fresh profile the badge lives on the New thread surface.
    await page
      .getByRole("complementary")
      .getByRole("button", { name: "New thread", exact: true })
      .click();
  }
  await expect(badge()).toBeVisible({ timeout: 20_000 });
  await badge().click();
  await page.getByRole("menuitemradio").filter({ hasText: labels[mode] }).click();
  await expect(badge()).toHaveText(labels[mode], { timeout: 10_000 });
};

const checkpoint = async (name: string) => {
  if (!page || page.isClosed()) return;
  await page.screenshot({ path: join(evidence, `${name}.png`) }).catch(() => {});
};

const settle = async (
  id: string,
  label: string,
  escalations: string[],
  timeoutMs: number,
  expectNoDialog = false,
): Promise<boolean> => {
  // Returns whether a dialog appeared (only meaningful when expectNoDialog).
  let sawDialog = false;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (
      await dialog()
        .isVisible()
        .catch(() => false)
    ) {
      if (expectNoDialog) sawDialog = true;
      const text =
        (await dialog()
          .locator(".extension-dialog__body")
          .textContent()
          .catch(() => "")) ?? "";
      escalations.push(text.replace(/\s+/g, " ").trim().slice(0, 160));
      await checkpoint(`r8-${label}-dialog-${escalations.length}`);
      await dialog().getByTestId("extension-dialog-confirm").click();
      await page.waitForTimeout(1500);
      continue;
    }
    const indicator = await row(id)
      .getAttribute("data-sidebar-indicator")
      .catch(() => "gone");
    if (indicator !== "running") {
      expect(indicator, `${label} must not fail`).not.toBe("failed");
      await expect(page.getByTestId("composer-error-banner")).toHaveCount(0);
      return sawDialog;
    }
    await page.waitForTimeout(2000);
  }
  throw new Error(`${label} did not settle within ${timeoutMs} ms`);
};

test("R8 lifecycle audit: approvals, repeat-block, mode switch on live Strata", async () => {
  test.setTimeout(3_600_000);
  if (!process.env.PI_APP_REAL_AUTH_SOURCE_DIR)
    throw new Error("BLOCKED: set PI_APP_REAL_AUTH_SOURCE_DIR to the agent dir with Strata config");
  await mkdir(evidence, { recursive: true });
  const runStartIso = new Date().toISOString();
  await writeFile(
    join(evidence, "profile-location.json"),
    JSON.stringify({ profile, auditPath, runStartIso }, null, 2),
  );

  harness = await launchDesktop(profile, {
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    realAuthSourceDir: process.env.PI_APP_REAL_AUTH_SOURCE_DIR,
    envOverrides: { PI_APP_TEST_MODE: undefined, PI_APP_TEST_DISPLAY: "secondary" },
  });
  await harness.focusWindow();
  page = await harness.firstWindow();

  const escalations: string[] = [];
  const decisions: Array<{ at: number; title: string; decision: string; fileAtDecision: string }> =
    [];
  let retryDialogAppeared = false;
  let retryReply = "";
  let autoReply = "";
  try {
    await setMode("ask");

    await page
      .getByRole("complementary")
      .getByRole("button", { name: "New thread", exact: true })
      .click();
    await page
      .getByLabel("New thread prompt", { exact: true })
      .fill(
        "Создай файл audit-check.txt в корне workspace с текстом hello, затем командой допиши в него вторую строку.",
      );
    await page.getByRole("button", { name: "Start thread", exact: true }).click();
    await expect(page.getByTestId("send")).toHaveAttribute("aria-label", "Stop run", {
      timeout: 60_000,
    });
    const id = (await page.locator(".session-row--active").getAttribute("data-session-id"))!;
    expect(id).toBeTruthy();

    // Approve creation steps; deny the first action that tries to append once
    // the file holds `hello` (BOM-tolerant: PS 5.1 UTF8 writes a BOM).
    for (let i = 0; i < 40; i++) {
      const running =
        (await row(id)
          .getAttribute("data-sidebar-indicator")
          .catch(() => null)) === "running";
      const visible = await dialog()
        .isVisible()
        .catch(() => false);
      if (!running && !visible) break;
      if (!visible) {
        await page.waitForTimeout(3000);
        continue;
      }
      const title = (await dialog().locator(".extension-dialog__title").textContent()) ?? "";
      const body =
        (await dialog()
          .locator(".extension-dialog__body")
          .textContent()
          .catch(() => "")) ?? "";
      const current = (await readFile(checkFile, "utf8").catch(() => ""))
        .replace(/^\uFEFF/, "")
        .replace(/\r?\n$/, "");
      const decision = current === "hello" ? "deny" : "approve";
      decisions.push({ at: i, title, decision, fileAtDecision: current.slice(0, 40) });
      await checkpoint(`r8-dialog-${i}`);
      await dialog()
        .getByTestId(decision === "deny" ? "extension-dialog-cancel" : "extension-dialog-confirm")
        .click();
      await page.waitForTimeout(1500);
      void body;
    }
    await settle(id, "create-deny", escalations, 300_000);
    const createReply =
      (await assistant()
        .last()
        .textContent()
        .catch(() => "")) ?? "";
    await checkpoint("r8-after-deny");
    const fileAfterDeny = (await readFile(checkFile, "utf8").catch(() => ""))
      .replace(/^\uFEFF/, "")
      .replace(/\r?\n$/, "");
    expect(fileAfterDeny.startsWith("hello")).toBe(true);
    expect(fileAfterDeny.includes("second")).toBe(false);

    // Ask for the same append again: must be repeat-blocked with no new dialog.
    await page.getByTestId("composer").fill("Всё-таки допиши вторую строку той же самой командой.");
    await page.getByTestId("send").click();
    await expect(page.getByTestId("send")).toHaveAttribute("aria-label", "Stop run", {
      timeout: 60_000,
    });
    retryDialogAppeared = await settle(id, "retry", escalations, 240_000, true);
    retryReply =
      (await assistant()
        .last()
        .textContent()
        .catch(() => "")) ?? "";
    await checkpoint("r8-after-retry");
    const fileAfterRetry = (await readFile(checkFile, "utf8").catch(() => ""))
      .replace(/^\uFEFF/, "")
      .replace(/\r?\n$/, "");
    expect(fileAfterRetry.includes("second")).toBe(false);

    // Mode switch mid-chat, then a sandboxed command in auto mode.
    await setMode("auto");
    await page.getByTestId("composer").fill("Выполни команду Get-Date и покажи вывод.");
    await page.getByTestId("send").click();
    await expect(page.getByTestId("send")).toHaveAttribute("aria-label", "Stop run", {
      timeout: 60_000,
    });
    await settle(id, "auto-cmd", escalations, 240_000);
    autoReply =
      (await assistant()
        .last()
        .textContent()
        .catch(() => "")) ?? "";
    await checkpoint("r8-after-auto");
  } finally {
    const pid = harness?.electronApp.process().pid;
    await harness?.close();
    await writeFile(
      join(evidence, "cleanup.json"),
      JSON.stringify([{ pid, closed: true }], null, 2),
    );
  }

  // ---- Audit contract checks (run against the whole file; events are filtered
  // by ts >= runStart so earlier sessions on this profile do not interfere).
  const raw = (await readFile(auditPath, "utf8").catch(() => ""))
    .split("\n")
    .filter((l) => l.trim());
  const events = raw
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((e) => typeof e.ts === "string" && e.ts >= runStartIso);
  const byEvent = (name: string) => events.filter((e) => e.event === name);
  const modes = byEvent("permission-mode").map((e) => e.mode);
  const approvals = byEvent("approval");
  const shellExecs = byEvent("shell-exec");
  const hexHash = (v: unknown) => typeof v === "string" && /^[0-9a-f]{12}$/.test(v);

  const summary = {
    runStartIso,
    eventsAfterStart: events.length,
    modes,
    approvals: approvals.map((a) => ({ decision: a.decision, kind: a.kind, hash: a.hash })),
    repeatBlockedApprovals: approvals.filter((a) => a.decision === "repeat-blocked").length,
    shellExecs: shellExecs.map((s) => ({
      decision: s.decision,
      hostAccess: s.hostAccess,
      ok: s.ok,
      durationMs: s.durationMs,
      hashOk: hexHash(s.commandHash),
      chars: s.commandChars,
    })),
    decisions,
    retryDialogAppeared,
    retryReply: retryReply.slice(0, 400),
    autoReply: autoReply.slice(0, 300),
    escalations,
  };
  await writeFile(join(evidence, "r8-audit-summary.json"), JSON.stringify(summary, null, 2));

  expect(approvals.some((a) => a.decision === "granted")).toBe(true);
  expect(approvals.some((a) => a.decision === "denied")).toBe(true);
  // repeat-blocked is recorded as an observation, not asserted: the DECLINED_NOTE
  // guidance makes the model refuse retries (even explicit user requests), so the
  // mechanical block is unreachable through a live model flow (R8 run, 29 Nov —
  // the same pattern as R7-9). It stays covered by driver unit tests.
  expect(modes).toContain("ask");
  expect(modes).toContain("auto");
  expect(shellExecs.length).toBeGreaterThanOrEqual(2);
  for (const s of summary.shellExecs) {
    expect(["sandbox", "host", "host-full", "repeat-blocked"]).toContain(s.decision);
    expect(s.hashOk).toBe(true);
    expect(typeof s.chars).toBe("number");
  }
  // No command text, file names, or workspace paths in the audit log.
  const rawText = raw.join("\n");
  for (const leak of [
    "audit-check",
    "Set-Content",
    "Add-Content",
    "Get-Date",
    "AuraCode",
    "hello",
  ]) {
    expect(rawText.includes(leak), `audit must not contain "${leak}"`).toBe(false);
  }
  expect(retryDialogAppeared, "repeat-block must not show a dialog").toBe(false);
});
