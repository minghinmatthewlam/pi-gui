import { expect, test } from "@playwright/test";
import {
  ComputerUseController,
  ComputerUsePausedError,
  type ComputerTarget,
} from "../../electron/computer-use/computer-use-controller";
import { limitComputerUseImages } from "../../electron/computer-use/computer-use-context";
import { computerUseResult } from "../../electron/computer-use/computer-use-context";
import { parseNativeComputerWindow } from "../../electron/computer-use/computer-use-windows";

const target: ComputerTarget = {
  id: "paint:17",
  title: "Untitled — Paint",
  kind: "paint",
  identity: "17:42",
};
function fixture(
  ready?: (signal: AbortSignal) => Promise<void>,
  limits?: { maxActions?: number; activeMs?: number; now?: () => number },
) {
  let geometry = "100,100,800,600";
  let image = "png";
  let elements: unknown[] = [];
  const performed: unknown[] = [];
  let hidden = 0;
  let prepared = 0;
  const controller = new ComputerUseController(
    {
      prepare: async () => {
        prepared++;
      },
      waitUntilReady: ready ? (_target, signal) => ready(signal) : undefined,
      list: async () => [target],
      inspect: async () => ({
        target,
        geometry,
        width: 800,
        height: 600,
        image,
        elements,
      }),
      perform: async (_target, action) => {
        performed.push(action);
      },
      show: async () => {},
      hide: () => {
        hidden++;
      },
    },
    limits,
  );
  const start = () => controller.start("one", target.id, async () => true);
  return {
    controller,
    start,
    performed,
    prepared: () => prepared,
    hidden: () => hidden,
    resize: () => {
      geometry = "200,100,800,600";
    },
    change: (nextImage: string, nextElements: unknown[] = []) => {
      image = nextImage;
      elements = nextElements;
    },
  };
}
test("denies input before approval, to another session, and outside the captured window", async () => {
  const f = fixture();
  await expect(
    f.controller.act("one", { action: "click", frame: "none", x: 1, y: 1 }),
  ).rejects.toThrow();
  const frame = await f.start();
  await expect(
    f.controller.act("two", { action: "click", frame: frame.id, x: 1, y: 1 }),
  ).rejects.toThrow();
  await expect(
    f.controller.act("one", { action: "click", frame: frame.id, x: 800, y: 10 }),
  ).rejects.toThrow();
  expect(f.performed).toEqual([]);
});
test("starting a second window explains the selected window and how to release it", async () => {
  const f = fixture();
  await f.start();
  await expect(f.start()).rejects.toThrow(/Another Computer Use operation owns input/i);
  await expect(f.start()).rejects.toThrow(/release/i);
});

