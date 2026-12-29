import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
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

for (const mode of ["finish", "escape", "stop", "decline", "vision-helper"] as const)
  test(`window-scoped Computer Use: ${mode}`, async () => {
    test.skip(
      mode === "vision-helper" &&
        (process.env.PI_APP_VISION_HELPER_LIVE !== "1" ||
          process.platform !== "win32" ||
          process.arch !== "x64"),
      "Explicit opt-in: real LFM450M CPU inference on Windows x64.",
    );
    test.skip(
      mode === "escape" && process.platform !== "win32",
      "Native Escape injection is Windows-specific.",
    );
    test.setTimeout(120_000);
    const userData = await makeUserDataDir();
    const workspace = await makeWorkspace("computer-use");
    const agentDir = join(userData, "agent");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let step = 0;
    const turnWaiters = new Map<number, () => void>();
    const waitForTurn = (turn: number) =>
      step >= turn
        ? Promise.resolve()
        : new Promise<void>((resolve) => turnWaiters.set(turn, resolve));
    let windowId = "";
    let frame = "";
    let point = { x: 0, y: 0 };
    const server = await startScriptedOpenAiServer(async (request) => {
      step++;
      turnWaiters.get(step)?.();
      if (step === 1) return { tool: "tool_search", args: { query: "computer_use", limit: 1 } };
      if (step === 2) return { tool: "computer_use", args: { action: "list" } };
      if (step === 3) {
        const windows = lastTool(request) as { id: string; kind: string }[];
        windowId = windows.find((w) => w.kind === "pigui")!.id;
        return { tool: "computer_use", args: { action: "start", window_id: windowId } };
      }
      if (step === 4) {
        const snapshot = lastTool(request) as {
          frame: string;
          elements: { role: string; x: number; y: number }[];
        };
        frame = snapshot.frame;
        point = snapshot.elements.find((e) => e.role === "textarea")!;
        if (!point) throw new Error("Composer absent from DOM snapshot");
        await gate;
        return { tool: "computer_use", args: { action: "click", frame, x: point.x, y: point.y } };
      }
      if (mode === "escape") {
        if (step === 5)
          return { tool: "computer_use", args: { action: "start", window_id: windowId } };
        return { text: "Stopped without re-entry." };
      }
      if (step === 5) {
        frame = (lastTool(request) as { frame: string }).frame;
        return {
          tool: "computer_use",
          args: { action: "type", frame, text: "agent cursor draft" },
        };
      }
      if (step === 6)
        return {
          tool: "computer_use",
          args:
            mode === "decline"
              ? {
                  action: "key",
                  key: "Enter",
                  frame: (lastTool(request) as { frame: string }).frame,
                }
              : { action: "finish" },
        };
      if (mode === "decline" && step === 7) {
        return { tool: "computer_use", args: { action: "start", window_id: windowId } };
      }
      return { text: "Window check completed." };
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
              {
                id: "vision",
                input: mode === "vision-helper" ? ["text"] : ["text", "image"],
                contextWindow: 32768,
                maxTokens: 4096,
              },
            ],
          },
        },
      }),
    );
    const harness = await launchDesktop(userData, {
      agentDir,
      initialWorkspaces: [workspace],
      testMode: "foreground",
      envOverrides: { PI_GUI_LOCAL_ONLY: "1", PI_GUI_VISION_DIR: process.env.PI_GUI_VISION_DIR },
    });
    try {
      const window = await harness.firstWindow();
      await createNamedThread(window, "Computer Use");
      await window
        .getByTestId("composer")
        .fill("Check this PiGUI window using computer_use and leave the requested draft.");
      await window.getByTestId("composer").press("Enter");
      // Window enumeration is a native call. Start waiting for consent only once
      // the provider has received the list and actually requested window access.
      await waitForTurn(3);
      await expect(window.getByTestId("extension-dialog")).toContainText("Computer Use");
      await window.getByTestId("extension-dialog-confirm").click();
      await waitForTurn(4);
      await expect
        .poll(() =>
          harness.electronApp.windows().some((page) => page.url().startsWith("data:text/html")),
        )
        .toBe(true);
      const activeOverlay = harness.electronApp
        .windows()
        .find((page) => page.url().startsWith("data:text/html"));
      expect(activeOverlay).toBeTruthy();
      await expect(activeOverlay!.locator(".hint")).toContainText("Выйти из Computer Use");
      await expect(activeOverlay!.locator("#cursor")).toBeVisible();
      const surface = await harness.electronApp.evaluate(({ BrowserWindow, globalShortcut }) => {
        const overlay = BrowserWindow.getAllWindows().find((w) =>
          w.webContents.getURL().startsWith("data:text/html"),
        );
        return {
          escape: globalShortcut.isRegistered("Escape"),
          focusable: overlay?.isFocusable(),
          frame: overlay?.isAlwaysOnTop(),
        };
      });
      expect(surface).toEqual({ escape: true, focusable: false, frame: true });
      await activeOverlay!.screenshot({ path: join(userData, "computer-use-overlay.png") });
      const pointer = await harness.electronApp.evaluate(({ screen }) =>
        screen.getCursorScreenPoint(),
      );
      if (mode === "escape") {
        const code = `Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class PiEscTest{[DllImport("user32.dll")]public static extern void keybd_event(byte k,byte s,uint f,UIntPtr e);}';[PiEscTest]::keybd_event(27,0,0,[UIntPtr]::Zero);[PiEscTest]::keybd_event(27,0,2,[UIntPtr]::Zero)`;
        await promisify(execFile)(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-EncodedCommand",
            Buffer.from(code, "utf16le").toString("base64"),
          ],
          { windowsHide: true },
        );
      } else if (mode === "stop") {
        await window.getByRole("button", { name: "Stop run", exact: true }).click();
      }
      release();
      if (mode === "finish" || mode === "decline" || mode === "vision-helper") {
        await expect(window.getByTestId("composer")).toHaveValue("agent cursor draft", {
          timeout: 30_000,
        });
        if (mode === "decline") {
          await expect(window.getByTestId("extension-dialog")).toContainText(
            "Подтвердить действие",
          );
          await window.getByTestId("extension-dialog-cancel").click();
          await waitForTurn(8);
          expect(
            server.requests
              .at(-1)
              ?.messages.filter((m) => m.role === "tool")
              .slice(-2)
              .every((m) => /declined|refusal|blocked/i.test(m.content)),
          ).toBe(true);
          await expect(window.getByTestId("composer")).toHaveValue("agent cursor draft");
        } else await waitForTurn(7);
        if (mode === "vision-helper") {
          expect(
            server.requests.flatMap((r) => r.messages).some((m) => (m.imageCount ?? 0) > 0),
          ).toBe(false);
          expect(
            server.requests
              .flatMap((r) => r.messages)
              .some((m) => m.content.includes("Local vision description for frame")),
          ).toBe(true);
          expect(
            server.requests
              .flatMap((r) => r.messages)
              .some((m) => m.content.includes("image analysis failed")),
          ).toBe(false);
        }
        expect(
          await harness.electronApp.evaluate(({ screen }) => screen.getCursorScreenPoint()),
        ).toEqual(pointer);
      } else {
        await expect(window.getByTestId("composer")).toHaveValue("");
        if (mode === "escape") {
          await waitForTurn(6);
          expect(
            server.requests
              .at(-1)
              ?.messages.filter((m) => m.role === "tool")
              .slice(-2)
              .every((m) => /stopped/i.test(m.content)),
          ).toBe(true);
        }
      }
      await expect
        .poll(() =>
          harness.electronApp.evaluate(({ globalShortcut }) =>
            globalShortcut.isRegistered("Escape"),
          ),
        )
        .toBe(false);
      await expect
        .poll(
          () =>
            harness.electronApp.windows().filter((w) => w.url().startsWith("data:text/html"))
              .length,
        )
        .toBe(0);
      expect(server.requests.some((r) => r.toolNames.includes("computer_use"))).toBe(true);
    } finally {
      release();
      await harness.close();
      await server.close();
    }
  });
