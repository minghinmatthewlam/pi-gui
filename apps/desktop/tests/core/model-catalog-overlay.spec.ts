import { mkdir, writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { join } from "node:path";
import {
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  openNewThread,
} from "../helpers/electron-app";

const CATALOG_ONLY_MODEL_ID = "gpt-5.9-catalog";

/**
 * `models-store.json` is the pi.dev catalog cache the pi CLI keeps next to
 * `models.json`. Its models are absent from the bundled runtime catalog, so the
 * desktop shell has to overlay them or a saved default pointing at one of them
 * is reported as unavailable.
 */
test("keeps a catalog-only model selectable as the saved default", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspacePath = await makeWorkspace("model-catalog-overlay-workspace");
  await mkdir(agentDir, { recursive: true });
  await writeFile(
    join(agentDir, "auth.json"),
    `${JSON.stringify({ openai: { type: "api_key", key: "test-openai-key" } }, null, 2)}\n`,
    "utf8",
  );
  await writeFile(
    join(agentDir, "settings.json"),
    `${JSON.stringify(
      {
        defaultProvider: "openai",
        defaultModel: CATALOG_ONLY_MODEL_ID,
        defaultThinkingLevel: "medium",
        enabledModels: [],
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  await writeFile(
    join(agentDir, "models-store.json"),
    `${JSON.stringify(
      {
        openai: {
          models: [
            {
              id: CATALOG_ONLY_MODEL_ID,
              name: "GPT-5.9 Catalog",
              api: "openai-completions",
              baseUrl: "https://api.openai.com/v1",
              reasoning: true,
              input: ["text"],
              cost: { input: 0.1, output: 0.2, cacheRead: 0.01, cacheWrite: 0 },
              contextWindow: 400_000,
              maxTokens: 128_000,
            },
          ],
          checkedAt: Date.now(),
          lastModified: Date.now(),
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );

  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
    testMode: "background",
    scrubProviderEnv: true,
  });

  try {
    const window = await harness.firstWindow();
    await openNewThread(window);

    const modelBadge = window.locator(".new-thread__hint .model-selector__badge").first();
    await expect(modelBadge).toBeVisible();
    await expect(modelBadge).toHaveText(`openai:${CATALOG_ONLY_MODEL_ID}`);
    await expect(window.getByTestId("model-onboarding-notice")).toHaveCount(0);

    await modelBadge.click();
    const dropdown = window.locator(".new-thread__hint .model-selector__dropdown").first();
    await expect(dropdown).toBeVisible();
    await expect(dropdown).toContainText("GPT-5.9 Catalog");
  } finally {
    await harness.close();
  }
});