test("refuses stale content at unchanged geometry, and observe permits a fresh action", async () => {
  const f = fixture();
  const frame = await f.start();
  f.change("different-screen");
  await expect(
    f.controller.act("one", { action: "click", frame: frame.id, x: 20, y: 20 }),
  ).rejects.toThrow(/content|target/i);
  expect(f.performed).toHaveLength(0);
  const fresh = await f.controller.observe("one");
  await f.controller.act("one", { action: "click", frame: fresh.id, x: 20, y: 20 });
  expect(f.performed).toHaveLength(1);
});
test("changing video away from a stable accessible target does not invalidate its click", async () => {
  const f = fixture();
  const elements = [{ role: "button", label: "Play", x: 20, y: 20 }];
  f.change("video-1", elements);
  const frame = await f.start();
  f.change("video-2", elements);
  await f.controller.act("one", { action: "click", frame: frame.id, x: 20, y: 20 });
  expect(f.performed).toHaveLength(1);
});
test("fresh frame IDs and explicit observations cannot hide repeated ineffective GUI actions", async () => {
  const f = fixture();
  let frame = await f.start();
  const results: string[] = [];
  for (let i = 0; i < 8; i++) {
    try {
      frame = await f.controller.act("one", { action: "click", frame: frame.id, x: 20, y: 20 });
      frame = await f.controller.observe("one");
    } catch (error) {
      results.push(String(error));
      break;
    }
  }
  expect(results.join(" ")).toMatch(/progress|repeat|cycle/i);
  expect(f.performed.length).toBeLessThan(8);
  expect(f.controller.owner).toBeUndefined();
});
test("short GUI state cycles stop, while changed scrolling content can keep progressing", async () => {
  const f = fixture();
  let frame = await f.start();
  const failures: string[] = [];
  for (let i = 0; i < 16; i++) {
    f.change(i % 2 ? "png" : "B");
    // This transition represents the result produced by the input, not a stale pre-input frame.
    frame = await f.controller.observe("one");
    try {
      frame = await f.controller.act("one", { action: "key", key: "Tab", frame: frame.id });
    } catch (error) {
      failures.push(String(error));
      break;
    }
  }
  expect(failures.join(" ")).toMatch(/progress|repeat|cycle/i);
});
test("scrolling new content near the same accessible element remains progress", async () => {
  const f = fixture();
  f.change("page0", [{ role: "document", label: "Reader", x: 20, y: 20 }]);
  let frame = await f.start();
  for (let i = 0; i < 8; i++) {
    frame = await f.controller.act("one", {
      action: "scroll",
      frame: frame.id,
      x: 20,
      y: 20,
      delta: 200,
    });
    f.change(`page${i + 1}`, [{ role: "document", label: "Reader", x: 20, y: 20 }]);
    frame = await f.controller.observe("one");
  }
  expect(f.performed).toHaveLength(8);
  f.controller.stop("released");
});
test("Escape cancels the signal supplied to a significant-action confirmation", async () => {
  const f = fixture();
  f.change("same", [{ role: "button", label: "Delete file", x: 20, y: 20 }]);
  const frame = await f.start();
  let entered = false;
  let seen: AbortSignal | undefined;
  let release!: (v: boolean) => void;
  const pending = f.controller.act(
    "one",
    { action: "click", frame: frame.id, x: 20, y: 20 },
    (_label, signal) => {
      entered = true;
      seen = signal;
      return new Promise<boolean>((resolve) => {
        release = resolve;
      });
    },
  );
  try {
    await expect.poll(() => entered).toBe(true);
    expect(seen).toBeDefined();
    f.controller.stop("escape");
    expect(seen!.aborted).toBe(true);
  } finally {
    f.controller.stop("escape");
    release(false);
    await pending.catch(() => {});
  }
  expect(f.performed).toHaveLength(0);
});
test("GUI action budget persists when a window is released and selected again", async () => {
  const f = fixture(undefined, { maxActions: 2 });
  let frame = await f.start();
  for (let i = 0; i < 2; i++)
    frame = await f.controller.act("one", { action: "key", key: "ArrowDown", frame: frame.id });
  f.controller.stop("released");
  frame = await f.start();
  await expect(
    f.controller.act("one", { action: "key", key: "ArrowDown", frame: frame.id }),
  ).rejects.toThrow(/budget/i);
  expect(f.performed).toHaveLength(2);
  expect(f.controller.owner).toBeUndefined();
});
test("active deadline ends ownership even while the model is thinking", async () => {
  const f = fixture(undefined, { activeMs: 30 });
  await f.start();
  await expect.poll(() => f.controller.owner).toBeUndefined();
  await expect(f.start()).rejects.toThrow(/stopped/i);
});
test("a recognizable destructive action needs approval and refusal sends no input", async () => {
  const f = fixture();
  f.change("same", [{ role: "button", label: "Delete file", x: 20, y: 20 }]);
  const frame = await f.start();
  let asked = "";
  await expect(
    f.controller.act("one", { action: "click", frame: frame.id, x: 20, y: 20 }, async (label) => {
      asked = label;
      return false;
    }),
  ).rejects.toThrow(/declined/i);
  expect(asked).toContain("Delete");
  expect(f.performed).toHaveLength(0);
});
test("pause excludes user waiting from the active budget and resume restores its deadline", async () => {
  let time = 0;
  const f = fixture(undefined, { activeMs: 100, now: () => time });
  await f.start();
  time = 50;
  f.controller.setPaused("one", true);
  time = 5000;
  f.controller.setPaused("one", false);
  const frame = await f.controller.observe("one");
  await f.controller.act("one", { action: "key", key: "ArrowDown", frame: frame.id });
  expect(f.controller.owner).toBe("one");
  f.controller.stop("released");
});
test("a paused backend error keeps input ownership recoverable after observing again", async () => {
  let hidden = false;
  const controller = new ComputerUseController({
    list: async () => [target],
    inspect: async () => {
      if (hidden) throw new ComputerUsePausedError("Originating chat is no longer visible.");
      return {
        target,
        geometry: "100,100,800,600",
        width: 800,
        height: 600,
        image: "png",
        elements: [],
      };
    },
    perform: async () => {},
    show: async () => {},
    hide: () => {},
  });
  await controller.start("one", target.id, async () => true);
  hidden = true;
  await expect(controller.observe("one")).rejects.toThrow(/Originating chat is no longer visible/);
  expect(controller.owner).toBe("one");
  hidden = false;
  await expect(controller.observe("one")).resolves.toMatchObject({ width: 800 });
  controller.stop("released");
});
test("settling samples wait for changed content before returning the final observation", async () => {
  let sample = 0;
  let full = 0;
  const observation = () => ({
    target,
    geometry: "same",
    width: 768,
    height: 576,
    image: "png",
    elements: [],
    visual: (sample < 3 ? "0" : "f").repeat(768),
  });
  const controller = new ComputerUseController({
    list: async () => [target],
    inspect: async () => {
      full++;
      return observation();
    },
    sample: async () => {
      sample++;
      return observation();
    },
    perform: async () => {},
    show: async () => {},
    hide: () => {},
  });
  const frame = await controller.start("one", target.id, async () => true);
  expect(sample).toBeGreaterThanOrEqual(5);
  expect(frame.visual).toBe("f".repeat(768));
  expect(full).toBe(1);
  controller.stop("released");
});
test("exact GUI verification rejects a missed target, accepts its value and expires on the next action", async () => {
  const f = fixture();
  f.change("same", [{ role: "edit", label: "Fixture text", x: 20, y: 20, value: "wrong" }]);
  await f.start();
  const miss = await f.controller.verify("one", { label: "Fixture text", value: "done" });
  expect(miss.verification.success).toBe(false);
  f.change("same", [{ role: "edit", label: "Fixture text", x: 20, y: 20, value: "done" }]);
  const match = await f.controller.verify("one", { label: "Fixture text", value: "done" });
  expect(match.verification.success).toBe(true);
  await f.controller.act("one", { action: "click", frame: match.frame.id, x: 20, y: 20 });
  expect(f.controller.verification("one")).toBeUndefined();
  f.controller.stop("released");
});
test("a truncated or unavailable UI value cannot prove exact text", async () => {
  const f = fixture();
  f.change("same", [
    { role: "edit", label: "text", x: 20, y: 20, value: "prefix", valueTruncated: true },
  ]);
  await f.start();
  expect(
    (await f.controller.verify("one", { label: "text", value: "prefix" })).verification.success,
  ).toBe(false);
  f.change("same", [{ role: "edit", label: "text", x: 20, y: 20 }]);
  expect(
    (await f.controller.verify("one", { label: "text", value: "" })).verification.success,
  ).toBe(false);
  f.controller.stop("released");
});
test("verification waits a bounded time for a delayed UI value without another model call", async () => {
  const f = fixture();
  f.change("same", [{ role: "edit", label: "text", x: 20, y: 20, value: "loading" }]);
  await f.start();
  const update = setTimeout(
    () => f.change("same", [{ role: "edit", label: "text", x: 20, y: 20, value: "done" }]),
    120,
  );
  try {
    expect(
      (await f.controller.verify("one", { label: "text", value: "done" })).verification.success,
    ).toBe(true);
  } finally {
    clearTimeout(update);
    f.controller.stop("released");
  }
});
test("restores a window only after approval and never after refusal", async () => {
  const approved = fixture();
  const frame = await approved.controller.start("one", target.id, async () => {
    expect(approved.prepared()).toBe(0);
    return true;
  });
  // Background start operates without focus; explicit system input focuses only after approval.
  expect(approved.prepared()).toBe(0);
  const background = await approved.controller.act("one", {
    action: "click",
    frame: frame.id,
    x: 1,
    y: 1,
  });
  expect(approved.prepared()).toBe(0);
  await approved.controller.act("one", {
    action: "click",
    frame: background.id,
    x: 1,
    y: 1,
    input_mode: "system",
  });
  expect(approved.prepared()).toBe(1);
  const declined = fixture();
  await expect(declined.controller.start("one", target.id, async () => false)).rejects.toThrow(
    "declined",
  );
  expect(declined.prepared()).toBe(0);
});
test("requires a fresh frame after resize and after an action", async () => {
  const f = fixture();
  const frame = await f.start();
  f.resize();
  await expect(
    f.controller.act("one", { action: "click", frame: frame.id, x: 1, y: 1 }),
  ).rejects.toThrow(/changed/i);
  expect(f.performed).toEqual([]);
  const next = await f.controller.observe("one");
  await f.controller.act("one", { action: "click", frame: next.id, x: 1, y: 1 });
  await expect(
    f.controller.act("one", { action: "click", frame: next.id, x: 1, y: 1 }),
  ).rejects.toThrow(/frame/i);
  expect(f.performed).toHaveLength(1);
});
test("Esc cancels and prevents re-entry in the same agent run", async () => {
  const f = fixture();
  await f.start();
  f.controller.stop("escape");
  await expect(f.start()).rejects.toThrow(/stopped/i);
  expect(f.hidden()).toBe(1);
  f.controller.beginRun("one");
  await f.start();
});

