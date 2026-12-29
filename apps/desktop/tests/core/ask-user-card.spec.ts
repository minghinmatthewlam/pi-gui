import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  selectSession,
} from "../helpers/electron-app";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";
import { chooseAgentPermissionMode } from "../helpers/host-command-approval";

test("answered question cards become Выбрано records and persist after reopen", async () => {
  test.setTimeout(120_000);
  const longOption =
    "Длинная таска = много критериев в чек-листе (как UI справится со списком из 20+ пунктов)";
  const longQuestion =
    'Уточни, что значит "длинная таска" и что за "recovery" ты имеешь в виду, и выбери вариант ниже';
  const secondQuestion = "Второй вопрос про экспорт ассетов?";
  expect(longOption.length).toBeGreaterThan(80);
  expect(longQuestion.length).toBeGreaterThan(80);
  let step = 0;
  const server = await startScriptedOpenAiServer(() => {
    step++;
    switch (step) {
      case 1:
        return {
          tool: "ask_user",
          args: { question: longQuestion, options: [longOption, "No"] },
        };
      case 2:
        // The next question is asked only after the first user answer starts a new turn.
        return {
          tool: "ask_user",
          args: { question: secondQuestion, options: ["Second A", "Second B"] },
        };
      case 3:
        return { text: "SECOND ASKED" };
      default:
        return { text: "UNEXPECTED CONTINUATION" };
    }
  });
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspacePath = await makeWorkspace("ask-user-card");
  await writeFile(
    join(userDataDir, "ui-state.json"),
    JSON.stringify({ composerSuggestionsEnabled: false }),
  );
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "lmstudio",
      defaultModel: "scripted",
      enabledModels: ["lmstudio/scripted"],
    }),
  );
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        lmstudio: {
          baseUrl: server.baseUrl,
          api: "openai-completions",
          apiKey: "unused",
          models: [{ id: "scripted", contextWindow: 32768, maxTokens: 4096 }],
        },
      },
    }),
  );
  const launch = () =>
    launchDesktop(userDataDir, {
      agentDir,
      initialWorkspaces: [workspacePath],
      scrubProviderEnv: true,
      envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
      testMode: "foreground",
    });
  const run = await launch();
  try {
    const window = await run.firstWindow();
    await createNamedThread(window, "Ask user card");
    await chooseAgentPermissionMode(window, "Full access");
    const composer = window.getByTestId("composer");
    await composer.fill("Ask me whether to deploy.");
    await composer.press("Enter");

    const cards = window.getByTestId("extension-card");
    await expect(cards).toHaveCount(1);
    await expect(cards).toContainText("длинная таска");
    // The run pauses at the question: no second model request and no second card until the answer.
    await expect(window.getByTestId("transcript")).not.toContainText(secondQuestion);
    await expect(window.getByText("SECOND ASKED")).toHaveCount(0);
    await window.waitForTimeout(300);
    expect(server.requests.length).toBe(1);

    await cards.getByRole("button", { name: longOption }).click();
    await expect(
      window.locator(".timeline-item--user", { hasText: "много критериев" }),
    ).toBeVisible();
    const answers = window.getByTestId("question-answer");
    await expect(answers).toHaveCount(1);
    await expect(answers).toHaveText(`Выбрано: ${longOption}`);
    await expect(window.getByText(longQuestion)).toHaveCount(0);
    // The answered card is replaced by its record; the next question is the only card.
    await expect(cards).toHaveCount(1);
    await expect(cards).toContainText(secondQuestion);
    await expect.poll(() => server.requests.length).toBe(2);

    await cards.getByRole("button", { name: "Second A" }).click();
    await expect(window.getByText("SECOND ASKED")).toBeVisible();
    await expect(answers).toHaveCount(2);
    await expect(answers.nth(0)).toHaveText(`Выбрано: ${longOption}`);
    await expect(answers.nth(1)).toHaveText("Выбрано: Second A");
    await expect(cards).toHaveCount(0);
    await expect.poll(() => server.requests.length).toBe(3);
  } finally {
    await run.close();
  }

  const reopened = await launch();
  try {
    const window = await reopened.firstWindow();
    await selectSession(window, "Ask user card");
    const answers = window.getByTestId("question-answer");
    await expect(answers).toHaveCount(2);
    await expect(answers.nth(0)).toHaveText(`Выбрано: ${longOption}`);
    await expect(answers.nth(1)).toHaveText("Выбрано: Second A");
    await expect(window.getByTestId("extension-card")).toHaveCount(0);
  } finally {
    await reopened.close();
  }
});
