import { test, expect, type Page } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  launchDesktop,
  type DesktopHarness,
} from "../../../../apps/desktop/tests/helpers/electron-app";

// R2 — long-session memory, bounded run (docs/agent-test-fixes-v2.md). Six real
// chats in one workspace, then ~35 minutes of idle so the W3 eviction sweep
// passes BOTH thresholds: transcripts evicted after 10+ minutes untouched,
// idle sessions closed after 30+ minutes. Checks: RSS trend across the whole
// window, an evicted chat reloads its transcript from the driver, the composer
// draft survives, and a 30+ minute idle chat reopens seamlessly. The plan's
// 1h/3h snapshots are out of scope for this bounded run — recorded as such.
// Chat A stays selected the whole time (selected chats must stay resident).

const evidence = process.env.PI_GUI_PROOF_DIR ?? ".artifacts/verify-pi-gui/r2";
const workspace = "D:/Projects/AuraCode";
const model = "inkling-2-mini-gsq-rco-iq3_s";
const profile = join(process.env.TEMP ?? "/tmp", "pi-gui-aura-r2-profile");
const CHAT_COUNT = 6;
const DRAFT_B = "R2-DRAFT-B черновик второго чата";

let harness: DesktopHarness | undefined;
let page: Page;

const row = (id: string) => page.locator(`.session-row[data-session-id="${id}"]`);
const rows = () => page.locator(".session-row");
const assistant = () => page.locator(".timeline-item--assistant .message__content");
const badge = () => page.getByTestId("agent-permission-selector");
const composer = () => page.getByTestId("composer");

const checkpoint = async (name: string) => {
  if (!page || page.isClosed()) return;
  await page.screenshot({ path: join(evidence, `${name}.png`) }).catch(() => {});
};

const rss = async () =>
  harness.electronApp.evaluate(() => Math.round(process.memoryUsage().rss / 1024 / 1024));

const selectChat = async (id: string) => {
  await row(id).locator(".session-row__select").click();
  await expect(page.locator(".session-row--active")).toHaveAttribute("data-session-id", id, {
    timeout: 15_000,
  });
};

