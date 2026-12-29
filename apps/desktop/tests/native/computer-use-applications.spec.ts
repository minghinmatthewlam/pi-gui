import { expect, test } from "@playwright/test";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  listNativeComputerWindows,
  nativeComputerRequest,
} from "../../electron/computer-use/computer-use-windows";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
} from "../helpers/electron-app";
import { launchNativeWindowFixture } from "../helpers/native-window-fixture";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";

test("discovers any app, restores minimized windows and rejects desktop/shell handles on every path", async () => {
  test.skip(process.platform !== "win32", "Windows application-window policy.");
  test.setTimeout(90_000);
  const fixture = await launchNativeWindowFixture();
  const { output, info } = fixture;
  const helper = resolve(__dirname, "../../build/native/pi-computer-use-windows.exe");
  let harness: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  let server: Awaited<ReturnType<typeof startScriptedOpenAiServer>> | undefined;
  try {
    const windows = await listNativeComputerWindows(helper, "Pi any-window fixture");
    const target = windows.find((window) => window.id === `application:${info.handle}`);
    if (!target) {
      try {
        const status = await nativeComputerRequest(helper, {
          action: "status",
          handle: info.handle,
          identity: info.identity,
        });
        console.log("Fixture status", JSON.stringify(status));
      } catch (error) {
        console.log("Fixture status error", String(error));
      }
      console.log(
        "Discovered windows",
        JSON.stringify(
          windows.map((window) => ({ id: window.id, title: window.title, app: window.app })),
        ),
      );
    }
    expect(target, "An executable outside the old allowlist must be discoverable").toBeTruthy();
    expect(target!.app).toBe("PiAnyWindowFixture");
    const costs = [];
    for (const mode of ["full", "no-png", "sample"] as const)
      for (let run = 0; run < 3; run++) {
        const start = performance.now();
        const result = (await nativeComputerRequest(helper, {
          action: mode === "sample" ? "sample" : "inspect",
          handle: info.handle,
          identity: target!.identity,
          includeImage: mode === "full",
        })) as { visual: string; image?: string; elements?: unknown[]; timing: unknown };
        expect(result.visual).toHaveLength(768);
        if (mode !== "full") expect(result.image).toBeUndefined();
        if (mode === "sample") expect(result.elements).toBeUndefined();
        costs.push({
          mode,
          wallMs: performance.now() - start,
          bytes: JSON.stringify(result).length,
          timing: result.timing,
        });
      }
    const artifacts = resolve(
      __dirname,
      "../../../../.artifacts/computer-use/20261203-reliability",
    );
    await mkdir(artifacts, { recursive: true });
    await writeFile(join(artifacts, "capture-costs.json"), JSON.stringify(costs, null, 2));
    fixture.send("minimize");
    await expect
      .poll(
        async () =>
          (await listNativeComputerWindows(helper, "Pi any-window fixture"))[0]?.minimized,
      )
      .toBe(true);
    await nativeComputerRequest(helper, {
      action: "focus",
      handle: info.handle,
      identity: target!.identity,
    });
    await expect
      .poll(
        async () => (await listNativeComputerWindows(helper, undefined, target!.id))[0]?.minimized,
      )
      .toBe(false);
    for (const handle of new Set(["0", info.desktop!, info.shell!, info.tray!, info.child!]))
      for (const action of ["inspect", "focus", "status", "click"]) {
        await expect(
          nativeComputerRequest(helper, {
            action,
            handle,
            identity: "forged",
            width: 800,
            height: 600,
            x: 1,
            y: 1,
          }),
        ).rejects.toThrow(/desktop|monitor|shell|child-window|application window/i);
      }
    const profile = await makeUserDataDir();
    const agentDir = join(profile, "agent");
    const workspace = await makeWorkspace("any-window");
    let step = 0;
    let id = "";
    let verification: unknown;
    const failures: string[] = [];
    server = await startScriptedOpenAiServer((request) => {
      step++;
      if (step === 1) return { tool: "tool_search", args: { query: "computer_use", limit: 1 } };
      if (step === 2)
        return { tool: "computer_use", args: { action: "list", query: "Pi any-window fixture" } };
      const last =
        [...request.messages].reverse().find((message) => message.role === "tool")?.content ?? "";
      try {
        if (step === 3) {
          id = (JSON.parse(last) as { id: string }[])[0]!.id;
          return { tool: "computer_use", args: { action: "start", window_id: id } };
        }
        if (step === 4) {
          const frame = JSON.parse(last) as {
            frame: string;
            elements: { label: string; x: number; y: number }[];
          };
          const edit = frame.elements.find((e) => e.label === "Fixture text")!;
          return {
            tool: "computer_use",
            args: { action: "click", frame: frame.frame, x: edit.x, y: edit.y },
          };
        }
        if (step === 5)
          return {
            tool: "computer_use",
            args: {
              action: "type",
              frame: (JSON.parse(last) as { frame: string }).frame,
              text: "Generic app verified",
            },
          };
        if (step === 6)
          return {
            tool: "computer_use",
            args: {
              action: "verify",
              expected: { label: "Fixture text", value: "Generic app verified" },
            },
          };
        if (step === 7) {
          verification = (JSON.parse(last) as { verification?: unknown }).verification;
          if (!(verification as { success?: boolean })?.success)
            console.log("Verification observation", last.slice(0, 2500));
          return { tool: "computer_use", args: { action: "finish", include_image: true } };
        }
        return { text: "Application window verified." };
      } catch {
        failures.push(last);
        return { text: `Failed: ${last}` };
      }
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
    harness = await launchDesktop(profile, {
      agentDir,
      initialWorkspaces: [workspace],
      testMode: "foreground",
      envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
    });
    const page = await harness.firstWindow();
    await createNamedThread(page, "Any app window");
    await page
      .getByTestId("composer")
      .fill("Enter the verification text in Pi any-window fixture using computer_use.");
    await page.getByTestId("composer").press("Enter");
    await expect(page.getByTestId("extension-dialog")).toContainText(target!.id);
    await page.getByTestId("extension-dialog-confirm").click();
    await expect
      .poll(async () => readFile(output, "utf8").catch(() => ""))
      .toBe("Generic app verified");
    await expect.poll(() => step).toBeGreaterThanOrEqual(7);
    expect(failures).toEqual([]);
    expect(verification).toMatchObject({ success: true });
    await expect.poll(() => step).toBe(8);
    const ownWindow = await harness.electronApp.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find((w) =>
        w.webContents.getURL().startsWith("file:"),
      )!;
      return {
        pid: process.pid,
        handle: window.getNativeWindowHandle().readBigUInt64LE().toString(),
      };
    });
    await expect(
      nativeComputerRequest(helper, {
        action: "inspect",
        handle: ownWindow.handle,
        identity: "forged",
        excludedProcessId: ownWindow.pid,
      }),
    ).rejects.toThrow(/PiGUI host windows are excluded/);
  } finally {
    await harness?.close();
    await server?.close();
    fixture.close();
  }
});