test("reports the original reason when window validation cancels input", async () => {
  const f = fixture();
  await f.start();
  f.controller.stop("Paint lost focus");
  await expect(f.controller.observe("one")).rejects.toThrow(/Paint lost focus/);
});

test("keeps window ownership and waits without input while another window blocks the target", async () => {
  let release!: () => void;
  let waiting = false;
  const f = fixture(() => {
    waiting = true;
    return new Promise<void>((resolve) => {
      release = resolve;
    });
  });
  const frame = await f.start();
  const action = f.controller.act("one", {
    action: "click",
    frame: frame.id,
    x: 10,
    y: 10,
    input_mode: "system",
  });
  await expect.poll(() => waiting).toBe(true);
  expect(f.controller.owner).toBe("one");
  expect(f.performed).toHaveLength(0);
  release();
  await action;
  expect(f.performed).toHaveLength(1);
});

test("Stop cancels pending readiness without sending input", async () => {
  let waiting = false;
  const f = fixture(
    (signal) =>
      new Promise<void>((_resolve, reject) => {
        waiting = true;
        signal.addEventListener("abort", () => reject(new Error("stopped")), { once: true });
      }),
  );
  const frame = await f.start();
  const action = f.controller.act("one", {
    action: "click",
    frame: frame.id,
    x: 10,
    y: 10,
    input_mode: "system",
  });
  await expect.poll(() => waiting).toBe(true);
  f.controller.stop("escape");
  await expect(action).rejects.toThrow(/stopped/);
  expect(f.controller.owner).toBeUndefined();
  expect(f.performed).toHaveLength(0);
});
test("Stop while approval is pending cannot start a late lease", async () => {
  const f = fixture();
  let approve!: (value: boolean) => void;
  const started = f.controller.start(
    "one",
    target.id,
    () =>
      new Promise((resolve) => {
        approve = resolve;
      }),
  );
  await expect.poll(() => Boolean(approve)).toBe(true);
  f.controller.stop("escape");
  approve(true);
  await expect(started).rejects.toThrow(/stopped/i);
  expect(f.controller.owner).toBeUndefined();
});
test("abort releases the lease and a declined window never receives actions", async () => {
  const f = fixture();
  await expect(f.controller.start("one", target.id, async () => false)).rejects.toThrow(
    /declined/i,
  );
  f.controller.beginRun("one");
  const abort = new AbortController();
  await f.controller.start("one", target.id, async () => true, abort.signal);
  abort.abort();
  expect(f.controller.owner).toBeUndefined();
  expect(f.performed).toEqual([]);
});
test("limits drawing and rejects nonfinite coordinates before any input", async () => {
  const f = fixture();
  const frame = await f.start();
  for (const x of [NaN, Infinity, -1])
    await expect(
      f.controller.act("one", { action: "click", frame: frame.id, x, y: 1 }),
    ).rejects.toThrow();
  await expect(
    f.controller.act("one", {
      action: "drag",
      frame: frame.id,
      points: Array.from({ length: 257 }, () => ({ x: 1, y: 1 })),
    }),
  ).rejects.toThrow();
  expect(f.performed).toEqual([]);
});

