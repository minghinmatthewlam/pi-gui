import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  waitForTimelineLayout,
  waitForWorkspaceByPath,
  writeProjectExtension,
} from "../helpers/electron-app";
import { chooseAgentPermissionMode } from "../helpers/host-command-approval";

// Script only model decisions; real Pi tools, event ordering and persistence are exercised.
const provider = String.raw`
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
export default function progressFixture(pi) {
  pi.registerProvider("progress-test", {
    baseUrl: "http://127.0.0.1:9/never-contact", apiKey: "LOCAL_TEST_CANARY", api: "progress-test",
    models: [{ id: "scripted-with-an-intentionally-long-model-name-for-footer-layout-tests", name: "Progress fixture", reasoning: false, input: ["text"],
      contextWindow: 128000, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
    streamSimple(model, context) {
      const user = context.messages.findLastIndex(m => m.role === "user");
      const prompt = JSON.stringify(context.messages[user]);
      const results = context.messages.slice(user + 1).filter(m => m.role === "toolResult").length;
      if (prompt.includes("assistant-error-check")) {
        const errorMessage = {
          role: "assistant", content: [{ type: "text", text: "Провайдер вернул ошибку 400" }],
          api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
          stopReason: "error", errorMessage: "400: provider said invalid request",
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        };
        const stream = createAssistantMessageEventStream();
        stream.push({ type: "start", partial: { ...errorMessage, content: [] } });
        stream.push({ type: "text_delta", contentIndex: 0, delta: errorMessage.content[0].text, partial: errorMessage });
        stream.push({ type: "error", reason: "error", error: errorMessage });
        return stream;
      }
      const stop = prompt.includes("stop-check");
      const failure = prompt.includes("failure-check");
      const stage = Math.floor(results / 2);
      const texts = [
        "Проверю исходные файлы и найду, где задаётся заголовок чата.",
        "Нашёл заголовок в настройках. Обновлю его и сохраню существующие параметры.",
        "Изменение записано. Проверю результат двумя командами.",
        "Проверки завершены. Заголовок обновлён, остальные параметры сохранены.",
      ];
      const call = (id, name, args) => ({ type: "toolCall", id, name, arguments: args });
      let text = texts[Math.min(stage, 3)];
      let tools = stage === 0 ? [call("read-a", "read", { path: "settings.txt" }), call("read-b", "read", { path: "README.md" })]
        : stage === 1 ? [call("write-a", "write", { path: "settings.txt", content: "title=Прозрачный чат\n" }), call("write-b", "write", { path: "settings.txt", content: "title=Прозрачный чат\ntheme=dark\n" })]
        : stage === 2 ? [call("check-a", "bash", { command: "node -e \"console.log('Title checked')\"" }), call("check-b", "bash", { command: "node -e \"console.log('Settings checked')\"" })] : [];
      if (stop) { text = results ? "Остановлено." : "Запущу длительную проверку; её можно остановить."; tools = results ? [] : [call("stop", "bash", { command: "Start-Sleep -Seconds 25; Write-Output 'STOP_SHOULD_NOT_FINISH'" })]; }
      if (failure) { text = results ? "Файл не найден. Изменений не делал." : "Проверю наличие файла."; tools = results ? [] : [call("missing", "read", { path: "missing.txt" })]; }
      if (prompt.includes("command-error-check")) { text = results ? "Команда завершилась с ошибкой. Причина показана выше." : "Проверю обработку ошибки команды."; tools = results ? [] : [call("command-error", "bash", { command: "Write-Output \"['_class_', '_dict_']\"; throw 'TypeError: expected bytes, got str'" })]; }
      if (prompt.includes("skill-check")) { text = results ? "Скилл использован." : "Загружу инструкции скилла и прочитаю файл проекта."; tools = results ? [] : [call("skill-read", "read", { path: ".agents/skills/demo/SKILL.md" }), call("plain-read", "read", { path: "README.md" })]; }
      const message = { role: "assistant", content: [{ type: "text", text }, ...tools],
        api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
        stopReason: tools.length ? "toolUse" : "stop",
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
      const stream = createAssistantMessageEventStream();
      stream.push({ type: "start", partial: { ...message, content: [] } });
      stream.push({ type: "text_delta", contentIndex: 0, delta: text, partial: message });
      stream.push({ type: "done", reason: message.stopReason, message });
      return stream;
    },
  });
}
`;

