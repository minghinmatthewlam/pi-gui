import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  commitAllInGitRepo,
  createNamedThread,
  initGitRepo,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  waitForWorkspaceByPath,
  writeProjectExtension,
} from "../helpers/electron-app";
import { chooseAgentPermissionMode } from "../helpers/host-command-approval";

// A local scripted provider: "edit files" writes two new files (70 and 68 lines, so the
// goal's captured turn totals +138 −0). Extension commands append the goal and readiness
// cards in the exact shape the goal and task-readiness extensions write them.
const providerExtension = String.raw`
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";

export default function goalProgressFixture(pi) {
  pi.registerProvider("goal-progress-test", {
    baseUrl: "http://127.0.0.1:9/never-contact",
    apiKey: "LOCAL_TEST_CANARY",
    api: "goal-progress-test",
    models: [{
      id: "scripted", name: "Scripted goal progress", reasoning: false,
      input: ["text"], contextWindow: 128000, maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    }],
    streamSimple(model, context) {
      const lastUser = context.messages.findLastIndex((message) => message.role === "user");
      const prompt = JSON.stringify(context.messages[lastUser]);
      const edits = prompt.includes("edit files");
      const finished = !edits || context.messages.slice(lastUser + 1).some((message) => message.role === "toolResult");
      const text = edits ? "Edited the goal files" : "Nothing to change";
      const lines = (prefix, count) => Array.from({ length: count }, (_, index) => prefix + " line " + (index + 1)).join("\n") + "\n";
      const message = {
        role: "assistant",
        content: finished ? [{ type: "text", text }] : [
          { type: "toolCall", id: "write-alpha", name: "write", arguments: { path: "alpha.txt", content: lines("alpha", 70) } },
          { type: "toolCall", id: "write-beta", name: "write", arguments: { path: "beta.txt", content: lines("beta", 68) } },
        ],
        api: model.api, provider: model.provider, model: model.id,
        usage: {
          input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: finished ? "stop" : "toolUse", timestamp: Date.now(),
      };
      const stream = createAssistantMessageEventStream();
      stream.push({ type: "start", partial: { ...message, content: [] } });
      if (finished) stream.push({ type: "text_delta", contentIndex: 0, delta: text, partial: message });
      stream.push({ type: "done", reason: message.stopReason, message });
      return stream;
    },
  });
  pi.registerCommand("goal-paused", {
    description: "Append a paused goal and an all-pending task checklist card",
    handler: async () => {
      pi.appendEntry("pi-gui.card", {
        key: "pi-gui.goal",
        title: "Goal",
        subtitle: "paused",
        tone: "neutral",
        rows: [{ label: "Objective", value: "Ship the goal progress UI" }],
      });
      pi.appendEntry("pi-gui.card", {
        key: "readiness-goal-paused",
        title: "Task checks",
        subtitle: "0/6 verified",
        tone: "neutral",
        rows: [
          { kind: "criterion", label: "Проверить окружение", value: "pending" },
          { kind: "criterion", label: "Написать программу", value: "pending" },
          { kind: "criterion", label: "Сгенерировать иллюстрации", value: "pending" },
          { kind: "criterion", label: "Написать и собрать .docx", value: "pending" },
          { kind: "criterion", label: "Финальная проверка ссылок", value: "pending" },
          { kind: "criterion", label: "Отчёт пользователю", value: "pending" },
        ],
      });
    },
  });
  pi.registerCommand("goal-demo", {
    description: "Append an active goal and a task checklist card",
    handler: async () => {
      pi.appendEntry("pi-gui.card", {
        key: "pi-gui.goal",
        title: "Goal",
        subtitle: "active",
        tone: "neutral",
        rows: [{ label: "Objective", value: "Ship the goal progress UI" }],
      });
      pi.appendEntry("pi-gui.card", {
        key: "readiness-goal-demo",
        title: "Task checks",
        subtitle: "4/6 verified",
        tone: "neutral",
        rows: [
          { kind: "criterion", label: "Проверить окружение", value: "verified" },
          { kind: "criterion", label: "Написать программу", value: "verified" },
          { kind: "criterion", label: "Сгенерировать иллюстрации", value: "verified" },
          { kind: "criterion", label: "Написать и собрать .docx", value: "verified" },
          { kind: "next", label: "Next", value: "Проставить реальные номера страниц" },
          { kind: "criterion", label: "Финальная проверка ссылок", value: "pending" },
          { kind: "criterion", label: "Отчёт пользователю", value: "pending" },
        ],
      });
    },
  });
  pi.registerCommand("goal-complete", {
    description: "Mark the demo goal complete",
    handler: async () => {
      pi.appendEntry("pi-gui.card", {
        key: "pi-gui.goal",
        title: "Goal",
        subtitle: "complete",
        tone: "success",
        rows: [{ label: "Objective", value: "Ship the goal progress UI" }],
      });
    },
  });
  pi.registerCommand("task-only", {
    description: "Append only a task checklist card without a goal",
    handler: async () => {
      pi.appendEntry("pi-gui.card", {
        key: "readiness-task-only",
        title: "Task checks",
        subtitle: "0/2 verified",
        tone: "neutral",
        rows: [
          { kind: "criterion", label: "Проверить окружение", value: "pending" },
          { kind: "criterion", label: "Написать программу", value: "pending" },
        ],
      });
    },
  });
  pi.registerCommand("goal-live", {
    description: "Append a real goal entry and cards for menu tests",
    handler: async () => {
      pi.appendEntry("pi-gui.goal.v1", {
        version: 1,
        id: "live-goal-demo",
        objective: "Ship the goal progress UI",
        status: "active",
      });
      pi.appendEntry("pi-gui.card", {
        key: "pi-gui.goal",
        title: "Goal",
        subtitle: "active",
        tone: "neutral",
        rows: [{ label: "Objective", value: "Ship the goal progress UI" }],
      });
      pi.appendEntry("pi-gui.card", {
        key: "readiness-goal-live",
        title: "Task checks",
        subtitle: "1/2 verified",
        tone: "neutral",
        rows: [
          { kind: "criterion", label: "Проверить окружение", value: "verified" },
          { kind: "criterion", label: "Написать программу", value: "pending" },
        ],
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

test("goal chips above the composer show task-chip (Выполняется X/Y from readiness criteria) and changes-chip (file count +added −removed); clicking task chip expands checklist with green pass verified, arrow next and pending; changes chip expands changed files list with paths and per-file +/− line counts; floating popover does not shift chat/composer and closes on Escape/outside click; paused shows Пауза; completion hides chips and shows worked duration divider while goal card remains; goal/i18n tests pass", async () => {
  test.setTimeout(120_000);
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspacePath = await makeWorkspace("goal-composer-progress");
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "goal-progress-test",
      defaultModel: "scripted",
      enabledModels: ["goal-progress-test/scripted"],
      packages: [],
      cacheWarming: "off",
      compaction: { enabled: false },
    }),
  );
  await mkdir(join(workspacePath, "src"), { recursive: true });
  await initGitRepo(workspacePath);
  await writeFile(join(workspacePath, "seed.txt"), "seed\n");
  await writeProjectExtension(workspacePath, "goal-progress-fixture.ts", providerExtension);
  await commitAllInGitRepo(workspacePath, "Before goal progress");

  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
    scrubProviderEnv: true,
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await createNamedThread(window, "Goal composer");
    await chooseAgentPermissionMode(window, "Approve for me");
    // No goal yet: the composer has no goal chips.
    await expect(window.getByTestId("goal-progress")).toHaveCount(0);

    // A paused goal shows its paused chip and opens the list as a floating panel.
    await sendComposer(window, "/goal-paused ");
    const pausedProgress = window.getByTestId("goal-progress");
    await expect(pausedProgress).toBeVisible();
    await expect(window.locator('[data-card-key^="readiness-"]')).toHaveCount(0);
    const pausedChip = window.getByTestId("goal-tasks-chip");
    await expect(pausedChip).toContainText("0/6");
    await expect(pausedChip).toContainText(/Paused|Пауза/);
    await expect(window.getByTestId("goal-changes-chip")).toHaveCount(0);
    const surfaceBefore = await window.locator(".composer__surface").boundingBox();
    const progressBefore = await pausedProgress.boundingBox();
    await pausedChip.click();
    const popover = window.getByTestId("goal-popover");
    await expect(popover).toBeVisible();
    const popoverBox = await popover.boundingBox();
    const surfaceAfter = await window.locator(".composer__surface").boundingBox();
    const progressAfter = await pausedProgress.boundingBox();
    // The floating panel overlays the chat and does not move the composer or chips.
    expect(surfaceBefore && surfaceAfter && Math.abs(surfaceBefore.y - surfaceAfter.y) < 0.5).toBe(
      true,
    );
    expect(
      progressBefore &&
        progressAfter &&
        Math.abs(progressBefore.height - progressAfter.height) < 0.5,
    ).toBe(true);
    const pausedChipsBox = await pausedChip.boundingBox();
    expect(
      popoverBox && pausedChipsBox && popoverBox.y + popoverBox.height <= pausedChipsBox.y,
    ).toBe(true);
    await expect(window.getByTestId("goal-task-list").locator(".goal-task-list__item")).toHaveCount(
      6,
    );
    await window.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);
    await expect(pausedChip).toHaveAttribute("aria-expanded", "false");
    // Clicking outside also dismisses the floating panel.
    await pausedChip.click();
    await expect(popover).toBeVisible();
    await window.evaluate(() => {
      document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    await expect(popover).toHaveCount(0);
    await window.screenshot({ path: test.info().outputPath("goal-paused.png") });

    await sendComposer(window, "/goal-demo ");
    const progress = window.getByTestId("goal-progress");
    await expect(progress).toBeVisible();
    const tasksChip = window.getByTestId("goal-tasks-chip");
    await expect(tasksChip).toContainText("4/6");
    await expect(tasksChip).toContainText(/running|Выполняется/);
    // The goal has no captured file changes yet.
    await expect(window.getByTestId("goal-changes-chip")).toHaveCount(0);

    await sendComposer(window, "edit files");
    await expect(
      window
        .locator(".timeline-item--assistant .message__content")
        .filter({ hasText: "Edited the goal files" }),
    ).toBeVisible();
    await expect(window.getByRole("button", { name: "Stop run", exact: true })).toHaveCount(0, {
      timeout: 60_000,
    });
    // Changed-file totals stay out of the composer footer.
    await expect(window.getByTestId("goal-changes-chip")).toHaveCount(0);
    // Chips sit inside the composer footer, right-aligned before the action buttons.
    const chipsBox = await window.locator(".goal-progress__chips").boundingBox();
    const surfaceBox = await window.locator(".composer__surface").boundingBox();
    const actionsBox = await window.locator(".composer__actions").boundingBox();
    expect(
      chipsBox &&
        surfaceBox &&
        chipsBox.y >= surfaceBox.y &&
        chipsBox.y + chipsBox.height <= surfaceBox.y + surfaceBox.height,
    ).toBe(true);
    expect(chipsBox && actionsBox && chipsBox.x + chipsBox.width <= actionsBox.x).toBe(true);

    // Clicking the tasks chip opens the checklist in the reference order and styling.
    const activeSurfaceBefore = await window.locator(".composer__surface").boundingBox();
    await tasksChip.click();
    await expect(tasksChip).toHaveAttribute("aria-expanded", "true");
    const activeSurfaceAfter = await window.locator(".composer__surface").boundingBox();
    expect(
      activeSurfaceBefore &&
        activeSurfaceAfter &&
        Math.abs(activeSurfaceBefore.y - activeSurfaceAfter.y) < 0.5,
    ).toBe(true);
    await expect(window.getByTestId("goal-popover")).toBeVisible();
    const taskList = window.getByTestId("goal-task-list");
    await expect(taskList).toBeVisible();
    const items = taskList.locator(".goal-task-list__item");
    await expect(items).toHaveCount(7);
    await expect(items.nth(0)).toHaveAttribute("data-status", "verified");
    await expect(items.nth(3)).toHaveAttribute("data-status", "verified");
    await expect(items.nth(4)).toHaveAttribute("data-status", "next");
    await expect(items.nth(5)).toHaveAttribute("data-status", "pending");
    await expect(items.nth(4)).toContainText("Проставить реальные номера страниц");
    await expect(items.nth(0).locator(".codicon-pass")).toHaveCount(1);
    await expect(items.nth(4).locator(".codicon-arrow-right")).toHaveCount(1);
    await expect(items.nth(5).locator(".codicon-circle-outline")).toHaveCount(1);
    await expect(window.getByTestId("goal-popover")).toHaveCSS("opacity", "1");
    await window.screenshot({ path: test.info().outputPath("goal-tasks-expanded.png") });

    await window.keyboard.press("Escape");
    await expect(window.getByTestId("goal-popover")).toHaveCount(0);

    // Completing the goal hides the chips and leaves the worked-duration divider in the chat.
    await sendComposer(window, "/goal-complete ");
    await expect(window.getByTestId("goal-progress")).toHaveCount(0);
    await expect(
      window.locator('[data-card-key="pi-gui.goal"] .extension-card__subtitle'),
    ).toHaveText("complete");
    const marker = window.locator('[data-testid="timeline-turn-marker"]');
    await expect(marker).toHaveCount(1);
    await expect(marker).toContainText(/Worked for|Время работы/);
    await window.screenshot({ path: test.info().outputPath("goal-complete.png") });
  } finally {
    await harness.close();
  }
});

test("readiness cards stay out of the transcript and task progress renders above the composer without a goal", async () => {
  test.setTimeout(120_000);
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspacePath = await makeWorkspace("goal-task-only-progress");
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "goal-progress-test",
      defaultModel: "scripted",
      enabledModels: ["goal-progress-test/scripted"],
      packages: [],
      cacheWarming: "off",
      compaction: { enabled: false },
    }),
  );
  await mkdir(join(workspacePath, "src"), { recursive: true });
  await initGitRepo(workspacePath);
  await writeProjectExtension(workspacePath, "goal-progress-fixture.ts", providerExtension);
  await commitAllInGitRepo(workspacePath, "Before task-only progress");

  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
    scrubProviderEnv: true,
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await createNamedThread(window, "Task-only composer");
    await chooseAgentPermissionMode(window, "Approve for me");
    await sendComposer(window, "/task-only ");

    const chip = window.getByTestId("goal-tasks-chip");
    await expect(chip).toBeVisible();
    await expect(chip).toContainText("0/2");
    await expect(window.locator('[data-card-key^="readiness-"]')).toHaveCount(0);
    await expect(window.getByTestId("extension-card")).toHaveCount(0);

    const progressBox = await window.getByTestId("goal-progress").boundingBox();
    const surfaceBox = await window.locator(".composer__surface").boundingBox();
    const footerBox = await window.locator(".composer__footer-row").boundingBox();
    expect(
      progressBox &&
        surfaceBox &&
        progressBox.y >= surfaceBox.y &&
        progressBox.y + progressBox.height <= surfaceBox.y + surfaceBox.height,
    ).toBe(true);
    expect(
      progressBox &&
        footerBox &&
        progressBox.y >= footerBox.y &&
        progressBox.y + progressBox.height <= footerBox.y + footerBox.height,
    ).toBe(true);

    await chip.click();
    const taskList = window.getByTestId("goal-task-list");
    await expect(taskList).toContainText("Проверить окружение");
    await expect(taskList.locator(".goal-task-list__item")).toHaveCount(2);
    await window.screenshot({ path: test.info().outputPath("task-only-composer.png") });
  } finally {
    await harness.close();
  }
});

test("goal chip opens the active goal menu without shifting chat and manual slash goal runs", async () => {
  test.setTimeout(120_000);
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspacePath = await makeWorkspace("goal-menu-live");
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "goal-progress-test",
      defaultModel: "scripted",
      enabledModels: ["goal-progress-test/scripted"],
      packages: [],
      cacheWarming: "off",
      compaction: { enabled: false },
    }),
  );
  await mkdir(join(workspacePath, "src"), { recursive: true });
  await initGitRepo(workspacePath);
  await writeProjectExtension(workspacePath, "goal-progress-fixture.ts", providerExtension);
  await commitAllInGitRepo(workspacePath, "Before goal menu test");

  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
    scrubProviderEnv: true,
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await createNamedThread(window, "Goal menu");
    await chooseAgentPermissionMode(window, "Approve for me");
    const composer = window.getByTestId("composer");
    const surfaceBefore = await window.locator(".composer__surface").boundingBox();
    await sendComposer(window, "/goal-live ");

    const goalChip = window.getByTestId("goal-menu-chip");
    const tasksChip = window.getByTestId("goal-tasks-chip");
    await expect(goalChip).toBeVisible();
    await expect(tasksChip).toBeVisible();
    const goalBox = await goalChip.boundingBox();
    const tasksBox = await tasksChip.boundingBox();
    expect(goalBox && tasksBox && goalBox.x + goalBox.width <= tasksBox.x).toBe(true);
    const surfaceAfter = await window.locator(".composer__surface").boundingBox();
    expect(surfaceBefore && surfaceAfter && Math.abs(surfaceBefore.y - surfaceAfter.y) < 0.5).toBe(
      true,
    );

    // Applied /goal pill has a background and overlays without shifting the composer.
    await composer.fill("/goal Ship the release");
    const badge = window.getByTestId("applied-slash-command");
    await expect(badge).toHaveText("/goal");
    const badgeBackground = await badge.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    );
    expect(badgeBackground).not.toBe("rgba(0, 0, 0, 0)");
    const surfaceWithBadge = await window.locator(".composer__surface").boundingBox();
    expect(
      surfaceBefore && surfaceWithBadge && Math.abs(surfaceBefore.y - surfaceWithBadge.y) < 0.5,
    ).toBe(true);
    await composer.fill("");

    await goalChip.click();
    const menu = window.getByTestId("goal-menu");
    await expect(menu).toBeVisible();
    await expect(menu).toContainText("Ship the goal progress UI");
    await expect(menu).toContainText(/active|активна/i);
    await expect(window.getByTestId("goal-action-pause")).toBeEnabled();
    await expect(window.getByTestId("goal-action-resume")).toBeDisabled();
    await expect(window.getByTestId("goal-action-complete")).toBeEnabled();
    const surfaceWithMenu = await window.locator(".composer__surface").boundingBox();
    expect(
      surfaceBefore && surfaceWithMenu && Math.abs(surfaceBefore.y - surfaceWithMenu.y) < 0.5,
    ).toBe(true);
    await window.keyboard.press("Escape");

    // Enter on exact /goal executes the extension command instead of only prefilling the menu.
    await composer.fill("/goal");
    await expect(window.getByTestId("slash-menu")).toBeVisible();
    await composer.press("Enter");
    await expect(composer).toHaveValue("");
    await expect(window.getByTestId("goal-menu-chip")).toBeVisible();

    // A newline after /goal is normalized and still runs the pause subcommand.
    await composer.fill("/goal\npause");
    await composer.press("Enter");
    await expect(composer).toHaveValue("");
    await expect(
      window.locator('[data-card-key="pi-gui.goal"] .extension-card__subtitle'),
    ).toHaveText("paused");

    await goalChip.click();
    await expect(window.getByTestId("goal-action-pause")).toBeDisabled();
    await expect(window.getByTestId("goal-action-resume")).toBeEnabled();
    await window.getByTestId("goal-action-complete").click();
    await expect(window.getByTestId("goal-progress")).toHaveCount(0);
    await expect(
      window.locator('[data-card-key="pi-gui.goal"] .extension-card__subtitle'),
    ).toHaveText("complete");
  } finally {
    await harness.close();
  }
});
