import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
} from "../helpers/electron-app";
import { chooseAgentPermissionMode } from "../helpers/host-command-approval";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";

/**
 * Micro-skill activity shows inside the timeline's shared thinking/waiting status line, tinted
 * purple and without internal notes. Run 1 records a lesson (a failed command, then a working
 * variant) and must show "recording"; run 2 matches a seeded project note and must show
 * "applying".
 */
test("micro-skill activity shares the timeline working status line in purple", async () => {
  test.setTimeout(180_000);
  let replies = 0;
  const server = await startScriptedOpenAiServer(() => {
    replies += 1;
    if (replies === 1) return { tool: "bash", args: { command: "node verify.mjs" } };
    if (replies === 2)
      return { tool: "bash", args: { command: "$env:ALLOW='1'; node verify.mjs" } };
    if (replies === 3) return { text: "Готово." };
    if (replies === 4) return { text: "Принято." };
    if (replies === 5)
      return { tool: "bash", args: { command: "$env:ALLOW='1'; node verify.mjs" } };
    return { text: "Готово." };
  });

  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("micro-skill-status");
  await writeFile(
    join(workspace, "verify.mjs"),
    'if (process.env.ALLOW !== "1") { console.error("guard: set ALLOW=1"); process.exit(1); }\nconsole.log("checks passed");\n',
  );
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        "ui-test": {
          api: "openai-completions",
          baseUrl: server.baseUrl,
          apiKey: "local",
          models: [{ id: "scripted", contextWindow: 32768, maxTokens: 4096 }],
        },
      },
    }),
  );
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "ui-test",
      defaultModel: "scripted",
      packages: [],
      cacheWarming: "off",
      compaction: { enabled: false },
    }),
  );

  await mkdir(join(workspace, ".pi"), { recursive: true });
  await writeFile(
    join(workspace, ".pi", "project-notes.json"),
    JSON.stringify({
      version: 1,
      notes: [
        {
          id: "needle-note",
          text: "needle-token reminder: the cache probe lives here",
          tags: ["test"],
          checkedAt: "2026-12-13T10:00:00.000Z",
          source: { kind: "user", id: "user", excerpt: "user" },
        },
      ],
    }),
  );

  const app = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
    testMode: "foreground",
  });
  try {
    const page = await app.firstWindow();
    await createNamedThread(page, "Micro-skill status");
    await chooseAgentPermissionMode(page, "Approve for me");
    await page.evaluate(() => localStorage.setItem("pi-gui:locale", "ru"));
    await page.reload();
    await page.getByTestId("composer").waitFor();

    const status = page.getByTestId("timeline-working");
    const statusPill = page.getByTestId("timeline-working-pill");
    const settledStatus = async () => {
      await expect(statusPill).toBeVisible();
      await expect(statusPill.locator(".status-pill__label-layer--out")).toHaveCount(0);
      await expect(statusPill.locator(".status-pill__label-layer--in")).toHaveCSS("opacity", "1");
    };
    const composer = page.getByTestId("composer");
    await composer.fill("Проверь команду");
    await composer.press("Enter");

    await expect(status).toHaveAttribute("data-micro-skill-phase", "recording", {
      timeout: 60_000,
    });
    await expect(status).toContainText("Записывает микроскилл");
    await settledStatus();
    await expect(status).toHaveClass(/timeline-working--micro-skill/);
    await expect(page.locator(".timeline-working")).toHaveCount(1);
    await expect(page.locator(".micro-skill-status")).toHaveCount(0);
    await expect(statusPill).toHaveClass(/status-pill--running/);
    await expect(statusPill.locator(".status-pill__label-layer--in")).toHaveCSS(
      "animation-name",
      "status-label-in",
    );
    await expect(statusPill.locator(".status-pill__label-layer--in")).toHaveCSS(
      "color",
      "rgb(192, 132, 252)",
    );
    await expect(statusPill.locator(".status-mark")).toHaveCount(1);
    await expect(status).not.toContainText("verify.mjs");
    await page.screenshot({ path: "test-results/micro-skill-recording.png" });

    await expect(page.locator(".timeline-item--assistant .message__content").last()).toContainText(
      "Готово",
      { timeout: 60_000 },
    );
    await expect(page.locator('[data-micro-skill-phase="recording"]')).toHaveCount(0, {
      timeout: 15_000,
    });

    await composer.fill("Напомни про needle-token");
    await composer.press("Enter");
    await expect(status).toHaveAttribute("data-micro-skill-phase", "applying", {
      timeout: 60_000,
    });
    await expect(status).toContainText("Подсказывает микроскилл");
    await settledStatus();
    await expect(statusPill.locator(".status-pill__label-layer--in")).toHaveCSS(
      "color",
      "rgb(183, 148, 246)",
    );
    await expect(status).not.toContainText("cache probe");
    await expect(statusPill).toHaveClass(/status-pill--running/);
    await page.screenshot({ path: "test-results/micro-skill-applying.png" });
    await expect(page.locator(".timeline-item--assistant .message__content").last()).toContainText(
      "Принято",
      { timeout: 60_000 },
    );

    // Run 3 matches the lesson written in run 1 and executes its working command: the status
    // switches to the helped phase while keeping internal note details out of the pill.
    await composer.fill("Запусти проверку exit");
    await composer.press("Enter");
    await expect(status).toHaveAttribute("data-micro-skill-phase", "helped", {
      timeout: 60_000,
    });
    await expect(status).toContainText("Микроскилл помог");
    await settledStatus();
    await expect(statusPill.locator(".status-pill__label-layer--in")).toHaveCSS(
      "color",
      "rgb(167, 139, 250)",
    );
    await expect(status).not.toContainText("verify.mjs");
    await expect(statusPill).toHaveClass(/status-pill--running/);
    await page.screenshot({ path: "test-results/micro-skill-helped.png" });
    await expect(page.locator(".timeline-item--assistant .message__content").last()).toContainText(
      "Готово",
      { timeout: 60_000 },
    );
  } finally {
    await app.close();
    await server.close();
  }
});
