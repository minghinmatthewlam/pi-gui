import { expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
} from "../helpers/electron-app";
import { preparePaintTestWindow } from "../helpers/computer-use-paint";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";
import {
  nativeComputerRequest,
  parseNativeComputerWindow,
} from "../../electron/computer-use/computer-use-windows";

test("Pi draws a complete smile in Paint with explicit system input and pauses while the user covers it", async () => {
  test.skip(process.platform !== "win32", "Windows Paint integration.");
  test.setTimeout(60_000);
  const helper = resolve(__dirname, "../../build/native/pi-computer-use-windows.exe");
  const { target } = await preparePaintTestWindow(helper);
  const profile = await makeUserDataDir();
  const workspace = await makeWorkspace("paint-controller");
  const agentDir = join(profile, "agent");
  const circle = (cx: number, cy: number, radius: number, n: number) =>
    Array.from({ length: n + 1 }, (_, i) => ({
      x: Math.round(cx + radius * Math.cos((i * 2 * Math.PI) / n)),
      y: Math.round(cy + radius * Math.sin((i * 2 * Math.PI) / n)),
    }));
  const strokes = [
    circle(380, 310, 100, 16),
    circle(345, 280, 6, 8),
    circle(415, 280, 6, 8),
    Array.from({ length: 13 }, (_, i) => ({
      x: Math.round(380 - 45 * Math.cos((i * Math.PI) / 12)),
      y: Math.round(335 + 28 * Math.sin((i * Math.PI) / 12)),
    })),
  ];
  let step = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const failures: string[] = [];
  const server = await startScriptedOpenAiServer(async (request) => {
    step++;
    if (step === 1) return { tool: "tool_search", args: { query: "computer_use", limit: 1 } };
    if (step === 2) return { tool: "computer_use", args: { action: "list" } };
    if (step === 3)
      return { tool: "computer_use", args: { action: "start", window_id: target.id } };
    if (step === 4) {
      await gate;
      return { tool: "computer_use", args: { action: "observe", include_image: true } };
    }
    if (step >= 5 && step <= 8) {
      const last =
        [...request.messages].reverse().find((m) => m.role === "tool")?.content ?? "missing";
      let frame: string;
      try {
        frame = (JSON.parse(last) as { frame: string }).frame;
      } catch {
        failures.push(last);
        return { text: `CU_FAILURE: ${last}` };
      }
      return {
        tool: "computer_use",
        args: {
          action: "drag",
          frame,
          input_mode: "system",
          points: strokes[step - 5],
        },
      };
    }
    if (step === 9) {
      const last =
        [...request.messages].reverse().find((m) => m.role === "tool")?.content ?? "missing";
      if (!last.startsWith("{")) {
        failures.push(last);
        return { text: `CU_FAILURE: ${last}` };
      }
      return { tool: "computer_use", args: { action: "finish", include_image: true } };
    }
    return { text: "Smile drawing completed." };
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
  const harness = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    testMode: "foreground",
    envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
  });
  try {
    const page = await harness.firstWindow();
    await createNamedThread(page, "Paint controller");
    await page
      .getByTestId("composer")
      .fill("Draw the test smile in the selected Paint window using computer_use.");
    await page.getByTestId("composer").press("Enter");
    await expect(page.getByTestId("extension-dialog")).toContainText(target.id);
    await page.getByTestId("extension-dialog-confirm").click();
    await expect.poll(() => step).toBe(4);
    const overlay = harness.electronApp
      .windows()
      .find((window) => window.url().startsWith("data:text/html"));
    expect(overlay).toBeTruthy();
    const cursorDir = resolve(__dirname, "../../../../.artifacts/computer-use/20261203");
    await mkdir(cursorDir, { recursive: true });
    await overlay!
      .locator("#cursor")
      .screenshot({ path: join(cursorDir, "cursor.png"), omitBackground: true });
    // Background start never pauses for the user's foreground window.
    await expect(overlay!.locator("body")).toHaveAttribute("data-paused", "false");
    const cursor = await overlay!.locator("#cursor path").evaluate((element) => ({
      fill: getComputedStyle(element).fill,
      stroke: getComputedStyle(element).stroke,
      join: getComputedStyle(element).strokeLinejoin,
    }));
    expect(cursor).toEqual({
      fill: "rgb(32, 32, 32)",
      stroke: "rgb(114, 103, 238)",
      join: "round",
    });
    // Explicit system input cannot reach a minimized window: it pauses until resumed.
    const setWindowState = async (command: number) => {
      const code = `Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class PiCuHide{[DllImport("user32.dll")]public static extern bool ShowWindow(IntPtr h,int c);}';[PiCuHide]::ShowWindow([IntPtr]${target.id.slice(6)},${command})`;
      await new Promise<void>((resolve, reject) => {
        execFile(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-EncodedCommand",
            Buffer.from(code, "utf16le").toString("base64"),
          ],
          { windowsHide: true },
          (error) => (error ? reject(error) : resolve()),
        );
      });
    };
    await setWindowState(6);
    await expect(overlay!.locator("body")).toHaveAttribute("data-paused", "true");
    expect(step).toBe(4);
    // Resuming restores the target; the system strokes then draw the smile with the real pointer.
    await setWindowState(9);
    release();
    await expect.poll(() => step, { timeout: 30_000 }).toBe(10);
    await harness.electronApp.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()
        .find((w) => w.webContents.getURL().startsWith("file:"))
        ?.restore();
    });
    await expect(page.getByRole("button", { name: "Stop run", exact: true })).toHaveCount(0, {
      timeout: 30_000,
    });
    expect(failures).toEqual([]);
    expect(step).toBe(10);
    const final = parseNativeComputerWindow(
      await nativeComputerRequest(helper, {
        action: "inspect",
        handle: target.id.slice(6),
        identity: target.identity,
      }),
    );
    await writeFile(test.info().outputPath("smile.png"), Buffer.from(final.image!, "base64"));
  } finally {
    release();
    await harness.close();
    await server.close();
  }
});
