import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  createNamedThread,
  desktopShortcut,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
} from "../helpers/electron-app";

/** A tiny stdio MCP server; connecting writes `<markerDir>/initialized.txt`. */
const MCP_SERVER_FIXTURE = resolve(
  __dirname,
  "../../../../packages/pi-sdk-driver/test/fixtures/mcp-stdio-server.mjs",
);

async function readJson(path: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
}

async function openMcpSettings(window: Page) {
  await window.keyboard.press(desktopShortcut(","));
  await expect(window.getByTestId("settings-surface")).toBeVisible();
  await window.getByRole("button", { name: "MCP servers", exact: true }).click();
  await expect(window.locator(".view-header__title")).toHaveText("MCP servers");
}

test("adds, switches and removes an MCP server from Settings, editing mcp.json in place", async () => {
  test.setTimeout(90_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("mcp-settings-workspace");
  const agentDir = join(userDataDir, "agent");
  await seedAgentDir(agentDir);
  const mcpPath = join(agentDir, "mcp.json");
  const existing = {
    command: "existing-server",
    args: ["--port", "1"],
    env: { EXISTING_SECRET: "do-not-show-this" },
    exposure: "direct",
  };
  await writeFile(
    mcpPath,
    `${JSON.stringify({ autoEnableCodemode: true, mcpServers: { existing } }, null, 4)}\n`,
  );
  await mkdir(join(workspacePath, ".pi"), { recursive: true });
  await writeFile(
    join(workspacePath, ".pi", "mcp.json"),
    JSON.stringify({ mcpServers: { "project-docs": { url: "http://127.0.0.1:9/mcp" } } }),
  );
  const markerDir = join(userDataDir, "mcp-markers");

  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await openMcpSettings(window);
    const surface = window.getByTestId("settings-surface");
    const row = (name: string) =>
      surface.locator(`[data-testid="mcp-server-row"][data-server-name="${name}"]`);

    await expect(row("existing")).toContainText("existing-server --port 1");
    await expect(row("project-docs")).toContainText("This project · http://127.0.0.1:9/mcp");
    await expect(row("project-docs").getByRole("button", { name: "Remove" })).toHaveCount(0);
    await expect(surface).not.toContainText("do-not-show-this");

    const existingExposure = row("existing").getByRole("combobox", {
      name: "Exposure for existing",
    });
    await expect(existingExposure).toHaveValue("direct");
    await existingExposure.selectOption("codemode");
    await expect
      .poll(async () => {
        const servers = (await readJson(mcpPath)).mcpServers as Record<
          string,
          Record<string, unknown>
        >;
        return servers.existing?.exposure;
      })
      .toBe("codemode");
    await existingExposure.selectOption("direct");
    await expect
      .poll(async () => {
        const servers = (await readJson(mcpPath)).mcpServers as Record<
          string,
          Record<string, unknown>
        >;
        return servers.existing?.exposure;
      })
      .toBe("direct");

    await surface.getByLabel("Server name").fill("fixture");
    await surface.getByLabel("Server description").fill("Writes marker files");
    await surface.getByLabel("Server command").fill(process.execPath);
    await surface.getByLabel("Server arguments").fill(`"${MCP_SERVER_FIXTURE}" "${markerDir}"`);
    await surface.getByRole("button", { name: "Add server", exact: true }).click();
    await expect(row("fixture")).toContainText("Writes marker files");
    await expect(surface.getByLabel("Server name")).toHaveValue("");
    await expect(surface.getByLabel("Server description")).toHaveValue("");

    const afterAdd = await readJson(mcpPath);
    expect(afterAdd).toEqual({
      autoEnableCodemode: true,
      mcpServers: {
        existing,
        fixture: {
          command: process.execPath,
          args: [MCP_SERVER_FIXTURE, markerDir],
          description: "Writes marker files",
        },
      },
    });

    // pi would skip one of two servers whose names differ only by "-" and "_".
    await surface.getByLabel("Server name").fill("project_docs");
    await surface.getByLabel("Server command").fill("node");
    await surface.getByRole("button", { name: "Add server", exact: true }).click();
    await expect(surface).toContainText('An MCP server named "project-docs" already exists');
    await expect(row("project_docs")).toHaveCount(0);
    await surface.getByLabel("Server name").fill("");
    await surface.getByLabel("Server command").fill("");
    expect(await readFile(mcpPath, "utf8")).toMatch(/^ {4}"autoEnableCodemode"/m);

    // A thread starts the servers in mcp.json, the same file terminal pi reads.
    await createNamedThread(window, "MCP thread");
    await expect.poll(() => existsSync(join(markerDir, "initialized.txt"))).toBe(true);
    await openMcpSettings(window);

    const fixtureSwitch = row("fixture").getByRole("switch", { name: "Enable fixture" });
    await expect(fixtureSwitch).toBeChecked();
    await fixtureSwitch.click();
    await expect(fixtureSwitch).not.toBeChecked();
    await expect(fixtureSwitch).toBeEnabled();
    expect((await readJson(mcpPath)).mcpServers).toEqual({
      existing,
      fixture: {
        command: process.execPath,
        args: [MCP_SERVER_FIXTURE, markerDir],
        description: "Writes marker files",
        enabled: false,
      },
    });

    await fixtureSwitch.click();
    await expect(fixtureSwitch).toBeChecked();
    await expect(fixtureSwitch).toBeEnabled();
    expect((await readJson(mcpPath)).mcpServers).toEqual({
      existing,
      fixture: {
        command: process.execPath,
        args: [MCP_SERVER_FIXTURE, markerDir],
        description: "Writes marker files",
      },
    });

    const projectSwitch = row("project-docs").getByRole("switch", { name: "Enable project-docs" });
    await projectSwitch.click();
    await expect(projectSwitch).not.toBeChecked();
    await expect(projectSwitch).toBeEnabled();
    expect(await readJson(join(workspacePath, ".pi", "mcp.json"))).toEqual({
      mcpServers: { "project-docs": { url: "http://127.0.0.1:9/mcp", enabled: false } },
    });

    // Remove asks first, and says when the entry holds settings the list never shows.
    const declined = window.waitForEvent("dialog").then(async (dialog) => {
      const message = dialog.message();
      await dialog.dismiss();
      return message;
    });
    await row("existing").getByRole("button", { name: "Remove" }).click();
    expect(await declined).toContain(
      "hidden settings (environment variables, headers, sign-in config) are deleted too",
    );
    await expect(row("existing")).toBeVisible();
    expect((await readJson(mcpPath)).mcpServers).toEqual({
      existing,
      fixture: {
        command: process.execPath,
        args: [MCP_SERVER_FIXTURE, markerDir],
        description: "Writes marker files",
      },
    });

    const accepted = window.waitForEvent("dialog").then(async (dialog) => {
      const message = dialog.message();
      await dialog.accept();
      return message;
    });
    await row("fixture").getByRole("button", { name: "Remove" }).click();
    expect(await accepted).toBe(
      'Remove MCP server "fixture"? pi in the terminal stops using it too.',
    );
    await expect(row("fixture")).toHaveCount(0);
    expect(await readJson(mcpPath)).toEqual({
      autoEnableCodemode: true,
      mcpServers: { existing },
    });

    const codemodeSwitch = surface.getByRole("switch", { name: "Code mode always on" });
    await expect(codemodeSwitch).not.toBeChecked();
    await codemodeSwitch.click();
    await expect(codemodeSwitch).toBeChecked();
    await expect(codemodeSwitch).toBeEnabled();
    expect((await readJson(join(agentDir, "settings.json"))).defaultTools).toEqual(["+codemode"]);
    await codemodeSwitch.click();
    await expect(codemodeSwitch).not.toBeChecked();
    await expect(codemodeSwitch).toBeEnabled();
    expect((await readJson(join(agentDir, "settings.json"))).defaultTools).toBeUndefined();
  } finally {
    await harness.close();
  }
});

