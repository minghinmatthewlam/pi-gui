import { expect, test } from "@playwright/test";
import {
  ComputerUseController,
  type ComputerUsePhaseTrace,
  type ComputerTarget,
} from "../../electron/computer-use/computer-use-controller";

const target: ComputerTarget = {
  id: "application:17",
  title: "Fixture app",
  kind: "application",
  identity: "17:42:17",
};

function fixture(approve = true) {
  let frameCounter = 0;
  const invoked: unknown[] = [];
  const prepared: unknown[] = [];
  const traces: ComputerUsePhaseTrace[] = [];
  let fieldValue = "";
  const controller = new ComputerUseController(
    {
      list: async () => [target],
      prepare: async (_target, action) => {
        prepared.push(action);
      },
      inspect: async () => ({
        target,
        geometry: "0,0,684,361",
        width: 684,
        height: 361,
        image: "",
        elements: [
          {
            role: "edit",
            label: "Fixture text",
            x: 50,
            y: 60,
            value: fieldValue,
            valueTruncated: false,
            focused: true,
            enabled: true,
          },
        ],
        visual: "",
      }),
      perform: async (_target, action) => {
        invoked.push(action);
        if (action.action === "type") fieldValue += action.text ?? "";
        if (action.action === "key" && action.key === "Backspace")
          fieldValue = fieldValue.slice(0, -1);
      },
      show: async () => {},
      hide: () => {},
    },
    { maxActions: 20, onPhase: (trace) => traces.push(trace) },
  );
  return {
    controller,
    invoked,
    prepared,
    traces,
    start: () => controller.start("one", target.id, async () => approve),
    value: () => fieldValue,
    nextFrame: () => String(++frameCounter),
  };
}

test("batch runs multiple steps with one frame and one approval decision", async () => {
  const f = fixture();
  const frame = await f.start();
  let approvals = 0;
  const result = await f.controller.act(
    "one",
    {
      action: "batch",
      frame: frame.id,
      steps: [
        { action: "click", frame: frame.id, x: 50, y: 60 },
        { action: "type", frame: frame.id, text: "hel" },
        { action: "key", frame: frame.id, key: "Backspace" },
        { action: "type", frame: frame.id, text: "llo" },
      ],
    },
    async () => {
      approvals++;
      return true;
    },
  );
  expect(result.elements).toEqual([
    expect.objectContaining({ label: "Fixture text", value: "hello" }),
  ]);
  expect(f.invoked.map((a) => (a as { action: string }).action)).toEqual([
    "click",
    "type",
    "key",
    "type",
  ]);
  expect(approvals).toBe(0);
  f.controller.endRun("one");
});

test("batch is bounded to 8 steps and validates every step before input", async () => {
  const f = fixture();
  const frame = await f.start();
  await expect(
    f.controller.act("one", {
      action: "batch",
      frame: frame.id,
      steps: Array.from({ length: 9 }, () => ({ action: "click", frame: frame.id, x: 1, y: 1 })),
    }),
  ).rejects.toThrow(/1–8/);
  await expect(
    f.controller.act("one", {
      action: "batch",
      frame: frame.id,
      steps: [
        { action: "click", frame: frame.id, x: 50, y: 60 },
        { action: "click", frame: frame.id, x: 99999, y: 60 },
      ],
    }),
  ).rejects.toThrow(/Coordinates/);
  expect(f.invoked).toEqual([]);
  f.controller.endRun("one");
});

test("batch requests explicit approval for significant steps and refuses without it", async () => {
  const f = fixture();
  const frame = await f.start();
  const denied = f.controller.act(
    "one",
    {
      action: "batch",
      frame: frame.id,
      steps: [
        { action: "click", frame: frame.id, x: 50, y: 60 },
        { action: "key", frame: frame.id, key: "Enter" },
      ],
    },
    async () => false,
  );
  await expect(denied).rejects.toThrow(/declined/i);
  expect(f.invoked).toEqual([]);
  f.controller.endRun("one");
});

test("batch with system input focuses once for the whole batch", async () => {
  const f = fixture();
  const frame = await f.start();
  await f.controller.act("one", {
    action: "batch",
    frame: frame.id,
    input_mode: "system",
    steps: [
      { action: "click", frame: frame.id, x: 50, y: 60 },
      { action: "type", frame: frame.id, text: "ab" },
    ],
  });
  expect(f.prepared).toHaveLength(1);
  expect(f.prepared[0]).toMatchObject({ action: "batch", input_mode: "system" });
  expect(f.invoked).toHaveLength(2);
  f.controller.endRun("one");
});

test("batch stops on a stale intermediate step and never replays earlier inputs", async () => {
  const f = fixture();
  const frame = await f.start();
  await expect(
    f.controller.act("one", {
      action: "batch",
      frame: frame.id,
      steps: [
        { action: "click", frame: frame.id, x: 50, y: 60 },
        { action: "click", frame: "stale-frame", x: 50, y: 60 },
      ],
    }),
  ).rejects.toThrow(/stale|frame/i);
  expect(f.invoked).toHaveLength(0);
  f.controller.endRun("one");
});

test("a maximum 8-step batch executes 8 steps in one call and saves 7 round-trips", async () => {
  const f = fixture();
  const frame = await f.start();
  // Separate actions would require 8 tool calls, each ending one provider round-trip.
  const roundTripsIfSeparate = 8;
  const result = await f.controller.act("one", {
    action: "batch",
    frame: frame.id,
    steps: [
      { action: "click", frame: frame.id, x: 50, y: 60 },
      { action: "type", frame: frame.id, text: "a" },
      { action: "type", frame: frame.id, text: "b" },
      { action: "type", frame: frame.id, text: "c" },
      { action: "type", frame: frame.id, text: "d" },
      { action: "type", frame: frame.id, text: "e" },
      { action: "key", frame: frame.id, key: "Backspace" },
      { action: "type", frame: frame.id, text: "f" },
    ],
  });
  expect(result.elements).toEqual([
    expect.objectContaining({ label: "Fixture text", value: "abcdf" }),
  ]);
  expect(f.invoked).toHaveLength(8);
  expect(f.invoked.map((a) => (a as { action: string }).action)).toEqual([
    "click",
    "type",
    "type",
    "type",
    "type",
    "type",
    "key",
    "type",
  ]);
  // One controller phase trace means one tool call, hence one provider round-trip for all 8 steps.
  const batchTraces = f.traces.filter((trace) => trace.action.startsWith("batch"));
  expect(batchTraces).toHaveLength(1);
  expect(batchTraces[0]).toMatchObject({ action: "batch:8", settled: true });
  const roundTripsWithBatch = batchTraces.length;
  expect(roundTripsIfSeparate - roundTripsWithBatch).toBe(7);
  f.controller.endRun("one");
});
