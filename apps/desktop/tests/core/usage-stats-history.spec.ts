import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { translatorFor } from "../../src/i18n/translate";
import {
  desktopShortcut,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
} from "../helpers/electron-app";

const en = translatorFor("en");

/** A saved chat outside this app run that spent 2,000,000 tokens two days ago. */
async function seedSavedChat(agentDir: string) {
  const dir = join(agentDir, "sessions", "--saved-project--");
  await mkdir(dir, { recursive: true });
  const path = join(dir, "2026-01-01T00-00-00-000Z_saved-chat.jsonl");
  const day = new Date();
  day.setDate(day.getDate() - 2);
  day.setHours(12, 0, 0, 0);
  const replies = [1_000_000, 600_000, 400_000].map((input, index) => ({
    type: "message",
    id: `m${index}`,
    parentId: null,
    timestamp: new Date(day.getTime() + index).toISOString(),
    message: {
      role: "assistant",
      content: [{ type: "text", text: "ok" }],
      api: "openai-completions",
      provider: "fixture",
      model: "history-model",
      usage: { input, output: 0, cacheRead: 0, cacheWrite: 0 },
    },
  }));
  const header = {
    type: "session",
    version: 3,
    id: "saved-chat",
    timestamp: day.toISOString(),
    cwd: "D:\\saved",
  };
  await writeFile(path, [header, ...replies].map((line) => JSON.stringify(line)).join("\n") + "\n");
  return path;
}

async function seedWeightedChat(agentDir: string) {
  const dir = join(agentDir, "sessions", "--weighted-project--");
  await mkdir(dir, { recursive: true });
  const path = join(dir, "2026-01-01T00-00-00-000Z_weighted-chat.jsonl");
  const when = new Date(Date.now() - 86_400_000).toISOString();
  const entries = [
    {
      type: "session",
      version: 3,
      id: "weighted-chat",
      timestamp: when,
      cwd: "D:\\weighted",
    },
    {
      type: "message",
      id: "wm1",
      parentId: null,
      timestamp: when,
      message: {
        role: "assistant",
        content: [{ type: "text", text: "ok" }],
        api: "openai-completions",
        provider: "fixture",
        model: "weighted-model",
        usage: { input: 1_000_000, output: 100_000, cacheRead: 2_000_000, cacheWrite: 0 },
      },
    },
  ];
  await writeFile(path, entries.map((line) => JSON.stringify(line)).join("\n") + "\n");
  return path;
}

const surface = (window: Page) => window.getByTestId("settings-surface");

async function openUsagePage(window: Page) {
  await window.keyboard.press(desktopShortcut(","));
  await expect(surface(window)).toBeVisible();
  await surface(window)
    .getByRole("button", { name: en("settings.nav.usage") })
    .click();
  await expect(
    surface(window).getByRole("heading", { name: en("settings.nav.usage") }),
  ).toBeVisible();
  return surface(window);
}

test("usage statistics show cache-weighted tokens and cache-read share", async () => {
  test.setTimeout(90_000);
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspacePath = await makeWorkspace("usage-stats-weighted");
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await seedWeightedChat(agentDir);
  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
  });
  try {
    const window = await harness.firstWindow();
    const view = await openUsagePage(window);
    expect(await view.getByText(en("usage.card.weighted")).count()).toBe(1);
    await expect(view.getByLabel(`${en("usage.card.total")}: 3.1M`)).toBeVisible();
    await expect(view.getByLabel(`${en("usage.card.weighted")}: 1.8M`)).toBeVisible();
    await expect(view.getByText("weighted-model")).toBeVisible();
    await view.getByLabel(`${en("usage.card.weighted")}: 1.8M`).hover();
    const tooltip = window.getByRole("tooltip").first();
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toContainText(en("usage.weighted.formula"));
    await expect(tooltip).toContainText("65% of tokens were cache reads");
  } finally {
    await harness.close();
  }
});

test("usage statistics show the history of saved chats and keep it after a chat is deleted", async () => {
  test.setTimeout(90_000);
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspacePath = await makeWorkspace("usage-stats-history");
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  const savedChat = await seedSavedChat(agentDir);
  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
  });
  try {
    const window = await harness.firstWindow();
    const total = () => surface(window).getByLabel(`${en("usage.card.total")}: 2.0M`);
    let view = await openUsagePage(window);
    await expect(total()).toBeVisible();
    await expect(view.getByText("history-model")).toBeVisible();
    await expect(view.getByText(en("usage.empty"))).toBeHidden();
    await window.screenshot({ path: test.info().outputPath("usage-stats-history.png") });

    // Deleting the chat removes its file; the usage it caused must stay.
    await rm(savedChat);
    await window.reload();
    view = await openUsagePage(window);
    await expect(total()).toBeVisible();
    await expect(view.getByText("history-model")).toBeVisible();
  } finally {
    await harness.close();
  }
});