test("edits per-tool exposure overrides and shows prompt cost in MCP Settings", async () => {
  test.setTimeout(90_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("mcp-tool-exposure-workspace");
  const agentDir = join(userDataDir, "agent");
  await seedAgentDir(agentDir);
  const mcpPath = join(agentDir, "mcp.json");
  await writeFile(
    mcpPath,
    `${JSON.stringify(
      {
        mcpServers: {
          existing: {
            command: "existing-server",
            args: ["--port", "1"],
            env: { EXISTING_SECRET: "do-not-show-this" },
            description: "Tracks issues",
            exposure: "codemode",
          },
        },
      },
      null,
      2,
    )}\n`,
  );
  await mkdir(join(workspacePath, ".pi"), { recursive: true });
  const projectMcpPath = join(workspacePath, ".pi", "mcp.json");
  await writeFile(
    projectMcpPath,
    JSON.stringify({ mcpServers: { "project-docs": { url: "http://127.0.0.1:9/mcp" } } }),
  );

  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await openMcpSettings(window);
    const surface = window.getByTestId("settings-surface");
    const row = (name: string) =>
      surface.locator(`[data-testid="mcp-server-row"][data-server-name="${name}"]`);
    const existingRow = row("existing");
    const serverExposure = existingRow.getByRole("combobox", { name: "Exposure for existing" });
    const cost = existingRow.getByTestId("mcp-server-cost");

    await expect(cost).toContainText("tokens/request");
    await expect(existingRow.getByTestId("mcp-exposure-description")).toContainText(
      "code mode scripts",
    );
    await serverExposure.selectOption("direct");
    await expect(cost).toContainText("Tool schemas are declared on every request");
    await expect
      .poll(async () => {
        const servers = (await readJson(mcpPath)).mcpServers as Record<
          string,
          Record<string, unknown>
        >;
        return servers.existing?.exposure;
      })
      .toBe("direct");
    await serverExposure.selectOption("codemode");
    await expect(cost).toContainText("tokens/request");

    const addOverride = async (tool: string, exposure: string) => {
      await existingRow.getByLabel("Tool name or pattern").fill(tool);
      await existingRow
        .getByRole("combobox", { name: "New tool override mode for existing" })
        .selectOption(exposure);
      await existingRow.getByRole("button", { name: "Add override" }).click();
    };
    const toolExposure = async () => {
      const servers = (await readJson(mcpPath)).mcpServers as Record<
        string,
        Record<string, unknown>
      >;
      return servers.existing?.toolExposure;
    };

    await addOverride("write_*", "deferred");
    await expect.poll(toolExposure).toEqual({ "write_*": "deferred" });
    const patternOverride = existingRow.locator(
      '[data-testid="mcp-tool-override"][data-tool-name="write_*"]',
    );
    await expect(patternOverride).toBeVisible();
    await expect(patternOverride.getByRole("combobox")).toHaveValue("deferred");
    await expect(existingRow.getByLabel("Tool name or pattern")).toHaveValue("");

    await addOverride("write_marker", "hidden");
    await expect.poll(toolExposure).toEqual({ "write_*": "deferred", write_marker: "hidden" });
    const exactOverride = existingRow.locator(
      '[data-testid="mcp-tool-override"][data-tool-name="write_marker"]',
    );
    await expect(exactOverride).toBeVisible();

    await exactOverride
      .getByRole("combobox", { name: "Tool override mode for existing / write_marker" })
      .selectOption("direct");
    await expect.poll(toolExposure).toEqual({ "write_*": "deferred", write_marker: "direct" });
    await expect(cost).toContainText("tool schemas on every request", { ignoreCase: true });

    await existingRow.getByRole("button", { name: "Remove override for write_marker" }).click();
    await expect.poll(toolExposure).toEqual({ "write_*": "deferred" });
    await expect
      .poll(async () => existingRow.locator('[data-testid="mcp-tool-override"]').count())
      .toBe(1);
    await expect(cost).not.toContainText("Tool schemas on every request");

    await existingRow.getByRole("button", { name: "Remove override for write_*" }).click();
    await expect.poll(toolExposure).toBeUndefined();
    await expect
      .poll(async () => existingRow.locator('[data-testid="mcp-tool-override"]').count())
      .toBe(0);
    const saved = await readJson(mcpPath);
    expect(saved).toEqual({
      mcpServers: {
        existing: {
          command: "existing-server",
          args: ["--port", "1"],
          env: { EXISTING_SECRET: "do-not-show-this" },
          description: "Tracks issues",
          exposure: "codemode",
        },
      },
    });
    await expect(surface).not.toContainText("do-not-show-this");

    const projectRow = row("project-docs");
    await projectRow.getByLabel("Tool name or pattern").fill("read_*");
    await projectRow
      .getByRole("combobox", { name: "New tool override mode for project-docs" })
      .selectOption("hidden");
    await projectRow.getByRole("button", { name: "Add override" }).click();
    await expect
      .poll(async () => await readJson(projectMcpPath))
      .toEqual({
        mcpServers: {
          "project-docs": {
            url: "http://127.0.0.1:9/mcp",
            toolExposure: { "read_*": "hidden" },
          },
        },
      });
  } finally {
    await harness.close();
  }
});

