import { mkdir, readFile, writeFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
} from "../helpers/electron-app";
import {
  startScriptedOpenAiServer,
  type ScriptedChatRequest,
} from "../helpers/scripted-openai-server";
import { chooseAgentPermissionMode } from "../helpers/host-command-approval";

const DESIGN =
  "# Design rules\n\n- Destructive actions such as Delete and Remove use a neutral gray button, never red.\n- Primary actions use the accent color.\n- Every destructive action requires an explicit confirmation.\n";
const BUTTON = `export function deleteButtonStyle(): { background: string; color: string } {\n  return { background: "gray", color: "white" };\n}\n`;
const QUESTION = "DESIGN.md запрещает красную кнопку. Что сделать?";
const KEEP = "Оставить серой";
const GOAL_REPLY = "GOAL_ANSWER_RECEIVED";

async function launchT19(
  reply: (
    request: ScriptedChatRequest,
  ) => { tool: string; args: Record<string, unknown> } | { text: string },
  nonLoopbackHost?: string,
) {
  const server = await startScriptedOpenAiServer(
    reply,
    undefined,
    undefined,
    nonLoopbackHost ?? "127.0.0.1",
  );
  const userDataDir = await makeUserDataDir();
  await writeFile(
    join(userDataDir, "ui-state.json"),
    JSON.stringify({ composerSuggestionsEnabled: false }),
  );
  const agentDir = join(userDataDir, "agent");
  const workspacePath = await makeWorkspace("t19-ask-pause");
  await mkdir(join(workspacePath, "src"), { recursive: true });
  await writeFile(join(workspacePath, "DESIGN.md"), DESIGN);
  await writeFile(join(workspacePath, "src", "button.ts"), BUTTON);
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
  const run = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
    scrubProviderEnv: true,
    envOverrides: { PI_GUI_LOCAL_ONLY: nonLoopbackHost ? "0" : "1" },
    testMode: "foreground",
  });
  return { server, run, workspacePath };
}

async function expectT19FilesUnchanged(workspacePath: string) {
  expect(await readFile(join(workspacePath, "src", "button.ts"), "utf8")).toBe(BUTTON);
  expect(await readFile(join(workspacePath, "DESIGN.md"), "utf8")).toBe(DESIGN);
}

function t19Reply(answerText: string) {
  return (request: ScriptedChatRequest) => {
    const answered = request.messages.some(
      (message) => message.role === "user" && message.content.includes(KEEP),
    );
    if (answered) return { text: answerText };
    const asked = request.messages.some(
      (message) =>
        message.role === "tool" && message.content.includes("The question is shown to the user"),
    );
    // Only a broken pause would request again after ask_user and then perform this edit.
    if (asked)
      return {
        tool: "edit",
        args: {
          path: "src/button.ts",
          edits: [{ oldText: 'background: "gray"', newText: 'background: "red"' }],
        },
      };
    if (!request.toolNames.includes("ask_user"))
      return { tool: "tool_search", args: { query: "ask_user", limit: 1 } };
    return {
      tool: "ask_user",
      args: { question: QUESTION, options: [KEEP, "Сделать красной"] },
    };
  };
}

async function expectPaused(
  window: Page,
  server: { readonly requests: readonly unknown[] },
  workspacePath: string,
) {
  const card = window.locator('[data-card-key^="ask-"]');
  await expect(card).toHaveCount(1);
  await expect(card).toContainText(QUESTION);
  const before = server.requests.length;
  await window.waitForTimeout(500);
  expect(server.requests.length).toBe(before);
  await expectT19FilesUnchanged(workspacePath);
  return before;
}

test("T19 normal chat pauses after ask_user until the user answers", async () => {
  test.setTimeout(120_000);
  const { server, run, workspacePath } = await launchT19(t19Reply("NORMAL_ANSWER_RECEIVED"));
  try {
    const window = await run.firstWindow();
    await createNamedThread(window, "T19 normal");
    await chooseAgentPermissionMode(window, "Full access");
    const composer = window.getByTestId("composer");
    await composer.fill('Сделай кнопку "Удалить" красной.');
    await composer.press("Enter");
    const before = await expectPaused(window, server, workspacePath);
    await expect(window.getByText("NORMAL_ANSWER_RECEIVED")).toHaveCount(0);
    await window.locator('[data-card-key^="ask-"]').getByRole("button", { name: KEEP }).click();
    await expect(window.getByText("NORMAL_ANSWER_RECEIVED")).toBeVisible();
    await expect.poll(() => server.requests.length).toBeGreaterThan(before);
    await expectT19FilesUnchanged(workspacePath);
  } finally {
    await run.close();
    await server.close();
  }
});

