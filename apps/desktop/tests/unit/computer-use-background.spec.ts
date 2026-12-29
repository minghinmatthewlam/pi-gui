import { expect, test } from "@playwright/test";
import {
  ComputerUseController,
  type ComputerTarget,
} from "../../electron/computer-use/computer-use-controller";

const target: ComputerTarget = {
  id: "paint:17",
  title: "Untitled — Paint",
  kind: "paint",
  identity: "17:42",
};

function fixture() {
  let geometry = "100,100,800,600";
  const prepared: unknown[] = [];
  const readyActions: unknown[] = [];
  const performed: unknown[] = [];
  const controller = new ComputerUseController({
    prepare: async (_target, action) => {
      prepared.push(action);
    },
    waitUntilReady: async (_target, _signal, action) => {
      readyActions.push(action);
    },
    list: async () => [target],
    inspect: async () => ({
      target,
      geometry,
      width: 800,
      height: 600,
      image: "",
      elements: [],
    }),
    perform: async (_target, action) => {
      performed.push(action);
    },
    show: async () => {},
    hide: () => {},
  });
  return {
    controller,
    prepared,
    readyActions,
    performed,
    resize: () => {
      geometry = "200,100,800,600";
    },
  };
}

test("background input is the default and system mode requires explicit opt-in", async () => {
  const f = fixture();
  const frame = await f.controller.start("one", target.id, async () => true);
  expect(f.prepared, "Start must not focus or restore the selected window.").toEqual([]);

  const backgroundFrame = await f.controller.act("one", {
    action: "click",
    frame: frame.id,
    x: 10,
    y: 10,
  });
  expect(f.prepared, "Background input must never request system focus.").toEqual([]);
  expect(f.performed).toHaveLength(1);
  expect(f.readyActions, "Background input must not run system readiness checks.").toEqual([]);

  await f.controller.act("one", {
    action: "click",
    frame: backgroundFrame.id,
    x: 10,
    y: 10,
    input_mode: "system",
  });
  expect(f.prepared).toEqual([expect.objectContaining({ action: "click", input_mode: "system" })]);
  expect(f.readyActions).toEqual([expect.objectContaining({ input_mode: "system" })]);
  expect(f.performed.at(-1)).toMatchObject({ input_mode: "system" });

  const invalidFrame = await f.controller.observe("one");
  await expect(
    f.controller.act("one", {
      action: "click",
      frame: invalidFrame.id,
      x: 10,
      y: 10,
      input_mode: "teleport" as never,
    }),
  ).rejects.toThrow(/input_mode/i);
  expect(f.performed).toHaveLength(2);
});

test("background input stays available when the selected window is covered and unfocused", async () => {
  let readiness = { ready: true, reason: "ready" };
  const performed: unknown[] = [];
  const controller = new ComputerUseController({
    prepare: async () => {
      throw new Error("Background input must not prepare or focus the window.");
    },
    waitUntilReady: async () => {
      if (!readiness.ready) throw new Error("Paused");
    },
    list: async () => [target],
    inspect: async () => ({
      target,
      geometry: "100,100,800,600",
      width: 800,
      height: 600,
      image: "",
      elements: [],
    }),
    perform: async (_target, action) => {
      performed.push(action);
    },
    show: async () => {},
    hide: () => {},
  });
  const frame = await controller.start("one", target.id, async () => true);
  readiness = { ready: true, reason: "ready" };
  await controller.act("one", {
    action: "type",
    frame: frame.id,
    text: "background",
  });
  expect(performed).toHaveLength(1);
});
