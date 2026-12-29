import { expect, test } from "@playwright/test";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  getRealAuthConfig,
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";
import { launchNativeWindowFixture } from "../helpers/native-window-fixture";
import { nativeComputerRequest } from "../../electron/computer-use/computer-use-windows";

test("current local vision model discovers an application, enters and verifies exact text", async () => {
  test.setTimeout(300_000);
  test.skip(process.platform !== "win32", "Windows fixture.");
  const auth = getRealAuthConfig();
  test.skip(!auth.enabled, auth.skipReason);
  if (!auth.sourceDir) throw new Error("An existing real-provider source is required.");
  const fixture = await launchNativeWindowFixture();
  let harness: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    const profile = await makeUserDataDir();
    const agentDir = join(profile, "agent");
    const workspace = await makeWorkspace("cu-verification");
    const provider = process.env.PI_GUI_PROVIDER ?? "strata",
      model = process.env.PI_GUI_MODEL ?? "inkling-2-mini-gsq-rco-iq3_s";
    const registry = JSON.parse(await readFile(join(auth.sourceDir, "models.json"), "utf8")) as {
      providers: Record<string, { baseUrl: string }>;
    };
    const selected = registry.providers[provider];
    if (
      !selected ||
      !["127.0.0.1", "localhost", "[::1]"].includes(new URL(selected.baseUrl).hostname)
    )
      throw new Error("Loopback model required.");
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
        enabledModels: [`${provider}/${model}`],
        defaultThinkingLevel: "off",
        packages: [],
        cacheWarming: "off",
      }),
    );
    harness = await launchDesktop(profile, {
      agentDir,
      initialWorkspaces: [workspace],
      scrubProviderEnv: true,
      envOverrides: { PI_GUI_LOCAL_ONLY: "1", PI_APP_TEST_MODE: undefined },
    });
    const page = await harness.firstWindow();
    await harness.focusWindow();
    await waitForWorkspaceByPath(page, workspace);
    await page.getByRole("button", { name: "New thread", exact: true }).first().click();
    const prompt =
      "Через computer_use найди открытое приложение с заголовком Pi any-window fixture. В поле Fixture text введи ровно GPU проверен, без перевода строки. Не отправляй текст. Проверь результат действием verify с expected label Fixture text и value GPU проверен, затем finish. Пользуйся координатами элементов. Другие инструменты кроме tool_search и computer_use не используй.";
    await page.getByLabel("New thread prompt", { exact: true }).fill(prompt);
    await page.getByRole("button", { name: "Start thread", exact: true }).click();
    await expect(page.getByRole("button", { name: "Stop run", exact: true })).toBeVisible();
    const deadline = Date.now() + 240_000;
    for (;;) {
      const dialog = page.getByTestId("extension-dialog");
      if (await dialog.isVisible()) {
        const text = await dialog.innerText();
        if (!text.includes(`application:${fixture.info.handle}`))
          throw new Error(`Unexpected permission: ${text.slice(0, 200)}`);
        await page.getByTestId("extension-dialog-confirm").click();
      }
      const state = await getDesktopState(page);
      const session = state.workspaces
        .flatMap((w) => w.sessions)
        .find((s) => s.id === state.selectedSessionId);
      if (session && session.status !== "running") break;
      if (Date.now() > deadline) {
        await page.getByRole("button", { name: "Stop run", exact: true }).click();
        throw new Error("Local Computer Use run did not finish in its test budget.");
      }
      await page.waitForTimeout(300);
    }
    const logs: string[] = [];
    async function collect(directory: string): Promise<void> {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) await collect(path);
        else if (entry.name.endsWith(".jsonl")) logs.push(await readFile(path, "utf8"));
      }
    }
    await collect(join(agentDir, "sessions"));
    const entries = logs
      .join("\n")
      .split("\n")
      .filter(Boolean)
      .map(
        (line) =>
          JSON.parse(line) as {
            message?: {
              role?: string;
              toolName?: string;
              details?: { verification?: { success?: boolean } };
              content?: unknown;
            };
          },
      );
    const results = entries
      .filter((e) => e.message?.role === "toolResult" && e.message.toolName === "computer_use")
      .map((e) => e.message);
    const artifacts = resolve(
      __dirname,
      "../../../../.artifacts/computer-use/20261203-reliability/live",
    );
    await mkdir(artifacts, { recursive: true });
    await writeFile(
      join(artifacts, "evidence.json"),
      JSON.stringify({ profile, prompt, results }, null, 2),
    );
    await page.screenshot({ path: join(artifacts, "pigui.png") });
    const snapshot = (await nativeComputerRequest(
      resolve(__dirname, "../../build/native/pi-computer-use-windows.exe"),
      { action: "inspect", handle: fixture.info.handle, identity: fixture.info.identity },
    )) as { image: string };
    await writeFile(join(artifacts, "application.png"), Buffer.from(snapshot.image, "base64"));
    expect(await readFile(fixture.output, "utf8")).toBe("GPU проверен");
    expect(results.some((r) => r?.details?.verification?.success === true)).toBe(true);
  } finally {
    await harness?.close();
    fixture.close();
  }
});
