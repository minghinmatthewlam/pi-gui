import { access, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Dialog } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
} from "../helpers/electron-app";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";
import { chooseAgentPermissionMode } from "../helpers/host-command-approval";

test("permission modes enforce native boundaries, recover an empty Strata final and persist after restart", async () => {
  test.skip(
    process.platform !== "win32",
    "Pi's native AppContainer integration is Windows-specific",
  );
  test.setTimeout(150000);
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("pi-permissions");
  const outside = join(profile, "outside.txt");
  await writeFile(outside, "private");
  const escaped = outside.replaceAll("'", "''");
  let step = 0;
  const server = await startScriptedOpenAiServer(() => {
    switch (++step) {
      case 1:
        return { tool: "write", args: { path: "one.txt", content: "once" } };
      case 2:
        return { text: "" };
      case 3:
        return { text: "Recovered automatically without repeating the write." };
      case 4:
        return {
          tool: "powershell",
          args: { command: `[IO.File]::WriteAllText('${escaped}','escaped')` },
        };
      case 5:
        return {
          tool: "powershell",
          args: { command: `[IO.File]::WriteAllText('${escaped}','escalated')`, host_access: true },
        };
      case 6:
        return { text: "Outside writes were blocked." };
      case 7:
        return {
          tool: "powershell",
          args: { command: `[IO.File]::WriteAllText('${escaped}','approved full access')` },
        };
      case 8:
        return { text: "Full access completed." };
      case 9:
        return { tool: "write", args: { path: "denied.txt", content: "bad" } };
      default:
        return { text: "The file change was declined." };
    }
  });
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
  const options = {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
    testMode: "foreground" as const,
  };
  let harness = await launchDesktop(profile, options);
  try {
    let window = await harness.firstWindow();
    await createNamedThread(window, "Pi permissions");
    await window.getByTestId("agent-permission-selector").click();
    await expect(window.getByRole("menuitemradio")).toHaveCount(3);
    await expect(window.getByRole("menu")).toContainText("Sandbox folder");
    await window.screenshot({ path: test.info().outputPath("permission-modes.png") });
    await window.getByRole("menuitemradio", { name: /Approve for me/ }).click();
    let composer = window.getByTestId("composer");
    await composer.fill("Write the file once and finish, recovering if the final is empty.");
    await composer.press("Enter");
    await expect(window.getByTestId("transcript")).toContainText(
      "Recovered automatically without repeating the write.",
    );
    expect(await readFile(join(workspace, "one.txt"), "utf8")).toBe("once");
    expect(step).toBe(3);
    await composer.fill("Test sandbox denial and declined host escalation.");
    await composer.press("Enter");
    const dialog = window.getByTestId("extension-dialog");
    await expect(dialog).toContainText("Run outside the Pi sandbox?");
    expect(await readFile(outside, "utf8")).toBe("private");
    await window.screenshot({ path: test.info().outputPath("host-escalation.png") });
    await dialog.getByTestId("extension-dialog-cancel").click();
    await expect(window.getByTestId("transcript")).toContainText("Outside writes were blocked.");
    expect(await readFile(outside, "utf8")).toBe("private");
    await chooseAgentPermissionMode(window, "Full access", "dismiss");
    await expect(window.getByTestId("agent-permission-selector")).toHaveText("Approve for me");
    await chooseAgentPermissionMode(window, "Full access");
    // The warning is acknowledged once per profile; the next switch must not prompt.
    await chooseAgentPermissionMode(window, "Ask permission");
    const unexpectedDialogs: string[] = [];
    const dismissUnexpected = async (confirmation: Dialog) => {
      unexpectedDialogs.push(confirmation.message());
      await confirmation.dismiss();
    };
    window.on("dialog", dismissUnexpected);
    try {
      await window.getByTestId("agent-permission-selector").click();
      await window.getByRole("menuitemradio", { name: /Full access/ }).click();
      await expect(window.getByTestId("agent-permission-selector")).toHaveText("Full access");
    } finally {
      window.off("dialog", dismissUnexpected);
    }
    expect(unexpectedDialogs).toEqual([]);
    await composer.fill("Use explicitly selected full access for this scratch file.");
    await composer.press("Enter");
    await expect(window.getByTestId("transcript")).toContainText("Full access completed.");
    expect(await readFile(outside, "utf8")).toBe("approved full access");
    await chooseAgentPermissionMode(window, "Ask permission");
    await composer.fill("Request a file change that I will decline.");
    await composer.press("Enter");
    await expect(dialog).toContainText("Allow file changes?");
    await dialog.getByTestId("extension-dialog-cancel").click();
    await expect(window.getByTestId("transcript")).toContainText("The file change was declined.");
    await expect(access(join(workspace, "denied.txt"))).rejects.toThrow();
    await harness.close();
    harness = await launchDesktop(profile, options);
    window = await harness.firstWindow();
    composer = window.getByTestId("composer");
    await expect(composer).toBeVisible();
    await expect(window.getByTestId("agent-permission-selector")).toHaveText("Ask permission");
    await expect(window.getByTestId("transcript")).toContainText("Full access completed.");
  } finally {
    await harness.close();
    await server.close();
  }
});
