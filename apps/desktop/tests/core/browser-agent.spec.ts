import { access, writeFile } from "node:fs/promises";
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
  selectSidePanel,
} from "../helpers/electron-app";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";

const PAGE = `<!doctype html>
<html><body>
  <h1>Agent page</h1>
  <input id="name" aria-label="Name">
  <p id="echo"></p>
  <script>
    document.getElementById("name").addEventListener("input", (event) => {
      document.getElementById("echo").textContent = "Hello " + event.target.value;
    });
  </script>
</body></html>`;

test("agent drives the shared Browser page through the browser tool", async () => {
  test.setTimeout(150_000);
  const httpServer = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(PAGE);
  });
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const localUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}/`;

  let step = 0;
  const server = await startScriptedOpenAiServer(() => {
    switch (++step) {
      case 1:
        return { tool: "tool_search", args: { query: "browser", limit: 1 } };
      case 2:
        return {
          tool: "browser",
          args: {
            action: "run",
            steps: [
              { action: "open", url: localUrl },
              { action: "waitFor", selector: "h1" },
              { action: "expectText", selector: "h1", text: "Agent page" },
              { action: "outline" },
              { action: "fill", selector: "#name", value: "Ann" },
              { action: "outline", diff: true },
              { action: "expectText", selector: "#echo", text: "Hello Ann" },
              { action: "snapshot" },
              { action: "expectConsoleClean" },
              { action: "screenshot" },
            ],
          },
        };
      default:
        return { text: "The shared Browser page shows Hello Ann." };
    }
  });

  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("browser-agent");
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
    await createNamedThread(window, "Browser agent");
    await selectSidePanel(window, "Browser");
    const composer = window.getByTestId("composer");
    await composer.fill("Open the local page, fill the name with Ann and confirm the echo.");
    await composer.press("Enter");
    await expect(window.getByTestId("transcript")).toContainText(
      "The shared Browser page shows Hello Ann.",
      { timeout: 60_000 },
    );

    // The tool is deferred: it is absent up front and appears after tool_search.
    expect(server.requests[0]?.toolNames).not.toContain("browser");
    expect(server.requests.some((request) => request.toolNames.includes("browser"))).toBe(true);
    // One batched run replaces six per-action model round trips.
    expect(server.requests).toHaveLength(3);
    const toolResults = server.requests
      .flatMap((request) => request.messages)
      .filter((message) => message.role === "tool")
      .map((message) => message.content)
      .join("\n");
    expect(toolResults).toContain('"ok":true');
    expect(toolResults).toContain('"filled":"#name"');
    expect(toolResults).toContain('"lines":[');
    expect(toolResults).toContain('"changed":false');
    expect(toolResults).toContain('"elements":[');
    expect(toolResults).toContain('"ms":');
    const shotPath = /"file":"([^"]+)"/.exec(toolResults)?.[1];
    expect(shotPath).toBeTruthy();
    if (shotPath) await expect(access(shotPath)).resolves.toBeUndefined();

    // The user sees the same page the tool drove.
    const guestText = await harness.electronApp.evaluate(async ({ webContents }) => {
      const guest = webContents
        .getAllWebContents()
        .find((contents) => contents.getURL().startsWith("http://127.0.0.1:"));
      if (!guest) return null;
      return (await guest.executeJavaScript(
        "document.getElementById('echo').textContent",
      )) as string;
    });
    expect(guestText).toBe("Hello Ann");
    await expect(window.getByTestId("browser-url")).toHaveValue(localUrl);
  } finally {
    await harness.close();
    await server.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  }
});

for (const scenario of [
  {
    name: "agent browser tool opens the right side panel automatically for a loopback model",
    host: "127.0.0.1",
    localOnly: "1",
  },
  {
    name: "agent browser tool opens the right side panel automatically for a non-loopback model",
    host: "127.0.0.2",
    localOnly: "0",
  },
] as const) {
  test(scenario.name, async () => {
    test.setTimeout(100_000);
    const httpServer = createServer((_request, response) => {
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end(PAGE);
    });
    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    const localUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}/`;

    let step = 0;
    const server = await startScriptedOpenAiServer(
      () => {
        switch (++step) {
          case 1:
            return { tool: "tool_search", args: { query: "browser", limit: 1 } };
          case 2:
            return { tool: "browser", args: { action: "open", url: localUrl } };
          default:
            return { text: "Browser opened." };
        }
      },
      undefined,
      [],
      scenario.host,
    );

    const profile = await makeUserDataDir();
    const agentDir = join(profile, "agent");
    const workspace = await makeWorkspace(`browser-auto-open-${scenario.localOnly}`);
    await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({
        defaultProvider: "strata",
        defaultModel: "scripted",
        enabledModels: ["strata/scripted"],
        retry: { enabled: true, maxRetries: 2, baseDelayMs: 20 },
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
      envOverrides: { PI_GUI_LOCAL_ONLY: scenario.localOnly },
      testMode: "background",
    });

    try {
      const window = await harness.firstWindow();
      await createNamedThread(window, "Browser auto-open");
      await expect(window.getByTestId("workbench")).toHaveCount(0);
      const composer = window.getByTestId("composer");
      await composer.fill("Open the local page in the browser.");
      await composer.press("Enter");
      await expect(window.getByTestId("transcript")).toContainText("Browser opened.", {
        timeout: 60_000,
      });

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
}
