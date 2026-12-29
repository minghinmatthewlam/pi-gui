import { test, expect, type Page } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { globSync, readFileSync } from "node:fs";
import {
  launchDesktop,
  type DesktopHarness,
} from "../../../../apps/desktop/tests/helpers/electron-app";

// R3 — streaming in a long real chat (docs/agent-test-fixes-v2.md). Continues
// the longest real chat of the t814 profile (picked by user-message count; the
// R10 run-2 chat: 17 turns) and starts a new streaming turn. The local model
// streams at hundreds of tokens/sec, so Playwright DOM polling is too slow —
// the growth measurement runs as an in-page MutationObserver (ms resolution,
// no round trips): mutation span, rate, and in-stream dead gaps. Composer
// typing responsiveness is probed right after the run starts, inside the
// stream window, and compared against an idle baseline.

const evidence = process.env.PI_GUI_PROOF_DIR ?? ".artifacts/verify-pi-gui/r3";
const workspace = "D:/Projects/pi-t814-workspace";
const model = "inkling-2-mini-gsq-rco-iq3_s";
// The R10 chat lives in this profile; the profile restores its selected
// workspace, and initialWorkspaces only adds — this is intentional here.
const profile = join(process.env.TEMP ?? "/tmp", "pi-gui-t814-persistent-profile");

let harness: DesktopHarness | undefined;
let page: Page;

const rows = () => page.locator(".session-row");
const composer = () => page.getByTestId("composer");
const send = () => page.getByTestId("send");
const dialog = () => page.getByTestId("extension-dialog");

const checkpoint = async (name: string) => {
  if (!page || page.isClosed()) return;
  await page.screenshot({ path: join(evidence, `${name}.png`) }).catch(() => {});
};

const typePhrase = async (phrase: string): Promise<number> => {
  const start = Date.now();
  await composer().click();
  await composer().fill("");
  await page.keyboard.type(phrase, { delay: 40 });
  const typed = (await composer().inputValue()).length;
  expect(typed).toBe(phrase.length);
  return Date.now() - start;
};