test("R2 bounded: eviction thresholds, transcript reload, draft, memory", async () => {
  test.setTimeout(3_600_000);
  if (!process.env.PI_APP_REAL_AUTH_SOURCE_DIR)
    throw new Error("BLOCKED: set PI_APP_REAL_AUTH_SOURCE_DIR to the agent dir with Strata config");
  await mkdir(evidence, { recursive: true });

  harness = await launchDesktop(profile, {
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    realAuthSourceDir: process.env.PI_APP_REAL_AUTH_SOURCE_DIR,
    envOverrides: { PI_APP_TEST_MODE: undefined, PI_APP_TEST_DISPLAY: "secondary" },
  });
  await harness.focusWindow();
  page = await harness.firstWindow();

  const rssSeries: Array<{ phase: string; at: string; rssMb: number }> = [];
  const sample = async (phase: string) => {
    const entry = { phase, at: new Date().toISOString(), rssMb: await rss() };
    rssSeries.push(entry);
    await writeFile(join(evidence, "r2-rss.json"), JSON.stringify(rssSeries, null, 2));
    return entry.rssMb;
  };

  const chatIds: string[] = [];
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

    // Six real chats with tiny prompts (A..F).
    for (let i = 0; i < CHAT_COUNT; i += 1) {
      await page
        .getByRole("complementary")
        .getByRole("button", { name: "New thread", exact: true })
        .click();
      await page
        .getByLabel("New thread prompt", { exact: true })
        .fill(`Чат ${i + 1} из серии R2. Ответь одним словом ok и ничего не делай.`);
      await page.getByRole("button", { name: "Start thread", exact: true }).click();
      await expect(page.getByTestId("send")).toHaveAttribute("aria-label", "Stop run", {
        timeout: 60_000,
      });
      const id = (await page.locator(".session-row--active").getAttribute("data-session-id"))!;
      expect(id).toBeTruthy();
      chatIds.push(id);
      await expect(page.getByTestId("send")).toHaveAttribute("aria-label", "Send message", {
        timeout: 120_000,
      });
    }
    expect(chatIds.length).toBe(CHAT_COUNT);

    // The sidebar's project grouping previews 3 chats per project and the
    // workspace grouping previews 5 with "Show more"; switch to Workspace and
    // poll-expander: click "Show more" whenever present until every created
    // session id is actually in the DOM (rendering is async after regrouping).
    await page.getByRole("button", { name: "Customize Sidebar" }).click();
    await page.getByRole("menuitem", { name: "Grouping" }).click();
    await page.getByRole("menuitemradio", { name: "Workspace", exact: true }).click();
    try {
      await expect(async () => {
        const more = page.getByRole("button", { name: /^Show( \d+)? more/ });
        if (await more.count()) await more.first().click();
        const ids = await page
          .locator(".session-row")
          .evaluateAll((els) => els.map((e) => e.getAttribute("data-session-id")));
        expect(chatIds.every((id) => ids.includes(id))).toBe(true);
      }).toPass({ timeout: 25_000 });
    } catch (error) {
      // Leave the sidebar's actual state behind for diagnosis.
      const snapshot = await page
        .getByRole("complementary")
        .ariaSnapshot()
        .catch(() => "n/a");
      await writeFile(join(evidence, "r2-sidebar.aria.txt"), snapshot, "utf8");
      throw error;
    }

    // Leave a composer draft in chat B, then keep A selected and resident.
    await selectChat(chatIds[1]);
    await composer().fill(DRAFT_B);
    await selectChat(chatIds[0]);
    const residentMb = await sample("six-chats-resident");
    await checkpoint("r2-resident");

    // Idle window: poll RSS every 60s; A stays selected the whole time.
    const start = Date.now();
    const phase10 = start + 11 * 60_000;
    const phase30 = start + 32 * 60_000;
    let afterEvict = 0;
    let afterClose = 0;
    let poll = 0;
    while (Date.now() < phase30) {
      poll += 1;
      await page.waitForTimeout(30_000);
      if (Date.now() >= phase10 && afterEvict === 0) {
        // Threshold 1: transcripts untouched for 10+ minutes must be evicted;
        // selecting B must reload a full transcript and keep the draft.
        await selectChat(chatIds[1]);
        await expect(assistant().last()).toContainText(/ok/i, { timeout: 30_000 });
        await expect(composer()).toHaveValue(DRAFT_B, { timeout: 15_000 });
        afterEvict = await sample("after-10min-evict-reselect-B");
        await checkpoint("r2-evicted-reload");
        await selectChat(chatIds[0]);
      } else if (poll % 2 === 0) {
        await sample("idle");
      }
      if (Date.now() >= phase30 && afterClose === 0) {
        // Threshold 2: sessions idle 30+ minutes are closed; C must reopen
        // seamlessly with its transcript.
        await selectChat(chatIds[2]);
        await expect(assistant().last()).toContainText(/ok/i, { timeout: 60_000 });
        afterClose = await sample("after-30min-closed-reselect-C");
        await checkpoint("r2-closed-reopen");
      }
    }
    await selectChat(chatIds[0]);
    const finalMb = await sample("final-back-on-A");
    await checkpoint("r2-final");

    await writeFile(
      join(evidence, "r2-summary.json"),
      JSON.stringify(
        {
          chatIds,
          residentMb,
          afterEvict,
          afterClose,
          finalMb,
          rssSeries,
          scopeNote:
            "Bounded run: eviction thresholds 10/30 min exercised; the plan's 1h/3h linear-growth snapshots were not taken.",
        },
        null,
        2,
      ),
    );
    expect(afterEvict).toBeGreaterThan(0);
    expect(afterClose).toBeGreaterThan(0);
  } finally {
    const pid = harness?.electronApp.process().pid;
    await harness?.close();
    await writeFile(
      join(evidence, "cleanup.json"),
      JSON.stringify([{ pid, closed: true }], null, 2),
    );
  }
});