test("limits only the model's GUI image history and preserves saved messages", () => {
  const messages: Parameters<typeof limitComputerUseImages>[0] = [
    "computer_use",
    "read",
    "computer_use",
    "computer_use",
  ].map((toolName, index) => ({
    role: "toolResult",
    toolName,
    toolCallId: String(index),
    timestamp: 1,
    isError: false,
    content: [
      { type: "text", text: `frame ${index}` },
      { type: "image", data: "png", mimeType: "image/png" },
    ],
  }));
  const projected = limitComputerUseImages(messages);
  expect(
    projected
      .filter((message) => message.role === "toolResult" && message.toolName === "computer_use")
      .map((message) => (message.role === "toolResult" ? message.content.length : 0)),
  ).toEqual([1, 1, 2]);
  expect(
    messages.every((message) => message.role === "toolResult" && message.content.length === 2),
  ).toBe(true);
  const afterInput = limitComputerUseImages([
    ...messages,
    {
      role: "toolResult",
      toolName: "computer_use",
      toolCallId: "next",
      timestamp: 2,
      isError: false,
      content: [{ type: "text", text: "fresh frame metadata" }],
    },
  ]);
  expect(
    afterInput
      .filter((message) => message.role === "toolResult" && message.toolName === "computer_use")
      .every(
        (message) =>
          message.role === "toolResult" && message.content.every((part) => part.type !== "image"),
      ),
  ).toBe(true);
});