test("R3 streaming in a long chat: observer-based growth, typing responsiveness", async () => {
  test.setTimeout(1_800_000);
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
  try {
    // Projects grouping hides rows behind collapsible groups whose "Show more"
    // toggles; switch to Workspace grouping first, then reveal remaining rows.
    await page.getByRole("button", { name: "Customize Sidebar" }).click();
    await page.getByRole("menuitem", { name: "Grouping" }).click();
    await page.getByRole("menuitemradio", { name: "Workspace", exact: true }).click();
    await page.waitForTimeout(500);

    // Identify the longest real chat by user-message count (size lies: the
    // stalled R10 attempt is byte-heaviest with tool-call storms).
    const sessionFiles = globSync(join(profile, "agent", "sessions", "**", "*.jsonl"));
    expect(sessionFiles.length, "profile must contain session transcripts").toBeGreaterThan(0);
    const longest = sessionFiles
      .map((file) => ({
        file,
        userMessages: readFileSync(file, "utf8").split('"role":"user"').length - 1,
      }))
      .sort((a, b) => b.userMessages - a.userMessages)[0];
    const uuid = /_([0-9a-f-]{36})\.jsonl$/.exec(longest.file)?.[1] ?? "";
    expect(uuid, "longest-chat filename must embed a session uuid").toBeTruthy();

    // Reveal every sidebar row (grouping previews hide the rest of the DOM).
    await expect(async () => {
      const more = page.getByRole("button", { name: /^Show( \d+)? more/ });
      if (await more.count()) await more.first().click();
      const ids = await rows().evaluateAll((els) =>
        els.map((e) => e.getAttribute("data-session-id")),
      );
      expect(ids.includes(uuid)).toBe(true);
    }).toPass({ timeout: 25_000 });

    await page.locator(`.session-row[data-session-id="${uuid}"] .session-row__select`).click();
    await expect(page.locator(".session-row--active")).toHaveAttribute("data-session-id", uuid, {
      timeout: 15_000,
    });
    const beforeItems = await page.locator(".timeline-item").count();
    // Tool groups collapse many calls into one card (chat-progress grouping),
    // so a 17-turn chat renders compactly — 8+ items proves a real long chat.
    expect(beforeItems).toBeGreaterThanOrEqual(8);

    // Idle typing baseline.
    const idleMs = await typePhrase("baseline");
    await composer().fill("");

    // Install the in-page observer BEFORE the send (ms-resolution trace).
    await page.evaluate(() => {
      const w = window as unknown as {
        __r3?: { first: number; last: number; count: number; gaps: number[] };
      };
      w.__r3 = { first: 0, last: 0, count: 0, gaps: [] };
      let prev = 0;
      const obs = new MutationObserver(() => {
        const w2 = window as unknown as {
          __r3?: { first: number; last: number; count: number; gaps: number[] };
        };
        const now = performance.now();
        const rec = w2.__r3!;
        if (!rec.first) rec.first = now;
        if (prev) rec.gaps.push(now - prev);
        prev = now;
        rec.last = now;
        rec.count += 1;
      });
      obs.observe(document.body, { subtree: true, childList: true, characterData: true });
    });

    await composer().fill(
      "Напиши подробную текстовую сводку этой серии доработок менеджера задач: по каждому файлу — store.js, cli.js, тесты, README — что менялось и зачем, плюс итоги. Не меньше 800 слов. Инструменты не используй.",
    );
    await composer().click();
    await send().click();
    await expect(send()).toHaveAttribute("aria-label", "Stop run", { timeout: 60_000 });

    // Typing probe INSIDE the stream window (the local model streams fast).
    const probeMs = await typePhrase("стресс-тест");
    checkpoint("r3-typing-mid-stream");

    await expect(send()).toHaveAttribute("aria-label", "Send message", { timeout: 180_000 });
    await expect(page.getByTestId("composer-error-banner")).toHaveCount(0);

    const trace = await page.evaluate(() => {
      const w = window as unknown as {
        __r3?: { first: number; last: number; count: number; gaps: number[] };
      };
      return w.__r3 ?? { first: 0, last: 0, count: 0, gaps: [] };
    });
    const idleAfterMs = await typePhrase("baseline2");
    const spanMs = trace.last - trace.first;
    const inStreamGaps = trace.gaps.filter((g) => g > 0);
    const metrics = {
      beforeItems,
      mutationCount: trace.count,
      spanMs,
      maxInStreamGapMs: inStreamGaps.length ? Math.max(...inStreamGaps) : 0,
      idleTypingMs: idleMs,
      probeTypingMs: probeMs,
      ratioProbeVsIdle: idleMs > 0 ? +(probeMs / idleMs).toFixed(2) : null,
      idleAfterMs,
    };
    await writeFile(
      join(evidence, "r3-metrics.json"),
      JSON.stringify(
        { metrics, gapsTop: [...inStreamGaps].sort((a, b) => b - a).slice(0, 10) },
        null,
        2,
      ),
    );
    await checkpoint("r3-final");

    // React batches renders: a ~1s stream lands as ~15-20 mutation batches.
    // Continuity is asserted by the gap criterion below, not by raw count.
    expect(trace.count, "the turn must mutate the DOM (streaming)").toBeGreaterThanOrEqual(10);
    expect(spanMs, "a streaming window must exist").toBeGreaterThan(200);
    expect(metrics.maxInStreamGapMs, "no multi-second freeze inside the stream").toBeLessThan(2000);
    if (metrics.ratioProbeVsIdle !== null) {
      expect(metrics.ratioProbeVsIdle, "typing during streaming stays responsive").toBeLessThan(4);
    }
  } finally {
    const pid = harness?.electronApp.process().pid;
    await harness?.close();
    await writeFile(
      join(evidence, "cleanup.json"),
      JSON.stringify([{ pid, closed: true }], null, 2),
    );
  }
});
