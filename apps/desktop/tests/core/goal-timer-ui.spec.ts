import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  waitForWorkspaceByPath,
  writeProjectExtension,
} from "../helpers/electron-app";

const providerExtension = String.raw`
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";

export default function timerFixture(pi) {
  pi.registerProvider("timer-test", {
    baseUrl: "http://127.0.0.1:9/never-contact",
    apiKey: "LOCAL_TEST_CANARY",
    api: "timer-test",
    models: [{
      id: "scripted", name: "Scripted timer", reasoning: false,
      input: ["text"], contextWindow: 128000, maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    }],
    streamSimple(model, _context) {
      const message = {
        role: "assistant",
        content: [{ type: "text", text: "Timer fixture reply" }],
        api: model.api, provider: model.provider, model: model.id,
        usage: {
          input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop", timestamp: Date.now(),
      };
      const stream = createAssistantMessageEventStream();
      stream.push({ type: "start", partial: { ...message, content: [] } });
      stream.push({ type: "text_delta", contentIndex: 0, delta: "Timer fixture reply", partial: message });
      stream.push({ type: "done", reason: "stop", message });
      return stream;
    },
  });

  const appendGoalCard = (subtitle, remainingMs) => {
    pi.appendEntry("pi-gui.card", {
      key: "pi-gui.goal",
      title: "Goal",
      subtitle,
      tone: "neutral",
      rows: [
        { label: "Objective", value: "Polish the timer UI" },
        { label: "Timer remaining", value: String(remainingMs) },
      ],
    });
  };

  pi.registerCommand("timer-active", {
    description: "Append an active goal with a short timer",
    handler: async () => appendGoalCard("active", 60100),
  });
  pi.registerCommand("timer-paused", {
    description: "Append a paused goal timer",
    handler: async () => appendGoalCard("paused", 300000),
  });
  pi.registerCommand("timer-expired", {
    description: "Append an expired goal timer and the time-up message",
    handler: async () => {
      appendGoalCard("active", 0);
      pi.sendMessage({
        customType: "pi-gui.goal-time-up",
        content: "Time is up. Stop working now.",
        display: true,
      });
    },
  });
}
`;

async function sendComposer(window: Page, text: string): Promise<void> {
  const composer = window.getByTestId("composer");
  await composer.click();
  await composer.fill(text);
  await expect(composer).toHaveValue(text);
  await composer.press("Enter");
  await expect(composer).toHaveValue("");
}

test("goal timer renders on chip, popover and card and shows one clear time-up status", async () => {
  test.setTimeout(90_000);
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("goal-timer-ui");
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "timer-test",
      defaultModel: "scripted",
      enabledModels: ["timer-test/scripted"],
      packages: [],
      cacheWarming: "off",
      compaction: { enabled: false },
    }),
  );
  await writeProjectExtension(workspace, "timer-fixture.ts", providerExtension);
  const harness = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspace);
    await createNamedThread(window, "Goal timer");
    await sendComposer(window, "/timer-active ");

    const timerChip = window.getByTestId("goal-timer-chip");
    await expect(timerChip).toBeVisible();
    await expect(timerChip).toHaveText(/00:0[12]/);
    await expect(timerChip).toHaveText("00:01", { timeout: 4_000 });
    const goalCard = window.locator('[data-card-key="pi-gui.goal"]');
    await expect(goalCard.locator(".extension-card__row--timer")).toContainText("Time left");
    await expect(goalCard.locator(".extension-card__row--timer")).toContainText("00:01");

    await window.getByTestId("goal-menu-chip").click();
    const popoverTimer = window.getByTestId("goal-timer-popover");
    await expect(popoverTimer).toContainText("Time left");
    await expect(popoverTimer).toContainText("00:01");
    await window.keyboard.press("Escape");

    await sendComposer(window, "/timer-paused ");
    await expect(timerChip).toHaveText("00:05");
    await window.waitForTimeout(1_200);
    await expect(timerChip).toHaveText("00:05");
    await expect(goalCard.locator(".extension-card__row--timer")).toContainText("00:05");
    await window.getByTestId("goal-menu-chip").click();
    await expect(window.getByTestId("goal-timer-popover")).toContainText("00:05");
    await window.keyboard.press("Escape");

    await sendComposer(window, "/timer-expired ");
    await expect(timerChip).toHaveCount(0);
    const timeUpChip = window.getByTestId("goal-time-up-chip");
    await expect(timeUpChip).toHaveText("Time is up · agent is wrapping up");
    await expect(goalCard.locator(".extension-card__subtitle")).toHaveText(
      "Time is up · agent is wrapping up",
    );
    await expect(goalCard.locator(".extension-card__row--timer")).toHaveCount(0);
    await expect(goalCard.locator(".extension-card__row").first()).toContainText("Objective");
    await expect(goalCard.locator(".extension-card__row").first()).toContainText(
      "Polish the timer UI",
    );
    await window.getByTestId("goal-menu-chip").click();
    await expect(window.getByTestId("goal-menu")).toContainText(
      "Time is up · agent is wrapping up",
    );
    await expect(window.getByTestId("goal-timer-popover")).toHaveCount(0);
    await window.keyboard.press("Escape");
    await expect(
      window.getByTestId("timeline-custom-message").filter({ hasText: "Time is up" }),
    ).toHaveCount(0);
    await window.screenshot({ path: test.info().outputPath("goal-timer.png") });
  } finally {
    await harness.close();
  }
});
