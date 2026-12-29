import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
} from "../helpers/electron-app";

test("POSIX hosts show that no OS sandbox is available", async () => {
  test.skip(process.platform === "win32", "Windows uses the native Pi sandbox");
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("pi-no-sandbox-warning");
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "No sandbox session");
    const warning = window
      .getByTestId("agent-permission-selector")
      .locator(".permission-selector__no-sandbox");
    await expect(warning).toBeVisible();
    await expect(warning).toHaveAttribute("title", /sandbox/i);
  } finally {
    await harness.close();
  }
});
