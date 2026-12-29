import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
} from "../helpers/electron-app";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";

/**
 * Session 01a26f09 follow-up: while a reply streams, Edit/Delete/Regenerate are disabled, and
 * their disabled opacity painted them although the hover gate hides every action at rest. The
 * chat then looked like it had a second copy of the icons; they disappeared once the run ended.
 */
test("message actions stay hidden while a run is in progress", async () => {
  test.setTimeout(180_000);
  const server = await startScriptedOpenAiServer(async () => {
    await new Promise((resolve) => setTimeout(resolve, 8_000));
    return { text: "Готово." };
  });
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("actions-reveal");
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
  const app = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
    testMode: "foreground",
  });
  try {
    const page = await app.firstWindow();
    await createNamedThread(page, "Actions reveal");
    // The pointer stays far from the transcript, so nothing can be revealed by hover.
    await page.mouse.move(5, 5);
    const composer = page.getByTestId("composer");
    await composer.fill("Тестовое сообщение");
    await composer.press("Enter");
    await page.mouse.move(5, 5);

    const userRow = page.locator(".timeline-item--user").first();
    await expect(userRow).toBeVisible();
    await expect(userRow.getByRole("button", { name: "Edit message" })).toBeDisabled();

    const opacities = () =>
      page.locator(".timeline-message-actions button").evaluateAll((buttons) =>
        buttons.map((button) => ({
          label: button.getAttribute("aria-label") ?? "?",
          disabled: (button as HTMLButtonElement).disabled,
          opacity: getComputedStyle(button).opacity,
        })),
      );

    // Still streaming: every action is hidden at rest, disabled or not.
    const running = await opacities();
    expect(running.length).toBeGreaterThan(0);
    expect(running.filter((button) => button.disabled)).not.toHaveLength(0);
    expect(running.every((button) => button.opacity === "0")).toBe(true);

    await expect(page.locator(".timeline-item--assistant .message__content").last()).toContainText(
      "Готово",
      { timeout: 30_000 },
    );
    await page.waitForTimeout(500);
    const settled = await opacities();
    expect(settled.every((button) => button.opacity === "0")).toBe(true);

    // Hover still reveals the row, with a disabled action dimmed rather than hidden.
    await userRow.hover();
    await expect
      .poll(async () => (await opacities()).find((row) => row.label === "Copy message")?.opacity)
      .toBe("1");
  } finally {
    await app.close();
    await server.close();
  }
});
