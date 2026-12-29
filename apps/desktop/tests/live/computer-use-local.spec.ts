import { expect, test } from "@playwright/test";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  getDesktopState,
  getRealAuthConfig,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";
import {
  nativeComputerRequest,
  parseNativeComputerWindow,
} from "../../electron/computer-use/computer-use-windows";
import { preparePaintTestWindow } from "../helpers/computer-use-paint";

test("current local vision model checks PiGUI and draws a smile in the selected Paint window", async () => {
  test.setTimeout(600_000);
  const auth = getRealAuthConfig();
  test.skip(!auth.enabled, auth.skipReason);
  if (!auth.sourceDir) throw new Error("Real local model configuration is required.");
  const helper = resolve(__dirname, "../../build/native/pi-computer-use-windows.exe");
  const { target: paint } = await preparePaintTestWindow(helper);
  const targetId = paint.id;
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("computer-use-live");
  const provider = process.env.PI_GUI_PROVIDER ?? "strata";
  const model = process.env.PI_GUI_MODEL ?? "inkling-2-mini-gsq-rco-iq3_s";
  const registry = JSON.parse(await readFile(join(auth.sourceDir, "models.json"), "utf8")) as {
    providers: Record<string, { baseUrl: string }>;
  };
  const selected = registry.providers[provider];
  if (
    !selected ||
    !["127.0.0.1", "localhost", "[::1]"].includes(new URL(selected.baseUrl).hostname)
  )
    throw new Error("A loopback provider is required.");
  await mkdir(agentDir, { recursive: true });
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({ providers: { [provider]: selected } }),
  );
  await writeFile(join(agentDir, "auth.json"), "{}");
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: provider,
      defaultModel: model,
      defaultThinkingLevel: "off",
      enabledModels: [`${provider}/${model}`],
      packages: [],
      cacheWarming: "off",
    }),
  );
  const harness = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    envOverrides: { PI_GUI_LOCAL_ONLY: "1", PI_APP_TEST_MODE: undefined },
  });
  try {
    const page = await harness.firstWindow();
    await harness.focusWindow();
    const doctor = await harness.electronApp.evaluate(({ app, BrowserWindow }) => ({
      appPath: app.getAppPath(),
      userData: app.getPath("userData"),
      visible: BrowserWindow.getAllWindows()[0]?.isVisible(),
      testMode: process.env.PI_APP_TEST_MODE ?? null,
      hooks: "__PI_APP_TEST_HOOKS" in globalThis,
    }));
    expect(doctor).toMatchObject({ visible: true, testMode: null, hooks: false });
    await writeFile(test.info().outputPath("doctor.json"), JSON.stringify(doctor));
    await waitForWorkspaceByPath(page, workspace);
    await page.getByRole("button", { name: "New thread", exact: true }).first().click();
    await page
      .getByLabel("New thread prompt", { exact: true })
      .fill(
        "Проверь текущее окно PiGUI с помощью инструмента computer_use. Сначала загрузи его через tool_search, затем list и start для окна pigui. Посмотри скриншот и элементы. Для поля ввода используй координаты textarea из elements, а не угадывай по скриншоту. Нажми поле ввода сообщения и напечатай в нём ровно GUI проверен, но НЕ отправляй. Заверши через computer_use finish. Не используй shell, файлы и другие способы управления.",
      );
    await page.getByRole("button", { name: "Start thread", exact: true }).click();
    const waitForRun = async (windowId: string) => {
      await expect(page.getByRole("button", { name: "Stop run", exact: true })).toBeVisible();
      const deadline = Date.now() + 240_000;
      while (Date.now() < deadline) {
        const dialog = page.getByTestId("extension-dialog");
        if (await dialog.isVisible()) {
          const text = await dialog.innerText();
          if (!text.includes("Computer Use") || !text.includes(windowId))
            throw new Error(`Unexpected permission: ${text.slice(0, 200)}`);
          await dialog.getByTestId("extension-dialog-confirm").click();
        }
        const state = await getDesktopState(page);
        const session = state.workspaces
          .flatMap((w) => w.sessions)
          .find((s) => s.id === state.selectedSessionId);
        if (session?.status !== "running") return;
        await page.waitForTimeout(250);
      }
      await page.getByRole("button", { name: "Stop run", exact: true }).click();
      throw new Error("Local model exceeded the bounded GUI task deadline.");
    };
    await waitForRun("pigui:");
    await page.screenshot({ path: test.info().outputPath("pigui-result.png") });
    await writeFile(
      test.info().outputPath("pigui-result.txt"),
      await page.locator("body").ariaSnapshot(),
    );
    expect(await page.getByTestId("composer").inputValue()).toBe("GUI проверен");
    await page
      .getByTestId("composer")
      .fill(
        `Нарисуй простой крупный улыбающийся смайлик на пустом белом холсте Paint: круг, два глаза и изогнутый улыбающийся рот. Используй только computer_use; выбранное тестовое окно имеет window_id ${targetId}. Сделай list, start этого окна, посмотри скриншот и рисуй через drag (массив points, координаты изображения). После каждого действия используй новый frame из ответа. Можно несколько непрерывных штрихов. Холст находится ниже панели инструментов. Не создавай изображение кодом или файлами, не сохраняй документ. Посмотри итоговый скриншот, затем finish.`,
      );
    await page.getByTestId("composer").press("Enter");
    await waitForRun(targetId);
    const final = parseNativeComputerWindow(
      await nativeComputerRequest(helper, {
        action: "inspect",
        handle: targetId.slice(6),
        identity: paint.identity,
      }),
    );
    await writeFile(
      test.info().outputPath("paint-result.png"),
      Buffer.from(final.image!, "base64"),
    );
    await writeFile(
      test.info().outputPath("paint-result.txt"),
      await page.locator("body").ariaSnapshot(),
    );
    const sessionDirs = await readdir(join(agentDir, "sessions"), { recursive: true });
    const logs = [];
    for (const file of sessionDirs.filter((f) => f.endsWith(".jsonl")))
      logs.push(await readFile(join(agentDir, "sessions", file), "utf8"));
    const entries = logs.flatMap((log) =>
      log
        .split("\n")
        .filter(Boolean)
        .map(
          (line) =>
            JSON.parse(line) as {
              message?: {
                role?: string;
                toolName?: string;
                isError?: boolean;
                content?: { type: string; text?: string }[];
              };
            },
        ),
    );
    const results = entries.flatMap((e) =>
      e.message?.role === "toolResult" && e.message.toolName === "computer_use" ? [e.message] : [],
    );
    await writeFile(
      test.info().outputPath("tool-evidence.json"),
      JSON.stringify(
        results.map((r) => ({
          isError: r.isError,
          text: r.content?.filter((c) => c.type === "text").map((c) => c.text),
        })),
        null,
        2,
      ),
    );
    expect(results.filter((r) => !r.isError)).toHaveLength(results.length);
    expect(
      results.filter((r) => r.content?.some((c) => c.type === "image")).length,
    ).toBeGreaterThanOrEqual(4);
    console.log(`Real Computer Use profile retained: ${profile}`);
  } finally {
    await harness.close();
  }
});
