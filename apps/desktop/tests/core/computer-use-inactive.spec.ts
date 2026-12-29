import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
} from "../helpers/electron-app";
import {
  startScriptedOpenAiServer,
  type ScriptedChatRequest,
} from "../helpers/scripted-openai-server";

function lastTool(request: ScriptedChatRequest): unknown {
  const message = [...request.messages].reverse().find((m) => m.role === "tool");
  if (!message) throw new Error("Missing tool response");
  try {
    return JSON.parse(message.content.split(/\r?\n/, 1)[0]!);
  } catch {
    throw new Error(`Unexpected tool response: ${message.content.slice(0, 1800)}`);
  }
}

test("PiGUI agent types into its own inactive window while the user keeps another window focused", async () => {
  test.skip(process.platform !== "win32", "Window focus observations are Windows-specific.");
  test.setTimeout(120_000);
  const userData = await makeUserDataDir();
  const workspace = await makeWorkspace("computer-use-inactive");
  const agentDir = join(userData, "agent");
  let step = 0;
  let frame = "";
  let point = { x: 0, y: 0 };
  const server = await startScriptedOpenAiServer(async (request) => {
    step++;
    if (step === 1) return { tool: "tool_search", args: { query: "computer_use", limit: 1 } };
    if (step === 2) return { tool: "computer_use", args: { action: "list" } };
    if (step === 3) {
      const windows = lastTool(request) as { id: string; kind: string }[];
      return {
        tool: "computer_use",
        args: { action: "start", window_id: windows.find((w) => w.kind === "pigui")!.id },
      };
    }
    if (step === 4) {
      const snapshot = lastTool(request) as {
        frame: string;
        elements: { role: string; x: number; y: number }[];
      };
      frame = snapshot.frame;
      point = snapshot.elements.find((element) => element.role === "textarea")!;
      if (!point) throw new Error("Composer absent from DOM snapshot");
      return { tool: "computer_use", args: { action: "click", frame, x: point.x, y: point.y } };
    }
    if (step === 5)
      return {
        tool: "computer_use",
        args: {
          action: "type",
          frame: (lastTool(request) as { frame: string }).frame,
          text: "inactive window input",
        },
      };
    if (step === 6)
      return {
        tool: "computer_use",
        args: {
          action: "verify",
          expected: { label: "Message input", op: "contains", value: "inactive window input" },
        },
      };
    if (step === 7) return { tool: "computer_use", args: { action: "finish" } };
    return { text: "Inactive input checked." };
  });
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "local-cu",
      defaultModel: "vision",
      enabledModels: ["local-cu/vision"],
    }),
  );
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        "local-cu": {
          baseUrl: server.baseUrl,
          api: "openai-completions",
          apiKey: "unused",
          models: [
            { id: "vision", input: ["text", "image"], contextWindow: 32768, maxTokens: 4096 },
          ],
        },
      },
    }),
  );
  const harness = await launchDesktop(userData, {
    agentDir,
    initialWorkspaces: [workspace],
    testMode: "foreground",
    envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
  });
  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Inactive target");
    await window
      .getByTestId("composer")
      .fill("Type into this PiGUI window without taking focus from the user's window.");
    await window.getByTestId("composer").press("Enter");
    await expect.poll(() => step).toBeGreaterThanOrEqual(3);
    await window.getByTestId("extension-dialog-confirm").click();
    await expect.poll(() => step).toBeGreaterThanOrEqual(4);
    // The user works in the composer of the same PiGUI window while the agent types into it.
    await window.getByTestId("composer").focus();
    const before = await harness.electronApp.evaluate(({ BrowserWindow, screen: display }) => {
      const own = BrowserWindow.getAllWindows().find((w) =>
        w.webContents.getURL().startsWith("file:"),
      );
      return {
        focused: own?.isFocused() ?? false,
        pointer: display.getCursorScreenPoint(),
      };
    });
    expect(before.focused).toBe(true);
    await expect.poll(() => step, { timeout: 30_000 }).toBeGreaterThanOrEqual(8);
    await expect(window.getByTestId("composer")).toHaveValue("inactive window input");
    const after = await harness.electronApp.evaluate(({ screen: display }) =>
      display.getCursorScreenPoint(),
    );
    expect(after, "PiGUI input must leave the system pointer untouched.").toEqual(before.pointer);
  } finally {
    await harness.close();
    await server.close();
  }
});