test("commentary separates expandable tool batches through switching and restart; errors and Stop stay visible", async () => {
  test.setTimeout(120_000);
  test.skip(process.platform !== "win32", "Exercises the Windows PowerShell tool path");
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("chat-progress");
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "progress-test",
      defaultModel: "scripted-with-an-intentionally-long-model-name-for-footer-layout-tests",
      enabledModels: [
        "progress-test/scripted-with-an-intentionally-long-model-name-for-footer-layout-tests",
      ],
      packages: [],
      cacheWarming: "off",
      compaction: { enabled: false },
    }),
  );
  await writeFile(join(workspace, "settings.txt"), "title=Chat\ntheme=dark\n");
  await writeFile(join(workspace, "README.md"), "A chat settings example.\n");
  await writeProjectExtension(workspace, "progress.ts", provider);
  const options = {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    testMode: "foreground" as const,
  };
  let harness = await launchDesktop(profile, options);
  try {
    let page = await harness.firstWindow();
    await waitForWorkspaceByPath(page, workspace);
    await createNamedThread(page, "Прозрачный ход работы");
    await chooseAgentPermissionMode(page, "Full access");
    await expect(page.getByTestId("composer-permission-warning")).toHaveCount(0);
    await expect(page.getByTestId("capture-screen")).toHaveCount(0);
    const sendButton = page.getByTestId("send");
    await expect(sendButton).toHaveText("");
    const attachButton = page.getByRole("button", { name: "Attach files", exact: true });
    const permissionButton = page.getByTestId("agent-permission-selector");
    const modelButton = page.locator(".composer__bar .model-selector__badge").first();
    await expect(permissionButton).toHaveClass(/permission-selector--full/);
    await expect(permissionButton).toHaveCSS("color", "rgb(215, 147, 92)");
    await expect(sendButton).toHaveCSS("border-radius", "50%");
    const surface = await page.locator(".composer__surface").boundingBox();
    const attachBox = await attachButton.boundingBox();
    const permissionBox = await permissionButton.boundingBox();
    const modelBox = await modelButton.boundingBox();
    const sendBox = await sendButton.boundingBox();
    expect(surface && attachBox && permissionBox && modelBox && sendBox).toBeTruthy();
    expect(attachBox!.x).toBeLessThan(permissionBox!.x);
    expect(permissionBox!.x).toBeLessThan(modelBox!.x);
    expect(modelBox!.x).toBeLessThan(sendBox!.x);
    expect(attachBox!.x - surface!.x).toBeLessThanOrEqual(40);
    expect(surface!.x + surface!.width - (sendBox!.x + sendBox!.width)).toBeLessThanOrEqual(24);
    await page.getByTestId("composer").fill("Обнови заголовок и проверь настройки.");
    await page.getByTestId("send").click();
    const messages = () => page.locator(".timeline-item--assistant .message__content");
    await expect(messages().filter({ hasText: "Проверки завершены" })).toBeVisible({
      timeout: 30_000,
    });
    const groups = () => page.getByTestId("timeline-tool-group");
    const firstProgress = page
      .locator(".timeline-item--assistant")
      .filter({ hasText: "Проверю исходные файлы" });
    await expect(firstProgress).not.toContainText("Tools requested");
    await expect(firstProgress.getByTestId("response-metadata")).toHaveCount(0);
    const finalReply = page
      .locator(".timeline-item--assistant")
      .filter({ hasText: "Проверки завершены" });
    await expect(page.getByTestId("response-metadata")).toHaveCount(1);
    const user = page.locator(".timeline-item--user").first();
    await page.getByTestId("composer").focus();
    await page.mouse.move(80, 30);
    for (const row of [user, firstProgress, finalReply]) {
      expect(
        await row.locator("time").evaluate((el) => el.checkVisibility({ checkOpacity: true })),
      ).toBe(true);
      const copy = row.getByRole("button", { name: "Copy message", exact: true });
      const editOrRegenerate = row.getByRole("button", {
        name: /^(Edit message|Regenerate response)$/,
      });
      await expect(copy).toHaveCSS("opacity", "0");
      await expect(editOrRegenerate).toHaveCSS("opacity", "0");
      expect(await copy.evaluate((el) => el.checkVisibility({ checkOpacity: true }))).toBe(false);
      const before = await row.boundingBox();
      await row.hover();
      await expect(copy).toHaveCSS("opacity", "1");
      await expect(editOrRegenerate).toHaveCSS("opacity", "1");
      expect(await copy.evaluate((el) => el.checkVisibility({ checkOpacity: true }))).toBe(true);
      expect((await row.boundingBox())?.height).toBe(before?.height);
      await page.mouse.move(80, 30);
    }
    const metadata = finalReply.getByTestId("response-metadata");
    await harness.electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.setContentSize(1000, 900),
    );
    await waitForTimelineLayout(page);
    const footerBounds = await finalReply.locator(".timeline-item__response-footer").boundingBox();
    expect(footerBounds?.height).toBeLessThanOrEqual(28);
    await harness.electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.setContentSize(1480, 950),
    );
    await waitForTimelineLayout(page);
    await expect(metadata).toHaveCSS("opacity", "0");
    expect(await metadata.evaluate((el) => el.checkVisibility({ checkOpacity: true }))).toBe(false);
    await finalReply.hover();
    await expect(metadata).toHaveCSS("opacity", "1");
    const detailsBox = await metadata.boundingBox();
    const footerBox = await finalReply.locator(".timeline-item__response-footer").boundingBox();
    expect(
      detailsBox &&
        footerBox &&
        detailsBox.y + detailsBox.height <= footerBox.y + footerBox.height + 1,
    ).toBe(true);
    await expect(metadata).toHaveAttribute("title", /Worked for .*input.*output.*tok\/s/);
    await expect(metadata).not.toContainText(/scripted|First text|cached|reports|Completed|tools/);
    expect(await metadata.evaluate((el) => el.checkVisibility({ checkOpacity: true }))).toBe(true);
    await finalReply.getByRole("button", { name: "Copy message", exact: true }).focus();
    await page.mouse.move(80, 30);
    expect(await metadata.evaluate((el) => el.checkVisibility({ checkOpacity: true }))).toBe(true);
    await page.getByTestId("composer").focus();
    await expect(groups()).toHaveCount(3);
    await expect(groups().nth(0)).toContainText("Read 2 files");
    await expect(groups().nth(1)).toContainText("Changed 1 file");
    await expect(groups().nth(2)).toContainText("Ran 2 commands");
    await expect(groups().nth(0).locator(".timeline-tool")).toHaveCount(0);
    await groups().nth(0).locator(".timeline-tool-group__header").click();
    await expect(groups().nth(0).locator(".timeline-tool")).toHaveCount(2);
    await groups().nth(0).locator(".timeline-tool-group__header").click();
    await expect(groups().nth(0).locator(".timeline-tool")).toHaveCount(0);
    expect(await readFile(join(workspace, "settings.txt"), "utf8")).toBe(
      "title=Прозрачный чат\ntheme=dark\n",
    );
    await waitForTimelineLayout(page);
    await groups().nth(2).getByRole("button").click();
    await expect(groups().nth(2).locator(".timeline-tool")).toHaveCount(2);
    await groups()
      .nth(2)
      .screenshot({ path: test.info().outputPath("successful-tools.png") });
    await waitForTimelineLayout(page);
    await groups().nth(2).locator(".timeline-tool__header").first().click();
    await expect(groups().nth(2).locator('[data-testid="timeline-tool-output"]')).toContainText(
      "Title checked",
    );
    await waitForTimelineLayout(page);
    await groups().nth(2).locator(".timeline-tool-group__header").click();
    await createNamedThread(page, "Другой чат");
    await page.getByRole("button", { name: /Прозрачный ход работы/ }).click();
    await expect(groups()).toHaveCount(3);
    await expect(messages().filter({ hasText: "Нашёл заголовок" })).toBeVisible();
    await waitForTimelineLayout(page);
    await page.screenshot({ path: test.info().outputPath("chat-progress.png") });
    await harness.close();
    harness = await launchDesktop(profile, options);
    page = await harness.firstWindow();
    await page.getByRole("button", { name: /Прозрачный ход работы/ }).click();
    await expect(groups()).toHaveCount(3);
    const order = await page
      .locator(".timeline-item--assistant .message__content, .timeline-tool-group__label")
      .allTextContents();
    expect(order).toEqual([
      "Проверю исходные файлы и найду, где задаётся заголовок чата.",
      "Read 2 files",
      "Нашёл заголовок в настройках. Обновлю его и сохраню существующие параметры.",
      "Changed 1 file",
      "Изменение записано. Проверю результат двумя командами.",
      "Ran 2 commands",
      "Проверки завершены. Заголовок обновлён, остальные параметры сохранены.",
    ]);
    await expect(page.getByTestId("response-metadata")).toHaveCount(1);
    await page.getByTestId("composer").fill("failure-check");
    await page.getByTestId("send").click();
    await expect(page.locator(".timeline-tool--error")).toBeVisible();
    await expect(page.locator(".timeline-tool--error")).toContainText("Read failed");
    await expect(messages().filter({ hasText: "Файл не найден" })).toBeVisible();
    await page.getByTestId("composer").fill("command-error-check");
    await page.getByTestId("send").click();
    const commandFailure = page
      .locator(".timeline-tool--error")
      .filter({ hasText: "Command failed" });
    await expect(commandFailure).toContainText("Command failed");
    await expect(commandFailure).not.toContainText("TypeError");
    await expect(commandFailure).not.toContainText("_class_");
    await expect(commandFailure.locator("button")).toHaveCount(0);
    await expect(messages().filter({ hasText: "Команда завершилась с ошибкой" })).toBeVisible();
    await waitForTimelineLayout(page);
    await commandFailure.screenshot({ path: test.info().outputPath("command-failure.png") });
    await page.getByTestId("composer").fill("assistant-error-check");
    await page.getByTestId("send").click();
    const assistantError = page.getByTestId("assistant-error-card");
    await expect(assistantError).toBeVisible({ timeout: 30_000 });
    await expect(assistantError).toContainText("Провайдер вернул ошибку 400");
    await expect(assistantError).not.toContainText("provider said invalid request");
    await expect(assistantError.locator("button")).toHaveCount(0);
    await expect(page.getByTestId("timeline-error-card").last()).toBeVisible();
    await expect(page.getByTestId("timeline-error-card").last().locator("button")).toHaveCount(0);
    await page.getByTestId("composer").fill("stop-check");
    await page.getByTestId("send").click();
    await expect(page.locator(".timeline-tool--running")).toBeVisible();
    await expect(page.getByTestId("send")).toHaveText("");
    await expect(page.getByTestId("send")).toHaveAttribute("data-action", "stop");
    await expect(
      page
        .locator(".timeline-item--assistant")
        .filter({ hasText: "Запущу длительную проверку" })
        .getByTestId("response-metadata"),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Stop run", exact: true }).click();
    await expect(page.locator(".timeline-tool--running")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Stop run", exact: true })).toHaveCount(0);
    await expect(page.getByTestId("send")).toHaveText("");
  } finally {
    await harness.close();
  }
});

