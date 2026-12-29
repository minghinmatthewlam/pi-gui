import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  waitForWorkspaceByPath,
  waitForTimelineLayout,
} from "../helpers/electron-app";
import { appendMessagesToSessionFile, sessionFilePathFromCatalog } from "../helpers/session-file";

test("deleting a user turn removes its response from UI and native context across restart", async () => {
  const { SessionManager } = await import("@earendil-works/pi-coding-agent");
  const profile = await makeUserDataDir();
  const workspace = await makeWorkspace("delete-message");
  const first = await launchDesktop(profile, {
    initialWorkspaces: [workspace],
    testMode: "background",
  });
  let target: { workspaceId: string; sessionId: string };
  try {
    const page = await first.firstWindow();
    await createNamedThread(page, "Delete message proof");
    const state = await getDesktopState(page);
    target = { workspaceId: state.selectedWorkspaceId, sessionId: state.selectedSessionId };
  } finally {
    await first.close();
  }
  const file = await sessionFilePathFromCatalog(profile, target!);
  await appendMessagesToSessionFile(file, [
    { role: "user", text: "Remove this test message 713" },
    { role: "assistant", text: "Remove this response 914" },
    { role: "user", text: "Keep this test message 235" },
    { role: "assistant", text: "Keep this response 618" },
  ]);
  const second = await launchDesktop(profile, { testMode: "background" });
  try {
    const page = await second.firstWindow();
    await waitForWorkspaceByPath(page, workspace);
    const row = page.locator(".timeline-item--user", { hasText: "Remove this test message 713" });
    await expect(row).toBeVisible();
    await waitForTimelineLayout(page);
    await row.hover();
    await row.getByRole("button", { name: "Delete message", exact: true }).click();
    await row.getByRole("button", { name: "Confirm delete", exact: true }).click();
    await expect(row).toHaveCount(0);
    await expect(
      page.locator(".timeline-item--assistant", { hasText: "Remove this response 914" }),
    ).toHaveCount(0);
    await expect(
      page.locator(".timeline-item--assistant", { hasText: "Keep this response 618" }),
    ).toBeVisible();
    const manager = SessionManager.open(file);
    const context = JSON.stringify(manager.buildSessionContext().messages);
    expect(context).not.toContain("Remove this test message 713");
    expect(context).not.toContain("Remove this response 914");
    expect(context).toContain("Keep this test message 235");
    expect(JSON.stringify(manager.getEntries())).toContain("Remove this test message 713");
  } finally {
    await second.close();
  }
  const third = await launchDesktop(profile, { testMode: "background" });
  try {
    const page = await third.firstWindow();
    await waitForWorkspaceByPath(page, workspace);
    await expect(
      page.locator(".timeline-item--user", { hasText: "Remove this test message 713" }),
    ).toHaveCount(0);
    await expect(
      page.locator(".timeline-item--assistant", { hasText: "Keep this response 618" }),
    ).toBeVisible();
  } finally {
    await third.close();
  }
});
