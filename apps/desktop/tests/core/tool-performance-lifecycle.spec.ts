import { access, mkdir, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
} from "../helpers/electron-app";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";
import { chooseAgentPermissionMode } from "../helpers/host-command-approval";

test("real search and sandbox cancellation keep the renderer responsive and the next call healthy", async () => {
  test.skip(process.platform !== "win32", "AppContainer lifecycle proof is Windows-specific");
  test.setTimeout(150000);
  const profile = await makeUserDataDir(),
    agentDir = join(profile, "agent"),
    workspace = await makeWorkspace("tool-performance");
  await mkdir(join(workspace, "src"));
  for (let i = 0; i < 4000; i++)
    await writeFile(
      join(workspace, "src", `file-${i}.ts`),
      i === 3999
        ? "export const desktopPerformanceNeedle = true;\n"
        : `export const item${i} = 1;\n`,
    );
  let searchReturned!: () => void;
  const searchResult = new Promise<void>((resolve) => {
    searchReturned = resolve;
  });
  let healthReturned!: () => void;
  const healthResult = new Promise<void>((resolve) => {
    healthReturned = resolve;
  });
  let step = 0;
  const server = await startScriptedOpenAiServer(() => {
    switch (++step) {
      case 1:
        return { tool: "project_pointers", args: { query: "desktopPerformanceNeedle" } };
      case 2:
        searchReturned();
        return { text: "SEARCH_COMPLETED" };
      case 3:
        return {
          tool: "powershell",
          args: {
            command:
              "[IO.File]::WriteAllText('started.txt','started'); Write-Output 'STREAM_STARTED'; Start-Sleep -Seconds 20; [IO.File]::WriteAllText('finished.txt','finished')",
            timeout: 30,
          },
        };
      case 4:
        return {
          tool: "powershell",
          args: { command: "Write-Output 'NEXT_CALL_HEALTHY'", timeout: 10 },
        };
      default:
        healthReturned();
        return { text: "HEALTH_COMPLETED" };
    }
  });
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "strata",
      defaultModel: "scripted",
      enabledModels: ["strata/scripted"],
    }),
  );
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        strata: {
          baseUrl: server.baseUrl,
          api: "openai-completions",
          apiKey: "unused",
          models: [{ id: "scripted", contextWindow: 32768, maxTokens: 4096 }],
        },
      },
    }),
  );
  const harness = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
    testMode: "foreground",
  });
  try {
    const window = await harness.firstWindow();
    const measureFrames = () =>
      window.evaluate(
        () =>
          new Promise<number[]>((resolve) => {
            const values: number[] = [];
            let previous = performance.now();
            function frame(now: number) {
              values.push(now - previous);
              previous = now;
              if (values.length >= 30) resolve(values);
              else requestAnimationFrame(frame);
            }
            requestAnimationFrame(frame);
          }),
      );
    if (process.env.PI_APP_TEST_DISPLAY === "secondary")
      expect(
        await harness.electronApp.evaluate(
          ({ screen, BrowserWindow }) =>
            screen.getDisplayMatching(BrowserWindow.getAllWindows()[0]!.getBounds()).id !==
            screen.getPrimaryDisplay().id,
        ),
      ).toBe(true);
    await createNamedThread(window, "Performance lifecycle");
    await chooseAgentPermissionMode(window, "Approve for me");
    const composer = window.getByTestId("composer");
    await composer.fill("Search the workspace for desktopPerformanceNeedle.");
    await composer.press("Enter");
    const runningSearch = window
      .locator(".timeline-tool")
      .filter({ hasText: "desktopPerformanceNeedle" })
      .last();
    await expect(runningSearch).toHaveClass(/timeline-tool--running/);
    await composer.fill("draft while project search runs");
    await expect(composer).toHaveValue("draft while project search runs");
    const searchFrames = await measureFrames();
    expect(searchFrames.filter((ms) => ms < 250).length).toBeGreaterThanOrEqual(28);
    await window.screenshot({ path: test.info().outputPath("responsive-search.png") });
    await composer.fill("");
    // The real tool result reaching the agent is readiness, not a five-second text race.
    await searchResult;
    await expect(window.getByTestId("transcript")).toContainText("SEARCH_COMPLETED");
    expect(JSON.stringify(server.requests[1]?.messages.filter((m) => m.role === "tool"))).toContain(
      "src/file-3999.ts:1:",
    );
    await composer.fill("Start the cancellable stream.");
    await composer.press("Enter");
    await expect
      .poll(() => readFile(join(workspace, "started.txt"), "utf8").catch(() => ""))
      .toBe("started");
    await expect(window.getByRole("button", { name: "Stop run", exact: true })).toBeVisible();
    await composer.fill("draft while the shell is running");
    await expect(composer).toHaveValue("draft while the shell is running");
    const frames = await measureFrames();
    expect(frames.filter((ms) => ms < 250).length).toBeGreaterThanOrEqual(28);
    await window.screenshot({ path: test.info().outputPath("responsive-shell.png") });
    // A nonempty draft makes the primary action Queue; clear the verified draft to expose Stop.
    await composer.fill("");
    await expect(window.getByRole("button", { name: "Stop run", exact: true })).toBeVisible();
    const stop = Date.now();
    await window.getByRole("button", { name: "Stop run", exact: true }).click();
    await expect(window.getByRole("button", { name: "Stop run", exact: true })).toHaveCount(0);
    await expect(access(join(workspace, "finished.txt"))).rejects.toThrow();
    await composer.fill("Run the health command.");
    await composer.press("Enter");
    await healthResult;
    await expect(window.getByTestId("transcript")).toContainText("HEALTH_COMPLETED");
    expect(
      JSON.stringify(server.requests.at(-1)?.messages.filter((m) => m.role === "tool")),
    ).toContain("NEXT_CALL_HEALTHY");
    await expect(access(join(workspace, "finished.txt"))).rejects.toThrow();
    await writeFile(
      test.info().outputPath("lifecycle.json"),
      JSON.stringify(
        {
          frames,
          searchFrames,
          stopAndNextCallMs: Date.now() - stop,
          requests: server.requests.length,
          fixture: workspace,
          proof:
            "Real Electron/driver/search/AppContainer, scripted model endpoint, no real-provider quality claim",
        },
        null,
        2,
      ),
    );
  } finally {
    await harness.close();
    await server.close();
  }
});
