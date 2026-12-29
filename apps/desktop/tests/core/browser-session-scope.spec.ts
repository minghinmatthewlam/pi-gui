import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  selectSession,
} from "../helpers/electron-app";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";

const PAGE = `<!doctype html><html><body><h1>Scoped page</h1></body></html>`;

test("a browser tool call opens the Browser tab only in its own chat, never in the chat selected later", async () => {
  test.setTimeout(120_000);
  const httpServer = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(PAGE);
  });
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const localUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}/`;

  let releaseBrowserCall: (() => void) | undefined;
  const browserCallGate = new Promise<void>((resolve) => {
    releaseBrowserCall = resolve;
  });
  let step = 0;
  const server = await startScriptedOpenAiServer(async () => {
    switch (++step) {
      case 1:
        return { tool: "tool_search", args: { query: "browser", limit: 1 } };
      case 2:
        await browserCallGate;
        return { tool: "browser", args: { action: "open", url: localUrl } };
      default:
        return { text: "Browser opened in the first chat." };
    }
  });

  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("browser-session-scope");
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "strata",
      defaultModel: "scripted",
      enabledModels: ["strata/scripted"],
      retry: { enabled: true, maxRetries: 3, baseDelayMs: 20 },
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
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Browser requester");
    await expect(window.getByTestId("workbench")).toHaveCount(0);
    const composer = window.getByTestId("composer");
    await composer.fill("Open the local page in the browser.");
    await composer.press("Enter");
    // The first model step (tool_search) ran; the browser tool call is still pending.
    await expect
      .poll(async () => server.requests.length, { timeout: 30_000 })
      .toBeGreaterThanOrEqual(2);

    // The user moves to another chat before the browser tool executes.
    await createNamedThread(window, "Other chat");
    await expect(window.locator(".chat-header__title")).toHaveText("Other chat");
    releaseBrowserCall?.();

    // The tool runs in the first chat; the second chat must stay without a Browser panel.
    await expect(window.getByTestId("workbench")).toHaveCount(0);
    await expect(window.getByTestId("browser-panel")).toHaveCount(0);

    await selectSession(window, "Browser requester");
    await expect(window.getByTestId("workbench")).toBeVisible();
    await expect(
      window
        .getByRole("tablist", { name: "Workspace tools" })
        .getByRole("tab", { name: "Browser", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(window.getByTestId("browser-panel")).toBeVisible();
    await expect(window.getByTestId("browser-url")).toHaveValue(localUrl);
  } finally {
    await harness.close();
    await server.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  }
});