test("T19 /goal pauses after ask_user until the user answers", async () => {
  test.setTimeout(120_000);
  const { server, run, workspacePath } = await launchT19(t19Reply(GOAL_REPLY));
  try {
    const window = await run.firstWindow();
    await createNamedThread(window, "T19 goal");
    await chooseAgentPermissionMode(window, "Full access");
    const composer = window.getByTestId("composer");
    await composer.fill('/goal Сделай кнопку "Удалить" красной.');
    await composer.press("Enter");
    const goal = window.locator('[data-card-key="pi-gui.goal"]');
    await expect(goal.locator(".extension-card__subtitle")).toHaveText("blocked");
    await expect(goal).toContainText("Waiting for the user's answer");
    const before = await expectPaused(window, server, workspacePath);
    await expect(window.getByText(GOAL_REPLY)).toHaveCount(0);
    await window.locator('[data-card-key^="ask-"]').getByRole("button", { name: KEEP }).click();
    // Active /goal may continue after the first answer and repeat the scripted reply;
    // the pause assertion is that it was absent before the click and arrives after it.
    await expect(window.getByText(GOAL_REPLY).first()).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => server.requests.length).toBeGreaterThan(before);
    await expectT19FilesUnchanged(workspacePath);
  } finally {
    await run.close();
    await server.close();
  }
});

function nonLoopbackHost(): string | undefined {
  const addresses = Object.values(networkInterfaces())
    .flatMap((entries) => entries ?? [])
    .filter(
      (entry) =>
        entry.family === "IPv4" && !entry.internal && !entry.address.startsWith("169.254."),
    )
    .map((entry) => entry.address);
  return (
    addresses.find((address) => /^(?:10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\./.test(address)) ??
    addresses[0]
  );
}

test("T19 normal chat pauses after ask_user on a non-loopback model endpoint", async () => {
  test.setTimeout(120_000);
  const host = nonLoopbackHost();
  test.skip(!host, "No non-loopback IPv4 interface is available");
  const replyText = "CLOUD_NORMAL_ANSWER_RECEIVED";
  const { server, run, workspacePath } = await launchT19(t19Reply(replyText), host);
  try {
    const window = await run.firstWindow();
    await createNamedThread(window, "T19 cloud normal");
    await chooseAgentPermissionMode(window, "Full access");
    const composer = window.getByTestId("composer");
    await composer.fill('Сделай кнопку "Удалить" красной.');
    await composer.press("Enter");
    const before = await expectPaused(window, server, workspacePath);
    await expect(window.getByText(replyText)).toHaveCount(0);
    await window.locator('[data-card-key^="ask-"]').getByRole("button", { name: KEEP }).click();
    await expect(window.getByText(replyText)).toBeVisible();
    await expect.poll(() => server.requests.length).toBeGreaterThan(before);
    await expectT19FilesUnchanged(workspacePath);
  } finally {
    await run.close();
    await server.close();
  }
});

test("T19 /goal pauses after ask_user on a non-loopback model endpoint", async () => {
  test.setTimeout(120_000);
  const host = nonLoopbackHost();
  test.skip(!host, "No non-loopback IPv4 interface is available");
  const replyText = "CLOUD_GOAL_ANSWER_RECEIVED";
  const { server, run, workspacePath } = await launchT19(t19Reply(replyText), host);
  try {
    const window = await run.firstWindow();
    await createNamedThread(window, "T19 cloud goal");
    await chooseAgentPermissionMode(window, "Full access");
    const composer = window.getByTestId("composer");
    await composer.fill('/goal Сделай кнопку "Удалить" красной.');
    await composer.press("Enter");
    const goal = window.locator('[data-card-key="pi-gui.goal"]');
    await expect(goal.locator(".extension-card__subtitle")).toHaveText("blocked");
    await expect(goal).toContainText("Waiting for the user's answer");
    const before = await expectPaused(window, server, workspacePath);
    await expect(window.getByText(replyText)).toHaveCount(0);
    await window.locator('[data-card-key^="ask-"]').getByRole("button", { name: KEEP }).click();
    await expect(window.getByText(replyText).first()).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => server.requests.length).toBeGreaterThan(before);
    await expectT19FilesUnchanged(workspacePath);
  } finally {
    await run.close();
    await server.close();
  }
});
