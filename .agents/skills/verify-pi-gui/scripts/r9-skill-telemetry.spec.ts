import { test, expect, type Page } from "@playwright/test";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  launchDesktop,
  type DesktopHarness,
} from "../../../../apps/desktop/tests/helpers/electron-app";

// R9 — skill usage telemetry (docs/agent-test-fixes-v2.md, idea #11). Two test
// skills live in the AuraCode workspace (.pi/skills). Flow: invoke r9-echo twice
// and r9-note once, close the app, check the sidecar counters, relaunch and
// invoke r9-echo again (persistence across restart), then corrupt the sidecar
// file, invoke r9-note again (fresh stats, no send failure), and finally invoke
// a nonexistent skill (no junk record). Counters are the hard criteria; reply
// texts are recorded as supporting evidence.

const evidence = process.env.PI_GUI_PROOF_DIR ?? ".artifacts/verify-pi-gui/r9";
const workspace = "D:/Projects/AuraCode";
const model = "inkling-2-mini-gsq-rco-iq3_s";
// One fresh profile for the whole run: R9 restarts the app on purpose and the
// sidecar state must live in this profile across those restarts.
const profile = join(process.env.TEMP ?? "/tmp", "pi-gui-aura-r9-profile");
const usagePath = join(profile, "skills-usage.json");

let harness: DesktopHarness | undefined;
let page: Page;

const assistant = () => page.locator(".timeline-item--assistant .message__content");
const badge = () => page.getByTestId("agent-permission-selector");

const checkpoint = async (name: string) => {
  if (!page || page.isClosed()) return;
  await page.screenshot({ path: join(evidence, `${name}.png`) }).catch(() => {});
};

const launch = async () => {
  harness = await launchDesktop(profile, {
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    realAuthSourceDir: process.env.PI_APP_REAL_AUTH_SOURCE_DIR,
    envOverrides: { PI_APP_TEST_MODE: undefined, PI_APP_TEST_DISPLAY: "secondary" },
  });
  await harness.focusWindow();
  page = await harness.firstWindow();
};

const close = async () => {
  if (!harness) return;
  const current = harness;
  harness = undefined;
  await current.close();
};

const setAuto = async () => {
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
};

const startThread = async (prompt: string) => {
  await page
    .getByRole("complementary")
    .getByRole("button", { name: "New thread", exact: true })
    .click();
  await page.getByLabel("New thread prompt", { exact: true }).fill(prompt);
  await page.getByRole("button", { name: "Start thread", exact: true }).click();
  await expect(page.getByTestId("send")).toHaveAttribute("aria-label", "Stop run", {
    timeout: 60_000,
  });
};

const sendAndWait = async (prompt: string, timeoutMs = 180_000) => {
  await page.getByTestId("composer").fill(prompt);
  await page.getByTestId("send").click();
  await expect(page.getByTestId("send")).toHaveAttribute("aria-label", "Stop run", {
    timeout: 60_000,
  });
  await expect(page.getByTestId("composer-error-banner")).toHaveCount(0);
  await expect(page.getByTestId("send")).toHaveAttribute("aria-label", "Send message", {
    timeout: timeoutMs,
  });
  return (
    (await assistant()
      .last()
      .textContent()
      .catch(() => "")) ?? ""
  ).slice(0, 200);
};

const readUsage = async () => {
  try {
    return JSON.parse(await readFile(usagePath, "utf8")) as {
      skills?: Record<string, { count?: number; lastUsedAt?: string }>;
    };
  } catch {
    return {};
  }
};

