import { mkdir, writeFile } from "node:fs/promises";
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

/**
 * A non-loopback provider is a cloud model for the no-egress policy. The switch must stop
 * project-note injection without taking the provider away, and turn it back on live.
 */
test("no-egress hides project notes from a non-loopback provider", async () => {
  test.setTimeout(90_000);
  const server = await startScriptedOpenAiServer(() => ({ text: "ok" }), undefined, [], "0.0.0.0");
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("no-egress-cloud");
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        "cloud-test": {
          api: "openai-completions",
          baseUrl: server.baseUrl,
          apiKey: "local",
          models: [{ id: "scripted", contextWindow: 32768, maxTokens: 4096 }],
        },
      },
    }),
  );
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "cloud-test",
      defaultModel: "scripted",
      packages: [],
      cacheWarming: "off",
      compaction: { enabled: false },
    }),
  );
  await mkdir(join(workspace, ".pi"), { recursive: true });
  await writeFile(
    join(workspace, ".pi", "project-notes.json"),
    JSON.stringify({
      version: 1,
      notes: [
        {
          id: "needle-note",
          text: "needle probe: the cache lives here",
          tags: ["probe"],
          checkedAt: "2026-12-13T10:00:00.000Z",
          source: { kind: "user", id: "user", excerpt: "user" },
        },
      ],
    }),
  );

  const app = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    testMode: "background",
  });
  try {
    const page = await app.firstWindow();
    await createNamedThread(page, "No egress cloud");
    await page.evaluate(() => window.piApp.setNoEgressEnabled(true));

    const composer = page.getByTestId("composer");
    await composer.fill("needle probe please");
    await composer.press("Enter");
    await expect(page.locator(".timeline-item--assistant .message__content").last()).toContainText(
      "ok",
      { timeout: 60_000 },
    );
    await expect.poll(() => server.requests.length).toBe(1);
    expect(JSON.stringify(server.requests[0]?.messages)).not.toContain("Project reference data");

    await page.evaluate(() => window.piApp.setNoEgressEnabled(false));
    await composer.fill("needle probe again");
    await composer.press("Enter");
    await expect(page.locator(".timeline-item--assistant .message__content").last()).toContainText(
      "ok",
      { timeout: 60_000 },
    );
    await expect.poll(() => server.requests.length).toBe(2);
    expect(JSON.stringify(server.requests[1]?.messages)).toContain("Project reference data");
  } finally {
    await app.close();
    await server.close();
  }
});
