import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  launchDesktop,
  type DesktopHarness,
} from "../../../../apps/desktop/tests/helpers/electron-app";
import { realProviderFixture } from "./provider-fixture";

/**
 * Session deltas replace state.workspaces. The Review panel must not treat every
 * new contexts array as a new comparison and restart its loading state.
 */
test("Review does not reload on every streaming session delta", async () => {
  test.setTimeout(300_000);
  const evidence = process.env.PI_GUI_PROOF_DIR!;
  const source = process.env.PI_APP_REAL_AUTH_SOURCE_DIR;
  const provider = process.env.PI_GUI_PROVIDER;
  const model = process.env.PI_GUI_MODEL;
  if (process.env.PI_APP_REAL_AUTH !== "1" || !source || !provider || !model) {
    throw new Error(
      "BLOCKED: review flicker proof requires explicit real-auth source, provider and model",
    );
  }

  const providerFixture = await realProviderFixture(source, provider);
  const privateRoot = await mkdtemp(join(tmpdir(), "pi-gui-review-flicker-private-"));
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

  await mkdir(evidence, { recursive: true });
  const workspace = await mkdtemp(join(evidence, "workspace-"));
  execFileSync("git", ["init", "-b", "main"], { cwd: workspace });
  execFileSync("git", ["config", "user.email", "review@example.invalid"], { cwd: workspace });
  execFileSync("git", ["config", "user.name", "Review fixture"], { cwd: workspace });
  execFileSync("git", ["config", "core.autocrlf", "false"], { cwd: workspace });
  await writeFile(join(workspace, "file.txt"), "base\n");
  execFileSync("git", ["add", "file.txt"], { cwd: workspace });
  execFileSync("git", ["commit", "-m", "base"], { cwd: workspace });
  await writeFile(join(workspace, "file.txt"), "base\nchanged\n");

  let harness: DesktopHarness | undefined;
  let page = undefined as Awaited<ReturnType<DesktopHarness["firstWindow"]>> | undefined;
  try {
    harness = await launchDesktop(profile, {
      agentDir,
      initialWorkspaces: [workspace],
      scrubProviderEnv: true,
      envOverrides: { PI_APP_TEST_MODE: undefined },
    });
    await harness.focusWindow();
    page = await harness.firstWindow();

    await page
      .getByRole("complementary")
      .getByRole("button", { name: "New thread", exact: true })
      .click();
    await page
      .getByLabel("New thread prompt", { exact: true })
      .fill(
        "Do not use tools. Write 400 numbered lines about software testing, at least 12 words per line. Begin with REVIEW_BEGIN and finish with REVIEW_DONE.",
      );
    await page.getByRole("button", { name: "Start thread", exact: true }).click();
    await expect(page.getByTestId("send")).toHaveAttribute("aria-label", "Stop run", {
      timeout: 30_000,
    });
    await expect
      .poll(
        async () =>
          (
            await page!.locator(".timeline-item--assistant .message__content").allTextContents()
          ).join("").length,
        { timeout: 90_000, intervals: [50] },
      )
      .toBeGreaterThan(0);

    const agentIcon = page.getByTestId("timeline-working-pill").getByTestId("agent-status-icon");
    await expect(agentIcon).toBeVisible({ timeout: 10_000 });
    const orbitAnimation = await agentIcon
      .locator(".agent-status-icon__orbit-digit")
      .first()
      .evaluate((element) => getComputedStyle(element).animationName);
    expect(orbitAnimation).toBe("agent-status-digit-orbit");
    await page.screenshot({ path: join(evidence, "agent-status-pi.png") });
    await expect(agentIcon).toHaveClass(/agent-status-icon--digits/, { timeout: 10_000 });
    await page.screenshot({ path: join(evidence, "agent-status-314.png") });

    await page.keyboard.press("Control+R");
    await expect(page.locator(".diff-panel__viewer")).toBeVisible({ timeout: 30_000 });
    await expect
      .poll(async () => (await page!.locator(".diff-panel__viewer").innerText()).trim(), {
        timeout: 30_000,
      })
      .not.toContain("Loading comparison");

    await page.evaluate(() => {
      const target = document.querySelector(".diff-panel__viewer");
      if (!(target instanceof HTMLElement)) throw new Error("Review viewer is missing");
      const state = { loads: 0 };
      const bump = () => {
        if (target.textContent?.includes("Loading comparison")) state.loads += 1;
      };
      const observer = new MutationObserver(bump);
      observer.observe(target, { childList: true, subtree: true, characterData: true });
      (
        window as unknown as {
          __reviewFlicker?: { state: { loads: number }; observer: MutationObserver };
        }
      ).__reviewFlicker = { state, observer };
      bump();
    });

    await page.waitForTimeout(4_000);
    const loads = await page.evaluate(
      () =>
        (
          window as unknown as {
            __reviewFlicker?: { state: { loads: number }; observer: MutationObserver };
          }
        ).__reviewFlicker?.state.loads ?? -1,
    );
    const running = await page
      .locator(".session-row--active")
      .getAttribute("data-sidebar-indicator");
    await page.screenshot({ path: join(evidence, "review-flicker.png") });
    await writeFile(
      join(evidence, "review-flicker.json"),
      JSON.stringify({ provider, model, loads, running }, null, 2),
    );
    expect(running).toBe("running");
    expect(loads).toBeLessThanOrEqual(1);
    await writeFile(
      join(evidence, "result.json"),
      JSON.stringify({ result: "passed", provider, model, loads, running }, null, 2),
    );
  } finally {
    if (harness) await harness.close().catch(() => undefined);
    await writeFile(
      join(evidence, "cleanup.json"),
      JSON.stringify({ closed: harness === undefined }, null, 2),
    );
  }
});