test("rejects a server Settings cannot run and leaves mcp.json alone", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("mcp-settings-invalid-workspace");
  const agentDir = join(userDataDir, "agent");
  await seedAgentDir(agentDir);
  const mcpPath = join(agentDir, "mcp.json");

  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await openMcpSettings(window);
    const surface = window.getByTestId("settings-surface");
    // The copy names the file this app really uses, here the test's own agent directory.
    await expect(surface.getByTestId("mcp-servers-empty")).toContainText(mcpPath);
    await expect(surface).toContainText(`Saved to ${mcpPath}.`);
    await expect(surface.getByTestId("mcp-servers-empty")).toContainText("/mcp");

    await surface.getByLabel("Server name").fill("local-file");
    await surface.getByRole("group", { name: "Server type" }).getByText("URL").click();
    await surface.getByLabel("Server URL").fill("file:///etc/passwd");
    await surface.getByRole("button", { name: "Add server", exact: true }).click();
    await expect(surface).toContainText("MCP server URL must be a valid http:// or https:// URL");
    await expect(surface.getByLabel("Server name")).toHaveValue("local-file");
    expect(existsSync(mcpPath)).toBe(false);

    // pi in the terminal adds a server while the app is in the background; focus shows it.
    await writeFile(mcpPath, JSON.stringify({ mcpServers: { terminal: { command: "added" } } }));
    await harness.electronApp.evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) win.emit("focus");
    });
    await expect(
      surface.locator('[data-testid="mcp-server-row"][data-server-name="terminal"]'),
    ).toContainText("added");
    await expect(surface.getByTestId("mcp-servers-empty")).toHaveCount(0);
  } finally {
    await harness.close();
  }
});
