import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  waitForSelectedSessionReady,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";
import { sessionFilePathFromCatalog } from "../helpers/session-file";

const CONTENT =
  "Goal remains active: finish the release. Continue the next unfinished requirement, verify the result, then call goal_status complete.";

test("pi-gui.goal-continuation customType renders as a localized collapsible chip", async () => {
  test.setTimeout(120_000);
  const { SessionManager } = await import("@earendil-works/pi-coding-agent");
  const profile = await makeUserDataDir();
  const workspace = await makeWorkspace("goal-continuation-message");
  const first = await launchDesktop(profile, {
    initialWorkspaces: [workspace],
    testMode: "background",
  });
  let target: { workspaceId: string; sessionId: string };
  try {
    const page = await first.firstWindow();
    await createNamedThread(page, "Goal continuation fixture");
    const state = await getDesktopState(page);
    target = { workspaceId: state.selectedWorkspaceId, sessionId: state.selectedSessionId };
  } finally {
    await first.close();
  }

  const file = await sessionFilePathFromCatalog(profile, target);
  const manager = SessionManager.open(file);
  manager.appendCustomMessageEntry("pi-gui.goal-continuation", CONTENT, true);

  const second = await launchDesktop(profile, { testMode: "background" });
  try {
    const page = await second.firstWindow();
    await waitForWorkspaceByPath(page, workspace);
    await waitForSelectedSessionReady(page, target);

    const row = page.getByTestId("timeline-custom-message");
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAttribute("data-custom-type", "pi-gui.goal-continuation");
    await expect(row).toHaveAttribute("title", "pi-gui.goal-continuation");
    const chip = row.locator(".timeline-item__goal-continuation-chip");
    await expect(chip).toHaveText("Goal continuation");
    await expect(chip.locator("svg")).toHaveCount(1);
    await expect(row.locator(".timeline-item__goal-continuation-summary")).toHaveText(
      "The agent continues working toward the active goal.",
    );
    await expect(row.locator(".timeline-item__custom-type")).toHaveCount(0);
    await expect(row).not.toContainText("pi-gui.goal-continuation");

    const details = row.locator(".timeline-item__goal-continuation-details");
    const summary = details.locator("summary");
    await expect(details).not.toHaveAttribute("open");
    await expect(summary.locator(".timeline-item__goal-continuation-summary-closed")).toBeVisible();
    await expect(summary.locator(".timeline-item__goal-continuation-summary-open")).toBeHidden();
    await expect(details.locator(".timeline-item__goal-continuation-body")).toBeHidden();

    await summary.click();
    await expect(details).toHaveAttribute("open");
    await expect(summary.locator(".timeline-item__goal-continuation-summary-closed")).toBeHidden();
    await expect(summary.locator(".timeline-item__goal-continuation-summary-open")).toBeVisible();
    await expect(details.locator(".timeline-item__goal-continuation-body")).toContainText(
      "Continue the next unfinished requirement",
    );
    await page.screenshot({ path: test.info().outputPath("goal-continuation.png") });
  } finally {
    await second.close();
  }
});
