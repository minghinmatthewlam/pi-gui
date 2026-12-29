import { expect, test } from "@playwright/test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  ComputerUseController,
  type ComputerTarget,
} from "../../electron/computer-use/computer-use-controller";
import { computerUseResult } from "../../electron/computer-use/computer-use-context";
import type { ComputerUseDesktop } from "../../electron/computer-use/computer-use-desktop";
import {
  computerUseOwner,
  createComputerUseTool,
} from "../../electron/computer-use/computer-use-runtime";

function manyElements(count: number, prefix = "Button") {
  return Array.from({ length: count }, (_, i) => ({
    role: i === 0 ? "edit" : "button",
    label: `${prefix} ${i} ${"x".repeat(80)}`,
    x: 10 + i,
    y: 20 + i,
    value: `${"v".repeat(900)}-${i}`,
    focused: i === 0,
    enabled: i !== 1,
  }));
}

function fixture(withVision = true) {
  let elements = manyElements(90);
  let visual = "0".repeat(768);
  let pixels = "original-image";
  const inspections: unknown[][] = [];
  const target: ComputerTarget = {
    id: "browser:1",
    title: "Fixture browser",
    kind: "browser",
    identity: "1:1",
  };
  const controller = new ComputerUseController({
    list: async () => [target],
    inspect: async (...args) => {
      inspections.push(args);
      const includeImage = args[2] !== false;
      return {
        target,
        geometry: "0,0,800,600",
        width: 800,
        height: 600,
        image: includeImage ? pixels : "",
        visual,
        elements,
      };
    },
    perform: async () => {
      elements = manyElements(90, "Changed");
      visual = "f".repeat(768);
    },
    show: async () => {},
    hide() {},
  });
  const ctx = {
    cwd: "workspace",
    hasUI: true,
    model: { input: withVision ? ["text", "image"] : ["text"] },
    sessionManager: { getSessionId: () => "session" },
    ui: { confirm: async () => true, notify() {} },
  } as unknown as ExtensionContext;
  const tool = createComputerUseTool({ controller } as ComputerUseDesktop);
  return {
    controller,
    tool,
    ctx,
    inspections,
    target,
    elements: () => elements,
    change: () => {
      elements = manyElements(90, "Changed");
      visual = "f".repeat(768);
      pixels = "changed-image";
    },
  };
}

test("default observations are compact text: no image, bounded elements and values", async () => {
  const f = fixture();
  const started = await f.tool.execute(
    "start",
    { action: "start", window_id: "browser:1" },
    undefined,
    undefined,
    f.ctx,
  );
  expect(started.isError).not.toBe(true);
  expect(started.content.some((part) => part.type === "image")).toBe(false);
  const payload = JSON.parse((started.content[0] as { text: string }).text) as {
    elements: { label: string; value?: string; enabled?: boolean; focused?: boolean }[];
    totalElements: number;
    imageAvailable: boolean;
  };
  expect(payload.elements.length).toBeLessThanOrEqual(40);
  expect(payload.totalElements).toBe(90);
  expect(payload.imageAvailable).toBe(false);
  expect(payload.elements.every((element) => element.label.length <= 80)).toBe(true);
  const focused = payload.elements.find((element) => element.focused);
  expect(focused?.value?.length).toBeLessThanOrEqual(1000);
  const unfocused = payload.elements.find((element) => !element.focused);
  expect(unfocused?.value?.length).toBeLessThanOrEqual(120);
  expect(payload.elements[0]).toHaveProperty("focused", true);
  expect(payload.elements[0]).not.toHaveProperty("enabled");
  expect(payload.elements[1]).toHaveProperty("enabled", false);
  f.controller.endRun(computerUseOwner(f.ctx));
});

test("text-only models work with default elements and need an image only when requested", async () => {
  const f = fixture(false);
  const started = await f.tool.execute(
    "start",
    { action: "start", window_id: "browser:1" },
    undefined,
    undefined,
    f.ctx,
  );
  expect(started.isError).not.toBe(true);
  expect(started.content.some((part) => part.type === "image")).toBe(false);
  const image = await f.tool.execute(
    "observe",
    { action: "observe", include_image: true },
    undefined,
    undefined,
    f.ctx,
  );
  expect(image.isError).toBe(true);
  expect(JSON.stringify(image.content)).toContain("must support images");
  f.controller.endRun(computerUseOwner(f.ctx));
});

test("include_image requests a cropped screenshot and forwards crop and max_edge", async () => {
  const f = fixture();
  await f.tool.execute(
    "start",
    { action: "start", window_id: "browser:1" },
    undefined,
    undefined,
    f.ctx,
  );
  const observed = await f.tool.execute(
    "observe",
    {
      action: "observe",
      include_image: true,
      crop: { x: 10, y: 20, width: 300, height: 200 },
      max_edge: 320,
    },
    undefined,
    undefined,
    f.ctx,
  );
  expect(observed.isError).not.toBe(true);
  expect(observed.content.some((part) => part.type === "image")).toBe(true);
  const options = f.inspections.at(-1)?.[3] as
    | { crop?: { x: number; y: number; width: number; height: number }; maxEdge?: number }
    | undefined;
  expect(options?.crop).toEqual({ x: 10, y: 20, width: 300, height: 200 });
  expect(options?.maxEdge).toBe(320);
  f.controller.endRun(computerUseOwner(f.ctx));
});

test("action results send only changed elements while full observations send the compact list", async () => {
  const f = fixture();
  const started = await f.tool.execute(
    "start",
    { action: "start", window_id: "browser:1" },
    undefined,
    undefined,
    f.ctx,
  );
  const frame = (JSON.parse((started.content[0] as { text: string }).text) as { frame: string })
    .frame;
  const acted = await f.tool.execute(
    "click",
    { action: "click", frame, x: 15, y: 25 },
    undefined,
    undefined,
    f.ctx,
  );
  expect(acted.isError).not.toBe(true);
  const payload = JSON.parse((acted.content[0] as { text: string }).text) as {
    elements?: unknown[];
    changedElements?: unknown[];
    removedElements?: unknown[];
    unchangedElements?: number;
  };
  expect(payload.changedElements?.length).toBeGreaterThan(0);
  expect(payload.changedElements!.length).toBeLessThanOrEqual(40);
  expect(payload.elements).toBeUndefined();
  expect(payload.unchangedElements).toBe(0);
  f.controller.endRun(computerUseOwner(f.ctx));
});

test("computerUseResult stays bounded with a large frame and omits unchanged elements", () => {
  const target = {
    id: "browser:1",
    title: "Fixture",
    kind: "browser" as const,
    identity: "1:1",
  };
  const elements = manyElements(90);
  const frame = {
    target,
    id: "2",
    geometry: "0,0,800,600",
    width: 800,
    height: 600,
    image: "x".repeat(100_000),
    elements,
  };
  const full = computerUseResult(frame, false);
  const text = (full.content[0] as { text: string }).text;
  expect(Buffer.byteLength(text)).toBeLessThan(10_000);
  const delta = computerUseResult(frame, false, undefined, false, {
    target,
    geometry: "0,0,800,600",
    width: 800,
    height: 600,
    image: "",
    visual: "0".repeat(768),
    elements,
  });
  const deltaText = (delta.content[0] as { text: string }).text;
  expect(deltaText).toContain("unchangedElements");
  expect(Buffer.byteLength(deltaText)).toBeLessThan(Buffer.byteLength(text));
});
