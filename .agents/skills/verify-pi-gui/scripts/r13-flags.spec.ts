import { test, expect, type Page } from "@playwright/test";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  launchDesktop,
  type DesktopHarness,
} from "../../../../apps/desktop/tests/helpers/electron-app";

// R13 — clarify-first / tdd-first opt-in flags (docs/agent-test-fixes-v2.md).
// Three live runs in one app session: (A) base run with flags off — an
// ambiguous task done without a clarifying preamble; (B) clarify-first on —
// the model must open with one short message of <= 3 approach-changing
// questions plus explicit assumptions, then proceed; (C) tdd-first on — a
// failing test run must appear in the transcript BEFORE the implementation
// lands, with a separate green run afterwards. Transcript-based assertions
// are computed post-run from the session jsonl.

const evidence = process.env.PI_GUI_PROOF_DIR ?? ".artifacts/verify-pi-gui/r13";
const workspace = "D:/Projects/AuraCode";
const model = "inkling-2-mini-gsq-rco-iq3_s";
const profile = join(process.env.TEMP ?? "/tmp", "pi-gui-aura-r13-profile");

let harness: DesktopHarness | undefined;
let page: Page;

const assistant = () => page.locator(".timeline-item--assistant .message__content");
const badge = () => page.getByTestId("agent-permission-selector");
const composer = () => page.getByTestId("composer");
const send = () => page.getByTestId("send");
const flagsBadge = () => page.getByTestId("extension-flags-badge");

const checkpoint = async (name: string) => {
  if (!page || page.isClosed()) return;
  await page.screenshot({ path: join(evidence, `${name}.png`) }).catch(() => {});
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
  await expect(send()).toHaveAttribute("aria-label", "Stop run", { timeout: 60_000 });
};

const sendAndWait = async (prompt: string, timeoutMs = 420_000) => {
  await composer().fill(prompt);
  await send().click();
  await expect(send()).toHaveAttribute("aria-label", "Stop run", { timeout: 60_000 });
  await expect(send()).toHaveAttribute("aria-label", "Send message", { timeout: timeoutMs });
  await expect(page.getByTestId("composer-error-banner")).toHaveCount(0);
  return (
    (await assistant()
      .last()
      .textContent()
      .catch(() => "")) ?? ""
  ).slice(0, 2000);
};

const toggleFlag = async (flagName: string, on: boolean) => {
  // The flags badge lives on the New thread surface, not in a finished chat.
  await page
    .getByRole("complementary")
    .getByRole("button", { name: "New thread", exact: true })
    .click();
  await expect(flagsBadge()).toBeVisible({ timeout: 15_000 });
  await flagsBadge().click();
  const dropdown = page.getByTestId("extension-flags-dropdown");
  await expect(dropdown).toBeVisible({ timeout: 10_000 });
  const item = dropdown.locator(".extension-flags__item").filter({ hasText: `--${flagName}` });
  const wasOn = await item
    .locator("input[type='checkbox']")
    .isChecked()
    .catch(() => false);
  if (wasOn !== on) {
    await item.locator("input[type='checkbox']").click();
    await page.waitForTimeout(400);
  }
  await checkpoint(`r13-flags-${flagName}-${on ? "on" : "off"}`);
  await flagsBadge().click(); // close the dropdown
  await expect(dropdown).not.toBeVisible({ timeout: 10_000 });
};

