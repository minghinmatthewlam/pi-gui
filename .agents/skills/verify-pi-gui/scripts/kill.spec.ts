import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getDesktopState,
  launchDesktop,
  type DesktopHarness,
} from "../../../../apps/desktop/tests/helpers/electron-app";
import { realProviderFixture } from "./provider-fixture";

/**
 * A hard kill mid-stream must leave the native session readable, show the unfinished run,
 * and let the same session accept a follow-up after relaunch. Uses the real provider only.
 */
test("a killed run is shown as unfinished and the session continues", async () => {
  test.setTimeout(240_000);
  const evidence = process.env.PI_GUI_PROOF_DIR!;
  const source = process.env.PI_APP_REAL_AUTH_SOURCE_DIR;
  const provider = process.env.PI_GUI_PROVIDER;
  const model = process.env.PI_GUI_MODEL;
  if (process.env.PI_APP_REAL_AUTH !== "1" || !source || !provider || !model) {
    throw new Error(
      "BLOCKED: kill proof requires explicit real-auth source, provider and model; it never skips to a pass",
    );
  }

  const providerFixture = await realProviderFixture(source, provider);
  const privateRoot = await mkdtemp(join(tmpdir(), "pi-gui-kill-private-"));
  await chmod(privateRoot, 0o700);
  const profile = join(privateRoot, "profile");
  const agentDir = join(privateRoot, "agent");
  await mkdir(agentDir, { mode: 0o700 });
  await writeFile(join(agentDir, "auth.json"), JSON.stringify(providerFixture.credentials), {
    mode: 0o600,
  });
  if (providerFixture.models) {
    await writeFile(join(agentDir, "models.json"), JSON.stringify(providerFixture.models), {
      mode: 0o600,
    });
  }
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: provider,
      defaultModel: model,
      defaultThinkingLevel: "off",
      enabledModels: [`${provider}/${model}`],
    }),
  );

  const workspace = join(evidence, "workspace");
  await mkdir(workspace, { recursive: true });

  let harness: DesktopHarness | undefined;
  let page = undefined as Awaited<ReturnType<DesktopHarness["firstWindow"]>> | undefined;
  const assistant = () => page!.locator(".timeline-item--assistant .message__content");

  const launch = async () => {
    harness = await launchDesktop(profile, {
      agentDir,
      initialWorkspaces: [workspace],
      scrubProviderEnv: true,
      envOverrides: { PI_APP_TEST_MODE: undefined },
    });
    await harness.focusWindow();
    page = await harness.firstWindow();
  };

  const killTree = (pid: number) => {
    if (process.platform === "win32") {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      process.kill(pid, "SIGKILL");
    }
  };

  const waitForExit = async (child: ReturnType<DesktopHarness["electronApp"]["process"]>) => {
    if (child.exitCode !== null) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Electron did not exit after SIGKILL")),
        15_000,
      );
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  };

  const prompt =
    "Do not use tools. Write 240 numbered lines about the history of computing, at least 12 words per line. Begin with KILL_BEGIN and finish with KILL_DONE.";

  try {
    await launch();
    await page!
      .getByRole("complementary")
      .getByRole("button", { name: "New thread", exact: true })
      .click();
    await page!.getByLabel("New thread prompt", { exact: true }).fill(prompt);
    await page!.getByRole("button", { name: "Start thread", exact: true }).click();
    await expect(page!.getByTestId("send")).toHaveAttribute("aria-label", "Stop run", {
      timeout: 30_000,
    });
    const sessionId = await page!.locator(".session-row--active").getAttribute("data-session-id");
    expect(sessionId).toBeTruthy();

    // Kill as soon as any assistant text exists, so the run cannot have settled.
    await expect
      .poll(async () => (await assistant().allTextContents()).join("").length, {
        timeout: 90_000,
        intervals: [50],
      })
      .toBeGreaterThan(0);
    const streamedCharsBeforeKill = (await assistant().allTextContents()).join("").length;
    const killedPid = harness!.electronApp.process().pid!;
    const killedAt = new Date().toISOString();
    killTree(killedPid);
    await waitForExit(harness!.electronApp.process());
    harness = undefined;
    page = undefined;
    await writeFile(
      join(evidence, "kill.json"),
      JSON.stringify(
        { provider, model, sessionId, killedPid, killedAt, streamedCharsBeforeKill },
        null,
        2,
      ),
    );

    // Relaunch the same profile: the native session must survive and show the unfinished run.
    await launch();
    const row = page!.locator(`.session-row[data-session-id="${sessionId}"]`);
    await expect(row).toBeVisible({ timeout: 30_000 });
    // Force a selection change: startup restoration alone may leave the record unhydrated.
    await page!
      .getByRole("complementary")
      .getByRole("button", { name: "New thread", exact: true })
      .click();
    await row.locator(".session-row__select").click();
    await expect(page!.getByTestId("transcript")).toContainText("KILL_BEGIN", {
      timeout: 30_000,
    });
    const state = await getDesktopState(page!);
    const selected = state.workspaces
      .flatMap((workspace) => workspace.sessions)
      .find((session) => session.id === sessionId);
    await writeFile(
      join(evidence, "relaunch-state.json"),
      JSON.stringify(
        {
          selectedSessionId: state.selectedSessionId,
          status: selected?.status,
          lastRunOutcome: selected?.lastRunOutcome,
          runningRunId: selected?.runningRunId,
        },
        null,
        2,
      ),
    );
    const status = page!.getByTestId("timeline-run-status");
    await expect(status).toBeVisible({ timeout: 30_000 });
    await expect(status).toContainText("Last run did not finish");
    await page!.screenshot({ path: join(evidence, "relaunch.png") });

    // The session must accept a new turn: it starts, settles, and clears the interrupted row.
    await page!.getByTestId("composer").fill("Reply with exactly KILL_RECOVERED");
    await page!.getByTestId("send").click();
    await expect(page!.getByTestId("send")).toHaveAttribute("aria-label", "Stop run", {
      timeout: 30_000,
    });
    await expect(page!.getByTestId("send")).toHaveAttribute("aria-label", "Send message", {
      timeout: 180_000,
    });
    await expect(page!.getByTestId("timeline-run-status")).toHaveCount(0, { timeout: 30_000 });
    await expect(page!.getByTestId("composer-error-banner")).toHaveCount(0);
    await page!.screenshot({ path: join(evidence, "follow-up.png") });
    await writeFile(
      join(evidence, "result.json"),
      JSON.stringify({ result: "passed", provider, model, sessionId, recovered: true }, null, 2),
    );
  } finally {
    if (harness) await harness.close().catch(() => undefined);
    await writeFile(
      join(evidence, "cleanup.json"),
      JSON.stringify({ closed: harness === undefined }, null, 2),
    );
  }
});
