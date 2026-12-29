import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
} from "../helpers/electron-app";

/** Scratch check: the dev diagnostics strip is off unless PI_GUI_DEV_DIAGNOSTICS=1. */
async function launch(devDiagnostics: boolean) {
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("dev-diagnostics");
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  const app = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    envOverrides: devDiagnostics
      ? { PI_GUI_DEV_DIAGNOSTICS: "1" }
      : { PI_GUI_DEV_DIAGNOSTICS: undefined },
    testMode: "background",
  });
  const page = await app.firstWindow();
  const flag = await page.evaluate(() => window.piApp?.devDiagnostics);
  const strips = await page.getByTestId("task-diagnostics").count();
  await app.close();
  return { flag, strips };
}

test("dev diagnostics strip stays off for users and is available for the agent", async () => {
  test.setTimeout(240_000);
  const userView = await launch(false);
  expect(userView.flag).toBe(false);
  expect(userView.strips).toBe(0);

  const devView = await launch(true);
  expect(devView.flag).toBe(true);
});
