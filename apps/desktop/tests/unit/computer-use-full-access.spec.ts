import { expect, test } from "@playwright/test";
import {
  ComputerUseController,
  type ComputerTarget,
} from "../../electron/computer-use/computer-use-controller";
import { ComputerUseDesktop } from "../../electron/computer-use/computer-use-desktop";
import {
  createComputerUseTool,
  type ComputerUseRuntimeOptions,
} from "../../electron/computer-use/computer-use-runtime";

const target: ComputerTarget = {
  id: "app:7",
  title: "Fixture",
  kind: "application",
  identity: "7:1",
};

function fixtureTool(mode: "ask" | "auto" | "full") {
  const calls: string[] = [];
  const controller = new ComputerUseController({
    list: async () => [target],
    inspect: async () => ({
      target,
      geometry: "0,0,200,200",
      width: 200,
      height: 200,
      image: "iVBORw0KGgo=",
      elements: [{ role: "button", label: "Go", x: 10, y: 10 }],
    }),
    perform: async () => {},
    show: async () => {},
    hide: () => {},
  });
  const desktop = { controller } as unknown as ComputerUseDesktop;
  const runtime: ComputerUseRuntimeOptions = { getPermissionMode: () => mode };
  const ctx = {
    cwd: "C:/workspace",
    hasUI: true,
    model: { input: ["text", "image"] },
    ui: {
      confirm: async (_title: string, _text: string) => {
        calls.push("confirm");
        return true;
      },
    },
    sessionManager: { getCwd: () => "C:/workspace", getSessionId: () => "s1" },
    abort: () => {},
  };
  return {
    calls,
    ctx,
    tool: createComputerUseTool(desktop, undefined, runtime),
  };
}

for (const mode of ["full", "ask", "auto"] as const) {
  test(`full access opens the window without a dialog; ${mode} mode`, async () => {
    const { calls, ctx, tool } = fixtureTool(mode);
    const result = await tool.execute(
      "id",
      { action: "start", window_id: target.id },
      undefined,
      undefined,
      ctx as never,
    );
    expect(result).toBeTruthy();
    // Only `full` skips the confirmation; `ask` and `auto` still call ctx.ui.confirm.
    expect(calls.length).toBe(mode === "full" ? 0 : 1);
  });
}
