import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { SessionPlanLimit } from "@pi-gui/session-driver";
import {
  createNamedThread,
  emitTestSessionEvent,
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  type DesktopHarness,
} from "../helpers/electron-app";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";

const WEEK = 7 * 24 * 60;

/** Reports plan limits for the selected session the way a provider response would. */
async function reportPlanLimits(
  harness: DesktopHarness,
  window: Page,
  workspacePath: string,
  limits: readonly SessionPlanLimit[],
): Promise<void> {
  const state = await getDesktopState(window);
  const sessionRef = {
    workspaceId: state.selectedWorkspaceId!,
    sessionId: state.selectedSessionId!,
  };
  const timestamp = new Date().toISOString();
  await emitTestSessionEvent(harness, {
    type: "sessionUpdated",
    sessionRef,
    timestamp,
    snapshot: {
      ref: sessionRef,
      workspace: { workspaceId: state.selectedWorkspaceId!, path: workspacePath },
      title: "usage",
      status: "idle",
      updatedAt: timestamp,
      usage: {
        context: { tokens: 12_000, contextWindow: 200_000 },
        cache: {},
        totals: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
        subscription: false,
        planLimits: { provider: "openai", reportedAt: timestamp, limits },
      },
    },
  });
}

test("the effort menu lists only the selected model's levels and sends the chosen one", async () => {
  test.setTimeout(120_000);
  const server = await startScriptedOpenAiServer(() => ({ text: "Done" }));
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspacePath = await makeWorkspace("composer-effort");
  await mkdir(agentDir, { recursive: true });
  await writeFile(join(agentDir, "auth.json"), "{}\n");
  await writeFile(
    join(agentDir, "settings.json"),
    `${JSON.stringify(
      { defaultProvider: "effort-lab", defaultModel: "limited", enabledModels: ["effort-lab/*"] },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    join(agentDir, "models.json"),
    `${JSON.stringify(
      {
        providers: {
          "effort-lab": {
            baseUrl: server.baseUrl,
            api: "openai-completions",
            apiKey: "test-key",
            models: [
              {
                id: "limited",
                reasoning: true,
                thinkingLevelMap: { minimal: null, max: null, xhigh: "xhigh" },
                compat: { supportsReasoningEffort: true },
              },
              {
                id: "pair",
                reasoning: true,
                thinkingLevelMap: { minimal: null, low: null, medium: null, xhigh: "xhigh" },
                compat: { supportsReasoningEffort: true },
              },
              { id: "plain", reasoning: false },
            ],
          },
        },
      },
      null,
      2,
    )}\n`,
  );
  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Effort lab");
    const footer = window.locator(".composer__footer");
    const effortBadge = footer.getByTestId("effort-badge");
    const menuLabels = footer.getByTestId("effort-menu").locator(".model-selector__item-label");

    const combinedSelector = footer.getByTestId("model-effort-selector");
    await expect(combinedSelector).toContainText("limited");
    // A new thread starts on the driver's default level, which this model supports.
    await expect(effortBadge).toHaveText("Medium");
    await combinedSelector.click();
    await expect(menuLabels).toHaveText(["Off", "Low", "Medium", "High", "Extra High"]);
    const effortMenu = footer.getByTestId("effort-menu");
    await expect(effortMenu.locator(".effort-panel__title")).toHaveText("Medium");
    await expect(effortMenu.locator(".effort-panel__model")).toContainText("limited");
    await expect(effortMenu.locator(".effort-panel__stop")).toHaveCount(5);
    await expect(effortMenu.getByRole("button")).toHaveCount(6);
    await expect(effortMenu.locator(".effort-panel__stop[aria-pressed='true']")).toHaveAttribute(
      "aria-label",
      "Medium",
    );
    const fillBox = await effortMenu.locator(".effort-panel__fill").boundingBox();
    const trackBox = await effortMenu.locator(".effort-panel__track").boundingBox();
    expect(fillBox && trackBox && fillBox.width / trackBox.width).toBeGreaterThan(0.45);
    expect(fillBox && trackBox && fillBox.width / trackBox.width).toBeLessThan(0.55);
    await expect(effortMenu.locator(".effort-panel__fill")).toHaveCSS(
      "transition-duration",
      "0.24s",
    );
    await expect(effortMenu.locator(".effort-panel__thumb")).toHaveCSS(
      "transition-duration",
      /^0\.24s/,
    );
    // Grab the thumb and drag it to High (75% of the track).
    const rail = effortMenu.locator(".effort-panel__rail");
    const railBox = await rail.boundingBox();
    expect(railBox).not.toBeNull();
    const railY = railBox!.y + railBox!.height / 2;
    await window.mouse.move(railBox!.x + railBox!.width * 0.5, railY);
    await window.mouse.down();
    await window.mouse.move(railBox!.x + railBox!.width * 0.62, railY, { steps: 4 });
    await expect(rail).toHaveClass(/effort-panel__rail--dragging/);
    await window.mouse.move(railBox!.x + railBox!.width * 0.75, railY, { steps: 4 });
    await window.mouse.up();
    await expect(rail).not.toHaveClass(/effort-panel__rail--dragging/);
    await expect(effortBadge).toHaveText("High");
    // The panel stays open while the slider glides to the selected level.
    await expect(effortMenu).toBeVisible();
    await expect(effortMenu.locator(".effort-panel__title")).toHaveText("High");
    await window.screenshot({ path: test.info().outputPath("effort-panel.png") });

    await effortMenu.getByTestId("effort-panel-model").click();
    await footer.getByRole("button", { name: /pair/ }).click();
    await expect(combinedSelector).toContainText("pair");
    // "high" is still available, so it survives the model change; the list is this model's own.
    await expect(effortBadge).toHaveText("High");
    await effortBadge.click();
    await expect(menuLabels).toHaveText(["Off", "High", "Extra High"]);
    await footer.getByRole("button", { name: "Extra High" }).click();
    await expect(effortBadge).toHaveText("Extra High");
    await expect(effortMenu).toBeVisible();

    await effortMenu.getByTestId("effort-panel-model").click();
    await footer.getByRole("button", { name: /plain/ }).click();
    await expect(footer.getByRole("button", { name: "plain", exact: true })).toBeVisible();
    // A model that cannot reason has no effort control at all.
    await expect(effortBadge).toHaveCount(0);

    await footer.getByRole("button", { name: "plain", exact: true }).click();
    await footer.getByRole("button", { name: /limited/ }).click();
    await expect(combinedSelector).toContainText("limited");
    await effortBadge.click();
    await footer.getByRole("button", { name: "Extra High" }).click();
    await expect(effortBadge).toHaveText("Extra High");
    await expect(effortMenu).toBeVisible();

    const composer = window.getByTestId("composer");
    await composer.fill("Say done");
    await composer.press("Enter");
    await expect(window.getByTestId("transcript")).toContainText("Done");
    const sent = server.requests.filter((request) =>
      request.messages.some((message) => message.content.includes("Say done")),
    );
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.map((request) => request.reasoningEffort)).toEqual(sent.map(() => "xhigh"));

    // A local model has no plan to deplete and no price, whatever was reported for it.
    await reportPlanLimits(harness, window, workspacePath, [
      { windowMinutes: 300, usedPercent: 1 },
      { windowMinutes: WEEK, usedPercent: 57 },
    ]);
    await expect(window.locator(".usage-limits__pill")).toHaveCount(0);
    await window.locator(".context-meter__ring").hover();
    await expect(window.locator(".context-meter__card")).not.toContainText("Cost");
  } finally {
    await harness.close();
    await server.close();
  }
});

test("remaining usage appears beside the context ring once a cloud model reports limits", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspacePath = await makeWorkspace("composer-usage");
  await seedAgentDir(agentDir);
  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Usage");
    const pills = window.locator(".usage-limits__pill");
    // Nothing is shown until the provider reports a limit.
    await expect(pills).toHaveCount(0);

    const now = Date.now();
    await reportPlanLimits(harness, window, workspacePath, [
      {
        windowMinutes: 300,
        usedPercent: 1,
        resetsAt: new Date(now + 4 * 3_600_000 + 10 * 60_000).toISOString(),
      },
      {
        windowMinutes: WEEK,
        usedPercent: 57,
        resetsAt: new Date(now + 6 * 86_400_000 + 2 * 3_600_000).toISOString(),
      },
    ]);
    await expect(pills).toHaveCount(2);
    await expect(pills.nth(0)).toHaveText("99% · 4h");
    await expect(pills.nth(1)).toHaveText("43% · 6d");
    await expect(pills.nth(0)).toHaveAttribute("aria-label", "5 hours limit: 99% left");
    // A window below half left turns amber; the ample one stays in the accent color.
    await expect(pills.nth(1).locator(".usage-limits__fill")).toHaveAttribute(
      "data-tone",
      "warning",
    );
    await expect(pills.nth(0).locator(".usage-limits__fill")).toHaveAttribute(
      "data-tone",
      "normal",
    );

    await pills.nth(0).hover();
    const panel = window.locator(".usage-limits__panel");
    await expect(panel).toBeVisible();
    await expect(panel).toContainText("Remaining usage");
    await expect(panel.locator(".usage-limits__card-label")).toHaveText(["5 hours", "Week"]);
    await expect(panel).toContainText("99%");
    await expect(panel).toContainText("resets in 4 hr 10 min");

    // A cloud model still shows what the thread costs.
    await window.locator(".context-meter__ring").hover();
    await expect(window.locator(".context-meter__card")).toContainText("Cost");
  } finally {
    await harness.close();
  }
});
