import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  getDesktopState,
  getRealAuthConfig,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  waitForTimelineLayout,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";
import { chooseAgentPermissionMode } from "../helpers/host-command-approval";

test("local model emits progress around real tools and preserves the conversation", async () => {
  test.setTimeout(180_000);
  const auth = getRealAuthConfig();
  test.skip(!auth.enabled, auth.skipReason);
  if (!auth.sourceDir) throw new Error("Real local provider configuration is required");
  const provider = process.env.PI_GUI_PROVIDER ?? "strata";
  const model = process.env.PI_GUI_MODEL ?? "inkling-2-mini-gsq-rco-iq3_s";
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("chat-progress-local");
  await mkdir(agentDir, { recursive: true });
  const registry = JSON.parse(await readFile(join(auth.sourceDir, "models.json"), "utf8")) as {
    providers: Record<string, { baseUrl: string }>;
  };
  const selected = registry.providers[provider];
  if (
    !selected ||
    !["127.0.0.1", "localhost", "::1", "[::1]"].includes(new URL(selected.baseUrl).hostname)
  )
    throw new Error("This proof requires an explicitly configured loopback provider");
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
      compaction: { enabled: false },
    }),
  );
  await writeFile(
    join(workspace, "README.md"),
    "Chat title is configured in settings.txt. Preserve the theme.\n",
  );
  await writeFile(join(workspace, "settings.txt"), "title=Old chat\ntheme=dark\n");
  const options = {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    envOverrides: { PI_APP_TEST_MODE: undefined, PI_GUI_LOCAL_ONLY: "1" },
  };
  let harness = await launchDesktop(profile, options);
  try {
    let page = await harness.firstWindow();
    await harness.focusWindow();
    await harness.electronApp.evaluate(({ BrowserWindow, screen }) => {
      const display = screen.getAllDisplays().find((d) => d.id !== screen.getPrimaryDisplay().id);
      if (!display) throw new Error("Secondary display unavailable");
      BrowserWindow.getAllWindows()[0]!.setBounds({
        x: display.workArea.x,
        y: display.workArea.y,
        width: Math.min(1480, display.workArea.width),
        height: Math.min(980, display.workArea.height),
      });
    });
    const identity = await harness.electronApp.evaluate(({ app, BrowserWindow }) => ({
      appPath: app.getAppPath(),
      userData: app.getPath("userData"),
      visible: BrowserWindow.getAllWindows()[0]?.isVisible(),
      testMode: process.env.PI_APP_TEST_MODE ?? null,
      testHooks: "__PI_APP_TEST_HOOKS" in globalThis,
    }));
    expect(identity).toMatchObject({ visible: true, testMode: null, testHooks: false });
    await writeFile(test.info().outputPath("doctor.json"), JSON.stringify(identity, null, 2));
    await waitForWorkspaceByPath(page, workspace);
    await page.getByRole("button", { name: "New thread", exact: true }).first().click();
    await chooseAgentPermissionMode(page, "Full access");
    await page
      .getByLabel("New thread prompt", { exact: true })
      .fill(
        "Прочитай README.md и settings.txt. Измени только title на Transparent chat, сохрани theme и проверь файл после правки.",
      );
    await page.getByRole("button", { name: "Start thread", exact: true }).click();
    await expect(page.getByTestId("send")).toHaveAttribute("aria-label", "Stop run");
    await expect
      .poll(
        async () => {
          const state = await getDesktopState(page);
          const session = state.workspaces
            .flatMap((w) => w.sessions)
            .find((s) => s.id === state.selectedSessionId);
          return session?.status;
        },
        { timeout: 120_000 },
      )
      .not.toBe("running");
    await page.screenshot({ path: test.info().outputPath("local-result.png") });
    await writeFile(
      test.info().outputPath("local-result.aria.txt"),
      await page.locator("body").ariaSnapshot(),
    );
    await expect(page.getByTestId("composer-error-banner")).toHaveCount(0);
    expect(await readFile(join(workspace, "settings.txt"), "utf8")).toContain(
      "title=Transparent chat",
    );
    expect(await readFile(join(workspace, "settings.txt"), "utf8")).toContain("theme=dark");
    const messages = page.locator(".timeline-item--assistant .message__content");
    expect(await messages.count()).toBeGreaterThanOrEqual(2);
    const order = await page
      .locator(".timeline-item--assistant, .timeline-tool, .timeline-tool-group")
      .evaluateAll((nodes: HTMLElement[]) => nodes.map((node) => node.getAttribute("class") ?? ""));
    expect(order[0]).toContain("timeline-item--assistant");
    expect(order.some((name) => name.includes("timeline-tool"))).toBe(true);
    const text = await messages.allTextContents();
    await waitForTimelineLayout(page);
    await page.screenshot({ path: test.info().outputPath("chat-progress-real.png") });
    await harness.close();
    harness = await launchDesktop(profile, options);
    page = await harness.firstWindow();
    await expect(page.locator(".timeline-item--assistant .message__content")).toHaveText(text);
  } finally {
    await harness.close();
  }
});