test("a skill load keeps its own row with an English label", async () => {
  test.setTimeout(120_000);
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("skill-row");
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "progress-test",
      defaultModel: "scripted-with-an-intentionally-long-model-name-for-footer-layout-tests",
      enabledModels: [
        "progress-test/scripted-with-an-intentionally-long-model-name-for-footer-layout-tests",
      ],
      packages: [],
      cacheWarming: "off",
      compaction: { enabled: false },
    }),
  );
  await mkdir(join(workspace, ".agents", "skills", "demo"), { recursive: true });
  await writeFile(
    join(workspace, ".agents", "skills", "demo", "SKILL.md"),
    "---\nname: demo\ndescription: Demo skill\n---\nDemo instructions.\n",
  );
  await writeFile(join(workspace, "README.md"), "A project.\n");
  await writeProjectExtension(workspace, "progress.ts", provider);
  const harness = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    testMode: "foreground",
  });
  try {
    const page = await harness.firstWindow();
    await waitForWorkspaceByPath(page, workspace);
    await createNamedThread(page, "Skill row");
    await chooseAgentPermissionMode(page, "Approve for me");
    await page.getByTestId("composer").fill("skill-check");
    await page.getByTestId("send").click();
    const skillRow = page.locator(".timeline-tool").filter({ hasText: "Using skill: demo" });
    await expect(skillRow).toBeVisible({ timeout: 30_000 });
    // The plain read in the same batch must not swallow the skill row into a group.
    await expect(page.getByTestId("timeline-tool-group")).toHaveCount(0);
    await expect(page.getByTestId("transcript")).toContainText("Скилл использован.");
  } finally {
    await harness.close();
  }
});