test("intermediate actions return metadata without another vision inference image", () => {
  const frame = {
    target,
    id: "1",
    geometry: "0,0,800,600",
    width: 800,
    height: 600,
    image: "png",
    elements: [],
  };
  expect(computerUseResult(frame, false).content.map((part) => part.type)).toEqual(["text"]);
  expect(computerUseResult(frame, true).content.map((part) => part.type)).toEqual([
    "text",
    "image",
  ]);
});

test("recognizes discovered browser windows and confines navigation shortcuts to browsers", async () => {
  const browser = {
    id: "browser:18",
    title: "An existing window",
    kind: "browser",
    identity: "18:43",
    x: 0,
    y: 0,
    nativeWidth: 800,
    nativeHeight: 600,
    geometry: "0,0,800,600",
  };
  expect(parseNativeComputerWindow(browser).kind).toBe("browser");
  const f = fixture();
  const frame = await f.start();
  await expect(
    f.controller.act("one", { action: "key", frame: frame.id, key: "Ctrl+L" }),
  ).rejects.toThrow();
});

test("accepts arbitrary application windows but never desktop or monitor identities", () => {
  const raw = {
    id: "application:19",
    kind: "application",
    title: "An arbitrary app",
    identity: "19:44",
    x: 0,
    y: 0,
    nativeWidth: 800,
    nativeHeight: 600,
    geometry: "0,0,800,600",
    app: "fixture",
    minimized: true,
  };
  expect(parseNativeComputerWindow(raw).kind).toBe("application");
  for (const kind of ["desktop", "monitor", "screen"])
    expect(() => parseNativeComputerWindow({ ...raw, id: `${kind}:19`, kind })).toThrow();
});

test("explicitly releasing a window permits selecting another one in the same run", async () => {
  const f = fixture();
  await f.start();
  f.controller.stop("released");
  await f.start();
  expect(f.controller.owner).toBe("one");
});
