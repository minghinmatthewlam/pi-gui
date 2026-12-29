import { expect, test } from "@playwright/test";
import {
  ComputerUseController,
  type ComputerTarget,
} from "../../electron/computer-use/computer-use-controller";
import { regionChange } from "../../electron/computer-use/computer-use-observation";

const target: ComputerTarget = {
  id: "application:9",
  title: "Game",
  kind: "application",
  identity: "9:1",
};

const blank = "0".repeat(768);
function patch(base: string, cells: number[]): string {
  return cells.reduce((text, index) => `${text.slice(0, index)}f${text.slice(index + 1)}`, base);
}

function gameController(samples: () => string) {
  let index = 0;
  return new ComputerUseController({
    list: async () => [target],
    inspect: async () => ({
      target,
      geometry: "0,0,300,200",
      width: 300,
      height: 200,
      image: "",
      visual: samples(),
      elements: [],
    }),
    perform: async () => {},
    show: async () => {},
    hide: () => {},
  });
}

test("regionChange считает долю изменённых клеток только в регионе", () => {
  // Row 0, columns 0..3 is the region; changes below must not count.
  const region = { x: 0, y: 0, width: 4, height: 1 };
  const before = blank;
  const inside = patch(blank, [0, 1, 2, 3]);
  const outside = patch(blank, [4, 5, 6, 7]);
  expect(regionChange(before, inside, region)).toBe(1);
  expect(regionChange(before, outside, region)).toBe(0);
});

test("waitForChange срабатывает, когда кадр изменился в регионе", async () => {
  let frame = 0;
  const controller = gameController(() => {
    frame += 1;
    return frame < 3 ? blank : patch(blank, [0, 1, 2, 3]);
  });
  await controller.start("player", target.id, async () => true);
  const changed = await controller.watch("player", {
    mode: "change",
    region: { x: 0, y: 0, width: 4, height: 1 },
    threshold: 0.5,
    timeoutMs: 900,
  });
  expect(changed.changed).toBe(true);
  expect(changed.ratio).toBeGreaterThanOrEqual(0.5);
  expect(changed.alive).toBe(true);
  controller.stop("finished", "player");
});

test("liveness: одинаковые кадры — alive без изменений; пропавший кадр — alive=false", async () => {
  let fail = false;
  const controller = new ComputerUseController({
    list: async () => [target],
    inspect: async () => {
      if (fail) throw new Error("window closed");
      return {
        target,
        geometry: "0,0,300,200",
        width: 300,
        height: 200,
        image: "",
        visual: blank,
        elements: [],
      };
    },
    perform: async () => {},
    show: async () => {},
    hide: () => {},
  });
  await controller.start("player", target.id, async () => true);
  const still = await controller.watch("player", {
    mode: "liveness",
    threshold: 0.02,
    timeoutMs: 800,
  });
  expect(still.alive).toBe(true);
  expect(still.changed).toBe(false);
  expect(still.distinct).toBe(1);
  expect(still.samples).toBe(4);
  fail = true;
  const gone = await controller.watch("player", { mode: "liveness", timeoutMs: 800 });
  expect(gone.alive).toBe(false);
  controller.stop("finished", "player");
});