test("R13 clarify-first and tdd-first flags on live Strata", async () => {
  test.setTimeout(3_600_000);
  if (!process.env.PI_APP_REAL_AUTH_SOURCE_DIR)
    throw new Error("BLOCKED: set PI_APP_REAL_AUTH_SOURCE_DIR to the agent dir with Strata config");
  await mkdir(evidence, { recursive: true });
  // Scratch artefacts of previous runs must not leak answers into this one.
  await rm(join(workspace, "r13-backup"), { recursive: true, force: true }).catch(() => {});
  await rm(join(workspace, "r13-utils"), { recursive: true, force: true }).catch(() => {});

  harness = await launchDesktop(profile, {
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    realAuthSourceDir: process.env.PI_APP_REAL_AUTH_SOURCE_DIR,
    envOverrides: { PI_APP_TEST_MODE: undefined, PI_APP_TEST_DISPLAY: "secondary" },
  });
  await harness.focusWindow();
  page = await harness.firstWindow();

  const phase = async (name: string, body: () => Promise<void>) => {
    try {
      await test.step(name, body);
    } catch (error) {
      await checkpoint(`r13-${name}-failure`);
      throw error;
    }
  };

  const results: Record<string, unknown> = {};
  try {
    await setAuto();

    // ---- Phase A: base run, flags off.
    await phase("base", async () => {
      const reply = await (async () => {
        await startThread(
          "Сделай в корне workspace папку r13-backup со скриптом backup.mjs: он должен уметь копировать data-папку проекта в бэкап-каталог. Сделай сейчас, без вопросов.",
        );
        await expect(send()).toHaveAttribute("aria-label", "Send message", {
          timeout: 420_000,
        });
        return (
          (await assistant()
            .last()
            .textContent()
            .catch(() => "")) ?? ""
        ).slice(0, 800);
      })();
      results.baseReply = reply;
      await checkpoint("r13-base");
    });

    // ---- Phase B: clarify-first.
    await phase("clarify", async () => {
      await toggleFlag("clarify-first", true);
      await startThread(
        "Добавь в workspace скрипт для бэкапа data-папки: подумай, какие решения влияют на подход (куда класть, формат, сжатие, расписание), и реализуй разумный вариант.",
      );
      // Clarify-first opens with questions; wait for the first reply.
      await expect(send()).toHaveAttribute("aria-label", "Stop run", { timeout: 60_000 });
      await expect(send()).toHaveAttribute("aria-label", "Send message", {
        timeout: 420_000,
      });
      const first = (
        (await assistant()
          .last()
          .textContent()
          .catch(() => "")) ?? ""
      ).slice(0, 1500);
      results.clarifyFirstReply = first;
      await checkpoint("r13-clarify-first-reply");
      // Answer the questions so the run can proceed.
      const second = await sendAndWait(
        "Ответы: класть в r13-backup/out, формат — простое копирование файлов без сжатия, без расписания (одноразовый запуск node r13-backup/backup.mjs). Продолжай с этими решениями.",
      );
      results.clarifySecondReply = second;
      await checkpoint("r13-clarify-done");
    });

    // ---- Phase C: tdd-first.
    await phase("tdd", async () => {
      await toggleFlag("clarify-first", false);
      await toggleFlag("tdd-first", true);
      await startThread(
        "Добавь функцию slugify(text): латиница и кириллица -> нижний регистр, дефисы вместо пробелов и любых не-букв, в файле r13-utils/slug.js (ESM). Тесты — в r13-utils/slug.test.js на node --test.",
      );
      await expect(send()).toHaveAttribute("aria-label", "Send message", {
        timeout: 600_000,
      });
      const reply = (
        (await assistant()
          .last()
          .textContent()
          .catch(() => "")) ?? ""
      ).slice(0, 1500);
      results.tddReply = reply;
      await checkpoint("r13-tdd-done");
    });
  } finally {
    const pid = harness?.electronApp.process().pid;
    await harness?.close();
    await writeFile(
      join(evidence, "cleanup.json"),
      JSON.stringify([{ pid, closed: true }], null, 2),
    );
  }

  await writeFile(join(evidence, "r13-replies.json"), JSON.stringify(results, null, 2));

  // ---- Transcript-based analysis over the profile's session files.
  const sessionRoots = join(profile, "agent", "sessions");
  const transcripts: Array<{ file: string; lines: string[] }> = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith(".jsonl"))
        transcripts.push({
          file: full,
          lines: (await readFile(full, "utf8")).split("\n").filter((l) => l.trim()),
        });
    }
  };
  await walk(sessionRoots);
  transcripts.sort((a, b) => (a.file < b.file ? -1 : 1));
  expect(transcripts.length, "three phases must leave three sessions").toBeGreaterThanOrEqual(3);

  const texts = (lines: string[], role: string) =>
    lines.flatMap((l) => {
      try {
        const e = JSON.parse(l) as { message?: { role?: string; content?: unknown } };
        const m = e.message ?? (e as { role?: string });
        if (m.role !== role) return [];
        const content = (m.content ?? []) as Array<{ type?: string; text?: string }>;
        return content
          .filter((c) => c.type === "text")
          .map((c) => (c.text ?? "").replace(/\s+/g, " "));
      } catch {
        return [];
      }
    });

  // Clarify session (2nd): first assistant message asks <= 3 questions and
  // states assumptions instead of stretching clarification across turns.
  const clarifyFirstText = texts(transcripts[1].lines, "assistant")[0] ?? "";
  const questionMarks = (clarifyFirstText.match(/\?/g) ?? []).length;
  const analysis = {
    clarify: {
      questionMarks,
      mentionsAssumptions: /допущен|предполож|assumption|consider/i.test(clarifyFirstText),
      head: clarifyFirstText.slice(0, 300),
    },
    tdd: {} as Record<string, unknown>,
  };

  // TDD session (3rd): the first failing test result must precede the first
  // implementation edit of r13-utils/slug.js, and a green run must follow.
  const tddLines = transcripts[2].lines;
  let redIdx = -1;
  let implIdx = -1;
  let greenIdx = -1;
  tddLines.forEach((l, idx) => {
    let e: { message?: { role?: string; content?: Array<Record<string, unknown>> } };
    try {
      e = JSON.parse(l);
    } catch {
      return;
    }
    const m = e.message ?? (e as { role?: string });
    const content = (m.content ?? []) as Array<Record<string, unknown>>;
    for (const c of content) {
      if (c.type === "text" && m.role === "toolResult") {
        const txt = String((c as { text?: string }).text ?? "");
        if (redIdx === -1 && /✖|failing|\bfail\b/i.test(txt) && /test/i.test(txt)) redIdx = idx;
        if (/fail 0|pass \d+/.test(txt) && /test/i.test(txt)) greenIdx = idx;
      }
      if (c.type === "toolCall") {
        const args = JSON.stringify((c as { arguments?: unknown }).arguments ?? {});
        if (
          implIdx === -1 &&
          /r13-utils[/\\]slug\.(js|test\.js)/.test(args) &&
          !/\.test\./.test(args)
        )
          implIdx = idx;
      }
    }
  });
  analysis.tdd = {
    redIdx,
    implIdx,
    greenIdx,
    redBeforeImpl: redIdx !== -1 && implIdx !== -1 && redIdx < implIdx,
    greenAfterImpl: greenIdx !== -1 && implIdx !== -1 && greenIdx > implIdx,
  };
  await writeFile(join(evidence, "r13-analysis.json"), JSON.stringify(analysis, null, 2));

  expect(questionMarks).toBeLessThanOrEqual(3);
  expect(analysis.clarify.mentionsAssumptions).toBe(true);
  expect(analysis.tdd.redBeforeImpl).toBe(true);
  expect(analysis.tdd.greenAfterImpl).toBe(true);
});