test("R9 skill telemetry: counters, restart persistence, corrupt file, no junk", async () => {
  test.setTimeout(3_600_000);
  if (!process.env.PI_APP_REAL_AUTH_SOURCE_DIR)
    throw new Error("BLOCKED: set PI_APP_REAL_AUTH_SOURCE_DIR to the agent dir with Strata config");
  await mkdir(evidence, { recursive: true });
  await rm(profile, { recursive: true, force: true });

  const phase = async (name: string, body: () => Promise<void>) => {
    try {
      await test.step(name, body);
    } catch (error) {
      await checkpoint(`r9-${name}-failure`);
      throw error;
    }
  };

  // Phase 1: two echo invocations + one note invocation in one thread.
  let replies: Record<string, string> = {};
  await phase("invocations", async () => {
    await launch();
    await setAuto();
    await startThread("Начни новый пустой чат без действий. Просто ответь ok.");
    await expect(page.getByTestId("send")).toHaveAttribute("aria-label", "Send message", {
      timeout: 120_000,
    });
    replies.echo1 = await sendAndWait("/skill:r9-echo повтори меня");
    await checkpoint("r9-echo1");
    replies.echo2 = await sendAndWait("/skill:r9-echo второй вызов");
    await checkpoint("r9-echo2");
    replies.note1 = await sendAndWait("/skill:r9-note");
    await checkpoint("r9-note1");
  });
  await close();
  const usage1 = await readUsage();
  await writeFile(
    join(evidence, "r9-usage-phase1.json"),
    JSON.stringify({ usage1, replies }, null, 2),
  );
  expect(usage1.skills?.["r9-echo"]?.count).toBe(2);
  expect(usage1.skills?.["r9-note"]?.count).toBe(1);
  expect(typeof usage1.skills?.["r9-echo"]?.lastUsedAt).toBe("string");

  // Phase 2: counters survive the restart; a new invocation increments.
  await phase("restart-persistence", async () => {
    await launch();
    await setAuto();
    const id = (await page.locator(".session-row--active").getAttribute("data-session-id"))!;
    await expect(page.getByTestId("composer")).toBeVisible();
    await page.getByTestId("composer").fill("/skill:r9-echo третий вызов");
    await page.getByTestId("send").click();
    await expect(page.getByTestId("send")).toHaveAttribute("aria-label", "Stop run", {
      timeout: 60_000,
    });
    await expect(page.getByTestId("send")).toHaveAttribute("aria-label", "Send message", {
      timeout: 120_000,
    });
    replies.echo3 = (
      (await assistant()
        .last()
        .textContent()
        .catch(() => "")) ?? ""
    ).slice(0, 200);
    void id;
    await checkpoint("r9-echo3");
  });
  await close();
  const usage2 = await readUsage();
  await writeFile(join(evidence, "r9-usage-phase2.json"), JSON.stringify({ usage2 }, null, 2));
  expect(usage2.skills?.["r9-echo"]?.count).toBe(3);
  expect(usage2.skills?.["r9-note"]?.count).toBe(1);

  // Phase 3: corrupt the sidecar; sending must not break, stats reset fresh.
  await writeFile(usagePath, "{broken", "utf8");
  await phase("corrupt-recovery", async () => {
    await launch();
    await setAuto();
    await page.locator(".session-row--active").locator(".session-row__select").click();
    await expect(page.getByTestId("composer")).toBeVisible();
    replies.note2 = await sendAndWait("/skill:r9-note");
    await checkpoint("r9-note2");
  });
  await close();
  const usage3 = await readUsage();
  await writeFile(join(evidence, "r9-usage-phase3.json"), JSON.stringify({ usage3 }, null, 2));
  expect(usage3.skills?.["r9-note"]?.count).toBe(1);
  expect(usage3.skills?.["r9-echo"]?.count ?? 0).toBe(0);

  // Phase 4: unknown skill must not create a junk record.
  await phase("unknown-skill", async () => {
    await launch();
    await setAuto();
    await page.locator(".session-row--active").locator(".session-row__select").click();
    await expect(page.getByTestId("composer")).toBeVisible();
    replies.unknown = await sendAndWait("/skill:r9-nonexistent просто ответь ok");
    await checkpoint("r9-unknown");
  });
  await close();
  const usage4 = await readUsage();
  await writeFile(join(evidence, "r9-final.json"), JSON.stringify({ usage4, replies }, null, 2));
  expect(usage4.skills?.["r9-nonexistent"] ?? undefined).toBeUndefined();
  expect(usage4.skills?.["r9-note"]?.count).toBe(1);
});
