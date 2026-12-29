import { expect, test } from "@playwright/test";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  getDesktopState,
  getRealAuthConfig,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";
import {
  listNativeComputerWindows,
  nativeComputerHandle,
  nativeComputerRequest,
  parseNativeComputerWindow,
} from "../../electron/computer-use/computer-use-windows";

test("local agent discovers the existing browser and plays SoundCloud without a browser-name hint", async () => {
  test.setTimeout(420_000);
  const auth = getRealAuthConfig();
  test.skip(!auth.enabled, auth.skipReason);
  if (!auth.sourceDir) throw new Error("Current local model configuration required.");
  const helper = resolve(__dirname, "../../build/native/pi-computer-use-windows.exe");
  expect(
    (await listNativeComputerWindows(helper)).some((window) => window.kind === "browser"),
  ).toBe(true);
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("soundcloud-browser");
  const settings = JSON.parse(await readFile(join(auth.sourceDir, "settings.json"), "utf8")) as {
    defaultProvider: string;
    defaultModel: string;
  };
  const registry = JSON.parse(await readFile(join(auth.sourceDir, "models.json"), "utf8")) as {
    providers: Record<string, { baseUrl: string }>;
  };
  const provider = settings.defaultProvider;
  const model = settings.defaultModel;
  const selected = registry.providers[provider];
  if (
    !selected ||
    !["127.0.0.1", "localhost", "[::1]"].includes(new URL(selected.baseUrl).hostname)
  )
    throw new Error("Current model must be local.");
  await mkdir(agentDir, { recursive: true });
  await writeFile(join(agentDir, "auth.json"), "{}");
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({ providers: { [provider]: selected } }),
  );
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
  const prompt =
    process.env.PI_CU_PLAY_ONLY === "1"
      ? "Найди уже открытый браузер через computer_use list. На уже открытой странице SoundCloud включи музыку: в предыдущей попытке был промах по маленькой кнопке, поэтому выбери крупную кнопку Play у выбранной музыки. Сайт повторно не открывай, новый браузер не запускай. Используй только computer_use (сначала tool_search). Координаты выбери сам по наблюдению. Убедись, что музыка играет, и finish. Название браузера заранее не задано."
      : "Найди уже открытый браузер и в новой вкладке открой https://soundcloud.com. Включи любой доступный бесплатный музыкальный трек и оставь его играть. Сам определи подходящее окно через computer_use list; браузер не запускай, существующие вкладки сохрани. Используй только computer_use (сначала найди его через tool_search), координаты доступных элементов предпочтительнее догадок. Не входи в аккаунт, не оформляй подписки, не ставь лайки. Проверь, что трек действительно играет, затем finish. Название браузера заранее не задано.";
  expect(prompt).not.toMatch(/firefox|chrome|edge|brave|opera|vivaldi|browser:\d/i);
  const harness = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    envOverrides: { PI_GUI_LOCAL_ONLY: "1", PI_APP_TEST_MODE: undefined },
  });
  try {
    const page = await harness.firstWindow();
    await harness.focusWindow();
    await waitForWorkspaceByPath(page, workspace);
    await page.getByRole("button", { name: "New thread", exact: true }).first().click();
    await page.getByLabel("New thread prompt", { exact: true }).fill(prompt);
    await page.getByRole("button", { name: "Start thread", exact: true }).click();
    await expect(page.getByRole("button", { name: "Stop run", exact: true })).toBeVisible();
    const deadline = Date.now() + 300_000;
    let completed = false;
    while (Date.now() < deadline) {
      const dialog = page.getByTestId("extension-dialog");
      if (await dialog.isVisible()) {
        const text = await dialog.innerText();
        if (!text.includes("Computer Use") || !text.includes("(browser:"))
          throw new Error(`Unexpected permission: ${text.slice(0, 200)}`);
        await dialog.getByTestId("extension-dialog-confirm").click();
      }
      const state = await getDesktopState(page);
      const session = state.workspaces
        .flatMap((w) => w.sessions)
        .find((s) => s.id === state.selectedSessionId);
      if (session?.status !== "running") {
        completed = true;
        break;
      }
      await page.waitForTimeout(300);
    }
    if (!completed) {
      await page.getByRole("button", { name: "Stop run", exact: true }).click();
      throw new Error("Browser task exceeded its bounded deadline.");
    }
    const files = await readdir(join(agentDir, "sessions"), { recursive: true });
    const messages = [];
    for (const file of files.filter((f) => f.endsWith(".jsonl"))) {
      const raw = await readFile(join(agentDir, "sessions", file), "utf8");
      for (const line of raw.split("\n").filter(Boolean))
        messages.push(
          (
            JSON.parse(line) as {
              message?: {
                role?: string;
                content?: {
                  type: string;
                  name?: string;
                  arguments?: Record<string, unknown>;
                  text?: string;
                }[];
                toolName?: string;
                isError?: boolean;
              };
            }
          ).message,
        );
    }
    const calls = messages.flatMap((m) =>
      m?.role === "assistant"
        ? (m.content?.filter((c) => c.type === "toolCall" && c.name === "computer_use") ?? [])
        : [],
    );
    const results = messages
      .filter((m) => m?.role === "toolResult" && m.toolName === "computer_use")
      .map((m) => ({
        error: m?.isError,
        text: m?.content?.filter((c) => c.type === "text").map((c) => c.text),
      }));
    const out = resolve(__dirname, "../../../../.artifacts/computer-use/soundcloud");
    await mkdir(out, { recursive: true });
    await writeFile(
      join(out, "evidence.json"),
      JSON.stringify({ profile, prompt, calls, results }, null, 2),
    );
    await writeFile(join(out, "result.txt"), await page.locator("body").ariaSnapshot());
    expect(calls[0]?.arguments?.action).toBe("list");
    const start = calls.find((c) => c.arguments?.action === "start");
    const target = (await listNativeComputerWindows(helper)).find(
      (window) => window.id === start?.arguments?.window_id,
    );
    expect(target?.kind).toBe("browser");
    const snapshot = async () =>
      parseNativeComputerWindow(
        await nativeComputerRequest(helper, {
          action: "inspect",
          handle: nativeComputerHandle(target!),
          identity: target!.identity,
        }),
      );
    const first = await snapshot();
    await writeFile(join(out, "soundcloud.png"), Buffer.from(first.image!, "base64"));
    await writeFile(join(out, "controls.json"), JSON.stringify(first.elements, null, 2));
    const meter = await promisify(execFile)(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-File",
        resolve(__dirname, "../helpers/windows-audio-meter.ps1"),
      ],
      { windowsHide: true },
    );
    const audioPeak = Number(meter.stdout.trim());
    await writeFile(
      join(out, "audio.json"),
      JSON.stringify({
        audioPeak,
        hasPauseControl: /pause|пауза|приостановить/i.test(JSON.stringify(first.elements)),
      }),
    );
    expect(
      audioPeak,
      "The audio output must contain a real signal, not only an agent success message",
    ).toBeGreaterThan(0.001);
    console.log(`SoundCloud evidence retained: ${out}; model profile: ${profile}`);
  } finally {
    await harness.close();
  }
});
