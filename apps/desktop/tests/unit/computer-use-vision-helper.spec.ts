import { expect, test } from "@playwright/test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { ComputerUseController } from "../../electron/computer-use/computer-use-controller";
import type { ComputerUseDesktop } from "../../electron/computer-use/computer-use-desktop";
import {
  computerUseOwner,
  createComputerUseTool,
} from "../../electron/computer-use/computer-use-runtime";

function fixture(vision = false, approve = true) {
  let pixels = "original-image";
  let label = "Play";
  const performed: unknown[] = [];
  const target = {
    id: "browser:1",
    title: "Fixture browser",
    kind: "browser" as const,
    identity: "1:1",
  };
  const controller = new ComputerUseController({
    list: async () => [target],
    inspect: async () => ({
      target,
      geometry: "0,0,800,600",
      width: 800,
      height: 600,
      image: pixels,
      visual: (pixels === "original-image" ? "0" : "f").repeat(768),
      elements: [{ label, role: "button", x: 40, y: 50 }],
    }),
    perform: async (_target, action) => {
      performed.push(action);
    },
    show: async () => {},
    hide() {},
  });
  const ctx = {
    cwd: "workspace",
    hasUI: true,
    model: { input: vision ? ["text", "image"] : ["text"] },
    sessionManager: { getSessionId: () => "session" },
    ui: { confirm: async () => approve, notify() {} },
  } as unknown as ExtensionContext;
  const desktop = { controller } as ComputerUseDesktop;
  return {
    controller,
    desktop,
    ctx,
    performed,
    change: () => {
      pixels = "changed-image";
      label = "Other";
    },
  };
}
test("text-only Computer Use starts without vision; an image request uses the frame-bound helper", async () => {
  const f = fixture();
  let calls = 0;
  const tool = createComputerUseTool(f.desktop, async () => {
    calls++;
    return "Play button in the browser.";
  });
  const result = await tool.execute(
    "start",
    { action: "start", window_id: "browser:1" },
    undefined,
    undefined,
    f.ctx,
  );
  expect(result.isError).not.toBe(true);
  expect(calls).toBe(0);
  expect(JSON.stringify(result.content)).not.toContain("Play button in the browser");
  expect(result.content.some((p) => p.type === "image")).toBe(false);
  const frame = JSON.parse(result.content.filter((p) => p.type === "text")[0].text) as {
    frame: string;
  };
  const described = await tool.execute(
    "observe",
    { action: "observe", include_image: true },
    undefined,
    undefined,
    f.ctx,
  );
  expect(described.isError).not.toBe(true);
  expect(calls).toBe(1);
  expect(JSON.stringify(described.content)).toContain("Play button in the browser");
  expect(described.content.some((p) => p.type === "image" && p.data === "original-image")).toBe(
    true,
  );
  f.change();
  const stale = await tool.execute(
    "click",
    { action: "click", frame: frame.frame, x: 40, y: 50 },
    undefined,
    undefined,
    f.ctx,
  );
  expect(stale.isError).toBe(true);
  expect(f.performed).toEqual([]);
  const fresh = await tool.execute(
    "observe",
    { action: "observe", include_image: true },
    undefined,
    undefined,
    f.ctx,
  );
  expect(fresh.isError).not.toBe(true);
  expect(calls).toBe(2);
  f.controller.endRun(computerUseOwner(f.ctx));
});
test("helper failure revokes access and cannot enable blind input", async () => {
  const f = fixture();
  const tool = createComputerUseTool(f.desktop, async () => {
    throw new Error("helper unavailable");
  });
  const result = await tool.execute(
    "start",
    { action: "start", window_id: "browser:1", include_image: true },
    undefined,
    undefined,
    f.ctx,
  );
  expect(result.isError).toBe(true);
  expect(JSON.stringify(result)).toContain("helper unavailable");
  expect(f.controller.owner).toBeUndefined();
  expect(f.performed).toEqual([]);
});
test("window approval is still required and native vision never invokes the helper", async () => {
  for (const [vision, approve] of [
    [false, false],
    [true, true],
  ]) {
    const f = fixture(vision, approve);
    let calls = 0;
    const tool = createComputerUseTool(f.desktop, async () => {
      calls++;
      return "description";
    });
    const result = await tool.execute(
      "start",
      { action: "start", window_id: "browser:1" },
      undefined,
      undefined,
      f.ctx,
    );
    expect(result.isError === true).toBe(!approve);
    expect(calls).toBe(0);
    f.controller.endRun(computerUseOwner(f.ctx));
  }
});

test("revoking access during helper inference never returns an actionable success", async () => {
  const f = fixture();
  let release!: (text: string) => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const tool = createComputerUseTool(
    f.desktop,
    () =>
      new Promise<string>((resolve) => {
        release = resolve;
        entered();
      }),
  );
  const pending = tool.execute(
    "start",
    { action: "start", window_id: "browser:1", include_image: true },
    undefined,
    undefined,
    f.ctx,
  );
  await started;
  f.controller.stop("escape", computerUseOwner(f.ctx));
  release("A play button.");
  const result = await pending;
  expect(result.isError).toBe(true);
  expect(JSON.stringify(result)).toContain("revoked");
  expect(f.controller.owner).toBeUndefined();
  expect(f.performed).toEqual([]);
});
