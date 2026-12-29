import { expect, test } from "@playwright/test";
import { copyFile, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createNamedThread,
  getDesktopState,
  getRealAuthConfig,
  getSelectedTranscript,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
} from "../helpers/electron-app";

/**
 * S13 (docs/opencode-task-completion-v3-tests.md): the endpoint is unreachable,
 * so the run must fail fast with a clear error and no retry storm. The test
 * builds its own auth source in a temp directory by copying the real one and
 * pointing the provider at a closed port; the real local server stays untouched.
 *
 * The workspace defaults to an isolated temp directory; set PI_APP_TEST_WORKSPACE
 * to run against an existing project instead.
 */

test("unreachable endpoint fails fast with a clear error (S13)", async () => {
  test.setTimeout(150_000);
  const realAuth = getRealAuthConfig();
  test.skip(!realAuth.enabled, realAuth.skipReason);

  const provider = process.env.PI_GUI_PROVIDER?.trim() || "strata";
  const model = process.env.PI_GUI_MODEL?.trim() || "inkling-2-mini-gsq-rco-iq3_s";

  const sourceModelsPath = join(realAuth.sourceDir!, "models.json");
  const models = JSON.parse(await readFile(sourceModelsPath, "utf8")) as {
    providers?: Record<string, { baseUrl: string }>;
  };
  test.skip(
    !models.providers?.[provider],
    `provider "${provider}" is not configured in the auth source's models.json`,
  );

  const deadAuthSource = await mkdtemp(join(tmpdir(), "pi-gui-s13-dead-"));
  await copyFile(join(realAuth.sourceDir!, "auth.json"), join(deadAuthSource, "auth.json"));
  models.providers![provider] = {
    ...models.providers![provider],
    baseUrl: "http://127.0.0.1:9/v1",
  };
  await writeFile(join(deadAuthSource, "models.json"), JSON.stringify(models));

  const workspacePath =
    process.env.PI_APP_TEST_WORKSPACE?.trim() || (await makeWorkspace("v3-dead-endpoint"));
  const userDataDir = await makeUserDataDir();
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "foreground",
    realAuthSourceDir: deadAuthSource,
    enabledModels: [`${provider}/${model}`],
  });

  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "V3 dead endpoint");
    const composer = window.getByTestId("composer");
    await composer.fill("Reply with the single word PING.");
    await composer.press("Enter");

    const started = Date.now();
    let failureMs = Number.POSITIVE_INFINITY;
    await expect
      .poll(
        async () => {
          const state = await getDesktopState(window);
          const failed = state.workspaces
            .flatMap((workspace) => workspace.sessions)
            .some((session) => session.status === "failed");
          if (failed) failureMs = Date.now() - started;
          return failed ? "failed" : "waiting";
        },
        { timeout: 45_000, intervals: [500, 2_000] },
      )
      .toBe("failed");
    expect(failureMs, "must fail fast, not retry forever").toBeLessThan(45_000);

    const transcript = await getSelectedTranscript(window);
    // The model endpoint is unreachable, so no assistant answer may appear.
    const assistantMessages =
      transcript?.transcript.filter(
        (item) => item.kind === "message" && item.role === "assistant",
      ) ?? [];
    expect(assistantMessages, "no assistant answer may exist").toHaveLength(0);
    expect(JSON.stringify(transcript)).toContain("Connection error");
  } finally {
    await harness.close();
  }
});
